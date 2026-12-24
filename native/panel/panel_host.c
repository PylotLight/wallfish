#define _GNU_SOURCE
#define STB_IMAGE_IMPLEMENTATION
#define STBI_ONLY_JPEG
#define STBI_ONLY_PNG
#include "stb_image.h"
#include "panel_types.h"
#include "wf_http.h"
#include "xdg-shell-client-protocol.h"

#include <EGL/egl.h>
#include <GLES3/gl3.h>
#include <errno.h>
#include <linux/input-event-codes.h>
#include <math.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>
#include <wayland-client.h>
#include <wayland-egl.h>

typedef struct {
    bool active;
    int32_t id;
    float start_x, start_y, x, y;
    uint64_t down_ms;
} TouchPt;

typedef struct {
    struct wl_display *display;
    struct wl_registry *registry;
    struct wl_compositor *compositor;
    struct xdg_wm_base *wm_base;
    struct wl_seat *seat;
    struct wl_touch *touch;
    struct wl_pointer *pointer;
    struct wl_surface *surface;
    struct xdg_surface *xdg_surface;
    struct xdg_toplevel *xdg_toplevel;
    struct wl_egl_window *egl_window;
    EGLDisplay egl_display;
    EGLContext egl_ctx;
    EGLSurface egl_surface;

    uint32_t w, h;
    bool configured, closed;
    bool unvsync, live_blur, bench_mode;
    bool blanked;
    int last_hw_bri;
    uint64_t start_ms;

    TouchPt pts[10];
    float ptr_x, ptr_y;
    bool ptr_down;
    float ptr_sx, ptr_sy;
    uint64_t ptr_down_ms;
    uint64_t last_tap_ms;

    PanelState st;
    PanelRenderer *ren;
} PanelCtx;

static PanelCtx *g_ctx = NULL;

uint64_t wf_panel_now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000uLL + (uint64_t)(ts.tv_nsec / 1000000L);
}

static void show_toast(PanelState *st, const char *msg) {
    pthread_mutex_lock(&st->mu);
    snprintf(st->toast, sizeof(st->toast), "%s", msg);
    st->toast_until_ms = wf_panel_now_ms() + 3200uLL;
    st->need_redraw = true;
    pthread_mutex_unlock(&st->mu);
}

/* ---- Hardware display power & brightness (replaces Electron main.ts hooks) ---- */
static void run_bg_cmd(const char *cmd) {
    if (!cmd || !*cmd) return;
    char full[512];
    snprintf(full, sizeof(full), "(%s) >/dev/null 2>&1 &", cmd);
    (void)system(full);
}

static void apply_hw_power(PanelCtx *c, bool blank) {
    if (c->blanked == blank) return;
    c->blanked = blank;
    const char *cfg = getenv(blank ? "WALL_BLANK_CMD" : "WALL_UNBLANK_CMD");
    if (cfg && *cfg) { run_bg_cmd(cfg); return; }
    if (getenv("HYPRLAND_INSTANCE_SIGNATURE")) {
        run_bg_cmd(blank ? "hyprctl dispatch dpms off" : "hyprctl dispatch dpms on");
    } else if (getenv("WAYLAND_DISPLAY")) {
        run_bg_cmd(blank ? "wlopm --off '*'" : "wlopm --on '*'");
    } else if (getenv("DISPLAY")) {
        run_bg_cmd(blank ? "xset dpms force off" : "xset dpms force on");
    }
}

static void apply_hw_brightness(PanelCtx *c, int pct) {
    if (pct == c->last_hw_bri) return;
    c->last_hw_bri = pct;
    const char *dim = getenv("WALL_DIM_CMD");
    if (dim && *dim) {
        char cmd[256]; snprintf(cmd, sizeof(cmd), "%s %d", dim, pct);
        run_bg_cmd(cmd);
    } else if (access("/sys/class/backlight", R_OK) == 0) {
        char cmd[128]; snprintf(cmd, sizeof(cmd), "brightnessctl set %d%%", pct);
        run_bg_cmd(cmd);
    }
}

/* ---- Self-update (100% compatible with ~/.local/share/wallfish launcher exit(75) AND Blood OS) ---- */
static const char *current_arch(void) {
#if defined(__aarch64__)
    return "arm64";
#else
    return "x64";
#endif
}

static bool detect_shell_root(char *out, size_t sz) {
    if (!getenv("WALLFISH_LAUNCHED")) return false;
    char exe[512] = {0};
    ssize_t n = readlink("/proc/self/exe", exe, sizeof(exe) - 1);
    if (n <= 0) return false;
    exe[n] = '\0';
    /* <root>/releases/vX.Y.Z/wallfish-electron -> strip 3 components */
    for (int i = 0; i < 3; i++) {
        char *sl = strrchr(exe, '/');
        if (!sl) return false;
        *sl = '\0';
    }
    char launcher[600];
    snprintf(launcher, sizeof(launcher), "%s/wallfish", exe);
    if (access(launcher, X_OK) != 0) return false;
    snprintf(out, sz, "%s", exe);
    return true;
}

