#define _GNU_SOURCE
#include "features_ext.h"
#include "wf_http.h"

#include <arpa/inet.h>
#include <ctype.h>
#include <openssl/rand.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

static void gen_hex_id(char *out, size_t bytes) {
    uint8_t raw[32];
    if (bytes > sizeof(raw)) bytes = sizeof(raw);
    if (RAND_bytes(raw, (int)bytes) != 1) {
        for (size_t i = 0; i < bytes; i++) raw[i] = (uint8_t)(rand() & 0xFF);
    }
    static const char H[] = "0123456789abcdef";
    for (size_t i = 0; i < bytes; i++) {
        out[i * 2] = H[(raw[i] >> 4) & 0xF];
        out[i * 2 + 1] = H[raw[i] & 0xF];
    }
    out[bytes * 2] = '\0';
}

static void load_notes(WfExtState *e) {
    FILE *f = fopen(e->notes_file, "r");
    if (!f) return;
    fseek(f, 0, SEEK_END);
    long sz = ftell(f);
    if (sz <= 0 || sz > 262144) { fclose(f); return; }
    fseek(f, 0, SEEK_SET);
    char *raw = malloc((size_t)sz + 1);
    if (!raw) { fclose(f); return; }
    size_t r = fread(raw, 1, (size_t)sz, f);
    raw[r] = '\0';
    fclose(f);

    const char *p = strchr(raw, '[');
    if (p) {
        p++;
        while (*p && *p != ']' && e->note_count < MAX_NOTES) {
            const char *ob = strchr(p, '{'), *ae = strchr(p, ']');
            if (!ob || (ae && ob > ae)) break;
            const char *cb = strchr(ob, '}'); if (!cb) break;
            size_t len = (size_t)(cb - ob + 1);
            char *obj = malloc(len + 1);
            if (obj) {
                memcpy(obj, ob, len); obj[len] = '\0';
                WfNote *n = &e->notes[e->note_count];
                memset(n, 0, sizeof(*n));
                if (wf_json_get_str(obj, "id", n->id, sizeof(n->id))) {
                    wf_json_get_str(obj, "title", n->title, sizeof(n->title));
                    wf_json_get_str(obj, "body", n->body, sizeof(n->body));
                    double u = 0; wf_json_get_num(obj, "updated", &u); n->updated = (long)u;
                    e->note_count++;
                }
                free(obj);
            }
            p = cb + 1;
        }
    }
    free(raw);
}

void wf_ext_init(WfExtState *e, const char *state_file) {
    memset(e, 0, sizeof(*e));
    const char *demo = getenv("WALL_DEMO");
    e->demo_mode = (demo && strcmp(demo, "1") == 0);
    const char *sf = getenv("SHOWFLOW_URL");
    if (sf && *sf && !e->demo_mode) snprintf(e->showflow_url, sizeof(e->showflow_url), "%s", sf);
    const char *pw = getenv("WALL_REMOTE_PASSWORD");
    if (pw && *pw) snprintf(e->remote_password, sizeof(e->remote_password), "%s", pw);

    const char *v;
    if ((v = getenv("TELEGRAM_BOT_TOKEN")) && *v) snprintf(e->tg_token, sizeof(e->tg_token), "%s", v);
    if ((v = getenv("TELEGRAM_CHAT_ID")) && *v) snprintf(e->tg_chat_id, sizeof(e->tg_chat_id), "%s", v);
    if ((v = getenv("DISCORD_WEBHOOK_URL")) && *v) snprintf(e->dc_webhook, sizeof(e->dc_webhook), "%s", v);
    if ((v = getenv("DISCORD_BOT_TOKEN")) && *v) snprintf(e->dc_bot_token, sizeof(e->dc_bot_token), "%s", v);
    if ((v = getenv("DISCORD_CHANNEL_ID")) && *v) snprintf(e->dc_channel_id, sizeof(e->dc_channel_id), "%s", v);

    const char *nf = getenv("PORTAL_NOTES_FILE");
    if (nf && *nf) {
        snprintf(e->notes_file, sizeof(e->notes_file), "%s", nf);
    } else if (state_file && *state_file) {
        snprintf(e->notes_file, sizeof(e->notes_file), "%s", state_file);
        char *sl = strrchr(e->notes_file, '/');
        if (sl) snprintf(sl + 1, sizeof(e->notes_file) - (size_t)(sl + 1 - e->notes_file), "portal-notes.json");
        else snprintf(e->notes_file, sizeof(e->notes_file), "portal-notes.json");
    } else {
        snprintf(e->notes_file, sizeof(e->notes_file), "/tmp/wallfish-notes.json");
    }
    load_notes(e);
}

