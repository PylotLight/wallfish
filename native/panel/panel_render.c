#define _GNU_SOURCE
#include "panel_types.h"

#include <ft2build.h>
#include FT_FREETYPE_H
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

/* ---- Shaders ---- */
static const char *VS_FULLSCREEN =
    "#version 300 es\n"
    "out vec2 v_uv;\n"
    "const vec2 P[3] = vec2[3](vec2(-1.0,-1.0), vec2(3.0,-1.0), vec2(-1.0,3.0));\n"
    "void main() { vec2 p = P[gl_VertexID]; v_uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }\n";

/* Fallback rich gallery backdrop (rendered once into art FBO until first real photo loads) */
static const char *FS_FALLBACK_ART =
    "#version 300 es\n"
    "precision mediump float;\n"
    "in vec2 v_uv;\n"
    "out vec4 frag;\n"
    "void main() {\n"
    "  vec2 uv = v_uv;\n"
    "  vec3 col = mix(vec3(0.05, 0.08, 0.14), vec3(0.16, 0.12, 0.24), smoothstep(0.0, 1.0, uv.y));\n"
    "  col += vec3(0.55, 0.30, 0.14) * exp(-dot((uv - vec2(0.28, 0.36)) * vec2(1.6, 1.1), (uv - vec2(0.28, 0.36)) * vec2(1.6, 1.1)) * 5.0);\n"
    "  col += vec3(0.10, 0.42, 0.58) * exp(-dot((uv - vec2(0.76, 0.68)) * vec2(1.4, 1.2), (uv - vec2(0.76, 0.68)) * vec2(1.4, 1.2)) * 4.5);\n"
    "  col += vec3(0.32, 0.14, 0.40) * exp(-dot((uv - vec2(0.55, 0.22)) * vec2(1.8, 1.5), (uv - vec2(0.55, 0.22)) * vec2(1.8, 1.5)) * 6.0);\n"
    "  float ridge = 0.28 + 0.06 * sin(uv.x * 7.0) + 0.03 * cos(uv.x * 16.0);\n"
    "  col = mix(col, vec3(0.03, 0.04, 0.07), smoothstep(ridge + 0.008, ridge - 0.008, uv.y));\n"
    "  frag = vec4(col, 1.0);\n"
    "}\n";

/* Fast 1/4-res Dual-Kawase blur pass */
static const char *FS_BLUR =
    "#version 300 es\n"
    "precision mediump float;\n"
    "in vec2 v_uv;\n"
    "uniform sampler2D u_tex;\n"
    "uniform vec2 u_texel;\n"
    "uniform float u_off;\n"
    "out vec4 frag;\n"
    "void main() {\n"
    "  vec2 o = u_texel * u_off;\n"
    "  vec4 s = texture(u_tex, v_uv) * 4.0;\n"
    "  s += texture(u_tex, v_uv + vec2(-o.x, -o.y));\n"
    "  s += texture(u_tex, v_uv + vec2( o.x, -o.y));\n"
    "  s += texture(u_tex, v_uv + vec2(-o.x,  o.y));\n"
    "  s += texture(u_tex, v_uv + vec2( o.x,  o.y));\n"
    "  frag = s * 0.125;\n"
    "}\n";

/* Full-screen artwork cover-fit + crossfade blit */
static const char *FS_ART_BLIT =
    "#version 300 es\n"
    "precision mediump float;\n"
    "in vec2 v_uv;\n"
    "uniform sampler2D u_cur;\n"
    "uniform sampler2D u_prev;\n"
    "uniform float u_fade;\n"
    "uniform float u_dim;\n"
    "uniform vec2 u_cur_scale;\n"
    "uniform vec2 u_prev_scale;\n"
    "out vec4 frag;\n"
    "vec2 cover_uv(vec2 uv, vec2 sc) {\n"
    "  vec2 c = (uv - 0.5) * sc + 0.5;\n"
    "  return vec2(c.x, 1.0 - c.y);\n"
    "}\n"
    "void main() {\n"
    "  vec3 c1 = texture(u_cur, cover_uv(v_uv, u_cur_scale)).rgb;\n"
    "  vec3 c0 = texture(u_prev, cover_uv(v_uv, u_prev_scale)).rgb;\n"
    "  vec3 col = mix(c0, c1, u_fade) * u_dim;\n"
    "  float vig = 1.0 - 0.18 * smoothstep(0.45, 0.95, length(v_uv - 0.5));\n"
    "  frag = vec4(col * vig, 1.0);\n"
    "}\n";

/* Tight bounding-quad frosted-glass shader (only shades pixels inside each card + shadow!) */
static const char *VS_GLASS =
    "#version 300 es\n"
    "uniform vec2 u_screen;\n"
    "uniform vec4 u_rect;\n"   /* x, y (top-left px), w, h */
    "uniform float u_pad;\n"
    "out vec2 v_px;\n"
    "const vec2 Q[6] = vec2[6](vec2(0,0),vec2(1,0),vec2(1,1),vec2(0,0),vec2(1,1),vec2(0,1));\n"
    "void main() {\n"
    "  vec2 q = Q[gl_VertexID];\n"
    "  vec2 p = (u_rect.xy - u_pad) + q * (u_rect.zw + u_pad * 2.0);\n"
    "  v_px = p;\n"
    "  vec2 ndc = vec2((p.x / u_screen.x) * 2.0 - 1.0, 1.0 - (p.y / u_screen.y) * 2.0);\n"
    "  gl_Position = vec4(ndc, 0.0, 1.0);\n"
    "}\n";