static void perform_self_update(PanelState *st, bool apply_now) {
    char url[256];
    pthread_mutex_lock(&st->mu);
    snprintf(url, sizeof(url), "%s", st->update_url);
    snprintf(st->update_status, sizeof(st->update_status), "checking...");
    st->need_redraw = true;
    pthread_mutex_unlock(&st->mu);

    WfHttpResp r;
    if (wf_http_request("GET", url, NULL, NULL, 0, NULL, 15, 65536, &r) != 0 || r.status != 200 || !r.body) {
        wf_http_resp_free(&r);
        pthread_mutex_lock(&st->mu);
        snprintf(st->update_status, sizeof(st->update_status), "check failed");
        st->need_redraw = true;
        pthread_mutex_unlock(&st->mu);
        show_toast(st, "Update check failed");
        return;
    }

    const char *sh = strstr(r.body, "\"shell\"");
    char ver[32] = {0}, tar_url[512] = {0}, exp_sha[96] = {0};
    if (sh) {
        wf_json_get_str(sh, "version", ver, sizeof(ver));
        char akey[16]; snprintf(akey, sizeof(akey), "\"%s\"", current_arch());
        const char *ab = strstr(sh, akey);
        if (ab) {
            wf_json_get_str(ab, "tarball_url", tar_url, sizeof(tar_url));
            wf_json_get_str(ab, "sha256", exp_sha, sizeof(exp_sha));
        }
    }
    wf_http_resp_free(&r);

    if (!ver[0] || !tar_url[0] || strlen(exp_sha) != 64) {
        pthread_mutex_lock(&st->mu);
        snprintf(st->update_status, sizeof(st->update_status), "no shell release for %s", current_arch());
        st->need_redraw = true;
        pthread_mutex_unlock(&st->mu);
        show_toast(st, "No update package in manifest");
        return;
    }

    pthread_mutex_lock(&st->mu);
    snprintf(st->update_latest, sizeof(st->update_latest), "%s", ver);
    st->update_available = (strcmp(ver, WF_PANEL_VERSION) != 0);
    snprintf(st->update_status, sizeof(st->update_status),
             st->update_available ? "v%s available" : "up to date (v%s)", ver);
    st->need_redraw = true;
    pthread_mutex_unlock(&st->mu);

    if (!apply_now || !st->update_available) {
        show_toast(st, st->update_available ? "Update available — tap Apply" : "Already up to date");
        return;
    }

    show_toast(st, "Downloading update...");
    WfHttpResp tb;
    if (wf_http_request("GET", tar_url, NULL, NULL, 0, NULL, 120, 64 * 1024 * 1024, &tb) != 0 ||
        tb.status != 200 || !tb.body) {
        wf_http_resp_free(&tb);
        show_toast(st, "Update download failed");
        return;
    }
    char got_sha[65];
    wf_sha256_hex((const uint8_t *)tb.body, tb.body_len, got_sha);
    if (strcasecmp(got_sha, exp_sha) != 0) {
        wf_http_resp_free(&tb);
        show_toast(st, "Update SHA-256 mismatch!");
        return;
    }

    const char *tmp_tar = "/tmp/wallfish-shell-update.tar.gz";
    FILE *f = fopen(tmp_tar, "wb");
    if (!f) { wf_http_resp_free(&tb); return; }
    fwrite(tb.body, 1, tb.body_len, f);
    fclose(f);
    wf_http_resp_free(&tb);

    char root[512];
    if (detect_shell_root(root, sizeof(root))) {
        /* Linux / Surface Book packaged versioned layout -> flip symlink + exit(75) */
        char cmd[1024];
        snprintf(cmd, sizeof(cmd),
            "set -e; TOP=wallfish-shell-v%s-linux-%s; DEST='%s/releases/v%s'; "
            "rm -rf \"$DEST.tmp\" && mkdir -p \"$DEST.tmp\" && "
            "tar -xzf '%s' -C \"$DEST.tmp\" && mv -T \"$DEST.tmp/$TOP\" \"$DEST\" && "
            "rm -rf \"$DEST.tmp\" && ln -sfn \"v%s\" '%s/releases/.current.new' && "
            "mv -T '%s/releases/.current.new' '%s/releases/current'",
            ver, current_arch(), root, ver, tmp_tar, ver, root, root, root);
        if (system(cmd) == 0) {
            unlink(tmp_tar);
            pthread_mutex_lock(&st->mu);
            st->exit_code = 75;
            st->running = false;
            pthread_mutex_unlock(&st->mu);
            return;
        }
    } else if (access("/usr/sbin/wallfish-app-update", X_OK) == 0) {
        /* Blood OS appliance atomic updater */
        char cmd[512];
        snprintf(cmd, sizeof(cmd),
            "mkdir -p /tmp/wf-upd && tar -xzf '%s' -C /tmp/wf-upd && "
            "/usr/sbin/wallfish-app-update /tmp/wf-upd/wallfish-shell-v%s-linux-%s/wallfish-electron '%s'",
            tmp_tar, ver, current_arch(), ver);
        (void)system(cmd);
    }
    unlink(tmp_tar);
}