/* ---- Showflow (/api/calendar?days=15&past=1 and /api/grabs?limit=20) ---- */
void wf_ext_refresh_showflow(WfExtState *e) {
    if (!e->showflow_url[0]) return;
    char url[384];
    WfHttpResp r;

    snprintf(url, sizeof(url), "%s/api/calendar?days=15&past=1", e->showflow_url);
    if (wf_http_request("GET", url, NULL, NULL, 0, NULL, 5, 262144, &r) == 0 && r.status == 200 && r.body) {
        free(e->showflow_cal_json);
        e->showflow_cal_json = strdup(r.body);
        e->showflow_cal_err[0] = '\0';
        e->showflow_updated = (long)time(NULL) * 1000L;
    } else {
        snprintf(e->showflow_cal_err, sizeof(e->showflow_cal_err), "Calendar unavailable");
    }
    wf_http_resp_free(&r);

    snprintf(url, sizeof(url), "%s/api/grabs?limit=20", e->showflow_url);
    if (wf_http_request("GET", url, NULL, NULL, 0, NULL, 5, 262144, &r) == 0 && r.status == 200 && r.body) {
        free(e->showflow_grabs_json);
        e->showflow_grabs_json = strdup(r.body);
        e->showflow_grabs_err[0] = '\0';
        e->showflow_updated = (long)time(NULL) * 1000L;
    } else {
        snprintf(e->showflow_grabs_err, sizeof(e->showflow_grabs_err), "Latest grabs unavailable");
    }
    wf_http_resp_free(&r);
}

char *wf_ext_build_showflow_json(WfExtState *e) {
    if (!e->showflow_url[0]) return strdup("{\"configured\":false}");
    const char *cal = (e->showflow_cal_json && e->showflow_cal_json[0] == '[') ? e->showflow_cal_json : "[]";
    const char *grb = "[]";
    if (e->showflow_grabs_json) {
        if (e->showflow_grabs_json[0] == '[') grb = e->showflow_grabs_json;
        else {
            const char *it = strstr(e->showflow_grabs_json, "\"items\"");
            if (it) {
                const char *lb = strchr(it, '[');
                if (lb) grb = lb; /* may end with } at end of object, trim below */
            }
        }
    }
    size_t grb_len = strlen(grb);
    if (grb != e->showflow_grabs_json && grb[0] == '[') {
        const char *rb = strrchr(grb, ']');
        if (rb) grb_len = (size_t)(rb - grb + 1);
    }
    size_t cap = strlen(cal) + grb_len + 512;
    char *out = malloc(cap);
    if (!out) return NULL;
    snprintf(out, cap,
        "{\"configured\":true,\"calendar\":{\"items\":%s,\"updatedAt\":%ld,\"error\":\"%s\"},"
        "\"grabs\":{\"items\":%.*s,\"updatedAt\":%ld,\"error\":\"%s\"}}",
        cal, e->showflow_updated, e->showflow_cal_err,
        (int)grb_len, grb, e->showflow_updated, e->showflow_grabs_err);
    return out;
}