static const char *FS_GLASS =
    "#version 300 es\n"
    "precision mediump float;\n"
    "in vec2 v_px;\n"
    "uniform sampler2D u_blur;\n"
    "uniform vec2 u_screen;\n"
    "uniform vec4 u_rect;\n"
    "uniform float u_rad;\n"
    "uniform vec4 u_tint;\n"    /* rgb + tint opacity */
    "uniform vec4 u_rim;\n"     /* rgb + rim opacity */
    "uniform float u_alpha;\n"
    "out vec4 frag;\n"
    "float sdRound(vec2 p, vec2 b, float r) {\n"
    "  vec2 q = abs(p) - b + r;\n"
    "  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;\n"
    "}\n"
    "void main() {\n"
    "  vec2 center = u_rect.xy + u_rect.zw * 0.5;\n"
    "  vec2 halfsz = u_rect.zw * 0.5;\n"
    "  float d = sdRound(v_px - center, halfsz, u_rad);\n"
    "  float body = 1.0 - smoothstep(-1.0, 1.0, d);\n"
    "  float shadow = (1.0 - smoothstep(0.0, 26.0, sdRound(v_px - (center + vec2(0.0, 7.0)), halfsz, u_rad))) * 0.42 * (1.0 - body);\n"
    "  vec2 suv = vec2(gl_FragCoord.x / u_screen.x, gl_FragCoord.y / u_screen.y);\n"
    "  vec3 blur = texture(u_blur, suv).rgb;\n"
    "  float top_hl = smoothstep(halfsz.y * 0.2, -halfsz.y, v_px.y - center.y) * 0.08;\n"
    "  vec3 glass = mix(blur, u_tint.rgb, u_tint.a) + vec3(top_hl);\n"
    "  float edge = 1.0 - smoothstep(0.0, 1.7, abs(d + 0.75));\n"
    "  glass = mix(glass, u_rim.rgb, edge * u_rim.a);\n"
    "  float out_a = clamp((body + shadow) * u_alpha, 0.0, 1.0);\n"
    "  vec3 out_rgb = body > 0.001 ? glass : vec3(0.0);\n"
    "  frag = vec4(out_rgb, out_a);\n"
    "}\n";

/* Crisp batched FreeType text shader */
static const char *VS_TEXT =
    "#version 300 es\n"
    "layout(location=0) in vec4 a_pos_uv;\n"
    "layout(location=1) in vec4 a_col;\n"
    "uniform vec2 u_screen;\n"
    "out vec2 v_uv;\n"
    "out vec4 v_col;\n"
    "void main() {\n"
    "  vec2 ndc = vec2((a_pos_uv.x / u_screen.x) * 2.0 - 1.0, 1.0 - (a_pos_uv.y / u_screen.y) * 2.0);\n"
    "  gl_Position = vec4(ndc, 0.0, 1.0);\n"
    "  v_uv = a_pos_uv.zw;\n"
    "  v_col = a_col;\n"
    "}\n";

static const char *FS_TEXT =
    "#version 300 es\n"
    "precision mediump float;\n"
    "in vec2 v_uv;\n"
    "in vec4 v_col;\n"
    "uniform sampler2D u_atlas;\n"
    "out vec4 frag;\n"
    "void main() {\n"
    "  float a = texture(u_atlas, v_uv).r * v_col.a;\n"
    "  frag = vec4(v_col.rgb, a);\n"
    "}\n";

/* ---- FreeType glyph atlas ---- */
typedef struct {
    float u0, v0, u1, v1;
    int bw, bh;
    int left, top;
    int adv;
} Glyph;

typedef struct {
    GLuint tex;
    int atlas_w, atlas_h;
    int px_size;
    Glyph g[128];
} FontAtlas;

typedef struct {
    float x, y, u, v;
    float r, g, b, a;
} TextVert;

#define MAX_TEXT_VERTS (4096 * 6)

struct PanelRenderer {
    uint32_t w, h;
    GLuint vao;
    GLuint prog_fb_art, prog_blur, prog_blit, prog_glass, prog_text;

    /* Artwork textures (cur + prev for crossfade) */
    GLuint art_cur_tex, art_prev_tex;
    int art_cur_w, art_cur_h, art_prev_w, art_prev_h;
    bool has_real_art;

    /* Cached 1/4-res Dual-Kawase blur FBOs */
    GLuint blur_fbo[2], blur_tex[2];
    GLuint art_fbo;
    uint32_t blur_w, blur_h;
    bool blur_dirty;

    /* Text rendering */
    FontAtlas f_sm, f_md, f_lg;
    GLuint text_vao, text_vbo;
    TextVert *tverts;
    int tvert_cnt;
};

static GLuint compile_sh(GLenum type, const char *src) {
    GLuint s = glCreateShader(type);
    glShaderSource(s, 1, &src, NULL);
    glCompileShader(s);
    GLint ok = 0; glGetShaderiv(s, GL_COMPILE_STATUS, &ok);
    if (!ok) {
        char log[512]; glGetShaderInfoLog(s, sizeof(log), NULL, log);
        fprintf(stderr, "wallfish-panel shader err: %s\n", log);
    }
    return s;
}

static GLuint make_prog(const char *vs, const char *fs) {
    GLuint v = compile_sh(GL_VERTEX_SHADER, vs);
    GLuint f = compile_sh(GL_FRAGMENT_SHADER, fs);
    GLuint p = glCreateProgram();
    glAttachShader(p, v); glAttachShader(p, f);
    glLinkProgram(p);
    glDeleteShader(v); glDeleteShader(f);
    return p;
}

static const char *find_font_file(bool bold) {
    static const char *REG[] = {
        "/usr/share/fonts/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/TTF/DejaVuSans.ttf",
        "/usr/share/fonts/dejavu-sans-fonts/DejaVuSans.ttf",
        "/usr/share/fonts/gnu-free/FreeSans.ttf",
        "/usr/share/fonts/noto/NotoSans-Regular.ttf",
        NULL
    };
    static const char *BLD[] = {
        "/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/TTF/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/dejavu-sans-fonts/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/gnu-free/FreeSansBold.ttf",
        "/usr/share/fonts/noto/NotoSans-Bold.ttf",
        NULL
    };
    const char **list = bold ? BLD : REG;
    for (int i = 0; list[i]; i++) if (access(list[i], R_OK) == 0) return list[i];
    for (int i = 0; REG[i]; i++) if (access(REG[i], R_OK) == 0) return REG[i];
    return NULL;
}