/* ---- Background Portal API + Art Download Worker ---- */
static void parse_state_response(PanelState *st, const char *json) {
    pthread_mutex_lock(&st->mu);
    st->portal_ok = true;
    wf_json_get_str(json, "version", st->server_version, sizeof(st->server_version));
    wf_json_get_str(json, "slot", st->slot, sizeof(st->slot));
    wf_json_get_str(json, "app_version", st->app_version, sizeof(st->app_version));
    wf_json_get_str(json, "mode", st->mode, sizeof(st->mode));
    wf_json_get_bool(json, "mqtt_connected", &st->mqtt_connected);
    double d = 0;
    if (wf_json_get_num(json, "display_brightness_pct", &d)) st->brightness_pct = (int)d;
    if (wf_json_get_num(json, "art_interval_seconds", &d) && d >= 5) st->art_interval_sec = (int)d;
    if (wf_json_get_num(json, "idle_seconds", &d) && d >= 10) st->idle_seconds = (int)d;

    const char *wx = strstr(json, "\"weather\"");
    if (wx && strncmp(wx + 9, ":null", 5) != 0) {
        if (wf_json_get_num(wx, "temp_c", &st->temp_c)) {
            st->weather_valid = true;
            wf_json_get_num(wx, "max_c", &st->max_c);
            wf_json_get_num(wx, "min_c", &st->min_c);
            wf_json_get_str(wx, "label", st->weather_label, sizeof(st->weather_label));
            wf_json_get_str(wx, "place", st->weather_place, sizeof(st->weather_place));
            const char *fa = strstr(wx, "\"forecast\"");
            if (fa) {
                const char *p = strchr(fa, '[');
                int cnt = 0;
                if (p) {
                    p++;
                    while (*p && *p != ']' && cnt < 5) {
                        const char *ob = strchr(p, '{'), *ae = strchr(p, ']');
                        if (!ob || (ae && ob > ae)) break;
                        const char *cb = strchr(ob, '}'); if (!cb) break;
                        char obj[384]; size_t l = (size_t)(cb - ob + 1);
                        if (l < sizeof(obj)) {
                            memcpy(obj, ob, l); obj[l] = '\0';
                            PanelForecast *f = &st->forecast[cnt];
                            memset(f, 0, sizeof(*f));
                            wf_json_get_str(obj, "date", f->date, sizeof(f->date));
                            wf_json_get_str(obj, "label", f->label, sizeof(f->label));
                            wf_json_get_num(obj, "max_c", &f->max_c);
                            wf_json_get_num(obj, "min_c", &f->min_c);
                            double rp = 0; wf_json_get_num(obj, "rain_pct", &rp); f->rain_pct = (int)rp;
                            cnt++;
                        }
                        p = cb + 1;
                    }
                }
                st->forecast_count = cnt;
            }
        }
    }

    const char *da = strstr(json, "\"devices\"");
    if (da) {
        const char *p = strchr(da, '[');
        int cnt = 0;
        if (p) {
            p++;
            while (*p && *p != ']' && cnt < PANEL_MAX_DEVICES) {
                const char *ob = strchr(p, '{'), *ae = strchr(p, ']');
                if (!ob || (ae && ob > ae)) break;
                const char *cb = strchr(ob, '}'); if (!cb) break;
                char obj[512]; size_t l = (size_t)(cb - ob + 1);
                if (l < sizeof(obj)) {
                    memcpy(obj, ob, l); obj[l] = '\0';
                    PanelDevice *dev = &st->devices[cnt];
                    memset(dev, 0, sizeof(*dev));
                    if (wf_json_get_str(obj, "id", dev->id, sizeof(dev->id))) {
                        wf_json_get_str(obj, "name", dev->name, sizeof(dev->name));
                        wf_json_get_str(obj, "type", dev->type, sizeof(dev->type));
                        wf_json_get_bool(obj, "on", &dev->on);
                        wf_json_get_bool(obj, "reachable", &dev->reachable);
                        double v = 0;
                        if (wf_json_get_num(obj, "brightness_pct", &v)) dev->brightness_pct = (int)v;
                        if (wf_json_get_num(obj, "kelvin", &v)) dev->kelvin = (int)v;
                        if (wf_json_get_num(obj, "value", &v)) dev->value = v;
                        wf_json_get_str(obj, "mode", dev->mode, sizeof(dev->mode));
                        cnt++;
                    }
                }
                p = cb + 1;
            }
        }
        st->device_count = cnt;
    }

    const char *sa = strstr(json, "\"scenes\"");
    if (sa) {
        const char *p = strchr(sa, '[');
        int cnt = 0;
        if (p) {
            p++;
            while (*p && *p != ']' && cnt < PANEL_MAX_SCENES) {
                const char *ob = strchr(p, '{'), *ae = strchr(p, ']');
                if (!ob || (ae && ob > ae)) break;
                const char *cb = strchr(ob, '}'); if (!cb) break;
                char obj[256]; size_t l = (size_t)(cb - ob + 1);
                if (l < sizeof(obj)) {
                    memcpy(obj, ob, l); obj[l] = '\0';
                    if (wf_json_get_str(obj, "id", st->scenes[cnt].id, sizeof(st->scenes[cnt].id))) {
                        wf_json_get_str(obj, "name", st->scenes[cnt].name, sizeof(st->scenes[cnt].name));
                        cnt++;
                    }
                }
                p = cb + 1;
            }
        }
        st->scene_count = cnt;
    }

    const char *na = strstr(json, "\"news\"");
    if (na) {
        const char *p = strchr(na, '[');
        int cnt = 0;
        if (p) {
            p++;
            while (*p && *p != ']' && cnt < PANEL_MAX_NEWS) {
                const char *ob = strchr(p, '{'), *ae = strchr(p, ']');
                if (!ob || (ae && ob > ae)) break;
                const char *cb = strchr(ob, '}'); if (!cb) break;
                char obj[512]; size_t l = (size_t)(cb - ob + 1);
                if (l < sizeof(obj)) {
                    memcpy(obj, ob, l); obj[l] = '\0';
                    if (wf_json_get_str(obj, "title", st->news[cnt].title, sizeof(st->news[cnt].title))) {
                        wf_json_get_str(obj, "source", st->news[cnt].source, sizeof(st->news[cnt].source));
                        cnt++;
                    }
                }
                p = cb + 1;
            }
        }
        st->news_count = cnt;
    }

    st->need_redraw = true;
    pthread_mutex_unlock(&st->mu);
}

static void fetch_artlist(PanelState *st) {
    char url[320];
    snprintf(url, sizeof(url), "%s/api/artlist", st->portal_url);
    WfHttpResp r;
    if (wf_http_request("GET", url, NULL, NULL, 0, NULL, 8, 524288, &r) != 0 || r.status != 200 || !r.body) {
        wf_http_resp_free(&r);
        return;
    }
    const char *p = strchr(r.body, '[');
    int cnt = 0;
    PanelArt tmp[PANEL_MAX_ART];
    if (p) {
        p++;
        while (*p && *p != ']' && cnt < PANEL_MAX_ART) {
            const char *ob = strchr(p, '{'), *ae = strchr(p, ']');
            if (!ob || (ae && ob > ae)) break;
            const char *cb = strchr(ob, '}'); if (!cb) break;
            char obj[1024]; size_t l = (size_t)(cb - ob + 1);
            if (l < sizeof(obj)) {
                memcpy(obj, ob, l); obj[l] = '\0';
                memset(&tmp[cnt], 0, sizeof(PanelArt));
                if (wf_json_get_str(obj, "url", tmp[cnt].url, sizeof(tmp[cnt].url))) {
                    wf_json_get_str(obj, "label", tmp[cnt].label, sizeof(tmp[cnt].label));
                    wf_json_get_bool(obj, "favourite", &tmp[cnt].favourite);
                    cnt++;
                }
            }
            p = cb + 1;
        }
    }
    wf_http_resp_free(&r);
    if (cnt > 0) {
        pthread_mutex_lock(&st->mu);
        memcpy(st->art, tmp, sizeof(PanelArt) * (size_t)cnt);
        st->art_count = cnt;
        if (st->art_index >= cnt) st->art_index = 0;
        if (st->art_req_index < 0) st->art_req_index = 0;
        pthread_mutex_unlock(&st->mu);
    }
}