/* ---- Notes ---- */
char *wf_ext_build_notes_json(WfExtState *e) {
    size_t cap = (size_t)e->note_count * 4400 + 256;
    char *b = malloc(cap);
    if (!b) return NULL;
    int o = snprintf(b, cap, "[");
    for (int i = 0; i < e->note_count; i++) {
        char ti[256], bd[4096];
        wf_json_escape(e->notes[i].title, ti, sizeof(ti));
        wf_json_escape(e->notes[i].body, bd, sizeof(bd));
        o += snprintf(b + o, cap - (size_t)o,
            "%s{\"id\":\"%s\",\"title\":\"%s\",\"body\":\"%s\",\"updated\":%ld}",
            i ? "," : "", e->notes[i].id, ti, bd, e->notes[i].updated);
    }
    snprintf(b + o, cap - (size_t)o, "]");
    return b;
}

void wf_ext_save_notes(WfExtState *e) {
    char *j = wf_ext_build_notes_json(e);
    if (!j) return;
    char tmp[300];
    snprintf(tmp, sizeof(tmp), "%s.tmp", e->notes_file);
    FILE *f = fopen(tmp, "w");
    if (f) { fputs(j, f); fclose(f); rename(tmp, e->notes_file); }
    free(j);
}

void wf_ext_upsert_note(WfExtState *e, const char *id, const char *title, const char *body) {
    int idx = -1;
    if (id && *id) {
        for (int i = 0; i < e->note_count; i++) {
            if (strcmp(e->notes[i].id, id) == 0) { idx = i; break; }
        }
    }
    if (idx < 0) {
        if (e->note_count < MAX_NOTES) {
            memmove(&e->notes[1], &e->notes[0], sizeof(WfNote) * (size_t)e->note_count);
            e->note_count++;
        } else {
            memmove(&e->notes[1], &e->notes[0], sizeof(WfNote) * (MAX_NOTES - 1));
        }
        idx = 0;
        if (id && *id) snprintf(e->notes[0].id, sizeof(e->notes[0].id), "%s", id);
        else gen_hex_id(e->notes[0].id, 12);
    }
    snprintf(e->notes[idx].title, sizeof(e->notes[idx].title), "%s", (title && *title) ? title : "Untitled");
    snprintf(e->notes[idx].body, sizeof(e->notes[idx].body), "%s", body ? body : "");
    e->notes[idx].updated = (long)time(NULL);
    wf_ext_save_notes(e);
}

void wf_ext_delete_note(WfExtState *e, const char *id) {
    if (!id || !*id) return;
    for (int i = 0; i < e->note_count; i++) {
        if (strcmp(e->notes[i].id, id) == 0) {
            memmove(&e->notes[i], &e->notes[i + 1], sizeof(WfNote) * (size_t)(e->note_count - i - 1));
            e->note_count--;
            wf_ext_save_notes(e);
            return;
        }
    }
}

/* ---- Device Timers ---- */
bool wf_ext_set_timer(WfExtState *e, const char *dev_id, int64_t at_ms, bool on) {
    if (!dev_id || !*dev_id) return false;
    int free_i = -1;
    for (int i = 0; i < MAX_TIMERS; i++) {
        if (e->timers[i].active && strcmp(e->timers[i].dev_id, dev_id) == 0) {
            e->timers[i].at_ms = at_ms; e->timers[i].on = on; return true;
        }
        if (!e->timers[i].active && free_i < 0) free_i = i;
    }
    if (free_i < 0) return false;
    snprintf(e->timers[free_i].dev_id, sizeof(e->timers[free_i].dev_id), "%s", dev_id);
    e->timers[free_i].at_ms = at_ms;
    e->timers[free_i].on = on;
    e->timers[free_i].active = true;
    return true;
}

void wf_ext_clear_timer(WfExtState *e, const char *dev_id) {
    for (int i = 0; i < MAX_TIMERS; i++) {
        if (e->timers[i].active && strcmp(e->timers[i].dev_id, dev_id) == 0) {
            e->timers[i].active = false;
        }
    }
}