static void build_font_atlas(FT_Library ft, FontAtlas *fa, const char *path, int px) {
    memset(fa, 0, sizeof(*fa));
    fa->px_size = px;
    if (!ft || !path) return;
    FT_Face face;
    if (FT_New_Face(ft, path, 0, &face) != 0) return;
    FT_Set_Pixel_Sizes(face, 0, (FT_UInt)px);

    int aw = px > 48 ? 1024 : 512;
    int ah = px > 48 ? 512 : 256;
    uint8_t *buf = calloc((size_t)aw * (size_t)ah, 1);
    int cx = 2, cy = 2, row_h = 0;

    for (int ch = 32; ch < 127; ch++) {
        if (FT_Load_Char(face, (FT_ULong)ch, FT_LOAD_RENDER) != 0) continue;
        FT_GlyphSlot gs = face->glyph;
        int bw = (int)gs->bitmap.width, bh = (int)gs->bitmap.rows;
        if (cx + bw + 2 >= aw) { cx = 2; cy += row_h + 2; row_h = 0; }
        if (cy + bh + 2 >= ah) break;
        for (int y = 0; y < bh; y++) {
            memcpy(buf + (cy + y) * aw + cx, gs->bitmap.buffer + y * gs->bitmap.pitch, (size_t)bw);
        }
        Glyph *g = &fa->g[ch];
        g->u0 = (float)cx / (float)aw;
        g->v0 = (float)cy / (float)ah;
        g->u1 = (float)(cx + bw) / (float)aw;
        g->v1 = (float)(cy + bh) / (float)ah;
        g->bw = bw; g->bh = bh;
        g->left = gs->bitmap_left;
        g->top = gs->bitmap_top;
        g->adv = (int)(gs->advance.x >> 6);
        cx += bw + 2;
        if (bh > row_h) row_h = bh;
    }

    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glGenTextures(1, &fa->tex);
    glBindTexture(GL_TEXTURE_2D, fa->tex);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_R8, aw, ah, 0, GL_RED, GL_UNSIGNED_BYTE, buf);
    fa->atlas_w = aw; fa->atlas_h = ah;
    free(buf);
    FT_Done_Face(face);
}

static GLuint create_rgba_tex(int w, int h, const uint8_t *data) {
    GLuint t = 0;
    glGenTextures(1, &t);
    glBindTexture(GL_TEXTURE_2D, t);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
    glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
    glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, w, h, 0, GL_RGBA, GL_UNSIGNED_BYTE, data);
    return t;
}

static void init_fbos(PanelRenderer *r) {
    if (r->blur_fbo[0]) {
        glDeleteFramebuffers(2, r->blur_fbo);
        glDeleteTextures(2, r->blur_tex);
    }
    r->blur_w = r->w / 4u; if (r->blur_w < 120u) r->blur_w = 120u;
    r->blur_h = r->h / 4u; if (r->blur_h < 68u) r->blur_h = 68u;

    glGenFramebuffers(2, r->blur_fbo);
    glGenTextures(2, r->blur_tex);
    for (int i = 0; i < 2; i++) {
        glBindTexture(GL_TEXTURE_2D, r->blur_tex[i]);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
        glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, (GLsizei)r->blur_w, (GLsizei)r->blur_h, 0, GL_RGBA, GL_UNSIGNED_BYTE, NULL);
        glBindFramebuffer(GL_FRAMEBUFFER, r->blur_fbo[i]);
        glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, r->blur_tex[i], 0);
    }
    if (!r->art_fbo) glGenFramebuffers(1, &r->art_fbo);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    r->blur_dirty = true;
}

static void render_fallback_art_to_tex(PanelRenderer *r) {
    int aw = (int)(r->w > 1920 ? 1920 : r->w);
    int ah = (int)(r->h > 1080 ? 1080 : r->h);
    if (!r->art_cur_tex) r->art_cur_tex = create_rgba_tex(aw, ah, NULL);
    if (!r->art_prev_tex) r->art_prev_tex = create_rgba_tex(aw, ah, NULL);
    r->art_cur_w = r->art_prev_w = aw;
    r->art_cur_h = r->art_prev_h = ah;
    glBindFramebuffer(GL_FRAMEBUFFER, r->art_fbo);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, r->art_cur_tex, 0);
    glViewport(0, 0, aw, ah);
    glUseProgram(r->prog_fb_art);
    glBindVertexArray(r->vao);
    glDrawArrays(GL_TRIANGLES, 0, 3);
    glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, r->art_prev_tex, 0);
    glDrawArrays(GL_TRIANGLES, 0, 3);
    glBindFramebuffer(GL_FRAMEBUFFER, 0);
}

static void rebuild_blur_cache(PanelRenderer *r) {
    if (!r->has_real_art && !r->art_cur_tex) render_fallback_art_to_tex(r);
    glDisable(GL_BLEND);
    glBindVertexArray(r->vao);
    glViewport(0, 0, (GLsizei)r->blur_w, (GLsizei)r->blur_h);

    /* Downsample cur artwork -> blur_fbo[0] (respecting cover-fit aspect) */
    glBindFramebuffer(GL_FRAMEBUFFER, r->blur_fbo[0]);
    glUseProgram(r->prog_blit);
    float scr_asp = (float)r->w / (float)r->h;
    float img_asp = (float)r->art_cur_w / (float)(r->art_cur_h > 0 ? r->art_cur_h : 1);
    float sx = img_asp > scr_asp ? scr_asp / img_asp : 1.0f;
    float sy = img_asp < scr_asp ? img_asp / scr_asp : 1.0f;
    glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D, r->art_cur_tex);
    glUniform1i(glGetUniformLocation(r->prog_blit, "u_cur"), 0);
    glUniform1i(glGetUniformLocation(r->prog_blit, "u_prev"), 0);
    glUniform1f(glGetUniformLocation(r->prog_blit, "u_fade"), 1.0f);
    glUniform1f(glGetUniformLocation(r->prog_blit, "u_dim"), 1.0f);
    glUniform2f(glGetUniformLocation(r->prog_blit, "u_cur_scale"), sx, sy);
    glUniform2f(glGetUniformLocation(r->prog_blit, "u_prev_scale"), sx, sy);
    glDrawArrays(GL_TRIANGLES, 0, 3);

    /* 3 Dual-Kawase blur passes at 1/4 res (480x270 on 1080p!) */
    glUseProgram(r->prog_blur);
    glUniform1i(glGetUniformLocation(r->prog_blur, "u_tex"), 0);
    glUniform2f(glGetUniformLocation(r->prog_blur, "u_texel"), 1.0f / (float)r->blur_w, 1.0f / (float)r->blur_h);

    glBindFramebuffer(GL_FRAMEBUFFER, r->blur_fbo[1]);
    glBindTexture(GL_TEXTURE_2D, r->blur_tex[0]);
    glUniform1f(glGetUniformLocation(r->prog_blur, "u_off"), 1.5f);
    glDrawArrays(GL_TRIANGLES, 0, 3);

    glBindFramebuffer(GL_FRAMEBUFFER, r->blur_fbo[0]);
    glBindTexture(GL_TEXTURE_2D, r->blur_tex[1]);
    glUniform1f(glGetUniformLocation(r->prog_blur, "u_off"), 2.75f);
    glDrawArrays(GL_TRIANGLES, 0, 3);

    glBindFramebuffer(GL_FRAMEBUFFER, r->blur_fbo[1]);
    glBindTexture(GL_TEXTURE_2D, r->blur_tex[0]);
    glUniform1f(glGetUniformLocation(r->prog_blur, "u_off"), 4.25f);
    glDrawArrays(GL_TRIANGLES, 0, 3);

    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    r->blur_dirty = false;
}