static void fetch_art_image(PanelState *st, int idx) {
    char rel[512] = {0}, base[256] = {0};
    pthread_mutex_lock(&st->mu);
    if (idx < 0 || idx >= st->art_count) { pthread_mutex_unlock(&st->mu); return; }
    snprintf(rel, sizeof(rel), "%s", st->art[idx].url);
    snprintf(base, sizeof(base), "%s", st->portal_url);
    pthread_mutex_unlock(&st->mu);

    char url[800];
    if (strncmp(rel, "http://", 7) == 0 || strncmp(rel, "https://", 8) == 0)
        snprintf(url, sizeof(url), "%s", rel);
    else
        snprintf(url, sizeof(url), "%s%s", base, rel);

    WfHttpResp r;
    if (wf_http_request("GET", url, NULL, NULL, 0, NULL, 15, 12 * 1024 * 1024, &r) != 0 ||
        r.status != 200 || !r.body || r.body_len < 128) {
        wf_http_resp_free(&r);
        return;
    }
    int iw = 0, ih = 0, comp = 0;
    uint8_t *rgba = stbi_load_from_memory((const stbi_uc *)r.body, (int)r.body_len, &iw, &ih, &comp, 4);
    wf_http_resp_free(&r);
    if (!rgba) return;

    pthread_mutex_lock(&st->mu);
    if (st->pending_img.rgba) stbi_image_free(st->pending_img.rgba);
    st->pending_img.rgba = rgba;
    st->pending_img.w = iw;
    st->pending_img.h = ih;
    st->pending_img.ready = true;
    st->art_index = idx;
    st->last_art_switch_ms = wf_panel_now_ms();
    st->need_redraw = true;
    pthread_mutex_unlock(&st->mu);
}

static void *net_worker(void *arg) {
    PanelCtx *c = (PanelCtx *)arg;
    PanelState *st = &c->st;
    uint64_t last_state = 0, last_artlist = 0, last_shell_info = 0;
    int loaded_art_idx = -1;

    while (st->running) {
        uint64_t now = wf_panel_now_ms();
        if (now - last_state >= 2000uLL) {
            char url[320]; snprintf(url, sizeof(url), "%s/api/state", st->portal_url);
            WfHttpResp r;
            if (wf_http_request("GET", url, NULL, NULL, 0, NULL, 4, 131072, &r) == 0 && r.status == 200 && r.body) {
                parse_state_response(st, r.body);
            }
            wf_http_resp_free(&r);
            last_state = now;
        }
        if (now - last_artlist >= 120000uLL || st->art_count == 0) {
            fetch_artlist(st);
            last_artlist = now;
        }
        if (now - last_shell_info >= 30000uLL) {
            char url[320], body[128];
            snprintf(url, sizeof(url), "%s/api/shell/info", st->portal_url);
            snprintf(body, sizeof(body), "{\"version\":\"%s\",\"arch\":\"%s\"}", WF_PANEL_VERSION, current_arch());
            WfHttpResp r;
            if (wf_http_request("POST", url, "application/json", body, strlen(body), NULL, 4, 4096, &r) == 0 && r.body) {
                char cmd[32] = {0};
                if (wf_json_get_str(r.body, "command", cmd, sizeof(cmd))) {
                    if (strcmp(cmd, "apply") == 0) perform_self_update(st, true);
                    else if (strcmp(cmd, "check") == 0) perform_self_update(st, false);
                }
            }
            wf_http_resp_free(&r);
            last_shell_info = now;
        }

        /* Auto-advance slideshow in rest mode */
        pthread_mutex_lock(&st->mu);
        int req = st->art_req_index;
        int cnt = st->art_count;
        int interval = st->art_interval_sec > 5 ? st->art_interval_sec : 15;
        if (cnt > 0 && st->view == UI_ART && strcmp(st->mode, "art") == 0 &&
            loaded_art_idx >= 0 && (now - st->last_art_switch_ms) >= (uint64_t)interval * 1000uLL) {
            req = (st->art_index + 1) % cnt;
            st->art_req_index = req;
        }
        if (st->news_count > 1 && (now / 8000uLL) != ((now - 400uLL) / 8000uLL)) {
            st->news_idx = (st->news_idx + 1) % st->news_count;
            st->need_redraw = true;
        }
        pthread_mutex_unlock(&st->mu);

        if (req >= 0 && req != loaded_art_idx && cnt > 0) {
            fetch_art_image(st, req);
            loaded_art_idx = req;
        }
        usleep(250 * 1000);
    }
    return NULL;
}

typedef struct { PanelState *st; char path[128]; char body[512]; bool do_upd; bool apply_upd; } ActJob;

static void *action_thread(void *arg) {
    ActJob *j = (ActJob *)arg;
    if (j->do_upd) {
        perform_self_update(j->st, j->apply_upd);
    } else {
        char url[400];
        snprintf(url, sizeof(url), "%s%s", j->st->portal_url, j->path);
        WfHttpResp r;
        (void)wf_http_request("POST", url, "application/json", j->body, strlen(j->body), NULL, 6, 8192, &r);
        wf_http_resp_free(&r);
        /* Immediately refresh state after command */
        snprintf(url, sizeof(url), "%s/api/state", j->st->portal_url);
        if (wf_http_request("GET", url, NULL, NULL, 0, NULL, 4, 131072, &r) == 0 && r.status == 200 && r.body) {
            parse_state_response(j->st, r.body);
        }
        wf_http_resp_free(&r);
    }
    free(j);
    return NULL;
}

static void post_portal_async(PanelState *st, const char *path, const char *body) {
    ActJob *j = calloc(1, sizeof(ActJob));
    if (!j) return;
    j->st = st;
    snprintf(j->path, sizeof(j->path), "%s", path);
    snprintf(j->body, sizeof(j->body), "%s", body ? body : "{}");
    pthread_t th; pthread_create(&th, NULL, action_thread, j); pthread_detach(th);
}