size_t wf_ext_append_timers_json(WfExtState *e, char *buf, size_t cap) {
    int o = snprintf(buf, cap, "{");
    bool first = true;
    for (int i = 0; i < MAX_TIMERS && (size_t)o < cap - 128; i++) {
        if (!e->timers[i].active) continue;
        o += snprintf(buf + o, cap - (size_t)o, "%s\"%s\":{\"at\":%lld,\"on\":%s}",
                      first ? "" : ",", e->timers[i].dev_id,
                      (long long)e->timers[i].at_ms, e->timers[i].on ? "true" : "false");
        first = false;
    }
    o += snprintf(buf + o, cap - (size_t)o, "}");
    return (size_t)o;
}

/* ---- Remote Auth ---- */
bool wf_ext_auth_required(WfExtState *e) { return e->remote_password[0] != '\0'; }

static bool extract_cookie_token(const char *hdrs, char out[72]) {
    const char *p = strcasestr(hdrs, "Cookie:");
    if (!p) return false;
    const char *eol = strstr(p, "\r\n");
    const char *w = strstr(p, "wall_remote=");
    if (!w || (eol && w > eol)) return false;
    w += 12;
    size_t j = 0;
    while (*w && *w != ';' && *w != '\r' && *w != '\n' && *w != ' ' && j < 71) out[j++] = *w++;
    out[j] = '\0';
    return j >= 16;
}

bool wf_ext_check_cookie(WfExtState *e, const char *raw_req_hdrs) {
    if (!wf_ext_auth_required(e)) return true;
    char tok[72];
    if (!extract_cookie_token(raw_req_hdrs, tok)) return false;
    for (int i = 0; i < e->token_count; i++) {
        if (strcmp(e->tokens[i], tok) == 0) return true;
    }
    return false;
}

bool wf_ext_login(WfExtState *e, const char *password, char out_token[72]) {
    if (!wf_ext_auth_required(e)) { out_token[0] = '\0'; return true; }
    if (!password || strcmp(password, e->remote_password) != 0) return false;
    gen_hex_id(out_token, 24);
    if (e->token_count < MAX_TOKENS) {
        snprintf(e->tokens[e->token_count++], 72, "%s", out_token);
    } else {
        memmove(e->tokens[0], e->tokens[1], sizeof(e->tokens[0]) * (MAX_TOKENS - 1));
        snprintf(e->tokens[MAX_TOKENS - 1], 72, "%s", out_token);
    }
    return true;
}

void wf_ext_logout(WfExtState *e, const char *raw_req_hdrs) {
    char tok[72];
    if (!extract_cookie_token(raw_req_hdrs, tok)) return;
    for (int i = 0; i < e->token_count; i++) {
        if (strcmp(e->tokens[i], tok) == 0) {
            memmove(e->tokens[i], e->tokens[i + 1], sizeof(e->tokens[0]) * (size_t)(e->token_count - i - 1));
            e->token_count--;
            return;
        }
    }
}

/* ---- Wake-on-LAN (102-byte UDP magic packet) ---- */
int wf_ext_send_wol(const char *mac_str, const char *opt_ip, int port) {
    if (!mac_str || !*mac_str) return 0;
    uint8_t mac[6];
    int got = 0;
    for (const char *p = mac_str; *p && got < 6; ) {
        if (isxdigit((unsigned char)p[0]) && isxdigit((unsigned char)p[1])) {
            char hx[3] = { p[0], p[1], 0 };
            mac[got++] = (uint8_t)strtoul(hx, NULL, 16);
            p += 2;
        } else p++;
    }
    if (got != 6) return 0;

    uint8_t pkt[102];
    memset(pkt, 0xFF, 6);
    for (int i = 0; i < 16; i++) memcpy(pkt + 6 + i * 6, mac, 6);

    int fd = socket(AF_INET, SOCK_DGRAM, 0);
    if (fd < 0) return 0;
    int bc = 1;
    setsockopt(fd, SOL_SOCKET, SO_BROADCAST, &bc, sizeof(bc));
    int sent = 0;
    const char *hosts[2] = { "255.255.255.255", (opt_ip && *opt_ip && strcmp(opt_ip, "255.255.255.255") != 0) ? opt_ip : NULL };
    for (int i = 0; i < 2; i++) {
        if (!hosts[i]) continue;
        struct sockaddr_in dst = {0};
        dst.sin_family = AF_INET;
        dst.sin_port = htons((uint16_t)(port > 0 ? port : 9));
        if (inet_pton(AF_INET, hosts[i], &dst.sin_addr) == 1) {
            if (sendto(fd, pkt, sizeof(pkt), 0, (struct sockaddr *)&dst, sizeof(dst)) == (ssize_t)sizeof(pkt))
                sent++;
        }
    }
    close(fd);
    return sent;
}