PanelRenderer *wf_render_create(uint32_t w, uint32_t h) {
    PanelRenderer *r = calloc(1, sizeof(PanelRenderer));
    if (!r) return NULL;
    r->w = w; r->h = h;
    glGenVertexArrays(1, &r->vao);
    r->prog_fb_art = make_prog(VS_FULLSCREEN, FS_FALLBACK_ART);
    r->prog_blur = make_prog(VS_FULLSCREEN, FS_BLUR);
    r->prog_blit = make_prog(VS_FULLSCREEN, FS_ART_BLIT);
    r->prog_glass = make_prog(VS_GLASS, FS_GLASS);
    r->prog_text = make_prog(VS_TEXT, FS_TEXT);

    glGenVertexArrays(1, &r->text_vao);
    glGenBuffers(1, &r->text_vbo);
    glBindVertexArray(r->text_vao);
    glBindBuffer(GL_ARRAY_BUFFER, r->text_vbo);
    glBufferData(GL_ARRAY_BUFFER, (GLsizeiptr)(MAX_TEXT_VERTS * sizeof(TextVert)), NULL, GL_DYNAMIC_DRAW);
    glEnableVertexAttribArray(0);
    glVertexAttribPointer(0, 4, GL_FLOAT, GL_FALSE, sizeof(TextVert), (void *)0);
    glEnableVertexAttribArray(1);
    glVertexAttribPointer(1, 4, GL_FLOAT, GL_FALSE, sizeof(TextVert), (void *)(4 * sizeof(float)));
    glBindVertexArray(0);
    r->tverts = malloc(MAX_TEXT_VERTS * sizeof(TextVert));

    FT_Library ft = NULL;
    if (FT_Init_FreeType(&ft) == 0) {
        float sc = (float)h / 1080.0f;
        if (sc < 0.7f) sc = 0.7f;
        if (sc > 2.2f) sc = 2.2f;
        const char *reg = find_font_file(false);
        const char *bld = find_font_file(true);
        build_font_atlas(ft, &r->f_sm, reg, (int)(20.0f * sc));
        build_font_atlas(ft, &r->f_md, bld, (int)(28.0f * sc));
        build_font_atlas(ft, &r->f_lg, bld, (int)(74.0f * sc));
        FT_Done_FreeType(ft);
    }

    init_fbos(r);
    render_fallback_art_to_tex(r);
    rebuild_blur_cache(r);
    return r;
}

void wf_render_resize(PanelRenderer *r, uint32_t w, uint32_t h) {
    if (!r || (r->w == w && r->h == h)) return;
    r->w = w; r->h = h;
    init_fbos(r);
}

void wf_render_upload_art(PanelRenderer *r, const uint8_t *rgba, int w, int h) {
    if (!r || !rgba || w <= 0 || h <= 0) return;
    if (r->art_prev_tex) glDeleteTextures(1, &r->art_prev_tex);
    r->art_prev_tex = r->art_cur_tex;
    r->art_prev_w = r->art_cur_w;
    r->art_prev_h = r->art_cur_h;
    r->art_cur_tex = create_rgba_tex(w, h, rgba);
    r->art_cur_w = w;
    r->art_cur_h = h;
    r->has_real_art = true;
    r->blur_dirty = true;
}

/* ---- Drawing primitives ---- */
static void draw_glass_quad(PanelRenderer *r, float x, float y, float w, float h, float rad,
                            float tr, float tg, float tb, float ta,
                            float rr, float rg, float rb, float ra, float alpha) {
    glUseProgram(r->prog_glass);
    glActiveTexture(GL_TEXTURE0);
    glBindTexture(GL_TEXTURE_2D, r->blur_tex[1]);
    glUniform1i(glGetUniformLocation(r->prog_glass, "u_blur"), 0);
    glUniform2f(glGetUniformLocation(r->prog_glass, "u_screen"), (float)r->w, (float)r->h);
    glUniform4f(glGetUniformLocation(r->prog_glass, "u_rect"), x, y, w, h);
    glUniform1f(glGetUniformLocation(r->prog_glass, "u_pad"), 28.0f);
    glUniform1f(glGetUniformLocation(r->prog_glass, "u_rad"), rad);
    glUniform4f(glGetUniformLocation(r->prog_glass, "u_tint"), tr, tg, tb, ta);
    glUniform4f(glGetUniformLocation(r->prog_glass, "u_rim"), rr, rg, rb, ra);
    glUniform1f(glGetUniformLocation(r->prog_glass, "u_alpha"), alpha);
    glBindVertexArray(r->vao);
    glDrawArrays(GL_TRIANGLES, 0, 6);
}

static void text_push(PanelRenderer *r, FontAtlas *fa, float x, float baseline_y,
                      const char *str, float cr, float cg, float cb, float ca, float max_w) {
    if (!fa->tex || !str) return;
    float cx = x;
    for (const unsigned char *p = (const unsigned char *)str; *p; p++) {
        int ch = (*p >= 32 && *p < 127) ? *p : ' ';
        Glyph *g = &fa->g[ch];
        if (max_w > 0 && (cx - x) + (float)g->adv > max_w) break;
        if (g->bw > 0 && g->bh > 0 && r->tvert_cnt + 6 <= MAX_TEXT_VERTS) {
            float x0 = cx + (float)g->left;
            float y0 = baseline_y - (float)g->top;
            float x1 = x0 + (float)g->bw;
            float y1 = y0 + (float)g->bh;
            TextVert *v = &r->tverts[r->tvert_cnt];
            v[0] = (TextVert){ x0, y0, g->u0, g->v0, cr, cg, cb, ca };
            v[1] = (TextVert){ x1, y0, g->u1, g->v0, cr, cg, cb, ca };
            v[2] = (TextVert){ x1, y1, g->u1, g->v1, cr, cg, cb, ca };
            v[3] = v[0];
            v[4] = v[2];
            v[5] = (TextVert){ x0, y1, g->u0, g->v1, cr, cg, cb, ca };
            r->tvert_cnt += 6;
        }
        cx += (float)g->adv;
    }
}