void wf_panel_dispatch_action(PanelState *st, HitAction act, int param) {
    if (act == ACT_SET_VIEW) {
        pthread_mutex_lock(&st->mu);
        st->view = (UiView)param;
        st->need_redraw = true;
        pthread_mutex_unlock(&st->mu);
        post_portal_async(st, "/api/touch", "{\"intent\":\"controls\"}");
    } else if (act == ACT_CLOSE) {
        pthread_mutex_lock(&st->mu);
        st->view = UI_ART;
        st->need_redraw = true;
        pthread_mutex_unlock(&st->mu);
    } else if (act == ACT_NIGHT) {
        pthread_mutex_lock(&st->mu);
        st->view = UI_ART;
        snprintf(st->mode, sizeof(st->mode), "off");
        st->need_redraw = true;
        pthread_mutex_unlock(&st->mu);
        post_portal_async(st, "/api/night", "{}");
    } else if (act == ACT_NEXT_ART || act == ACT_PREV_ART) {
        pthread_mutex_lock(&st->mu);
        if (st->art_count > 0) {
            int n = act == ACT_NEXT_ART ? (st->art_index + 1) % st->art_count
                                        : (st->art_index + st->art_count - 1) % st->art_count;
            st->art_req_index = n;
        }
        st->need_redraw = true;
        pthread_mutex_unlock(&st->mu);
    } else if (act == ACT_FAV_ART) {
        char body[640] = {0};
        pthread_mutex_lock(&st->mu);
        if (st->art_count > 0 && st->art_index < st->art_count) {
            st->art[st->art_index].favourite = !st->art[st->art_index].favourite;
            char eu[512]; wf_json_escape(st->art[st->art_index].url, eu, sizeof(eu));
            snprintf(body, sizeof(body), "{\"url\":\"%s\",\"favourite\":%s}",
                     eu, st->art[st->art_index].favourite ? "true" : "false");
        }
        pthread_mutex_unlock(&st->mu);
        if (body[0]) { post_portal_async(st, "/api/art/favourite", body); show_toast(st, "Updated artwork favourite"); }
    } else if (act == ACT_TOGGLE_DEV && param >= 0 && param < st->device_count) {
        char body[160];
        pthread_mutex_lock(&st->mu);
        PanelDevice *d = &st->devices[param];
        d->on = !d->on;
        snprintf(body, sizeof(body), "{\"id\":\"%s\",\"on\":%s}", d->id, d->on ? "true" : "false");
        st->need_redraw = true;
        pthread_mutex_unlock(&st->mu);
        post_portal_async(st, "/api/light", body);
    } else if ((act == ACT_DEV_PLUS || act == ACT_DEV_MINUS) && param >= 0 && param < st->device_count) {
        int delta = act == ACT_DEV_PLUS ? 1 : -1;
        char path[64] = {0}, body[192] = {0};
        pthread_mutex_lock(&st->mu);
        PanelDevice *d = &st->devices[param];
        if (strcmp(d->type, "lifx") == 0) {
            d->brightness_pct += delta * 15;
            if (d->brightness_pct < 5) d->brightness_pct = 5;
            if (d->brightness_pct > 100) d->brightness_pct = 100;
            d->on = true;
            snprintf(path, sizeof(path), "/api/lifx");
            snprintf(body, sizeof(body), "{\"id\":\"%s\",\"brightness_pct\":%d,\"kelvin\":%d}",
                     d->id, d->brightness_pct, d->kelvin ? d->kelvin : 2700);
        } else if (strcmp(d->type, "wfrac") == 0) {
            d->value += delta * 0.5;
            if (d->value < 18.0) d->value = 18.0;
            if (d->value > 30.0) d->value = 30.0;
            snprintf(path, sizeof(path), "/api/wfrac");
            snprintf(body, sizeof(body), "{\"id\":\"%s\",\"temp\":%.1f}", d->id, d->value);
        } else if (strcmp(d->type, "climate") == 0) {
            d->value += delta * 0.5;
            snprintf(path, sizeof(path), "/api/thermostat");
            snprintf(body, sizeof(body), "{\"value\":%.1f}", d->value);
        }
        st->need_redraw = true;
        pthread_mutex_unlock(&st->mu);
        if (path[0]) post_portal_async(st, path, body);
    } else if (act == ACT_SCENE && param >= 0 && param < st->scene_count) {
        char body[128];
        snprintf(body, sizeof(body), "{\"id\":\"%s\"}", st->scenes[param].id);
        post_portal_async(st, "/api/scene", body);
        show_toast(st, st->scenes[param].name);
    } else if (act == ACT_CHECK_UPDATE || act == ACT_APPLY_UPDATE) {
        ActJob *j = calloc(1, sizeof(ActJob));
        if (j) {
            j->st = st; j->do_upd = true; j->apply_upd = (act == ACT_APPLY_UPDATE);
            pthread_t th; pthread_create(&th, NULL, action_thread, j); pthread_detach(th);
        }
    }
}

/* ---- Unified Gesture + Tap Handler (shared by wl_touch & wl_pointer) ---- */
static void handle_gesture_end(PanelCtx *c, float sx, float sy, float ex, float ey) {
    PanelState *st = &c->st;
    uint64_t now = wf_panel_now_ms();
    if (c->blanked || strcmp(st->mode, "off") == 0) {
        apply_hw_power(c, false);
        pthread_mutex_lock(&st->mu);
        snprintf(st->mode, sizeof(st->mode), "art");
        st->view = UI_ART;
        st->need_redraw = true;
        pthread_mutex_unlock(&st->mu);
        post_portal_async(st, "/api/touch", "{}");
        return;
    }

    float dx = ex - sx, dy = ey - sy;
    float dist = hypotf(dx, dy);
    if (dist > 85.0f) {
        /* Swipe gesture */
        if (fabsf(dx) > fabsf(dy)) {
            wf_panel_dispatch_action(st, dx < 0 ? ACT_NEXT_ART : ACT_PREV_ART, 0);
        } else if (dy < 0) {
            /* Swipe UP -> Controls sheet over artwork */
            wf_panel_dispatch_action(st, ACT_SET_VIEW, st->view == UI_FORECAST ? UI_ART : UI_CONTROLS);
        } else {
            /* Swipe DOWN -> Close sheet or open Forecast & News */
            wf_panel_dispatch_action(st, ACT_SET_VIEW, st->view == UI_ART ? UI_FORECAST : UI_ART);
        }
        return;
    }

    /* Tap hit-test against active glass buttons */
    pthread_mutex_lock(&st->mu);
    HitAction hit_act = ACT_NONE;
    int hit_param = 0;
    for (int i = st->hit_count - 1; i >= 0; i--) {
        HitBox *b = &st->hits[i];
        if (ex >= b->x && ex <= b->x + b->w && ey >= b->y && ey <= b->y + b->h) {
            hit_act = b->action; hit_param = b->param;
            break;
        }
    }
    pthread_mutex_unlock(&st->mu);

    if (hit_act != ACT_NONE) {
        wf_panel_dispatch_action(st, hit_act, hit_param);
        return;
    }

    /* Tap on artwork background */
    if (st->view == UI_ART) {
        if (now - c->last_tap_ms < 350uLL) {
            wf_panel_dispatch_action(st, ACT_FAV_ART, 0);
            c->last_tap_ms = 0;
        } else {
            c->last_tap_ms = now;
            wf_panel_dispatch_action(st, ACT_SET_VIEW, UI_OVERLAY);
        }
    } else if (st->view == UI_OVERLAY) {
        wf_panel_dispatch_action(st, ACT_SET_VIEW, UI_CONTROLS);
    } else {
        /* Tap outside sheet margin closes back to artwork */
        wf_panel_dispatch_action(st, ACT_CLOSE, 0);
    }
}