/* ---- Telegram & Discord ---- */
bool wf_ext_send_telegram(WfExtState *e, const char *text, char *err, size_t esz) {
    if (!e->tg_token[0] || !e->tg_chat_id[0]) {
        snprintf(err, esz, "Telegram not configured"); return false;
    }
    char url[320], esc[2048], body[2304];
    wf_json_escape(text, esc, sizeof(esc));
    snprintf(url, sizeof(url), "https://api.telegram.org/bot%s/sendMessage", e->tg_token);
    snprintf(body, sizeof(body), "{\"chat_id\":\"%s\",\"text\":\"%s\"}", e->tg_chat_id, esc);
    WfHttpResp r;
    bool ok = (wf_http_request("POST", url, "application/json", body, strlen(body), NULL, 8, 16384, &r) == 0 && r.status == 200);
    if (!ok) snprintf(err, esz, "HTTP %d", r.status);
    wf_http_resp_free(&r);
    return ok;
}

bool wf_ext_send_discord(WfExtState *e, const char *text, char *err, size_t esz) {
    char esc[2048], body[2304];
    wf_json_escape(text, esc, sizeof(esc));
    snprintf(body, sizeof(body), "{\"content\":\"%s\"}", esc);
    WfHttpResp r;
    bool ok = false;
    if (e->dc_bot_token[0] && e->dc_channel_id[0]) {
        char url[256], hdr[256];
        snprintf(url, sizeof(url), "https://discord.com/api/v10/channels/%s/messages", e->dc_channel_id);
        snprintf(hdr, sizeof(hdr), "Authorization: Bot %s\r\n", e->dc_bot_token);
        ok = (wf_http_request("POST", url, "application/json", body, strlen(body), hdr, 8, 16384, &r) == 0 && r.status >= 200 && r.status < 300);
    } else if (e->dc_webhook[0]) {
        ok = (wf_http_request("POST", e->dc_webhook, "application/json", body, strlen(body), NULL, 8, 16384, &r) == 0 && r.status >= 200 && r.status < 300);
    } else {
        snprintf(err, esz, "Discord not configured"); return false;
    }
    if (!ok) snprintf(err, esz, "HTTP %d", r.status);
    wf_http_resp_free(&r);
    return ok;
}

char *wf_ext_fetch_telegram(WfExtState *e) {
    if (!e->tg_token[0]) return strdup("{\"configured\":false,\"messages\":[]}");
    char url[320];
    snprintf(url, sizeof(url), "https://api.telegram.org/bot%s/getUpdates?limit=15", e->tg_token);
    WfHttpResp r;
    if (wf_http_request("GET", url, NULL, NULL, 0, NULL, 8, 65536, &r) == 0 && r.status == 200 && r.body) {
        char *ret = strdup(r.body); wf_http_resp_free(&r); return ret;
    }
    wf_http_resp_free(&r);
    return strdup("{\"configured\":true,\"messages\":[]}");
}