static void text_flush(PanelRenderer *r, FontAtlas *fa) {
    if (r->tvert_cnt == 0 || !fa->tex) { r->tvert_cnt = 0; return; }
    glUseProgram(r->prog_text);
    glActiveTexture(GL_TEXTURE0);
    glBindTexture(GL_TEXTURE_2D, fa->tex);
    glUniform1i(glGetUniformLocation(r->prog_text, "u_atlas"), 0);
    glUniform2f(glGetUniformLocation(r->prog_text, "u_screen"), (float)r->w, (float)r->h);
    glBindVertexArray(r->text_vao);
    glBindBuffer(GL_ARRAY_BUFFER, r->text_vbo);
    glBufferSubData(GL_ARRAY_BUFFER, 0, (GLsizeiptr)((size_t)r->tvert_cnt * sizeof(TextVert)), r->tverts);
    glDrawArrays(GL_TRIANGLES, 0, r->tvert_cnt);
    r->tvert_cnt = 0;
}

static void add_hit(PanelState *st, float x, float y, float w, float h, HitAction act, int param) {
    if (st->hit_count < PANEL_MAX_HITS) {
        st->hits[st->hit_count++] = (HitBox){ x, y, w, h, act, param };
    }
}

void wf_render_frame(PanelRenderer *r, PanelState *st, uint32_t w, uint32_t h, uint64_t now_ms, bool force_live_blur) {
    if (!r) return;
    if (r->w != w || r->h != h) wf_render_resize(r, w, h);

    if (r->blur_dirty || force_live_blur) rebuild_blur_cache(r);

    glBindFramebuffer(GL_FRAMEBUFFER, 0);
    glViewport(0, 0, (GLsizei)w, (GLsizei)h);

    /* Mode OFF: pure black with dim minimal clock */
    if (strcmp(st->mode, "off") == 0) {
        glClearColor(0.0f, 0.0f, 0.0f, 1.0f);
        glClear(GL_COLOR_BUFFER_BIT);
        time_t now = time(NULL); struct tm tm; localtime_r(&now, &tm);
        char clk[16]; snprintf(clk, sizeof(clk), "%02d:%02d", tm.tm_hour, tm.tm_min);
        glEnable(GL_BLEND); glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA);
        text_push(r, &r->f_lg, (float)w * 0.5f - (float)r->f_lg.px_size * 1.4f, (float)h * 0.52f, clk, 0.25f, 0.28f, 0.34f, 0.55f, 0);
        text_flush(r, &r->f_lg);
        st->hit_count = 0;
        return;
    }

    /* 1. Full-screen artwork cover-fit blit (ONE cheap texture fetch per pixel!) */
    glDisable(GL_BLEND);
    glUseProgram(r->prog_blit);
    float scr_asp = (float)w / (float)h;
    float c_asp = (float)r->art_cur_w / (float)(r->art_cur_h > 0 ? r->art_cur_h : 1);
    float p_asp = (float)r->art_prev_w / (float)(r->art_prev_h > 0 ? r->art_prev_h : 1);
    glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D, r->art_cur_tex);
    glActiveTexture(GL_TEXTURE1); glBindTexture(GL_TEXTURE_2D, r->art_prev_tex);
    glUniform1i(glGetUniformLocation(r->prog_blit, "u_cur"), 0);
    glUniform1i(glGetUniformLocation(r->prog_blit, "u_prev"), 1);
    glUniform1f(glGetUniformLocation(r->prog_blit, "u_fade"), st->art_fade);
    float dim = (float)st->brightness_pct / 100.0f;
    if (dim < 0.15f) dim = 0.15f;
    glUniform1f(glGetUniformLocation(r->prog_blit, "u_dim"), dim);
    glUniform2f(glGetUniformLocation(r->prog_blit, "u_cur_scale"), c_asp > scr_asp ? scr_asp / c_asp : 1.0f, c_asp < scr_asp ? c_asp / scr_asp : 1.0f);
    glUniform2f(glGetUniformLocation(r->prog_blit, "u_prev_scale"), p_asp > scr_asp ? scr_asp / p_asp : 1.0f, p_asp < scr_asp ? p_asp / scr_asp : 1.0f);
    glBindVertexArray(r->vao);
    glDrawArrays(GL_TRIANGLES, 0, 3);

    /* 2. Tight-quad frosted-glass overlays directly over artwork */
    glEnable(GL_BLEND);
    glBlendFunc(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA);
    st->hit_count = 0;

    float sc = (float)h / 1080.0f;
    float pad = 42.0f * sc;
    time_t now = time(NULL); struct tm tm; localtime_r(&now, &tm);
    char clk[16], date_s[48];
    snprintf(clk, sizeof(clk), "%02d:%02d", tm.tm_hour, tm.tm_min);
    strftime(date_s, sizeof(date_s), "%a %d %b", &tm);

    /* Onboarding overlay takes priority when Wi-Fi is unconfigured */
    if (st->onboarding) {
        float cw = 760.0f * sc, ch = 300.0f * sc;
        float cx = ((float)w - cw) * 0.5f, cy = ((float)h - ch) * 0.5f;
        draw_glass_quad(r, cx, cy, cw, ch, 28.0f * sc, 0.08f, 0.12f, 0.22f, 0.62f, 0.95f, 0.78f, 0.32f, 0.72f, 1.0f);
        text_push(r, &r->f_md, cx + 36 * sc, cy + 68 * sc, "WallFish First-Boot Setup", 1, 0.96f, 0.84f, 1, cw - 72 * sc);
        text_flush(r, &r->f_md);
        text_push(r, &r->f_sm, cx + 36 * sc, cy + 124 * sc, "No Wi-Fi credentials configured on /data.", 0.85f, 0.9f, 0.98f, 0.92f, cw - 72 * sc);
        text_push(r, &r->f_sm, cx + 36 * sc, cy + 168 * sc, "Connect USB-C and open:  http://10.77.0.2:8099/onboard", 0.55f, 0.86f, 1.0f, 1.0f, cw - 72 * sc);
        text_push(r, &r->f_sm, cx + 36 * sc, cy + 212 * sc, "Or drop wpa_supplicant.conf in /boot/provision/ on the SD card.", 0.75f, 0.82f, 0.92f, 0.85f, cw - 72 * sc);
        text_flush(r, &r->f_sm);
        return;
    }

    if (st->view == UI_ART) {
        /* Bottom-left frosted glass Clock + Date + Weather card */
        float cw = 430.0f * sc, ch = 176.0f * sc;
        float cx = pad, cy = (float)h - ch - pad;
        draw_glass_quad(r, cx, cy, cw, ch, 26.0f * sc, 0.08f, 0.11f, 0.18f, 0.48f, 0.85f, 0.92f, 1.0f, 0.42f, 1.0f);
        text_push(r, &r->f_lg, cx + 28 * sc, cy + 90 * sc, clk, 1, 1, 1, 0.97f, 0);
        text_flush(r, &r->f_lg);

        char wx[96];
        if (st->weather_valid)
            snprintf(wx, sizeof(wx), "%s  |  %.0fC %s (%.0f/%.0f)", date_s, st->temp_c, st->weather_label, st->min_c, st->max_c);
        else
            snprintf(wx, sizeof(wx), "%s  |  WallFish Native", date_s);
        text_push(r, &r->f_sm, cx + 30 * sc, cy + 144 * sc, wx, 0.88f, 0.93f, 1.0f, 0.88f, cw - 52 * sc);
        text_flush(r, &r->f_sm);

        /* Bottom-right subtle frosted glass News pill */
        if (st->news_count > 0) {
            float nw = 640.0f * sc, nh = 68.0f * sc;
            float nx = (float)w - nw - pad, ny = (float)h - nh - pad;
            draw_glass_quad(r, nx, ny, nw, nh, 22.0f * sc, 0.08f, 0.11f, 0.18f, 0.45f, 0.80f, 0.88f, 1.0f, 0.35f, 1.0f);
            PanelNews *ni = &st->news[st->news_idx % st->news_count];
            char line[180];
            snprintf(line, sizeof(line), "%s: %s", ni->source, ni->title);
            text_push(r, &r->f_sm, nx + 24 * sc, ny + 42 * sc, line, 0.92f, 0.95f, 1.0f, 0.90f, nw - 48 * sc);
            text_flush(r, &r->f_sm);
        }
    } else if (st->view == UI_OVERLAY) {
        /* Quick frosted-glass bottom dock over artwork */
        float a = st->sheet_alpha;
        float dw = (float)w - pad * 2.0f, dh = 186.0f * sc;
        float dx = pad, dy = (float)h - dh - pad;
        draw_glass_quad(r, dx, dy, dw, dh, 28.0f * sc, 0.07f, 0.10f, 0.17f, 0.56f, 0.88f, 0.94f, 1.0f, 0.48f, a);

        /* Top row inside dock: quick device toggle chips */
        float bx = dx + 24 * sc, by = dy + 22 * sc;
        float bw = 210 * sc, bh = 64 * sc, gap = 14 * sc;
        int max_quick = st->device_count < 5 ? st->device_count : 5;
        for (int i = 0; i < max_quick; i++) {
            PanelDevice *d = &st->devices[i];
            if (d->on) draw_glass_quad(r, bx, by, bw, bh, 18 * sc, 0.92f, 0.72f, 0.24f, 0.75f, 1.0f, 0.90f, 0.55f, 0.75f, a);
            else draw_glass_quad(r, bx, by, bw, bh, 18 * sc, 0.14f, 0.18f, 0.28f, 0.58f, 0.80f, 0.88f, 1.0f, 0.32f, a);
            float tc = d->on ? 0.08f : 0.95f;
            text_push(r, &r->f_sm, bx + 16 * sc, by + 40 * sc, d->name, tc, tc, tc, 0.96f * a, bw - 32 * sc);
            add_hit(st, bx, by, bw, bh, ACT_TOGGLE_DEV, i);
            bx += bw + gap;
        }

        /* Bottom row inside dock: Controls, Forecast, System, Prev, Next, Fav, Night */
        struct { const char *lbl; HitAction act; int p; float w; } btns[] = {
            { "Controls", ACT_SET_VIEW, UI_CONTROLS, 155 * sc },
            { "Forecast", ACT_SET_VIEW, UI_FORECAST, 155 * sc },
            { "System",   ACT_SET_VIEW, UI_SYSTEM,   140 * sc },
            { "< Prev",   ACT_PREV_ART, 0,           120 * sc },
            { "Next >",   ACT_NEXT_ART, 0,           120 * sc },
            { "Fav *",    ACT_FAV_ART,  0,           115 * sc },
            { "Night",    ACT_NIGHT,    0,           120 * sc },
            { "Close",    ACT_CLOSE,    0,           120 * sc },
        };
        float rx = dx + 24 * sc, ry = dy + 104 * sc, rh = 58 * sc;
        for (int i = 0; i < 8; i++) {
            draw_glass_quad(r, rx, ry, btns[i].w, rh, 16 * sc, 0.14f, 0.20f, 0.30f, 0.55f, 0.85f, 0.92f, 1.0f, 0.38f, a);
            text_push(r, &r->f_sm, rx + 20 * sc, ry + 37 * sc, btns[i].lbl, 0.95f, 0.97f, 1.0f, 0.95f * a, btns[i].w - 24 * sc);
            add_hit(st, rx, ry, btns[i].w, rh, btns[i].act, btns[i].p);
            rx += btns[i].w + 12 * sc;
        }
        text_flush(r, &r->f_sm);
    } else {
        /* Full Frosted-Glass Overlay Sheet directly over artwork (Controls / Forecast / System) */
        float a = st->sheet_alpha;
        float sx = 72.0f * sc, sy = 64.0f * sc;
        float sw = (float)w - sx * 2.0f, sh = (float)h - sy * 2.0f;
        draw_glass_quad(r, sx, sy, sw, sh, 32.0f * sc, 0.06f, 0.09f, 0.15f, 0.58f, 0.88f, 0.94f, 1.0f, 0.45f, a);

        /* Header bar: Tab pills + Clock + Close */
        struct { const char *lbl; UiView v; } tabs[] = {
            { "Controls", UI_CONTROLS }, { "Forecast & News", UI_FORECAST }, { "System & Updates", UI_SYSTEM }
        };
        float tx = sx + 32 * sc, ty = sy + 28 * sc, th = 56 * sc;
        for (int i = 0; i < 3; i++) {
            float tw = (i == 0 ? 180 : 250) * sc;
            bool sel = (st->view == tabs[i].v);
            if (sel) draw_glass_quad(r, tx, ty, tw, th, 18 * sc, 0.92f, 0.72f, 0.24f, 0.82f, 1.0f, 0.92f, 0.65f, 0.75f, a);
            else draw_glass_quad(r, tx, ty, tw, th, 18 * sc, 0.14f, 0.18f, 0.28f, 0.48f, 0.80f, 0.88f, 1.0f, 0.30f, a);
            float c = sel ? 0.06f : 0.94f;
            text_push(r, &r->f_sm, tx + 24 * sc, ty + 36 * sc, tabs[i].lbl, c, c, c, 0.96f * a, tw - 32 * sc);
            add_hit(st, tx, ty, tw, th, ACT_SET_VIEW, tabs[i].v);
            tx += tw + 14 * sc;
        }
        float clw = 120 * sc;
        draw_glass_quad(r, sx + sw - clw - 32 * sc, ty, clw, th, 18 * sc, 0.22f, 0.12f, 0.16f, 0.55f, 1.0f, 0.7f, 0.75f, 0.40f, a);
        text_push(r, &r->f_sm, sx + sw - clw - 4 * sc, ty + 36 * sc, "Close", 1, 0.92f, 0.94f, 0.96f * a, 0);
        add_hit(st, sx + sw - clw - 32 * sc, ty, clw, th, ACT_CLOSE, 0);
        text_flush(r, &r->f_sm);

        float body_y = sy + 114 * sc;
        if (st->view == UI_CONTROLS) {
            int cols = 3;
            float gap = 22 * sc;
            float cw = (sw - 64 * sc - gap * (cols - 1)) / (float)cols;
            float ch = 178 * sc;
            for (int i = 0; i < st->device_count && i < 9; i++) {
                PanelDevice *d = &st->devices[i];
                int col = i % cols, row = i / cols;
                float cx = sx + 32 * sc + (float)col * (cw + gap);
                float cy = body_y + (float)row * (ch + gap);
                if (d->on) draw_glass_quad(r, cx, cy, cw, ch, 24 * sc, 0.26f, 0.22f, 0.10f, 0.62f, 0.98f, 0.80f, 0.36f, 0.72f, a);
                else draw_glass_quad(r, cx, cy, cw, ch, 24 * sc, 0.10f, 0.14f, 0.22f, 0.54f, 0.80f, 0.88f, 1.0f, 0.34f, a);

                text_push(r, &r->f_md, cx + 22 * sc, cy + 48 * sc, d->name, 1, 1, 1, 0.96f * a, cw - 44 * sc);
                char sub[96];
                if (strcmp(d->type, "lifx") == 0)
                    snprintf(sub, sizeof(sub), "%s  |  %d%%  |  %dK", d->on ? "ON" : "OFF", d->brightness_pct, d->kelvin);
                else if (strcmp(d->type, "wfrac") == 0)
                    snprintf(sub, sizeof(sub), "%s  |  %.1fC (%s)", d->on ? "ON" : "OFF", d->value, d->mode);
                else if (strcmp(d->type, "climate") == 0)
                    snprintf(sub, sizeof(sub), "Target %.1fC", d->value);
                else
                    snprintf(sub, sizeof(sub), "%s", d->on ? "ON" : "OFF");
                text_push(r, &r->f_sm, cx + 22 * sc, cy + 86 * sc, sub, 0.84f, 0.90f, 0.98f, 0.88f * a, cw - 44 * sc);

                /* Interactive buttons inside card: Toggle + Minus + Plus */
                float b1w = 130 * sc, bbw = 62 * sc, bh = 50 * sc, by = cy + ch - bh - 18 * sc;
                draw_glass_quad(r, cx + 22 * sc, by, b1w, bh, 14 * sc,
                    d->on ? 0.92f : 0.18f, d->on ? 0.72f : 0.24f, d->on ? 0.24f : 0.34f, 0.78f, 1, 1, 1, 0.4f, a);
                float tc = d->on ? 0.08f : 0.96f;
                text_push(r, &r->f_sm, cx + 44 * sc, by + 33 * sc, d->on ? "Turn Off" : "Turn On", tc, tc, tc, 0.98f * a, 0);
                add_hit(st, cx + 22 * sc, by, b1w, bh, ACT_TOGGLE_DEV, i);

                draw_glass_quad(r, cx + cw - bbw * 2 - 34 * sc, by, bbw, bh, 14 * sc, 0.16f, 0.20f, 0.30f, 0.62f, 0.85f, 0.92f, 1, 0.35f, a);
                text_push(r, &r->f_md, cx + cw - bbw * 2 - 12 * sc, by + 35 * sc, "-", 1, 1, 1, 0.95f * a, 0);
                add_hit(st, cx + cw - bbw * 2 - 34 * sc, by, bbw, bh, ACT_DEV_MINUS, i);

                draw_glass_quad(r, cx + cw - bbw - 22 * sc, by, bbw, bh, 14 * sc, 0.16f, 0.20f, 0.30f, 0.62f, 0.85f, 0.92f, 1, 0.35f, a);
                text_push(r, &r->f_md, cx + cw - bbw - 2 * sc, by + 35 * sc, "+", 1, 1, 1, 0.95f * a, 0);
                add_hit(st, cx + cw - bbw - 22 * sc, by, bbw, bh, ACT_DEV_PLUS, i);
            }
            /* Scenes row at bottom */
            float scy = sy + sh - 86 * sc, scx = sx + 32 * sc;
            for (int i = 0; i < st->scene_count && i < 4; i++) {
                float scw = 240 * sc, sch = 56 * sc;
                draw_glass_quad(r, scx, scy, scw, sch, 16 * sc, 0.14f, 0.24f, 0.36f, 0.58f, 0.55f, 0.84f, 1.0f, 0.45f, a);
                text_push(r, &r->f_sm, scx + 22 * sc, scy + 36 * sc, st->scenes[i].name, 0.95f, 0.98f, 1, 0.96f * a, scw - 32 * sc);
                add_hit(st, scx, scy, scw, sch, ACT_SCENE, i);
                scx += scw + 14 * sc;
            }
            text_flush(r, &r->f_md);
            text_flush(r, &r->f_sm);
        } else if (st->view == UI_FORECAST) {
            /* 5-day forecast strip + News list */
            float fw = (sw - 64 * sc - 4 * 16 * sc) / 5.0f, fh = 170 * sc;
            for (int i = 0; i < st->forecast_count && i < 5; i++) {
                PanelForecast *f = &st->forecast[i];
                float fx = sx + 32 * sc + (float)i * (fw + 16 * sc);
                draw_glass_quad(r, fx, body_y, fw, fh, 22 * sc, 0.11f, 0.16f, 0.25f, 0.55f, 0.80f, 0.90f, 1, 0.35f, a);
                text_push(r, &r->f_sm, fx + 20 * sc, body_y + 42 * sc, f->date, 0.78f, 0.86f, 0.96f, 0.9f * a, fw - 32 * sc);
                char tline[48]; snprintf(tline, sizeof(tline), "%.0fC / %.0fC", f->max_c, f->min_c);
                text_push(r, &r->f_md, fx + 20 * sc, body_y + 92 * sc, tline, 1, 1, 1, 0.97f * a, fw - 32 * sc);
                char rline[64]; snprintf(rline, sizeof(rline), "%s (%d%%)", f->label, f->rain_pct);
                text_push(r, &r->f_sm, fx + 20 * sc, body_y + 136 * sc, rline, 0.74f, 0.86f, 0.98f, 0.88f * a, fw - 32 * sc);
            }
            float ny = body_y + fh + 28 * sc;
            text_push(r, &r->f_md, sx + 32 * sc, ny + 24 * sc, "Latest Headlines", 1, 1, 1, 0.95f * a, 0);
            ny += 50 * sc;
            for (int i = 0; i < st->news_count && i < 8; i++) {
                char nl[196]; snprintf(nl, sizeof(nl), "[%s]  %s", st->news[i].source, st->news[i].title);
                text_push(r, &r->f_sm, sx + 36 * sc, ny, nl, 0.90f, 0.94f, 1.0f, 0.90f * a, sw - 72 * sc);
                ny += 44 * sc;
            }
            text_flush(r, &r->f_md);
            text_flush(r, &r->f_sm);
        } else if (st->view == UI_SYSTEM) {
            float y = body_y + 30 * sc;
            char lines[7][160];
            snprintf(lines[0], 160, "Panel App:  WallFish Native v%s (Blood 0.0.21 · Wayland-EGL / GLES 3.1)", WF_PANEL_VERSION);
            snprintf(lines[1], 160, "Portal URL: %s  (%s · server v%s)", st->portal_url, st->portal_ok ? "connected" : "reconnecting", st->server_version);
            snprintf(lines[2], 160, "System:     OS slot=%s  |  app=%s  |  MQTT=%s", st->slot, st->app_version, st->mqtt_connected ? "connected" : "offline");
            snprintf(lines[3], 160, "Display:    %ux%u  |  brightness=%d%%  |  artworks=%d", w, h, st->brightness_pct, st->art_count);
            snprintf(lines[4], 160, "Timers:     idle=%ds  |  art interval=%ds", st->idle_seconds, st->art_interval_sec);
            snprintf(lines[5], 160, "Updates:    latest=%s  (%s)", st->update_latest[0] ? st->update_latest : WF_PANEL_VERSION, st->update_status[0] ? st->update_status : "up to date");
            snprintf(lines[6], 160, "Feed:       %s", st->update_url);
            for (int i = 0; i < 7; i++) {
                text_push(r, &r->f_sm, sx + 36 * sc, y, lines[i], 0.90f, 0.94f, 1.0f, 0.92f * a, sw - 72 * sc);
                y += 50 * sc;
            }
            float by = y + 24 * sc, bx = sx + 36 * sc, bh = 62 * sc;
            draw_glass_quad(r, bx, by, 260 * sc, bh, 18 * sc, 0.16f, 0.44f, 0.68f, 0.72f, 0.65f, 0.90f, 1, 0.55f, a);
            text_push(r, &r->f_sm, bx + 28 * sc, by + 39 * sc, "Check Panel Update", 1, 1, 1, 0.98f * a, 0);
            add_hit(st, bx, by, 260 * sc, bh, ACT_CHECK_UPDATE, 0);

            bx += 278 * sc;
            draw_glass_quad(r, bx, by, 260 * sc, bh, 18 * sc, 0.92f, 0.72f, 0.24f, 0.78f, 1, 0.92f, 0.6f, 0.65f, a);
            text_push(r, &r->f_sm, bx + 28 * sc, by + 39 * sc, "Apply Panel Update", 0.08f, 0.08f, 0.08f, 0.98f * a, 0);
            add_hit(st, bx, by, 260 * sc, bh, ACT_APPLY_UPDATE, 0);

            bx += 278 * sc;
            draw_glass_quad(r, bx, by, 220 * sc, bh, 18 * sc, 0.18f, 0.16f, 0.28f, 0.65f, 0.85f, 0.85f, 1, 0.4f, a);
            text_push(r, &r->f_sm, bx + 36 * sc, by + 39 * sc, "Night / Sleep", 1, 1, 1, 0.96f * a, 0);
            add_hit(st, bx, by, 220 * sc, bh, ACT_NIGHT, 0);
            text_flush(r, &r->f_sm);
        }
    }

    /* Optional toast banner at top center */
    if (st->toast[0] && now_ms < st->toast_until_ms) {
        float tw = 460 * sc, th = 56 * sc;
        float tx = ((float)w - tw) * 0.5f, ty = 32 * sc;
        draw_glass_quad(r, tx, ty, tw, th, 20 * sc, 0.08f, 0.12f, 0.20f, 0.72f, 0.95f, 0.82f, 0.40f, 0.65f, 1.0f);
        text_push(r, &r->f_sm, tx + 26 * sc, ty + 36 * sc, st->toast, 1, 0.96f, 0.86f, 0.98f, tw - 52 * sc);
        text_flush(r, &r->f_sm);
    }
}

void wf_render_destroy(PanelRenderer *r) {
    if (!r) return;
    free(r->tverts);
    free(r);
}