/* ---- Wayland listeners (wl_touch + wl_pointer + xdg_shell) ---- */
static void touch_down(void *d, struct wl_touch *t, uint32_t s, uint32_t tm, struct wl_surface *sf, int32_t id, wl_fixed_t x, wl_fixed_t y) {
    (void)t; (void)s; (void)tm; (void)sf;
    PanelCtx *c = (PanelCtx *)d;
    for (int i = 0; i < 10; i++) {
        if (!c->pts[i].active) {
            c->pts[i] = (TouchPt){ true, id, (float)wl_fixed_to_double(x), (float)wl_fixed_to_double(y),
                                   (float)wl_fixed_to_double(x), (float)wl_fixed_to_double(y), wf_panel_now_ms() };
            break;
        }
    }
}
static void touch_motion(void *d, struct wl_touch *t, uint32_t tm, int32_t id, wl_fixed_t x, wl_fixed_t y) {
    (void)t; (void)tm; PanelCtx *c = (PanelCtx *)d;
    for (int i = 0; i < 10; i++) if (c->pts[i].active && c->pts[i].id == id) {
        c->pts[i].x = (float)wl_fixed_to_double(x); c->pts[i].y = (float)wl_fixed_to_double(y); break;
    }
}
static void touch_up(void *d, struct wl_touch *t, uint32_t s, uint32_t tm, int32_t id) {
    (void)t; (void)s; (void)tm; PanelCtx *c = (PanelCtx *)d;
    for (int i = 0; i < 10; i++) if (c->pts[i].active && c->pts[i].id == id) {
        TouchPt pt = c->pts[i]; c->pts[i].active = false;
        handle_gesture_end(c, pt.start_x, pt.start_y, pt.x, pt.y);
        break;
    }
}
static void touch_frame(void *d, struct wl_touch *t) { (void)d; (void)t; }
static void touch_cancel(void *d, struct wl_touch *t) { (void)t; memset(((PanelCtx *)d)->pts, 0, sizeof(((PanelCtx *)d)->pts)); }
static const struct wl_touch_listener touch_listener = {
    .down = touch_down, .up = touch_up, .motion = touch_motion, .frame = touch_frame, .cancel = touch_cancel
};

static void ptr_enter(void *d, struct wl_pointer *p, uint32_t s, struct wl_surface *sf, wl_fixed_t x, wl_fixed_t y) {
    (void)p; (void)s; (void)sf; PanelCtx *c = (PanelCtx *)d;
    c->ptr_x = (float)wl_fixed_to_double(x); c->ptr_y = (float)wl_fixed_to_double(y);
}
static void ptr_leave(void *d, struct wl_pointer *p, uint32_t s, struct wl_surface *sf) { (void)d; (void)p; (void)s; (void)sf; }
static void ptr_motion(void *d, struct wl_pointer *p, uint32_t tm, wl_fixed_t x, wl_fixed_t y) {
    (void)p; (void)tm; PanelCtx *c = (PanelCtx *)d;
    c->ptr_x = (float)wl_fixed_to_double(x); c->ptr_y = (float)wl_fixed_to_double(y);
}
static void ptr_button(void *d, struct wl_pointer *p, uint32_t s, uint32_t tm, uint32_t btn, uint32_t state) {
    (void)p; (void)s; (void)tm; PanelCtx *c = (PanelCtx *)d;
    if (btn != BTN_LEFT) return;
    if (state == WL_POINTER_BUTTON_STATE_PRESSED) {
        c->ptr_down = true; c->ptr_sx = c->ptr_x; c->ptr_sy = c->ptr_y; c->ptr_down_ms = wf_panel_now_ms();
    } else if (c->ptr_down) {
        c->ptr_down = false;
        handle_gesture_end(c, c->ptr_sx, c->ptr_sy, c->ptr_x, c->ptr_y);
    }
}
static void ptr_axis(void *d, struct wl_pointer *p, uint32_t tm, uint32_t ax, wl_fixed_t v) { (void)d; (void)p; (void)tm; (void)ax; (void)v; }
static const struct wl_pointer_listener ptr_listener = {
    .enter = ptr_enter, .leave = ptr_leave, .motion = ptr_motion, .button = ptr_button, .axis = ptr_axis
};

static void seat_caps(void *d, struct wl_seat *seat, uint32_t caps) {
    PanelCtx *c = (PanelCtx *)d;
    if ((caps & WL_SEAT_CAPABILITY_TOUCH) && !c->touch) {
        c->touch = wl_seat_get_touch(seat);
        wl_touch_add_listener(c->touch, &touch_listener, c);
    }
    if ((caps & WL_SEAT_CAPABILITY_POINTER) && !c->pointer) {
        c->pointer = wl_seat_get_pointer(seat);
        wl_pointer_add_listener(c->pointer, &ptr_listener, c);
    }
}
static void seat_name(void *d, struct wl_seat *s, const char *n) { (void)d; (void)s; (void)n; }
static const struct wl_seat_listener seat_listener = { .capabilities = seat_caps, .name = seat_name };

static void wm_ping(void *d, struct xdg_wm_base *wm, uint32_t serial) { (void)d; xdg_wm_base_pong(wm, serial); }
static const struct xdg_wm_base_listener wm_listener = { .ping = wm_ping };

static void xs_cfg(void *d, struct xdg_surface *xs, uint32_t serial) {
    PanelCtx *c = (PanelCtx *)d; xdg_surface_ack_configure(xs, serial); c->configured = true;
}
static const struct xdg_surface_listener xs_listener = { .configure = xs_cfg };