char *wf_ext_fetch_discord(WfExtState *e) {
    if (!e->dc_bot_token[0] || !e->dc_channel_id[0]) return strdup("{\"configured\":false,\"messages\":[]}");
    char url[256], hdr[256];
    snprintf(url, sizeof(url), "https://discord.com/api/v10/channels/%s/messages?limit=15", e->dc_channel_id);
    snprintf(hdr, sizeof(hdr), "Authorization: Bot %s\r\n", e->dc_bot_token);
    WfHttpResp r;
    if (wf_http_request("GET", url, NULL, NULL, 0, hdr, 8, 65536, &r) == 0 && r.status == 200 && r.body) {
        char *ret = strdup(r.body); wf_http_resp_free(&r); return ret;
    }
    wf_http_resp_free(&r);
    return strdup("{\"configured\":true,\"messages\":[]}");
}

/* ---- Multi-Provider Online Art Scraper (Wallhaven + Wikimedia Commons) ---- */
static void unescape_slashes(char *s) {
    char *r = s, *w = s;
    while (*r) {
        if (r[0] == '\\' && r[1] == '/') { *w++ = '/'; r += 2; }
        else *w++ = *r++;
    }
    *w = '\0';
}

int wf_ext_fetch_online_art(WfArtAddCb cb, void *ctx) {
    int added = 0;
    WfHttpResp r;

    /* 1. Wallhaven (high-res 16:9 landscape wallpapers) */
    const char *wh_url = "https://wallhaven.cc/api/v1/search?q=nature+landscape&categories=100&purity=100&atleast=1920x1080&ratios=16x9&sorting=random";
    if (wf_http_request("GET", wh_url, NULL, NULL, 0, NULL, 10, 262144, &r) == 0 && r.status == 200 && r.body) {
        const char *p = r.body;
        int n = 0;
        while ((p = strstr(p, "\"path\"")) != NULL && n < 24) {
            const char *q = strchr(p + 6, '"');
            const char *e = q ? strchr(q + 1, '"') : NULL;
            if (!q || !e) break;
            char raw[512] = {0};
            size_t l = (size_t)(e - (q + 1));
            if (l > 10 && l < sizeof(raw)) {
                memcpy(raw, q + 1, l); raw[l] = '\0';
                unescape_slashes(raw);
                if (strstr(raw, ".jpg") || strstr(raw, ".png")) {
                    char enc[768], proxy[800], lbl[96];
                    wf_url_encode(raw, enc, sizeof(enc));
                    snprintf(proxy, sizeof(proxy), "/art/proxy?u=%s", enc);
                    const char *bn = strrchr(raw, '/');
                    snprintf(lbl, sizeof(lbl), "wallhaven: %s", bn ? bn + 1 : "art");
                    cb(ctx, proxy, lbl, "wallhaven");
                    added++; n++;
                }
            }
            p = e + 1;
        }
    }
    wf_http_resp_free(&r);

    /* 2. Wikimedia Commons (1920px landscape photography) */
    const char *wm_url = "https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=filetype:bitmap+landscape+mountain+OR+forest&gsrlimit=20&prop=imageinfo&iiprop=url&iiurlwidth=1920&format=json";
    if (wf_http_request("GET", wm_url, NULL, NULL, 0, NULL, 10, 262144, &r) == 0 && r.status == 200 && r.body) {
        const char *p = r.body;
        int n = 0;
        while ((p = strstr(p, "\"thumburl\"")) != NULL && n < 16) {
            const char *q = strchr(p + 10, '"');
            const char *e = q ? strchr(q + 1, '"') : NULL;
            if (!q || !e) break;
            char raw[768] = {0};
            size_t l = (size_t)(e - (q + 1));
            if (l > 16 && l < sizeof(raw)) {
                memcpy(raw, q + 1, l); raw[l] = '\0';
                unescape_slashes(raw);
                if (strstr(raw, ".jpg") || strstr(raw, ".JPG") || strstr(raw, ".png")) {
                    char enc[1024], proxy[1100];
                    wf_url_encode(raw, enc, sizeof(enc));
                    snprintf(proxy, sizeof(proxy), "/art/proxy?u=%s", enc);
                    cb(ctx, proxy, "wikimedia landscape", "wikimedia");
                    added++; n++;
                }
            }
            p = e + 1;
        }
    }
    wf_http_resp_free(&r);
    return added;
}