static void tl_cfg(void *d, struct xdg_toplevel *tl, int32_t w, int32_t h, struct wl_array *st) {
    (void)tl; (void)st; PanelCtx *c = (PanelCtx *)d;
    if (getenv("WALLFISH_FORCE_1080P")) return;
    if (w > 0 && h > 0 && ((uint32_t)w != c->w || (uint32_t)h != c->h)) {
        c->w = (uint32_t)w; c->h = (uint32_t)h;
        if (c->egl_window) wl_egl_window_resize(c->egl_window, (int)c->w, (int)c->h, 0, 0);
        c->st.need_redraw = true;
    }
}
static void tl_close(void *d, struct xdg_toplevel *tl) { (void)tl; ((PanelCtx *)d)->closed = true; }
static void tl_bounds(void *d, struct xdg_toplevel *t, int32_t w, int32_t h) { (void)d; (void)t; (void)w; (void)h; }
static void tl_caps(void *d, struct xdg_toplevel *t, struct wl_array *c) { (void)d; (void)t; (void)c; }
static const struct xdg_toplevel_listener tl_listener = {
    .configure = tl_cfg, .close = tl_close, .configure_bounds = tl_bounds, .wm_capabilities = tl_caps
};

static void reg_global(void *d, struct wl_registry *reg, uint32_t name, const char *iface, uint32_t ver) {
    PanelCtx *c = (PanelCtx *)d;
    if (strcmp(iface, wl_compositor_interface.name) == 0)
        c->compositor = wl_registry_bind(reg, name, &wl_compositor_interface, ver < 4 ? ver : 4);
    else if (strcmp(iface, xdg_wm_base_interface.name) == 0) {
        c->wm_base = wl_registry_bind(reg, name, &xdg_wm_base_interface, ver < 2 ? ver : 2);
        xdg_wm_base_add_listener(c->wm_base, &wm_listener, c);
    } else if (strcmp(iface, wl_seat_interface.name) == 0) {
        c->seat = wl_registry_bind(reg, name, &wl_seat_interface, ver < 7 ? ver : 7);
        wl_seat_add_listener(c->seat, &seat_listener, c);
    }
}
static void reg_rem(void *d, struct wl_registry *r, uint32_t n) { (void)d; (void)r; (void)n; }
static const struct wl_registry_listener reg_listener = { .global = reg_global, .global_remove = reg_rem };

static void resolve_portal_url(char *out, size_t sz) {
    const char *env = getenv("PORTAL_URL");
    if (env && *env) { snprintf(out, sz, "%s", env); goto strip; }
    const char *home = getenv("HOME");
    char paths[3][256];
    snprintf(paths[0], 256, "%s/.config/wallfish/portal-url", home ? home : "/root");
    snprintf(paths[1], 256, "/data/config/portal-url");
    snprintf(paths[2], 256, "/etc/wallfish-portal-url");
    for (int i = 0; i < 3; i++) {
        FILE *f = fopen(paths[i], "r");
        if (f) {
            if (fgets(out, (int)sz, f)) { fclose(f); goto strip; }
            fclose(f);
        }
    }
    snprintf(out, sz, "http://127.0.0.1:8099");
strip:
    {
        size_t l = strlen(out);
        while (l > 0 && (out[l - 1] == '\n' || out[l - 1] == '\r' || out[l - 1] == '/' || out[l - 1] == ' '))
            out[--l] = '\0';
    }
}

/* ---- Blood FFI surface ---- */
uint64_t wf_panel_init(void) {
    signal(SIGPIPE, SIG_IGN);
    PanelCtx *c = calloc(1, sizeof(PanelCtx));
    if (!c) return 0;
    g_ctx = c;
    c->w = 1920u; c->h = 1080u;
    c->last_hw_bri = 100;
    c->unvsync = getenv("WALLFISH_UNVSYNC") != NULL;
    c->live_blur = getenv("WALLFISH_LIVE_BLUR") != NULL;
    c->bench_mode = getenv("WALLFISH_MAX_FRAMES") != NULL;
    c->start_ms = wf_panel_now_ms();

    pthread_mutex_init(&c->st.mu, NULL);
    c->st.running = true;
    c->st.need_redraw = true;
    c->st.art_req_index = -1;
    c->st.art_fade = 1.0f;
    c->st.brightness_pct = 100;
    c->st.art_interval_sec = 15;
    c->st.idle_seconds = 120;
    snprintf(c->st.mode, sizeof(c->st.mode), "art");
    snprintf(c->st.slot, sizeof(c->st.slot), "linux");
    snprintf(c->st.app_version, sizeof(c->st.app_version), "v%s", WF_PANEL_VERSION);
    resolve_portal_url(c->st.portal_url, sizeof(c->st.portal_url));
    const char *uu = getenv("WALL_UPDATE_URL");
    snprintf(c->st.update_url, sizeof(c->st.update_url), "%s",
             (uu && *uu) ? uu : "https://github.com/PylotLight/wallfish/releases/latest/download/manifest.json");
    const char *init_view = getenv("WALLFISH_VIEW");
    if (init_view && strcmp(init_view, "controls") == 0) { c->st.view = UI_CONTROLS; c->st.sheet_alpha = 1.0f; }
    else if (init_view && strcmp(init_view, "overlay") == 0) { c->st.view = UI_OVERLAY; c->st.sheet_alpha = 1.0f; }

    c->display = wl_display_connect(NULL);
    if (!c->display) { fprintf(stderr, "wallfish-panel: wl_display_connect failed\n"); free(c); return 0; }
    c->registry = wl_display_get_registry(c->display);
    wl_registry_add_listener(c->registry, &reg_listener, c);
    wl_display_roundtrip(c->display);
    if (!c->compositor || !c->wm_base) { fprintf(stderr, "wallfish-panel: missing compositor/xdg_wm_base\n"); return 0; }

    c->surface = wl_compositor_create_surface(c->compositor);
    c->xdg_surface = xdg_wm_base_get_xdg_surface(c->wm_base, c->surface);
    xdg_surface_add_listener(c->xdg_surface, &xs_listener, c);
    c->xdg_toplevel = xdg_surface_get_toplevel(c->xdg_surface);
    xdg_toplevel_add_listener(c->xdg_toplevel, &tl_listener, c);
    xdg_toplevel_set_title(c->xdg_toplevel, "WallFish");
    xdg_toplevel_set_app_id(c->xdg_toplevel, "wallfish");
    if (!getenv("WALLFISH_WINDOWED")) xdg_toplevel_set_fullscreen(c->xdg_toplevel, NULL);
    wl_surface_commit(c->surface);
    for (int i = 0; i < 40 && !c->configured; i++) wl_display_roundtrip(c->display);

    c->egl_display = eglGetDisplay((EGLNativeDisplayType)c->display);
    EGLint maj = 0, min = 0;
    if (!eglInitialize(c->egl_display, &maj, &min)) return 0;
    eglBindAPI(EGL_OPENGL_ES_API);
    const EGLint attr[] = {
        EGL_SURFACE_TYPE, EGL_WINDOW_BIT, EGL_RENDERABLE_TYPE, EGL_OPENGL_ES3_BIT,
        EGL_RED_SIZE, 8, EGL_GREEN_SIZE, 8, EGL_BLUE_SIZE, 8, EGL_NONE
    };
    EGLConfig cfg; EGLint ncfg = 0;
    if (!eglChooseConfig(c->egl_display, attr, &cfg, 1, &ncfg) || ncfg < 1) return 0;
    const EGLint ctx_attr[] = { EGL_CONTEXT_CLIENT_VERSION, 3, EGL_NONE };
    c->egl_ctx = eglCreateContext(c->egl_display, cfg, EGL_NO_CONTEXT, ctx_attr);
    c->egl_window = wl_egl_window_create(c->surface, (int)c->w, (int)c->h);
    c->egl_surface = eglCreateWindowSurface(c->egl_display, cfg, (EGLNativeWindowType)c->egl_window, NULL);
    if (!eglMakeCurrent(c->egl_display, c->egl_surface, c->egl_surface, c->egl_ctx)) return 0;
    eglSwapInterval(c->egl_display, c->unvsync ? 0 : 1);

    c->ren = wf_render_create(c->w, c->h);

    fprintf(stderr, "wallfish-panel v%s: EGL=%d.%d GL_RENDERER=%s size=%ux%u portal=%s\n",
            WF_PANEL_VERSION, maj, min, (const char *)glGetString(GL_RENDERER), c->w, c->h, c->st.portal_url);
    fflush(stderr);

    pthread_t th;
    pthread_create(&th, NULL, net_worker, c);
    pthread_detach(th);
    return (uint64_t)(uintptr_t)c;
}

uint64_t wf_panel_max_frames(void) {
    const char *v = getenv("WALLFISH_MAX_FRAMES");
    return (v && *v) ? (uint64_t)strtoull(v, NULL, 10) : 0uLL;
}

uint32_t wf_panel_step(uint64_t handle, uint64_t frame) {
    PanelCtx *c = (PanelCtx *)(uintptr_t)handle;
    if (!c || c->closed || !c->st.running) return 0u;

    /* Damage-driven sleep when idle & not benchmarking (saves Mali-G52 GPU + battery!) */
    while (wl_display_prepare_read(c->display) != 0) wl_display_dispatch_pending(c->display);
    wl_display_flush(c->display);

    bool animating = c->bench_mode || c->st.need_redraw || c->st.art_fade < 0.995f ||
                     (c->st.view != UI_ART && c->st.sheet_alpha < 0.99f) ||
                     (c->st.view == UI_ART && c->st.sheet_alpha > 0.01f);
    struct pollfd pfd = { .fd = wl_display_get_fd(c->display), .events = POLLIN };
    int pr = poll(&pfd, 1, animating ? 0 : 250);
    if (pr > 0) wl_display_read_events(c->display);
    else wl_display_cancel_read(c->display);
    if (wl_display_dispatch_pending(c->display) < 0) return 0u;

    uint64_t now = wf_panel_now_ms();
    if ((frame % 30u) == 0u) c->st.onboarding = (access("/run/wallfish-onboarding", F_OK) == 0);

    /* Upload decoded artwork from net_worker if ready */
    pthread_mutex_lock(&c->st.mu);
    if (c->st.pending_img.ready && c->st.pending_img.rgba) {
        wf_render_upload_art(c->ren, c->st.pending_img.rgba, c->st.pending_img.w, c->st.pending_img.h);
        stbi_image_free(c->st.pending_img.rgba);
        c->st.pending_img.rgba = NULL;
        c->st.pending_img.ready = false;
        c->st.art_fade = 0.0f;
        c->st.need_redraw = true;
    }
    bool is_off = (strcmp(c->st.mode, "off") == 0);
    int bri = c->st.brightness_pct;
    float tgt = (c->st.view == UI_ART) ? 0.0f : 1.0f;
    c->st.sheet_alpha += (tgt - c->st.sheet_alpha) * 0.25f;
    if (c->st.art_fade < 1.0f) {
        c->st.art_fade += 0.06f;
        if (c->st.art_fade > 1.0f) c->st.art_fade = 1.0f;
    }
    bool should_draw = c->bench_mode || c->st.need_redraw || c->st.art_fade < 1.0f ||
                       fabsf(tgt - c->st.sheet_alpha) > 0.01f || (now % 1000uLL) < 50uLL;
    c->st.need_redraw = false;
    PanelState snap = c->st;
    pthread_mutex_unlock(&c->st.mu);

    apply_hw_power(c, is_off);
    apply_hw_brightness(c, bri);

    if (should_draw) {
        wf_render_frame(c->ren, &snap, c->w, c->h, now, c->live_blur);
        pthread_mutex_lock(&c->st.mu);
        c->st.hit_count = snap.hit_count;
        memcpy(c->st.hits, snap.hits, sizeof(HitBox) * (size_t)snap.hit_count);
        pthread_mutex_unlock(&c->st.mu);
        eglSwapBuffers(c->egl_display, c->egl_surface);
    }
    return 1u;
}

uint32_t wf_panel_shutdown(uint64_t handle) {
    PanelCtx *c = (PanelCtx *)(uintptr_t)handle;
    if (!c) return 0u;
    uint64_t elapsed = wf_panel_now_ms() - c->start_ms;
    const char *lim = getenv("WALLFISH_MAX_FRAMES");
    if (lim && *lim) {
        fprintf(stderr, "wallfish-panel: rendered %s frames (%ux%u tight-quad frosted-glass) in %llums\n",
                lim, c->w, c->h, (unsigned long long)elapsed);
        fflush(stderr);
    }
    uint32_t code = (uint32_t)c->st.exit_code;
    c->st.running = false;
    wf_render_destroy(c->ren);
    eglDestroySurface(c->egl_display, c->egl_surface);
    eglDestroyContext(c->egl_display, c->egl_ctx);
    eglTerminate(c->egl_display);
    wl_egl_window_destroy(c->egl_window);
    if (c->xdg_toplevel) xdg_toplevel_destroy(c->xdg_toplevel);
    if (c->xdg_surface) xdg_surface_destroy(c->xdg_surface);
    if (c->surface) wl_surface_destroy(c->surface);
    wl_display_disconnect(c->display);
    free(c);
    return code;
}
