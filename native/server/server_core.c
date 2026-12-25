#define _GNU_SOURCE
#include "wf_http.h"
#include "lifx_mqtt_wfrac.h"
#include "features_ext.h"

#include <arpa/inet.h>
#include <ctype.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <math.h>
#include <netinet/in.h>
#include <pthread.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>

#define WF_VERSION "0.3.4"
#define MAX_DEVICES 24
#define MAX_SCENES 12
#define MAX_NEWS 20
#define MAX_ART 256
#define MAX_EVENTS 32
#define MAX_SSE 16

typedef struct {
    char id[48];
    char name[64];
    char type[16];      /* lifx | wfrac | climate | switch */
    char room[32];
    char icon[24];
    char ip[64];
    char serial[32];
    char aircon_id[32];
    char state_topic[128];
    char command_topic[128];
    char payload_on[16];
    char payload_off[16];
    bool on;
    bool reachable;
    int brightness_pct;
    int kelvin;
    int hue;            /* LIFX colour state, from the poll (retained light JSON) */
    int saturation_pct;
    double value;       /* thermostat / AC preset */
    double indoor_temp;
    char ac_mode[16];
    char ac_fan[16];
} Device;

typedef struct {
    char id[48];
    char name[64];
    char icon[24];
    char command_topic[128];
} Scene;

typedef struct {
    char title[192];
    char link[256];
    char source[48];
} NewsItem;

typedef struct {
    char url[512];
    char label[128];
    char source[32];
    bool favourite;
} ArtItem;

typedef struct {
    char date[16];
    char label[32];
    double max_c;
    double min_c;
    int rain_pct;
} ForecastDay;

typedef struct {
    bool valid;
    double temp_c;
    int code;
    char label[32];
    double max_c;
    double min_c;
    char place[64];
    double lat;
    double lon;
    char tz[64];
    ForecastDay forecast[5];
    int forecast_count;
    long updated_at;
} Weather;

typedef struct {
    int fd;
    volatile bool active;
} SseClient;

typedef struct {
    int listen_fd;
    int port;
    volatile bool running;
    pthread_mutex_t mu;

    /* State machine (ADR 0003) */
    char mode[16];             /* off | art | dashboard */
    bool presence;
    bool night_override;
    int idle_seconds;
    int art_interval_seconds;
    int brightness_pct;
    uint64_t last_touch_ms;
    uint64_t mode_since_ms;
    uint64_t boot_ms;
    uint64_t state_ver;

    /* Devices & Scenes */
    Device devices[MAX_DEVICES];
    int device_count;
    Scene scenes[MAX_SCENES];
    int scene_count;
    double living_temp;
    bool has_living_temp;
    bool lights_published;  /* retained wallportal/light/<id> topics have been published at least once */
    bool mqtt_was_up;       /* previous tick's broker connection, for re-publish edges */

    /* Weather, News, Art */
    Weather weather;
    NewsItem news[MAX_NEWS];
    int news_count;
    char news_feeds[4][256];
    char news_labels[4][48];
    int news_feed_count;
    ArtItem art[MAX_ART];
    int art_count;

    /* Paths & external config */
    char state_file[256];
    char art_dir[256];
    char cache_dir[256];
    char mqtt_host[128];
    int mqtt_port;
    char presence_topic[128];
    char update_url[256];
    char whisper_url[256];
    char ollama_url[256];
    char tts_url[256];

    /* Shell / Update coordination */
    char shell_version[32];
    char shell_arch[24];
    char update_latest_ver[32];
    bool update_available;
    int pending_shell_cmd; /* 0=none, 1=check, 2=apply */

    /* Event log */
    char events[MAX_EVENTS][160];
    int event_count;

    /* SSE subscribers */
    SseClient sse[MAX_SSE];
    pthread_mutex_t sse_mu;

    /* Extended cluster/tracking features (Showflow, timers, notes, auth, chat, WoL, demo) */
    WfExtState ext;
} Server;

static Server *g_srv = NULL;

static uint64_t mono_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000uLL + (uint64_t)(ts.tv_nsec / 1000000L);
}

static const char *wmo_label(int code) {
    switch (code) {
        case 0: return "clear";
        case 1: return "mostly clear";
        case 2: return "partly cloudy";
        case 3: return "overcast";
        case 45: case 48: return "fog";
        case 51: return "light drizzle";
        case 53: case 55: return "drizzle";
        case 56: case 57: return "freezing drizzle";
        case 61: return "light rain";
        case 63: return "rain";
        case 65: return "heavy rain";
        case 71: return "light snow";
        case 73: case 75: return "snow";
        case 80: case 81: return "showers";
        case 82: return "heavy showers";
        case 95: case 96: case 99: return "thunderstorm";
        default: return "fair";
    }
}

static void log_event_locked(Server *s, const char *msg) {
    if (s->event_count >= MAX_EVENTS) {
        memmove(s->events[0], s->events[1], sizeof(s->events[0]) * (MAX_EVENTS - 1));
        s->event_count = MAX_EVENTS - 1;
    }
    time_t now = time(NULL);
    struct tm tm;
    localtime_r(&now, &tm);
    snprintf(s->events[s->event_count++], sizeof(s->events[0]), "%02d:%02d %s",
             tm.tm_hour, tm.tm_min, msg);
}

static void detect_slot(char *out, size_t sz) {
    FILE *f = fopen("/proc/cmdline", "r");
    if (!f) { snprintf(out, sz, "linux"); return; }
    char buf[512] = {0};
    (void)fgets(buf, sizeof(buf), f);
    fclose(f);
    if (strstr(buf, "67444444-4444-4444-4444-444444444401")) snprintf(out, sz, "slot-a");
    else if (strstr(buf, "67444444-4444-4444-4444-444444444402")) snprintf(out, sz, "slot-b");
    else if (strstr(buf, "67444444-4444-4444-4444-444444444444")) snprintf(out, sz, "single");
    else snprintf(out, sz, "linux");
}

static void detect_app_version(char *out, size_t sz) {
    char link[256] = {0};
    ssize_t n = readlink("/data/app/current", link, sizeof(link) - 1);
    if (n > 0) {
        link[n] = '\0';
        const char *base = strrchr(link, '/');
        snprintf(out, sz, "%s", base ? base + 1 : link);
    } else {
        snprintf(out, sz, "v%s", WF_VERSION);
    }
}

static void sse_broadcast(Server *s, const char *reason) {
    char frame[256];
    int len = snprintf(frame, sizeof(frame),
        "event: state\ndata: {\"ver\":%llu,\"mode\":\"%s\",\"reason\":\"%s\"}\n\n",
        (unsigned long long)s->state_ver, s->mode, reason ? reason : "update");
    pthread_mutex_lock(&s->sse_mu);
    for (int i = 0; i < MAX_SSE; i++) {
        if (s->sse[i].active && s->sse[i].fd >= 0) {
            if (send(s->sse[i].fd, frame, (size_t)len, MSG_NOSIGNAL) <= 0) {
                s->sse[i].active = false;
            }
        }
    }
    pthread_mutex_unlock(&s->sse_mu);
}

static void save_state_locked(Server *s) {
    char tmp[300];
    snprintf(tmp, sizeof(tmp), "%s.tmp", s->state_file);
    FILE *f = fopen(tmp, "w");
    if (!f) return;
    fprintf(f, "{\"mode\":\"%s\",\"presence\":%s,\"night\":%s,\"idle_seconds\":%d,\"art_interval_seconds\":%d,\"brightness_pct\":%d,\"favourites\":[",
            s->mode, s->presence ? "true" : "false", s->night_override ? "true" : "false",
            s->idle_seconds, s->art_interval_seconds, s->brightness_pct);
    bool first = true;
    for (int i = 0; i < s->art_count; i++) {
        if (!s->art[i].favourite) continue;
        char esc[1024];
        wf_json_escape(s->art[i].url, esc, sizeof(esc));
        fprintf(f, "%s\"%s\"", first ? "" : ",", esc);
        first = false;
    }
    fprintf(f, "]}\n");
    fclose(f);
    rename(tmp, s->state_file);
}

static void load_state_file(Server *s) {
    FILE *f = fopen(s->state_file, "r");
    if (!f) return;
    char buf[16384] = {0};
    size_t n = fread(buf, 1, sizeof(buf) - 1, f);
    fclose(f);
    if (n == 0) return;
    char m[16] = {0};
    if (wf_json_get_str(buf, "mode", m, sizeof(m)) &&
        (strcmp(m, "off") == 0 || strcmp(m, "art") == 0 || strcmp(m, "dashboard") == 0)) {
        snprintf(s->mode, sizeof(s->mode), "%s", m);
    }
    bool b = false;
    double d = 0;
    if (wf_json_get_bool(buf, "presence", &b)) s->presence = b;
    if (wf_json_get_bool(buf, "night", &b)) s->night_override = b;
    if (wf_json_get_num(buf, "idle_seconds", &d) && d >= 10 && d <= 3600) s->idle_seconds = (int)d;
    if (wf_json_get_num(buf, "art_interval_seconds", &d) && d >= 5 && d <= 600) s->art_interval_seconds = (int)d;
    if (wf_json_get_num(buf, "brightness_pct", &d) && d >= 10 && d <= 100) s->brightness_pct = (int)d;
}

/* Parse a JSON object array block by finding {...} items between '[' and matching ']' */
static void parse_portal_config(Server *s) {
    const char *env_cfg = getenv("WALL_PORTAL_CONFIG");
    const char *candidates[] = {
        env_cfg,
        "/data/config/portal.json",
        "/etc/wall-portal/portal.json",
        "/opt/wall-portal/portal.json",
        "portal/portal.local.json",
        "portal/portal.json"
    };
    char *raw = NULL;
    for (size_t i = 0; i < sizeof(candidates) / sizeof(candidates[0]); i++) {
        if (!candidates[i] || !*candidates[i]) continue;
        FILE *f = fopen(candidates[i], "r");
        if (!f) continue;
        fseek(f, 0, SEEK_END);
        long sz = ftell(f);
        if (sz <= 0 || sz > 262144) { fclose(f); continue; }
        fseek(f, 0, SEEK_SET);
        raw = malloc((size_t)sz + 1);
        if (raw) {
            size_t r = fread(raw, 1, (size_t)sz, f);
            raw[r] = '\0';
            fprintf(stderr, "wallfish-server: loaded config %s\n", candidates[i]);
        }
        fclose(f);
        if (raw) break;
    }

    /* Defaults */
    s->weather.lat = -37.8136;
    s->weather.lon = 144.9631;
    snprintf(s->weather.tz, sizeof(s->weather.tz), "Australia/Melbourne");
    snprintf(s->weather.place, sizeof(s->weather.place), "Melbourne");
    snprintf(s->presence_topic, sizeof(s->presence_topic), "kiosk/presence/set");
    snprintf(s->news_feeds[0], 256, "https://news.ycombinator.com/rss");
    snprintf(s->news_labels[0], 48, "Hacker News");
    snprintf(s->news_feeds[1], 256, "https://wccftech.com/feed/");
    snprintf(s->news_labels[1], 48, "Wccftech");
    s->news_feed_count = 2;

    if (!raw) return;

    /* Weather block */
    const char *wb = strstr(raw, "\"weather\"");
    if (wb) {
        double v = 0;
        if (wf_json_get_num(wb, "latitude", &v)) s->weather.lat = v;
        if (wf_json_get_num(wb, "longitude", &v)) s->weather.lon = v;
        wf_json_get_str(wb, "timezone", s->weather.tz, sizeof(s->weather.tz));
        wf_json_get_str(wb, "label", s->weather.place, sizeof(s->weather.place));
    }
    wf_json_get_str(raw, "presence_topic", s->presence_topic, sizeof(s->presence_topic));

    /* Devices array */
    const char *da = strstr(raw, "\"devices\"");
    if (da) {
        const char *p = strchr(da, '[');
        if (p) {
            p++;
            while (*p && *p != ']' && s->device_count < MAX_DEVICES) {
                const char *ob = strchr(p, '{');
                const char *ar_end = strchr(p, ']');
                if (!ob || (ar_end && ob > ar_end)) break;
                const char *cb = strchr(ob, '}');
                if (!cb) break;
                size_t len = (size_t)(cb - ob + 1);
                char *obj = malloc(len + 1);
                if (obj) {
                    memcpy(obj, ob, len); obj[len] = '\0';
                    Device *d = &s->devices[s->device_count];
                    memset(d, 0, sizeof(*d));
                    d->brightness_pct = 80;
                    d->kelvin = 2700;
                    d->value = 21.5;
                    snprintf(d->ac_mode, sizeof(d->ac_mode), "auto");
                    snprintf(d->ac_fan, sizeof(d->ac_fan), "auto");
                    snprintf(d->payload_on, sizeof(d->payload_on), "ON");
                    snprintf(d->payload_off, sizeof(d->payload_off), "OFF");
                    if (wf_json_get_str(obj, "id", d->id, sizeof(d->id))) {
                        wf_json_get_str(obj, "name", d->name, sizeof(d->name));
                        wf_json_get_str(obj, "type", d->type, sizeof(d->type));
                        wf_json_get_str(obj, "room", d->room, sizeof(d->room));
                        wf_json_get_str(obj, "icon", d->icon, sizeof(d->icon));
                        wf_json_get_str(obj, "ip", d->ip, sizeof(d->ip));
                        wf_json_get_str(obj, "serial", d->serial, sizeof(d->serial));
                        wf_json_get_str(obj, "aircon_id", d->aircon_id, sizeof(d->aircon_id));
                        wf_json_get_str(obj, "state_topic", d->state_topic, sizeof(d->state_topic));
                        wf_json_get_str(obj, "command_topic", d->command_topic, sizeof(d->command_topic));
                        wf_json_get_str(obj, "payload_on", d->payload_on, sizeof(d->payload_on));
                        wf_json_get_str(obj, "payload_off", d->payload_off, sizeof(d->payload_off));
                        double iv = 0;
                        if (wf_json_get_num(obj, "initial_value", &iv)) d->value = iv;
                        s->device_count++;
                    }
                    free(obj);
                }
                p = cb + 1;
            }
        }
    }

    /* Scenes array */
    const char *sa = strstr(raw, "\"scenes\"");
    if (sa) {
        const char *p = strchr(sa, '[');
        if (p) {
            p++;
            while (*p && *p != ']' && s->scene_count < MAX_SCENES) {
                const char *ob = strchr(p, '{');
                const char *ar_end = strchr(p, ']');
                if (!ob || (ar_end && ob > ar_end)) break;
                const char *cb = strchr(ob, '}');
                if (!cb) break;
                size_t len = (size_t)(cb - ob + 1);
                char *obj = malloc(len + 1);
                if (obj) {
                    memcpy(obj, ob, len); obj[len] = '\0';
                    Scene *sc = &s->scenes[s->scene_count];
                    memset(sc, 0, sizeof(*sc));
                    if (wf_json_get_str(obj, "id", sc->id, sizeof(sc->id))) {
                        wf_json_get_str(obj, "name", sc->name, sizeof(sc->name));
                        wf_json_get_str(obj, "icon", sc->icon, sizeof(sc->icon));
                        wf_json_get_str(obj, "command_topic", sc->command_topic, sizeof(sc->command_topic));
                        s->scene_count++;
                    }
                    free(obj);
                }
                p = cb + 1;
            }
        }
    }
    free(raw);
}

/* ---- Background fetchers: Weather, RSS News, Art, LIFX/WF-RAC poller ---- */
static void fetch_weather(Server *s) {
    char url[512];
    snprintf(url, sizeof(url),
        "https://api.open-meteo.com/v1/forecast?latitude=%.4f&longitude=%.4f"
        "&timezone=%s&current=temperature_2m,weather_code"
        "&daily=temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max&forecast_days=5",
        s->weather.lat, s->weather.lon, s->weather.tz);
    WfHttpResp r;
    if (wf_http_request("GET", url, NULL, NULL, 0, NULL, 8, 65536, &r) != 0) return;
    if (r.status == 200 && r.body) {
        const char *cur = strstr(r.body, "\"current\"");
        double t = 0, code = 0;
        if (cur && wf_json_get_num(cur, "temperature_2m", &t)) {
            wf_json_get_num(cur, "weather_code", &code);
            pthread_mutex_lock(&s->mu);
            s->weather.temp_c = t;
            s->weather.code = (int)code;
            snprintf(s->weather.label, sizeof(s->weather.label), "%s", wmo_label((int)code));
            s->weather.valid = true;
            s->weather.updated_at = (long)time(NULL) * 1000L;

            /* Parse daily arrays (max, min, code, rain) */
            const char *daily = strstr(r.body, "\"daily\"");
            if (daily) {
                const char *mx = strstr(daily, "\"temperature_2m_max\"");
                const char *mn = strstr(daily, "\"temperature_2m_min\"");
                const char *wc = strstr(daily, "\"weather_code\"");
                const char *rn = strstr(daily, "\"precipitation_probability_max\"");
                const char *dt = strstr(daily, "\"time\"");
                if (mx) mx = strchr(mx, '[');
                if (mn) mn = strchr(mn, '[');
                if (wc) wc = strchr(wc, '[');
                if (rn) rn = strchr(rn, '[');
                if (dt) dt = strchr(dt, '[');
                int cnt = 0;
                for (int i = 0; i < 5 && mx && mn; i++) {
                    ForecastDay *fd = &s->weather.forecast[i];
                    mx++; mn++;
                    fd->max_c = strtod(mx, (char **)&mx);
                    fd->min_c = strtod(mn, (char **)&mn);
                    int c = 0, rp = 0;
                    if (wc) { wc++; c = (int)strtol(wc, (char **)&wc, 10); }
                    if (rn) { rn++; rp = (int)strtol(rn, (char **)&rn, 10); }
                    snprintf(fd->label, sizeof(fd->label), "%s", wmo_label(c));
                    fd->rain_pct = rp;
                    if (dt) {
                        const char *q1 = strchr(dt, '"');
                        const char *q2 = q1 ? strchr(q1 + 1, '"') : NULL;
                        if (q1 && q2 && (size_t)(q2 - q1 - 1) < sizeof(fd->date)) {
                            memcpy(fd->date, q1 + 1, (size_t)(q2 - q1 - 1));
                            fd->date[q2 - q1 - 1] = '\0';
                            dt = q2 + 1;
                        }
                    }
                    if (i == 0) { s->weather.max_c = fd->max_c; s->weather.min_c = fd->min_c; }
                    cnt++;
                    mx = strchr(mx, ',');
                    mn = strchr(mn, ',');
                    if (wc) wc = strchr(wc, ',');
                    if (rn) rn = strchr(rn, ',');
                }
                s->weather.forecast_count = cnt;
            }
            s->state_ver++;
            pthread_mutex_unlock(&s->mu);
            sse_broadcast(s, "weather");
        }
    }
    wf_http_resp_free(&r);
}

static void strip_xml_entities(char *s) {
    char *r = s, *w = s;
    while (*r) {
        if (strncmp(r, "&amp;", 5) == 0) { *w++ = '&'; r += 5; }
        else if (strncmp(r, "&quot;", 6) == 0) { *w++ = '"'; r += 6; }
        else if (strncmp(r, "&#39;", 5) == 0 || strncmp(r, "&apos;", 6) == 0) {
            *w++ = '\''; r += (r[1] == '#') ? 5 : 6;
        } else if (strncmp(r, "&lt;", 4) == 0) { *w++ = '<'; r += 4; }
        else if (strncmp(r, "&gt;", 4) == 0) { *w++ = '>'; r += 4; }
        else if (strncmp(r, "<![CDATA[", 9) == 0) { r += 9; }
        else if (strncmp(r, "]]>", 3) == 0) { r += 3; }
        else *w++ = *r++;
    }
    *w = '\0';
}

static void fetch_news(Server *s) {
    NewsItem items[MAX_NEWS];
    int count = 0;
    for (int f = 0; f < s->news_feed_count && count < MAX_NEWS; f++) {
        WfHttpResp r;
        if (wf_http_request("GET", s->news_feeds[f], NULL, NULL, 0, NULL, 8, 262144, &r) != 0) continue;
        if (r.status == 200 && r.body) {
            const char *p = r.body;
            int per_feed = 0;
            while ((p = strstr(p, "<item")) != NULL && count < MAX_NEWS && per_feed < 7) {
                const char *end = strstr(p, "</item>");
                if (!end) break;
                const char *t1 = strstr(p, "<title>");
                const char *t2 = t1 ? strstr(t1 + 7, "</title>") : NULL;
                if (t1 && t2 && t2 < end) {
                    size_t tl = (size_t)(t2 - (t1 + 7));
                    if (tl >= sizeof(items[count].title)) tl = sizeof(items[count].title) - 1;
                    memcpy(items[count].title, t1 + 7, tl);
                    items[count].title[tl] = '\0';
                    strip_xml_entities(items[count].title);
                    snprintf(items[count].source, sizeof(items[count].source), "%s", s->news_labels[f]);
                    items[count].link[0] = '\0';
                    const char *l1 = strstr(p, "<link>");
                    const char *l2 = l1 ? strstr(l1 + 6, "</link>") : NULL;
                    if (l1 && l2 && l2 < end) {
                        size_t ll = (size_t)(l2 - (l1 + 6));
                        if (ll >= sizeof(items[count].link)) ll = sizeof(items[count].link) - 1;
                        memcpy(items[count].link, l1 + 6, ll);
                        items[count].link[ll] = '\0';
                    }
                    count++;
                    per_feed++;
                }
                p = end + 7;
            }
        }
        wf_http_resp_free(&r);
    }
    if (count > 0) {
        pthread_mutex_lock(&s->mu);
        memcpy(s->news, items, sizeof(NewsItem) * (size_t)count);
        s->news_count = count;
        s->state_ver++;
        pthread_mutex_unlock(&s->mu);
        sse_broadcast(s, "news");
    }
}

static void init_art_reservoir(Server *s) {
    pthread_mutex_lock(&s->mu);
    s->art_count = 0;
    /* 1. Local files in ART_DIR */
    DIR *d = opendir(s->art_dir);
    if (d) {
        struct dirent *e;
        while ((e = readdir(d)) != NULL && s->art_count < MAX_ART) {
            if (e->d_name[0] == '.') continue;
            const char *ext = strrchr(e->d_name, '.');
            if (!ext) continue;
            if (strcasecmp(ext, ".jpg") != 0 && strcasecmp(ext, ".jpeg") != 0 && strcasecmp(ext, ".png") != 0)
                continue;
            ArtItem *a = &s->art[s->art_count++];
            memset(a, 0, sizeof(*a));
            snprintf(a->url, sizeof(a->url), "/art/%s", e->d_name);
            snprintf(a->label, sizeof(a->label), "local: %s", e->d_name);
            snprintf(a->source, sizeof(a->source), "local");
        }
        closedir(d);
    }
    /* 2. Curated high-res 1920x1080 fallback gallery via /art/proxy (cached on disk in cache_dir) */
    static const char *SEEDS[] = {
        "wallfish-alpine", "wallfish-coast", "wallfish-forest", "wallfish-canyon",
        "wallfish-mist", "wallfish-dunes", "wallfish-fjord", "wallfish-aurora",
        "wallfish-kyoto", "wallfish-valley", "wallfish-peaks", "wallfish-horizon",
        NULL
    };
    for (int i = 0; SEEDS[i] && s->art_count < MAX_ART; i++) {
        char raw[256], enc[384];
        snprintf(raw, sizeof(raw), "https://picsum.photos/seed/%s/1920/1080", SEEDS[i]);
        wf_url_encode(raw, enc, sizeof(enc));
        ArtItem *a = &s->art[s->art_count++];
        memset(a, 0, sizeof(*a));
        snprintf(a->url, sizeof(a->url), "/art/proxy?u=%s", enc);
        snprintf(a->label, sizeof(a->label), "gallery: %s", SEEDS[i]);
        snprintf(a->source, sizeof(a->source), "picsum");
    }
    pthread_mutex_unlock(&s->mu);
}

static void add_art_cb(void *ctx, const char *url, const char *label, const char *source) {
    Server *s = (Server *)ctx;
    pthread_mutex_lock(&s->mu);
    for (int i = 0; i < s->art_count; i++) {
        if (strcmp(s->art[i].url, url) == 0) { pthread_mutex_unlock(&s->mu); return; }
    }
    if (s->art_count < MAX_ART) {
        ArtItem *a = &s->art[s->art_count++];
        memset(a, 0, sizeof(*a));
        snprintf(a->url, sizeof(a->url), "%s", url);
        snprintf(a->label, sizeof(a->label), "%s", label);
        snprintf(a->source, sizeof(a->source), "%s", source);
    }
    pthread_mutex_unlock(&s->mu);
}

/* Retained per-light JSON for external clients (glowfish menu-bar app +
   widget): one topic per LIFX device, self-describing (command topic +
   payloads) so clients can control lights without reading portal.json.
   Mirrors the old TS portal's publishAllState contract: published once at
   startup (so clients discover lights even while unreachable) and on every
   LIFX state change or ack'd command. Returns true when every retained
   message went out (no LIFX devices counts as success); callers retry while
   false, e.g. while the broker is still connecting. */
static bool publish_lifx_states(Server *s) {
    Device snap[MAX_DEVICES];
    int n;
    pthread_mutex_lock(&s->mu);
    n = s->device_count;
    memcpy(snap, s->devices, sizeof(Device) * (size_t)n);
    pthread_mutex_unlock(&s->mu);
    bool all_ok = true;
    for (int i = 0; i < n; i++) {
        if (strcmp(snap[i].type, "lifx") != 0) continue;
        char topic[192];
        snprintf(topic, sizeof(topic), "wallportal/light/%s", snap[i].id);
        char name_esc[160];
        wf_json_escape(snap[i].name, name_esc, sizeof(name_esc));
        char body[768];
        int len = snprintf(body, sizeof(body),
            "{\"id\":\"%s\",\"name\":\"%s\",\"type\":\"%s\",\"on\":%s,"
            "\"brightness_pct\":%d,\"kelvin\":%d,\"hue\":%d,\"saturation_pct\":%d,"
            "\"available\":%s,\"command_topic\":\"%s\",\"payload_on\":\"%s\",\"payload_off\":\"%s\"}",
            snap[i].id, name_esc, snap[i].type, snap[i].on ? "true" : "false",
            snap[i].brightness_pct, snap[i].kelvin, snap[i].hue, snap[i].saturation_pct,
            snap[i].reachable ? "true" : "false",
            snap[i].command_topic,
            snap[i].payload_on[0] ? snap[i].payload_on : "ON",
            snap[i].payload_off[0] ? snap[i].payload_off : "OFF");
        if (len < 0 || (size_t)len >= sizeof(body)) { all_ok = false; continue; }
        if (!wf_mqtt_publish(topic, body, true)) all_ok = false;
    }
    return all_ok;
}

static void poll_devices(Server *s) {
    if (s->ext.demo_mode) return;
    int n = 0;
    Device snap[MAX_DEVICES];
    pthread_mutex_lock(&s->mu);
    n = s->device_count;
    memcpy(snap, s->devices, sizeof(Device) * (size_t)n);
    pthread_mutex_unlock(&s->mu);

    bool changed = false;
    bool lifx_changed = false;
    for (int i = 0; i < n; i++) {
        if (strcmp(snap[i].type, "lifx") == 0 && snap[i].ip[0]) {
            WfLifxState ls = {0};
            if (wf_lifx_get_color(snap[i].ip, snap[i].serial, &ls)) {
                pthread_mutex_lock(&s->mu);
                Device *d = &s->devices[i];
                if (d->on != ls.on || d->brightness_pct != ls.brightness_pct ||
                    d->kelvin != ls.kelvin || d->hue != ls.hue ||
                    d->saturation_pct != ls.sat || !d->reachable) {
                    changed = true;
                    lifx_changed = true;
                }
                d->reachable = true;
                d->on = ls.on;
                d->brightness_pct = ls.brightness_pct;
                d->kelvin = ls.kelvin;
                d->hue = ls.hue;
                d->saturation_pct = ls.sat;
                pthread_mutex_unlock(&s->mu);
            } else if (snap[i].reachable) {
                /* Poll failed: only a previously-reachable bulb counts as a
                   change (old TS portal's lifxPollLoop semantics). */
                pthread_mutex_lock(&s->mu);
                s->devices[i].reachable = false;
                pthread_mutex_unlock(&s->mu);
                changed = true;
                lifx_changed = true;
            }
        } else if (strcmp(snap[i].type, "wfrac") == 0 && snap[i].ip[0] && snap[i].aircon_id[0]) {
            WfWfracState ws = {0};
            if (wf_wfrac_status(snap[i].ip, snap[i].aircon_id, &ws)) {
                pthread_mutex_lock(&s->mu);
                Device *d = &s->devices[i];
                if (d->on != ws.operation || fabs(d->value - ws.preset_temp) > 0.1 || !d->reachable)
                    changed = true;
                d->reachable = true;
                d->on = ws.operation;
                d->value = ws.preset_temp;
                d->indoor_temp = ws.indoor_temp;
                snprintf(d->ac_mode, sizeof(d->ac_mode), "%s", ws.mode);
                snprintf(d->ac_fan, sizeof(d->ac_fan), "%s", ws.fan);
                pthread_mutex_unlock(&s->mu);
            }
        }
    }
    if (changed) {
        pthread_mutex_lock(&s->mu);
        s->state_ver++;
        pthread_mutex_unlock(&s->mu);
        sse_broadcast(s, "poll");
    }
    /* Retained light topics: first successful pass publishes unconditionally
       (client discovery), afterwards only on LIFX changes. Failed publishes
       (broker still connecting) leave the flag clear so the next poll retries. */
    if (lifx_changed || !s->lights_published) {
        if (publish_lifx_states(s)) s->lights_published = true;
    }
}

static void actuate_device_power(Server *s, int idx, bool on);

static void on_mqtt_msg(const char *topic, const char *payload) {
    Server *s = g_srv;
    if (!s) return;
    bool lifx_hit = false;
    int cmd_idx = -1;
    bool cmd_on = false;
    pthread_mutex_lock(&s->mu);
    if (strcmp(topic, s->presence_topic) == 0) {
        bool p = (strcasecmp(payload, "PRESENT") == 0 || strcmp(payload, "1") == 0 || strcasecmp(payload, "true") == 0);
        s->presence = p;
        if (p && !s->night_override && strcmp(s->mode, "off") == 0) {
            snprintf(s->mode, sizeof(s->mode), "art");
            s->mode_since_ms = mono_ms();
        }
        s->state_ver++;
        save_state_locked(s);
    } else if (strcmp(topic, "kiosk/sim/living_temp") == 0) {
        s->living_temp = strtod(payload, NULL);
        s->has_living_temp = true;
        s->state_ver++;
    } else {
        /* LIFX command topics: external clients (glowfish, kiosk, home
           assistant) publish payload_on/off here — old TS portal's contract.
           Dispatched via actuate_device_power after unlock (it takes s->mu). */
        for (int i = 0; i < s->device_count; i++) {
            Device *d = &s->devices[i];
            if (strcmp(d->type, "lifx") == 0 && d->command_topic[0] &&
                strcmp(topic, d->command_topic) == 0) {
                cmd_idx = i;
                cmd_on = (strcasecmp(payload, d->payload_on) == 0 || strcmp(payload, "1") == 0);
                break;
            }
        }
        if (cmd_idx < 0) {
            for (int i = 0; i < s->device_count; i++) {
                Device *d = &s->devices[i];
                if (d->state_topic[0] && strcmp(topic, d->state_topic) == 0) {
                    if (strcmp(d->type, "climate") == 0) d->value = strtod(payload, NULL);
                    else {
                        d->on = (strcasecmp(payload, d->payload_on) == 0 || strcmp(payload, "1") == 0);
                        if (strcmp(d->type, "lifx") == 0) lifx_hit = true;
                    }
                    s->state_ver++;
                }
            }
        }
    }
    pthread_mutex_unlock(&s->mu);
    sse_broadcast(s, "mqtt");
    if (cmd_idx >= 0) actuate_device_power(s, cmd_idx, cmd_on);
    else if (lifx_hit) publish_lifx_states(s);
}

static void check_updates_now(Server *s) {
    if (!s->update_url[0]) return;
    WfHttpResp r;
    if (wf_http_request("GET", s->update_url, NULL, NULL, 0, NULL, 10, 65536, &r) != 0) return;
    if (r.status == 200 && r.body) {
        char ver[32] = {0};
        if (wf_json_get_str(r.body, "version", ver, sizeof(ver))) {
            pthread_mutex_lock(&s->mu);
            snprintf(s->update_latest_ver, sizeof(s->update_latest_ver), "%s", ver);
            s->update_available = (strcmp(ver, WF_VERSION) != 0);
            s->state_ver++;
            pthread_mutex_unlock(&s->mu);
            sse_broadcast(s, "update");
        }
    }
    wf_http_resp_free(&r);
}

static void actuate_device_power(Server *s, int idx, bool on) {
    if (idx < 0 || idx >= s->device_count) return;
    pthread_mutex_lock(&s->mu);
    Device dev = s->devices[idx];
    pthread_mutex_unlock(&s->mu);
    if (s->ext.demo_mode) {
        pthread_mutex_lock(&s->mu);
        s->devices[idx].on = on; s->devices[idx].reachable = true; s->state_ver++;
        pthread_mutex_unlock(&s->mu);
        sse_broadcast(s, "demo");
        return;
    }
    if (strcmp(dev.type, "lifx") == 0 && dev.ip[0]) {
        if (wf_lifx_set_power(dev.ip, dev.serial, on)) {
            pthread_mutex_lock(&s->mu);
            s->devices[idx].on = on; s->devices[idx].reachable = true; s->state_ver++;
            pthread_mutex_unlock(&s->mu);
            sse_broadcast(s, "timer-lifx");
            publish_lifx_states(s);
        }
    } else if (strcmp(dev.type, "wfrac") == 0 && dev.ip[0] && dev.aircon_id[0]) {
        WfWfracState ws = {0};
        if (wf_wfrac_set(dev.ip, dev.aircon_id, 1, on, NULL, 0, 0, NULL, &ws)) {
            pthread_mutex_lock(&s->mu);
            s->devices[idx].on = ws.operation; s->devices[idx].value = ws.preset_temp; s->state_ver++;
            pthread_mutex_unlock(&s->mu);
            sse_broadcast(s, "timer-wfrac");
        }
    } else if (dev.command_topic[0]) {
        wf_mqtt_publish(dev.command_topic, on ? dev.payload_on : dev.payload_off, false);
        pthread_mutex_lock(&s->mu);
        s->devices[idx].on = on; s->state_ver++;
        pthread_mutex_unlock(&s->mu);
        sse_broadcast(s, "timer-mqtt");
    }
}

static void *bg_worker(void *arg) {
    Server *s = (Server *)arg;
    time_t last_weather = 0, last_news = 0, last_poll = 0, last_upd = 0, last_sf = 0, last_art = 0;
    while (s->running) {
        time_t now = time(NULL);
        if (now - last_weather >= 900) { fetch_weather(s); last_weather = now; }
        if (now - last_news >= 1800) { fetch_news(s); last_news = now; }
        /* Retained light topics before poll_devices: the first poll can race
           the async broker connect, a broker restart wipes retained messages
           (mosquitto runs with persistence off), and a slow device poll (dead
           AC hosts) can block the loop for a minute — publish on the connect
           edge first so clients discover lights immediately. */
        bool mqtt_up = wf_mqtt_connected();
        if (mqtt_up && (!s->lights_published || !s->mqtt_was_up)) {
            if (publish_lifx_states(s)) s->lights_published = true;
        }
        s->mqtt_was_up = mqtt_up;
        if (now - last_poll >= 20) { poll_devices(s); last_poll = now; }
        if (now - last_sf >= 60) { wf_ext_refresh_showflow(&s->ext); last_sf = now; }
        if (now - last_art >= 1800) { wf_ext_fetch_online_art(add_art_cb, s); last_art = now; }
        if (now - last_upd >= 3600) { check_updates_now(s); last_upd = now; }

        /* Fire expired device timers */
        int64_t now_epoch_ms = (int64_t)now * 1000LL;
        for (int i = 0; i < MAX_TIMERS; i++) {
            char did[48] = {0}; bool fire_on = false; bool fire = false;
            pthread_mutex_lock(&s->mu);
            if (s->ext.timers[i].active && s->ext.timers[i].at_ms <= now_epoch_ms) {
                snprintf(did, sizeof(did), "%s", s->ext.timers[i].dev_id);
                fire_on = s->ext.timers[i].on;
                s->ext.timers[i].active = false;
                log_event_locked(s, "Device timer fired");
                fire = true;
            }
            pthread_mutex_unlock(&s->mu);
            if (fire) {
                for (int d = 0; d < s->device_count; d++) {
                    if (strcmp(s->devices[d].id, did) == 0) { actuate_device_power(s, d, fire_on); break; }
                }
            }
        }

        /* ADR 0003 idle transitions */
        bool mode_changed = false;
        pthread_mutex_lock(&s->mu);
        uint64_t t = mono_ms();
        uint64_t idle_ms = (uint64_t)s->idle_seconds * 1000uLL;
        if (strcmp(s->mode, "dashboard") == 0 && (t - s->last_touch_ms) >= idle_ms) {
            snprintf(s->mode, sizeof(s->mode), "art");
            s->mode_since_ms = t;
            s->state_ver++;
            save_state_locked(s);
            mode_changed = true;
        } else if (strcmp(s->mode, "art") == 0 && !s->presence && (t - s->mode_since_ms) >= idle_ms) {
            snprintf(s->mode, sizeof(s->mode), "off");
            s->mode_since_ms = t;
            s->state_ver++;
            save_state_locked(s);
            mode_changed = true;
        }
        pthread_mutex_unlock(&s->mu);
        if (mode_changed) {
            wf_mqtt_publish("wallportal/mode", s->mode, true);
            sse_broadcast(s, "idle");
        }
        sleep(2);
    }
    return NULL;
}

/* ---- HTTP Responses ---- */
static void send_all(int fd, const char *buf, size_t len) {
    size_t sent = 0;
    while (sent < len) {
        ssize_t n = send(fd, buf + sent, len - sent, MSG_NOSIGNAL);
        if (n <= 0) break;
        sent += (size_t)n;
    }
}

static void send_http(int fd, int status, const char *ct, const char *body, size_t blen) {
    const char *st = status == 200 ? "OK" : status == 400 ? "Bad Request" :
                     status == 404 ? "Not Found" : status == 502 ? "Bad Gateway" : "Error";
    char hdr[512];
    int hlen = snprintf(hdr, sizeof(hdr),
        "HTTP/1.1 %d %s\r\n"
        "Content-Type: %s\r\n"
        "Content-Length: %zu\r\n"
        "Access-Control-Allow-Origin: *\r\n"
        "Cache-Control: no-store\r\n"
        "Connection: close\r\n\r\n",
        status, st, ct, blen);
    send_all(fd, hdr, (size_t)hlen);
    if (body && blen > 0) send_all(fd, body, blen);
}

static void send_json(int fd, int status, const char *json) {
    send_http(fd, status, "application/json", json, strlen(json));
}

static char *build_state_json(Server *s) {
    size_t cap = 65536;
    char *b = malloc(cap);
    if (!b) return NULL;
    char slot[24], appver[64];
    detect_slot(slot, sizeof(slot));
    detect_app_version(appver, sizeof(appver));
    bool onboard = (access("/run/wallfish-onboarding", F_OK) == 0);

    pthread_mutex_lock(&s->mu);
    int o = snprintf(b, cap,
        "{\"version\":\"%s\",\"runtime\":\"blood-0.0.21-native\",\"slot\":\"%s\",\"app_version\":\"%s\","
        "\"onboarding\":%s,\"mode\":\"%s\",\"presence\":%s,\"manual_off\":%s,"
        "\"idle_seconds\":%d,\"art_interval_seconds\":%d,\"display_brightness_pct\":%d,"
        "\"uptime_seconds\":%llu,\"server_time\":%ld,\"state_ver\":%llu,"
        "\"mqtt_connected\":%s,\"mqtt_host\":\"%s\",\"mqtt_port\":%d,"
        "\"shell_update\":{\"pending\":%d,\"shell_version\":\"%s\",\"latest\":\"%s\",\"available\":%s},"
        "\"update\":{\"configured\":true,\"available\":%s,\"latest\":{\"version\":\"%s\"}},"
        "\"devices\":[",
        WF_VERSION, slot, appver, onboard ? "true" : "false",
        s->mode, s->presence ? "true" : "false", s->night_override ? "true" : "false",
        s->idle_seconds, s->art_interval_seconds, s->brightness_pct,
        (unsigned long long)((mono_ms() - s->boot_ms) / 1000uLL), (long)time(NULL),
        (unsigned long long)s->state_ver,
        wf_mqtt_connected() ? "true" : "false", s->mqtt_host, s->mqtt_port,
        s->pending_shell_cmd, s->shell_version, s->update_latest_ver,
        s->update_available ? "true" : "false",
        s->update_available ? "true" : "false",
        s->update_latest_ver[0] ? s->update_latest_ver : WF_VERSION);

    for (int i = 0; i < s->device_count && (size_t)o < cap - 512; i++) {
        Device *d = &s->devices[i];
        char nm[128]; wf_json_escape(d->name, nm, sizeof(nm));
        o += snprintf(b + o, cap - (size_t)o,
            "%s{\"id\":\"%s\",\"name\":\"%s\",\"type\":\"%s\",\"room\":\"%s\",\"icon\":\"%s\","
            "\"on\":%s,\"reachable\":%s,\"brightness_pct\":%d,\"kelvin\":%d,"
            "\"value\":%.1f,\"indoor_temp\":%.1f,\"mode\":\"%s\",\"fan\":\"%s\"}",
            i ? "," : "", d->id, nm, d->type, d->room, d->icon,
            d->on ? "true" : "false", d->reachable ? "true" : "false",
            d->brightness_pct, d->kelvin, d->value, d->indoor_temp, d->ac_mode, d->ac_fan);
    }
    o += snprintf(b + o, cap - (size_t)o, "],\"scenes\":[");
    for (int i = 0; i < s->scene_count && (size_t)o < cap - 256; i++) {
        char nm[128]; wf_json_escape(s->scenes[i].name, nm, sizeof(nm));
        o += snprintf(b + o, cap - (size_t)o, "%s{\"id\":\"%s\",\"name\":\"%s\",\"icon\":\"%s\"}",
                      i ? "," : "", s->scenes[i].id, nm, s->scenes[i].icon);
    }
    o += snprintf(b + o, cap - (size_t)o, "],\"weather\":");
    if (s->weather.valid) {
        char pl[128], lb[64];
        wf_json_escape(s->weather.place, pl, sizeof(pl));
        wf_json_escape(s->weather.label, lb, sizeof(lb));
        o += snprintf(b + o, cap - (size_t)o,
            "{\"temp_c\":%.1f,\"code\":%d,\"label\":\"%s\",\"max_c\":%.1f,\"min_c\":%.1f,\"place\":\"%s\",\"forecast\":[",
            s->weather.temp_c, s->weather.code, lb, s->weather.max_c, s->weather.min_c, pl);
        for (int i = 0; i < s->weather.forecast_count; i++) {
            ForecastDay *fd = &s->weather.forecast[i];
            o += snprintf(b + o, cap - (size_t)o,
                "%s{\"date\":\"%s\",\"label\":\"%s\",\"max_c\":%.1f,\"min_c\":%.1f,\"rain_pct\":%d}",
                i ? "," : "", fd->date, fd->label, fd->max_c, fd->min_c, fd->rain_pct);
        }
        o += snprintf(b + o, cap - (size_t)o, "]}");
    } else {
        o += snprintf(b + o, cap - (size_t)o, "null");
    }

    o += snprintf(b + o, cap - (size_t)o, ",\"news\":[");
    for (int i = 0; i < s->news_count && (size_t)o < cap - 512; i++) {
        char ti[384], sr[96];
        wf_json_escape(s->news[i].title, ti, sizeof(ti));
        wf_json_escape(s->news[i].source, sr, sizeof(sr));
        o += snprintf(b + o, cap - (size_t)o, "%s{\"title\":\"%s\",\"source\":\"%s\"}",
                      i ? "," : "", ti, sr);
    }
    o += snprintf(b + o, cap - (size_t)o, "],\"events\":[");
    for (int i = 0; i < s->event_count && (size_t)o < cap - 256; i++) {
        char ev[320]; wf_json_escape(s->events[i], ev, sizeof(ev));
        o += snprintf(b + o, cap - (size_t)o, "%s\"%s\"", i ? "," : "", ev);
    }
    char timers_j[2048];
    wf_ext_append_timers_json(&s->ext, timers_j, sizeof(timers_j));
    o += snprintf(b + o, cap - (size_t)o,
        "],\"demo\":%s,\"art_reservoir\":{\"total\":%d},\"device_timers\":%s,"
        "\"showflow_configured\":%s,\"panel_mac\":\"%s\",\"panel_ip\":\"%s\","
        "\"routines\":[{\"id\":\"good_night\",\"name\":\"Good Night\"},{\"id\":\"morning\",\"name\":\"Morning\"},"
        "{\"id\":\"all_lights_on\",\"name\":\"All Lights On\"},{\"id\":\"all_lights_off\",\"name\":\"All Lights Off\"}]}",
        s->ext.demo_mode ? "true" : "false", s->art_count, timers_j,
        s->ext.showflow_url[0] ? "true" : "false", s->ext.panel_mac, s->ext.panel_ip);
    pthread_mutex_unlock(&s->mu);
    return b;
}

static char *build_artlist_json(Server *s) {
    size_t cap = 65536;
    char *b = malloc(cap);
    if (!b) return NULL;
    pthread_mutex_lock(&s->mu);
    int o = snprintf(b, cap, "[");
    for (int i = 0; i < s->art_count && (size_t)o < cap - 1024; i++) {
        char u[1024], lb[256];
        wf_json_escape(s->art[i].url, u, sizeof(u));
        wf_json_escape(s->art[i].label, lb, sizeof(lb));
        o += snprintf(b + o, cap - (size_t)o,
            "%s{\"url\":\"%s\",\"source\":\"%s\",\"label\":\"%s\",\"favourite\":%s}",
            i ? "," : "", u, s->art[i].source, lb, s->art[i].favourite ? "true" : "false");
    }
    snprintf(b + o, cap - (size_t)o, "]");
    pthread_mutex_unlock(&s->mu);
    return b;
}

/* Built-in Remote Web Console + Onboarding HTML (served directly from native Blood binary) */
static const char REMOTE_HTML[] =
"<!doctype html><html><head><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'>"
"<title>WallFish Native Portal</title><style>"
"*{box-sizing:border-box}body{margin:0;min-height:100vh;background:radial-gradient(circle at 20% 20%,#1b2c4a,#090d16 70%);color:#eef4ff;font:15px/1.45 system-ui,sans-serif;padding:20px}"
".wrap{max-width:860px;margin:0 auto;display:grid;gap:14px}"
".glass{padding:18px 20px;border-radius:20px;background:rgba(255,255,255,.08);backdrop-filter:blur(20px);border:1px solid rgba(255,255,255,.15)}"
"h1,h2{margin:0 0 8px}h1{font-size:22px}h2{font-size:14px;color:#9eb5db;text-transform:uppercase;letter-spacing:.08em}"
".row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}"
".grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px}"
"button{padding:8px 13px;border-radius:11px;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.1);color:#fff;font-weight:600;cursor:pointer}"
"button.on{background:#e8b840;color:#111;border-color:#f2d06b}button.acc{background:#52b8ff;color:#08101c;border:0}"
".tile{padding:14px;border-radius:16px;background:rgba(0,0,0,.28);border:1px solid rgba(255,255,255,.12)}"
"input,textarea{padding:8px 10px;border-radius:10px;border:1px solid rgba(255,255,255,.2);background:rgba(0,0,0,.35);color:#fff;width:100%}"
".muted{color:#9eb3d6;font-size:13px}a{color:#7cc8ff}"
"</style></head><body><div class=wrap>"
"<div class=glass><div class=row style='justify-content:space-between'><div><h1>WallFish Native Console</h1><div id=meta class=muted>Loading...</div></div>"
"<div class=row><button onclick=\"act('/api/mode',{mode:'art'})\">Art</button><button onclick=\"act('/api/mode',{mode:'dashboard'})\">Controls</button><button onclick=\"act('/api/night',{})\">Night</button><a href=/onboard>Wi-Fi Setup</a></div></div></div>"
"<div class=glass><h2>Devices &amp; Timers</h2><div id=devs class=grid></div></div>"
"<div class=glass><h2>Routines &amp; Panel</h2><div class=row>"
"<button onclick=\"act('/api/routine/run',{id:'good_night'})\">Good Night</button>"
"<button onclick=\"act('/api/routine/run',{id:'morning'})\">Morning</button>"
"<button onclick=\"act('/api/routine/run',{id:'all_lights_on'})\">All Lights On</button>"
"<button onclick=\"act('/api/routine/run',{id:'all_lights_off'})\">All Lights Off</button>"
"<button class=acc onclick=\"act('/api/art/top-up',{})\">Top-up Online Art</button>"
"<button onclick=\"act('/api/remote/device/wake',{})\">Wake Panel (WoL)</button>"
"</div></div>"
"<div class=glass id=sfcard style='display:none'><h2>Showflow Tracking</h2><div id=sf class=muted>Loading...</div></div>"
"<div class=glass><h2>Notes</h2><div class=row style='margin-bottom:8px'><input id=nt placeholder='Note title' style='flex:1'><input id=nb placeholder='Note body' style='flex:2'><button class=acc onclick=\"saveNote()\">Save</button></div><div id=notes class=muted></div></div>"
"<div class=glass><h2>Weather &amp; Updates</h2><div id=wx class=muted></div>"
"<div class=row style='margin-top:12px'><button class=acc onclick=\"act('/api/remote/shell-update/check',{})\">Check Panel Update</button>"
"<button onclick=\"act('/api/remote/shell-update/apply',{})\">Apply Panel Update</button>"
"<button onclick=\"act('/api/update/check',{})\">Check Portal Update</button></div><div id=upd class=muted style='margin-top:8px'></div></div>"
"</div><script>"
"async function act(p,b){await fetch(p,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)});load();}"
"async function saveNote(){const t=document.getElementById('nt').value,b=document.getElementById('nb').value;if(!t&&!b)return;await act('/api/notes',{title:t,body:b});document.getElementById('nt').value='';document.getElementById('nb').value='';}"
"async function load(){const s=await(await fetch('/api/state')).json();"
"document.getElementById('meta').textContent=`v${s.version} (${s.runtime}) · mode=${s.mode} · slot=${s.slot} · mqtt=${s.mqtt_connected?'on':'off'} · art=${s.art_reservoir?.total||0}`;"
"document.getElementById('wx').textContent=s.weather?`${s.weather.place}: ${s.weather.temp_c}°C ${s.weather.label} (${s.weather.min_c}°/${s.weather.max_c}°)`:'Weather loading...';"
"document.getElementById('upd').textContent=`Panel: ${s.shell_update.shell_version||'native'} · Latest: ${s.update.latest.version}`;"
"const el=document.getElementById('devs');el.innerHTML='';"
"(s.devices||[]).forEach(d=>{const c=document.createElement('div');c.className='tile';const tm=s.device_timers?.[d.id];"
"c.innerHTML=`<div style='font-weight:700'>${d.name}</div><div class=muted>${d.type} · ${d.on?'ON':'OFF'}${d.type==='lifx'?' · '+d.brightness_pct+'% '+d.kelvin+'K':''}${d.type==='wfrac'?' · '+d.value+'°C ('+d.mode+')':''}${tm?' · timer active':''}</div>"
"<div class=row style='margin-top:10px'><button class='${d.on?'on':''}' onclick=\"act('/api/light',{id:'${d.id}',on:${!d.on}})\">${d.on?'Off':'On'}</button>"
"<button onclick=\"act('/api/device-timer',{id:'${d.id}',minutes:30,on:false})\">Off 30m</button></div>`;el.appendChild(c);});"
"const ns=await(await fetch('/api/notes')).json();"
"document.getElementById('notes').innerHTML=(ns||[]).map(n=>`<div style='margin:4px 0'><b>${n.title}</b>: ${n.body} <a href='#' onclick=\"act('/api/notes/delete',{id:'${n.id}'});return false\">[x]</a></div>`).join('')||'No notes yet.';"
"if(s.showflow_configured){document.getElementById('sfcard').style.display='';const sf=await(await fetch('/api/showflow')).json();"
"const cal=(sf.calendar?.items||[]).slice(0,5).map(e=>`${e.showTitle||e.seriesTitle||'?'} S${e.season||'?'}E${e.episode||'?'}`).join(' · ');"
"const gr=(sf.grabs?.items||[]).slice(0,5).map(g=>`${g.showTitle||'?'} (${g.status||''})`).join(' · ');"
"document.getElementById('sf').textContent=`Calendar: ${cal||'none'} | Grabs: ${gr||'none'}`;}}"
"load();const es=new EventSource('/api/events');es.addEventListener('state',()=>load());"
"</script></body></html>";

static const char ONBOARD_HTML[] =
"<!doctype html><html><head><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'>"
"<title>WallFish Onboarding</title><style>"
"body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b1220;color:#eef4ff;font:16px/1.5 system-ui,sans-serif}"
".card{width:min(440px,92vw);padding:28px;border-radius:24px;background:rgba(255,255,255,.08);backdrop-filter:blur(18px);border:1px solid rgba(255,255,255,.18)}"
"h1{margin:0 0 6px;font-size:24px}p{margin:0 0 18px;color:#9eb3d6;font-size:14px}"
"label{display:block;font-size:13px;margin:12px 0 4px;color:#c7d7f2}"
"input,textarea{width:100%;box-sizing:border-box;padding:10px 12px;border-radius:12px;border:1px solid rgba(255,255,255,.2);background:rgba(0,0,0,.35);color:#fff}"
"button{margin-top:16px;width:100%;padding:12px;border:0;border-radius:12px;background:#e8b840;color:#111;font-weight:700;cursor:pointer}"
"</style></head><body><div class=card><h1>WallFish Onboarding</h1>"
"<p>Credentials are stored only on <code>/data</code> (never in the OS image or Git).</p>"
"<form method=POST action=/api/wifi/configure>"
"<label>Wi-Fi SSID</label><input name=ssid required placeholder='HomeWiFi'>"
"<label>Wi-Fi Password</label><input name=psk type=password required>"
"<label>Country</label><input name=country value=AU maxlength=2>"
"<button type=submit>Save Wi-Fi &amp; Connect</button></form>"
"<form method=POST action=/api/ssh/key style='margin-top:18px'>"
"<label>SSH Public Key (optional)</label><textarea name=key rows=2 placeholder='ssh-ed25519 AAAA...'></textarea>"
"<button type=submit style='background:#5ac8ff'>Add SSH Key</button></form>"
"<p style='margin-top:14px;text-align:center'><a href=/ style='color:#7cc8ff'>Back to Remote Console</a></p>"
"</div></body></html>";

static bool form_get(const char *body, const char *key, char *out, size_t sz) {
    size_t klen = strlen(key);
    const char *p = body;
    while (p && *p) {
        const char *amp = strchr(p, '&');
        size_t len = amp ? (size_t)(amp - p) : strlen(p);
        if (len > klen + 1 && strncmp(p, key, klen) == 0 && p[klen] == '=') {
            char raw[1024];
            size_t vlen = len - klen - 1;
            if (vlen >= sizeof(raw)) vlen = sizeof(raw) - 1;
            memcpy(raw, p + klen + 1, vlen); raw[vlen] = '\0';
            wf_url_decode(raw, out, sz);
            return true;
        }
        p = amp ? amp + 1 : NULL;
    }
    return false;
}

static void serve_art_proxy(Server *s, int fd, const char *query) {
    char raw_u[1024] = {0};
    if (!form_get(query, "u", raw_u, sizeof(raw_u)) ||
        (strncmp(raw_u, "http://", 7) != 0 && strncmp(raw_u, "https://", 8) != 0)) {
        send_http(fd, 400, "text/plain", "bad url", 7);
        return;
    }
    char hash[65];
    wf_sha256_hex((const uint8_t *)raw_u, strlen(raw_u), hash);
    char cache_path[384];
    snprintf(cache_path, sizeof(cache_path), "%s/%s.img", s->cache_dir, hash);

    FILE *cf = fopen(cache_path, "rb");
    if (cf) {
        fseek(cf, 0, SEEK_END);
        long sz = ftell(cf);
        if (sz > 100 && sz < 16 * 1024 * 1024) {
            fseek(cf, 0, SEEK_SET);
            char *buf = malloc((size_t)sz);
            if (buf && fread(buf, 1, (size_t)sz, cf) == (size_t)sz) {
                fclose(cf);
                const char *ct = ((uint8_t)buf[0] == 0x89 && buf[1] == 'P') ? "image/png" : "image/jpeg";
                send_http(fd, 200, ct, buf, (size_t)sz);
                free(buf);
                return;
            }
            free(buf);
        }
        fclose(cf);
    }

    WfHttpResp r;
    if (wf_http_request("GET", raw_u, NULL, NULL, 0, NULL, 15, 12 * 1024 * 1024, &r) == 0 &&
        r.status == 200 && r.body && r.body_len > 100) {
        mkdir(s->cache_dir, 0755);
        FILE *wf = fopen(cache_path, "wb");
        if (wf) { fwrite(r.body, 1, r.body_len, wf); fclose(wf); }
        send_http(fd, 200, r.content_type[0] ? r.content_type : "image/jpeg", r.body, r.body_len);
    } else {
        send_http(fd, 502, "text/plain", "upstream art fetch failed", 25);
    }
    wf_http_resp_free(&r);
}

static void serve_local_art(Server *s, int fd, const char *name) {
    if (strstr(name, "..") || strchr(name, '/')) { send_http(fd, 400, "text/plain", "bad path", 8); return; }
    char p[512];
    snprintf(p, sizeof(p), "%s/%s", s->art_dir, name);
    FILE *f = fopen(p, "rb");
    if (!f) { send_http(fd, 404, "text/plain", "not found", 9); return; }
    fseek(f, 0, SEEK_END);
    long sz = ftell(f);
    if (sz <= 0 || sz > 16 * 1024 * 1024) { fclose(f); send_http(fd, 404, "text/plain", "bad size", 8); return; }
    fseek(f, 0, SEEK_SET);
    char *buf = malloc((size_t)sz);
    if (buf && fread(buf, 1, (size_t)sz, f) == (size_t)sz) {
        const char *ct = strstr(name, ".png") ? "image/png" : "image/jpeg";
        send_http(fd, 200, ct, buf, (size_t)sz);
    } else {
        send_http(fd, 500, "text/plain", "read error", 10);
    }
    free(buf);
    fclose(f);
}

typedef struct { Server *srv; int fd; } ClientArg;

static void handle_sse(Server *s, int fd) {
    const char *hdr =
        "HTTP/1.1 200 OK\r\n"
        "Content-Type: text/event-stream\r\n"
        "Cache-Control: no-cache\r\n"
        "Access-Control-Allow-Origin: *\r\n"
        "Connection: keep-alive\r\n\r\n"
        ": connected\n\n";
    send_all(fd, hdr, strlen(hdr));

    int slot = -1;
    pthread_mutex_lock(&s->sse_mu);
    for (int i = 0; i < MAX_SSE; i++) {
        if (!s->sse[i].active) { s->sse[i].fd = fd; s->sse[i].active = true; slot = i; break; }
    }
    pthread_mutex_unlock(&s->sse_mu);
    if (slot < 0) return;

    while (s->running && s->sse[slot].active) {
        sleep(15);
        if (!s->sse[slot].active) break;
        if (send(fd, ": ping\n\n", 8, MSG_NOSIGNAL) <= 0) break;
    }
    pthread_mutex_lock(&s->sse_mu);
    s->sse[slot].active = false;
    s->sse[slot].fd = -1;
    pthread_mutex_unlock(&s->sse_mu);
}

static void handle_voice_chat(Server *s, int fd, const char *body) {
    char text[512] = {0};
    wf_json_get_str(body, "text", text, sizeof(text));
    char lower[512];
    for (size_t i = 0; i < sizeof(lower) - 1 && text[i]; i++) lower[i] = (char)tolower((unsigned char)text[i]);
    lower[strlen(text) < sizeof(lower) ? strlen(text) : sizeof(lower) - 1] = '\0';

    char reply[256] = "I heard you, but no local LLM is configured yet.";
    if (strstr(lower, "time")) {
        time_t now = time(NULL); struct tm tm; localtime_r(&now, &tm);
        snprintf(reply, sizeof(reply), "It is %02d:%02d.", tm.tm_hour, tm.tm_min);
    } else if (strstr(lower, "weather")) {
        pthread_mutex_lock(&s->mu);
        if (s->weather.valid)
            snprintf(reply, sizeof(reply), "It is %.0f degrees and %s in %s.", s->weather.temp_c, s->weather.label, s->weather.place);
        else snprintf(reply, sizeof(reply), "Weather data is still loading.");
        pthread_mutex_unlock(&s->mu);
    } else if (strstr(lower, "lights off") || strstr(lower, "all off")) {
        for (int i = 0; i < s->device_count; i++) {
            if (strcmp(s->devices[i].type, "lifx") == 0 && s->devices[i].ip[0]) {
                if (wf_lifx_set_power(s->devices[i].ip, s->devices[i].serial, false)) s->devices[i].on = false;
            }
        }
        snprintf(reply, sizeof(reply), "Turned the lights off.");
        sse_broadcast(s, "voice");
    } else if (strstr(lower, "lights on")) {
        for (int i = 0; i < s->device_count; i++) {
            if (strcmp(s->devices[i].type, "lifx") == 0 && s->devices[i].ip[0]) {
                if (wf_lifx_set_power(s->devices[i].ip, s->devices[i].serial, true)) s->devices[i].on = true;
            }
        }
        snprintf(reply, sizeof(reply), "Turned the lights on.");
        sse_broadcast(s, "voice");
    }
    char esc[512], resp[640];
    wf_json_escape(reply, esc, sizeof(esc));
    snprintf(resp, sizeof(resp), "{\"ok\":true,\"reply\":\"%s\"}", esc);
    send_json(fd, 200, resp);
}

static void *client_thread(void *arg) {
    ClientArg *ca = (ClientArg *)arg;
    Server *s = ca->srv;
    int fd = ca->fd;
    free(ca);

    struct timeval tv = { .tv_sec = 10, .tv_usec = 0 };
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
    setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));

    char buf[16384];
    ssize_t n = recv(fd, buf, sizeof(buf) - 1, 0);
    if (n <= 0) { close(fd); return NULL; }
    buf[n] = '\0';

    /* Read remaining body if Content-Length exceeds first packet */
    char *sep = strstr(buf, "\r\n\r\n");
    if (sep) {
        const char *cl = strcasestr(buf, "Content-Length:");
        if (cl && cl < sep) {
            int need = atoi(cl + 15);
            size_t got = (size_t)(buf + n - (sep + 4));
            while ((int)got < need && (size_t)n < sizeof(buf) - 1) {
                ssize_t m = recv(fd, buf + n, sizeof(buf) - 1 - (size_t)n, 0);
                if (m <= 0) break;
                n += m; got += (size_t)m; buf[n] = '\0';
            }
        }
    }

    char method[16] = {0}, raw_path[1024] = {0};
    sscanf(buf, "%15s %1023s", method, raw_path);
    char *qmark = strchr(raw_path, '?');
    const char *query = "";
    if (qmark) { *qmark = '\0'; query = qmark + 1; }
    const char *body = sep ? sep + 4 : "";

    if (strcmp(method, "OPTIONS") == 0) {
        send_http(fd, 200, "text/plain", "", 0);
    } else if (strcmp(method, "GET") == 0 && strcmp(raw_path, "/api/events") == 0) {
        handle_sse(s, fd);
    } else if (strcmp(method, "GET") == 0 && strcmp(raw_path, "/api/health") == 0) {
        char slot[24], appver[64], out[384];
        detect_slot(slot, sizeof(slot));
        detect_app_version(appver, sizeof(appver));
        snprintf(out, sizeof(out),
            "{\"ok\":true,\"version\":\"%s\",\"runtime\":\"blood-0.0.21\",\"slot\":\"%s\",\"app\":\"%s\",\"onboarding\":%s}",
            WF_VERSION, slot, appver, access("/run/wallfish-onboarding", F_OK) == 0 ? "true" : "false");
        send_json(fd, 200, out);
    } else if (strcmp(method, "GET") == 0 && strcmp(raw_path, "/api/display") == 0) {
        char out[128];
        pthread_mutex_lock(&s->mu);
        snprintf(out, sizeof(out), "{\"mode\":\"%s\",\"display_brightness_pct\":%d}", s->mode, s->brightness_pct);
        pthread_mutex_unlock(&s->mu);
        send_json(fd, 200, out);
    } else if (strcmp(method, "GET") == 0 &&
               (strcmp(raw_path, "/api/state") == 0 || strcmp(raw_path, "/api/system") == 0)) {
        char *j = build_state_json(s);
        if (j) { send_json(fd, 200, j); free(j); }
        else send_json(fd, 500, "{\"ok\":false}");
    } else if (strcmp(method, "GET") == 0 && strcmp(raw_path, "/api/artlist") == 0) {
        char *j = build_artlist_json(s);
        if (j) { send_json(fd, 200, j); free(j); }
        else send_json(fd, 500, "[]");
    } else if ((strcmp(method, "GET") == 0 || strcmp(method, "HEAD") == 0) && strcmp(raw_path, "/art/proxy") == 0) {
        serve_art_proxy(s, fd, query);
    } else if ((strcmp(method, "GET") == 0 || strcmp(method, "HEAD") == 0) && strncmp(raw_path, "/art/", 5) == 0) {
        serve_local_art(s, fd, raw_path + 5);
    } else if (strcmp(method, "GET") == 0 && strcmp(raw_path, "/onboard") == 0) {
        send_http(fd, 200, "text/html; charset=utf-8", ONBOARD_HTML, sizeof(ONBOARD_HTML) - 1);
    } else if (strcmp(method, "GET") == 0 && strcmp(raw_path, "/") == 0) {
        if (access("/run/wallfish-onboarding", F_OK) == 0 && !strstr(query, "remote=1")) {
            send_http(fd, 200, "text/html; charset=utf-8", ONBOARD_HTML, sizeof(ONBOARD_HTML) - 1);
        } else {
            send_http(fd, 200, "text/html; charset=utf-8", REMOTE_HTML, sizeof(REMOTE_HTML) - 1);
        }
    } else if (strcmp(method, "POST") == 0 && strcmp(raw_path, "/api/touch") == 0) {
        pthread_mutex_lock(&s->mu);
        s->presence = true;
        s->night_override = false;
        s->last_touch_ms = mono_ms();
        if (strcmp(s->mode, "off") == 0) snprintf(s->mode, sizeof(s->mode), "art");
        else if (strstr(body, "controls")) snprintf(s->mode, sizeof(s->mode), "dashboard");
        s->mode_since_ms = s->last_touch_ms;
        s->state_ver++;
        save_state_locked(s);
        pthread_mutex_unlock(&s->mu);
        wf_mqtt_publish("wallportal/mode", s->mode, true);
        sse_broadcast(s, "touch");
        send_json(fd, 200, "{\"ok\":true,\"action\":\"touch\"}");
    } else if (strcmp(method, "POST") == 0 && strcmp(raw_path, "/api/presence") == 0) {
        bool p = true;
        wf_json_get_bool(body, "present", &p);
        wf_json_get_bool(body, "presence", &p);
        pthread_mutex_lock(&s->mu);
        s->presence = p;
        if (p && !s->night_override && strcmp(s->mode, "off") == 0) {
            snprintf(s->mode, sizeof(s->mode), "art");
            s->mode_since_ms = mono_ms();
        }
        s->state_ver++;
        save_state_locked(s);
        pthread_mutex_unlock(&s->mu);
        sse_broadcast(s, "presence");
        send_json(fd, 200, "{\"ok\":true}");
    } else if (strcmp(method, "POST") == 0 && strcmp(raw_path, "/api/night") == 0) {
        pthread_mutex_lock(&s->mu);
        s->night_override = true;
        snprintf(s->mode, sizeof(s->mode), "off");
        s->mode_since_ms = mono_ms();
        s->state_ver++;
        save_state_locked(s);
        pthread_mutex_unlock(&s->mu);
        wf_mqtt_publish("wallportal/mode", "off", true);
        sse_broadcast(s, "night");
        send_json(fd, 200, "{\"ok\":true,\"action\":\"night\"}");
    } else if (strcmp(method, "POST") == 0 && strcmp(raw_path, "/api/mode") == 0) {
        char m[16] = {0};
        if (wf_json_get_str(body, "mode", m, sizeof(m)) &&
            (strcmp(m, "off") == 0 || strcmp(m, "art") == 0 || strcmp(m, "dashboard") == 0)) {
            pthread_mutex_lock(&s->mu);
            snprintf(s->mode, sizeof(s->mode), "%s", m);
            s->night_override = (strcmp(m, "off") == 0);
            s->last_touch_ms = s->mode_since_ms = mono_ms();
            s->state_ver++;
            save_state_locked(s);
            pthread_mutex_unlock(&s->mu);
            wf_mqtt_publish("wallportal/mode", m, true);
            sse_broadcast(s, "mode");
            send_json(fd, 200, "{\"ok\":true}");
        } else send_json(fd, 400, "{\"ok\":false}");
    } else if (strcmp(method, "POST") == 0 && strcmp(raw_path, "/api/light") == 0) {
        char id[48] = {0}; bool on = true;
        wf_json_get_str(body, "id", id, sizeof(id));
        wf_json_get_bool(body, "on", &on);
        int idx = -1;
        pthread_mutex_lock(&s->mu);
        for (int i = 0; i < s->device_count; i++) if (strcmp(s->devices[i].id, id) == 0) { idx = i; break; }
        Device dev = idx >= 0 ? s->devices[idx] : (Device){0};
        pthread_mutex_unlock(&s->mu);
        if (idx < 0) { send_json(fd, 404, "{\"ok\":false,\"error\":\"unknown device\"}"); }
        else if (strcmp(dev.type, "lifx") == 0) {
            bool ok = wf_lifx_set_power(dev.ip, dev.serial, on);
            if (ok) {
                pthread_mutex_lock(&s->mu);
                s->devices[idx].on = on; s->devices[idx].reachable = true; s->state_ver++;
                log_event_locked(s, on ? "LIFX light ON" : "LIFX light OFF");
                pthread_mutex_unlock(&s->mu);
                sse_broadcast(s, "lifx");
                publish_lifx_states(s);
            }
            send_json(fd, 200, ok ? "{\"ok\":true,\"via\":\"lifx\"}" : "{\"ok\":false,\"via\":\"lifx\"}");
        } else if (strcmp(dev.type, "wfrac") == 0) {
            WfWfracState ws = {0};
            bool ok = wf_wfrac_set(dev.ip, dev.aircon_id, 1, on, NULL, 0, 0, NULL, &ws);
            if (ok) {
                pthread_mutex_lock(&s->mu);
                s->devices[idx].on = ws.operation; s->devices[idx].value = ws.preset_temp;
                s->devices[idx].reachable = true; s->state_ver++;
                pthread_mutex_unlock(&s->mu);
                sse_broadcast(s, "wfrac");
            }
            send_json(fd, 200, ok ? "{\"ok\":true,\"via\":\"wfrac\"}" : "{\"ok\":false,\"via\":\"wfrac\"}");
        } else {
            bool ok = dev.command_topic[0] ? wf_mqtt_publish(dev.command_topic, on ? dev.payload_on : dev.payload_off, false) : true;
            pthread_mutex_lock(&s->mu);
            s->devices[idx].on = on; s->state_ver++;
            pthread_mutex_unlock(&s->mu);
            sse_broadcast(s, "mqtt");
            send_json(fd, 200, ok ? "{\"ok\":true,\"via\":\"mqtt\"}" : "{\"ok\":false}");
        }
    } else if (strcmp(method, "POST") == 0 && strcmp(raw_path, "/api/lifx") == 0) {
        char id[48] = {0}; double bri = 80, kel = 2700;
        wf_json_get_str(body, "id", id, sizeof(id));
        wf_json_get_num(body, "brightness_pct", &bri);
        wf_json_get_num(body, "brightness", &bri);
        wf_json_get_num(body, "kelvin", &kel);
        int idx = -1;
        pthread_mutex_lock(&s->mu);
        for (int i = 0; i < s->device_count; i++) if (strcmp(s->devices[i].id, id) == 0) { idx = i; break; }
        Device dev = idx >= 0 ? s->devices[idx] : (Device){0};
        pthread_mutex_unlock(&s->mu);
        if (idx >= 0 && strcmp(dev.type, "lifx") == 0) {
            bool ok = wf_lifx_set_color(dev.ip, dev.serial, (int)bri, (int)kel);
            if (ok) {
                pthread_mutex_lock(&s->mu);
                s->devices[idx].on = true; s->devices[idx].brightness_pct = (int)bri;
                s->devices[idx].kelvin = (int)kel; s->state_ver++;
                pthread_mutex_unlock(&s->mu);
                sse_broadcast(s, "lifx");
                publish_lifx_states(s);
            }
            send_json(fd, 200, ok ? "{\"ok\":true}" : "{\"ok\":false}");
        } else send_json(fd, 404, "{\"ok\":false}");
    } else if (strcmp(method, "POST") == 0 && strcmp(raw_path, "/api/wfrac") == 0) {
        char id[48] = {0}, mode[16] = {0}, fan[16] = {0};
        bool on = false, has_on = wf_json_get_bool(body, "on", &on);
        double temp = 22.0; bool has_t = wf_json_get_num(body, "temp", &temp) || wf_json_get_num(body, "preset_temp", &temp);
        wf_json_get_str(body, "id", id, sizeof(id));
        bool has_m = wf_json_get_str(body, "mode", mode, sizeof(mode));
        bool has_f = wf_json_get_str(body, "fan", fan, sizeof(fan));
        int idx = -1;
        pthread_mutex_lock(&s->mu);
        for (int i = 0; i < s->device_count; i++) if (strcmp(s->devices[i].id, id) == 0) { idx = i; break; }
        Device dev = idx >= 0 ? s->devices[idx] : (Device){0};
        pthread_mutex_unlock(&s->mu);
        if (idx >= 0 && strcmp(dev.type, "wfrac") == 0) {
            WfWfracState ws = {0};
            bool ok = wf_wfrac_set(dev.ip, dev.aircon_id, has_on ? 1 : 0, on,
                                   has_m ? mode : NULL, has_t ? 1 : 0, temp, has_f ? fan : NULL, &ws);
            if (ok) {
                pthread_mutex_lock(&s->mu);
                s->devices[idx].on = ws.operation; s->devices[idx].value = ws.preset_temp;
                snprintf(s->devices[idx].ac_mode, sizeof(s->devices[idx].ac_mode), "%s", ws.mode);
                snprintf(s->devices[idx].ac_fan, sizeof(s->devices[idx].ac_fan), "%s", ws.fan);
                s->state_ver++;
                pthread_mutex_unlock(&s->mu);
                sse_broadcast(s, "wfrac");
            }
            send_json(fd, 200, ok ? "{\"ok\":true}" : "{\"ok\":false}");
        } else send_json(fd, 404, "{\"ok\":false}");
    } else if (strcmp(method, "POST") == 0 && strcmp(raw_path, "/api/thermostat") == 0) {
        double v = 21.5;
        if (wf_json_get_num(body, "value", &v)) {
            pthread_mutex_lock(&s->mu);
            for (int i = 0; i < s->device_count; i++) {
                if (strcmp(s->devices[i].type, "climate") == 0) {
                    s->devices[i].value = v;
                    char vs[16]; snprintf(vs, sizeof(vs), "%.1f", v);
                    if (s->devices[i].command_topic[0]) wf_mqtt_publish(s->devices[i].command_topic, vs, false);
                }
            }
            s->state_ver++;
            pthread_mutex_unlock(&s->mu);
            sse_broadcast(s, "thermostat");
        }
        send_json(fd, 200, "{\"ok\":true}");
    } else if (strcmp(method, "POST") == 0 && strcmp(raw_path, "/api/scene") == 0) {
        char id[48] = {0};
        wf_json_get_str(body, "id", id, sizeof(id));
        pthread_mutex_lock(&s->mu);
        for (int i = 0; i < s->scene_count; i++) {
            if (strcmp(s->scenes[i].id, id) == 0 && s->scenes[i].command_topic[0]) {
                wf_mqtt_publish(s->scenes[i].command_topic, "ON", false);
                log_event_locked(s, s->scenes[i].name);
            }
        }
        s->state_ver++;
        pthread_mutex_unlock(&s->mu);
        sse_broadcast(s, "scene");
        send_json(fd, 200, "{\"ok\":true}");
    } else if (strcmp(method, "POST") == 0 && strcmp(raw_path, "/api/art/favourite") == 0) {
        char url[512] = {0}; bool fav = true;
        wf_json_get_str(body, "url", url, sizeof(url));
        wf_json_get_bool(body, "favourite", &fav);
        pthread_mutex_lock(&s->mu);
        for (int i = 0; i < s->art_count; i++) {
            if (strcmp(s->art[i].url, url) == 0) { s->art[i].favourite = fav; break; }
        }
        s->state_ver++;
        save_state_locked(s);
        pthread_mutex_unlock(&s->mu);
        sse_broadcast(s, "favourite");
        send_json(fd, 200, "{\"ok\":true}");
    } else if (strcmp(method, "POST") == 0 &&
               (strcmp(raw_path, "/api/settings") == 0 || strcmp(raw_path, "/api/idle") == 0 || strcmp(raw_path, "/api/art-interval") == 0)) {
        double d = 0;
        pthread_mutex_lock(&s->mu);
        if ((wf_json_get_num(body, "idle_seconds", &d) || wf_json_get_num(body, "seconds", &d)) && d >= 10 && d <= 3600)
            s->idle_seconds = (int)d;
        if (wf_json_get_num(body, "art_interval_seconds", &d) && d >= 5 && d <= 600)
            s->art_interval_seconds = (int)d;
        if (wf_json_get_num(body, "display_brightness_pct", &d) && d >= 10 && d <= 100)
            s->brightness_pct = (int)d;
        s->state_ver++;
        save_state_locked(s);
        pthread_mutex_unlock(&s->mu);
        sse_broadcast(s, "settings");
        send_json(fd, 200, "{\"ok\":true}");
    } else if (strcmp(method, "POST") == 0 && strcmp(raw_path, "/api/shell/info") == 0) {
        pthread_mutex_lock(&s->mu);
        wf_json_get_str(body, "version", s->shell_version, sizeof(s->shell_version));
        wf_json_get_str(body, "arch", s->shell_arch, sizeof(s->shell_arch));
        int cmd = s->pending_shell_cmd;
        s->pending_shell_cmd = 0;
        pthread_mutex_unlock(&s->mu);
        char out[128];
        snprintf(out, sizeof(out), "{\"ok\":true,\"command\":\"%s\"}",
                 cmd == 2 ? "apply" : cmd == 1 ? "check" : "none");
        send_json(fd, 200, out);
    } else if (strcmp(method, "POST") == 0 && strcmp(raw_path, "/api/remote/shell-update/check") == 0) {
        check_updates_now(s);
        pthread_mutex_lock(&s->mu); s->pending_shell_cmd = 1; s->state_ver++; pthread_mutex_unlock(&s->mu);
        sse_broadcast(s, "shell-update-check");
        send_json(fd, 200, "{\"ok\":true}");
    } else if (strcmp(method, "POST") == 0 && strcmp(raw_path, "/api/remote/shell-update/apply") == 0) {
        pthread_mutex_lock(&s->mu); s->pending_shell_cmd = 2; s->state_ver++; pthread_mutex_unlock(&s->mu);
        sse_broadcast(s, "shell-update-apply");
        send_json(fd, 200, "{\"ok\":true}");
    } else if (strcmp(method, "POST") == 0 && strcmp(raw_path, "/api/update/check") == 0) {
        check_updates_now(s);
        send_json(fd, 200, "{\"ok\":true}");
    } else if (strcmp(method, "POST") == 0 && strcmp(raw_path, "/api/voice/chat") == 0) {
        handle_voice_chat(s, fd, body);
    } else if (strcmp(method, "GET") == 0 && strcmp(raw_path, "/api/showflow") == 0) {
        pthread_mutex_lock(&s->mu);
        char *j = wf_ext_build_showflow_json(&s->ext);
        pthread_mutex_unlock(&s->mu);
        if (j) { send_json(fd, 200, j); free(j); } else send_json(fd, 500, "{\"configured\":false}");
    } else if (strcmp(method, "GET") == 0 && strcmp(raw_path, "/api/notes") == 0) {
        pthread_mutex_lock(&s->mu);
        char *j = wf_ext_build_notes_json(&s->ext);
        pthread_mutex_unlock(&s->mu);
        if (j) { send_json(fd, 200, j); free(j); } else send_json(fd, 200, "[]");
    } else if (strcmp(method, "POST") == 0 && strcmp(raw_path, "/api/notes") == 0) {
        char id[48] = {0}, title[128] = {0}, nb[2048] = {0};
        wf_json_get_str(body, "id", id, sizeof(id));
        wf_json_get_str(body, "title", title, sizeof(title));
        wf_json_get_str(body, "body", nb, sizeof(nb));
        pthread_mutex_lock(&s->mu);
        wf_ext_upsert_note(&s->ext, id, title, nb);
        s->state_ver++;
        pthread_mutex_unlock(&s->mu);
        sse_broadcast(s, "notes");
        send_json(fd, 200, "{\"ok\":true}");
    } else if (strcmp(method, "POST") == 0 && strcmp(raw_path, "/api/notes/delete") == 0) {
        char id[48] = {0};
        wf_json_get_str(body, "id", id, sizeof(id));
        pthread_mutex_lock(&s->mu);
        wf_ext_delete_note(&s->ext, id);
        s->state_ver++;
        pthread_mutex_unlock(&s->mu);
        sse_broadcast(s, "notes");
        send_json(fd, 200, "{\"ok\":true}");
    } else if (strcmp(method, "POST") == 0 && strcmp(raw_path, "/api/device-timer") == 0) {
        char id[48] = {0}; bool clr = false, on = false; double mins = 0, secs = 0, at = 0;
        wf_json_get_str(body, "id", id, sizeof(id));
        wf_json_get_bool(body, "clear", &clr);
        wf_json_get_bool(body, "on", &on);
        pthread_mutex_lock(&s->mu);
        if (clr) {
            wf_ext_clear_timer(&s->ext, id);
            s->state_ver++;
            pthread_mutex_unlock(&s->mu);
            sse_broadcast(s, "timer");
            send_json(fd, 200, "{\"ok\":true,\"timer\":null}");
        } else {
            int64_t now_ms = (int64_t)time(NULL) * 1000LL;
            int64_t at_ms = 0;
            if (wf_json_get_num(body, "at", &at)) at_ms = (int64_t)at;
            else if (wf_json_get_num(body, "seconds", &secs)) at_ms = now_ms + (int64_t)(secs * 1000.0);
            else if (wf_json_get_num(body, "minutes", &mins)) at_ms = now_ms + (int64_t)(mins * 60000.0);
            if (at_ms <= now_ms || at_ms - now_ms > 24LL * 3600LL * 1000LL) {
                pthread_mutex_unlock(&s->mu);
                send_json(fd, 400, "{\"ok\":false,\"error\":\"timer must be 1s..24h\"}");
            } else {
                wf_ext_set_timer(&s->ext, id, at_ms, on);
                s->state_ver++;
                log_event_locked(s, "Device timer scheduled");
                pthread_mutex_unlock(&s->mu);
                sse_broadcast(s, "timer");
                send_json(fd, 200, "{\"ok\":true}");
            }
        }
    } else if (strcmp(method, "POST") == 0 && strcmp(raw_path, "/api/routine/run") == 0) {
        char id[48] = {0};
        wf_json_get_str(body, "id", id, sizeof(id));
        if (strcmp(id, "good_night") == 0 || strcmp(id, "all_lights_off") == 0) {
            for (int i = 0; i < s->device_count; i++)
                if (strcmp(s->devices[i].type, "lifx") == 0) actuate_device_power(s, i, false);
            if (strcmp(id, "good_night") == 0) {
                pthread_mutex_lock(&s->mu);
                s->night_override = true; snprintf(s->mode, sizeof(s->mode), "off"); s->state_ver++;
                save_state_locked(s);
                pthread_mutex_unlock(&s->mu);
                wf_mqtt_publish("wallportal/mode", "off", true);
            }
            sse_broadcast(s, "routine");
            send_json(fd, 200, "{\"ok\":true}");
        } else if (strcmp(id, "morning") == 0 || strcmp(id, "all_lights_on") == 0) {
            for (int i = 0; i < s->device_count; i++)
                if (strcmp(s->devices[i].type, "lifx") == 0) actuate_device_power(s, i, true);
            if (strcmp(id, "morning") == 0) {
                pthread_mutex_lock(&s->mu);
                s->night_override = false; snprintf(s->mode, sizeof(s->mode), "art"); s->state_ver++;
                save_state_locked(s);
                pthread_mutex_unlock(&s->mu);
                wf_mqtt_publish("wallportal/mode", "art", true);
            }
            sse_broadcast(s, "routine");
            send_json(fd, 200, "{\"ok\":true}");
        } else send_json(fd, 404, "{\"ok\":false,\"error\":\"unknown routine\"}");
    } else if (strcmp(method, "GET") == 0 && strcmp(raw_path, "/api/auth/status") == 0) {
        pthread_mutex_lock(&s->mu);
        bool req = wf_ext_auth_required(&s->ext);
        bool authed = wf_ext_check_cookie(&s->ext, buf);
        pthread_mutex_unlock(&s->mu);
        char out[128];
        snprintf(out, sizeof(out), "{\"required\":%s,\"authenticated\":%s}", req ? "true" : "false", authed ? "true" : "false");
        send_json(fd, 200, out);
    } else if (strcmp(method, "POST") == 0 && strcmp(raw_path, "/api/auth/login") == 0) {
        char pw[128] = {0}, tok[72] = {0};
        wf_json_get_str(body, "password", pw, sizeof(pw));
        pthread_mutex_lock(&s->mu);
        bool ok = wf_ext_login(&s->ext, pw, tok);
        pthread_mutex_unlock(&s->mu);
        if (!ok) {
            send_json(fd, 401, "{\"ok\":false,\"error\":\"wrong password\"}");
        } else {
            char resp[512];
            int n2 = snprintf(resp, sizeof(resp),
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nCache-Control: no-store\r\n"
                "Set-Cookie: wall_remote=%s; HttpOnly; Path=/; Max-Age=2592000; SameSite=Lax\r\n"
                "Content-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}", tok);
            send_all(fd, resp, (size_t)n2);
        }
    } else if (strcmp(method, "POST") == 0 && strcmp(raw_path, "/api/auth/logout") == 0) {
        pthread_mutex_lock(&s->mu);
        wf_ext_logout(&s->ext, buf);
        pthread_mutex_unlock(&s->mu);
        const char *resp = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n"
                           "Set-Cookie: wall_remote=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax\r\n"
                           "Content-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}";
        send_all(fd, resp, strlen(resp));
    } else if (strcmp(method, "POST") == 0 && strcmp(raw_path, "/api/display/info") == 0) {
        pthread_mutex_lock(&s->mu);
        wf_json_get_str(body, "wol_mac", s->ext.panel_mac, sizeof(s->ext.panel_mac));
        wf_json_get_str(body, "panel_ip", s->ext.panel_ip, sizeof(s->ext.panel_ip));
        pthread_mutex_unlock(&s->mu);
        send_json(fd, 200, "{\"ok\":true}");
    } else if (strcmp(method, "POST") == 0 && strcmp(raw_path, "/api/remote/device/wake") == 0) {
        char mac[32] = {0}, ip[64] = {0}; double pt = 9;
        wf_json_get_str(body, "mac", mac, sizeof(mac));
        wf_json_get_str(body, "ip", ip, sizeof(ip));
        wf_json_get_num(body, "port", &pt);
        pthread_mutex_lock(&s->mu);
        if (!mac[0]) snprintf(mac, sizeof(mac), "%s", s->ext.panel_mac);
        if (!ip[0]) snprintf(ip, sizeof(ip), "%s", s->ext.panel_ip);
        pthread_mutex_unlock(&s->mu);
        int sent = wf_ext_send_wol(mac, ip, (int)pt);
        char out[128]; snprintf(out, sizeof(out), "{\"ok\":%s,\"sent\":%d}", sent > 0 ? "true" : "false", sent);
        send_json(fd, 200, out);
    } else if (strcmp(method, "GET") == 0 && strcmp(raw_path, "/api/chat/telegram") == 0) {
        char *j = wf_ext_fetch_telegram(&s->ext); send_json(fd, 200, j); free(j);
    } else if (strcmp(method, "POST") == 0 && strcmp(raw_path, "/api/chat/telegram") == 0) {
        char txt[2048] = {0}, err[64] = {0}; wf_json_get_str(body, "text", txt, sizeof(txt));
        bool ok = wf_ext_send_telegram(&s->ext, txt, err, sizeof(err));
        char out[192]; snprintf(out, sizeof(out), "{\"ok\":%s,\"error\":\"%s\"}", ok ? "true" : "false", err);
        send_json(fd, 200, out);
    } else if (strcmp(method, "GET") == 0 && strcmp(raw_path, "/api/chat/discord") == 0) {
        char *j = wf_ext_fetch_discord(&s->ext); send_json(fd, 200, j); free(j);
    } else if (strcmp(method, "POST") == 0 && strcmp(raw_path, "/api/chat/discord") == 0) {
        char txt[2048] = {0}, err[64] = {0}; wf_json_get_str(body, "text", txt, sizeof(txt));
        bool ok = wf_ext_send_discord(&s->ext, txt, err, sizeof(err));
        char out[192]; snprintf(out, sizeof(out), "{\"ok\":%s,\"error\":\"%s\"}", ok ? "true" : "false", err);
        send_json(fd, 200, out);
    } else if (strcmp(method, "POST") == 0 && strcmp(raw_path, "/api/art/top-up") == 0) {
        int added = wf_ext_fetch_online_art(add_art_cb, s);
        char out[128]; snprintf(out, sizeof(out), "{\"ok\":true,\"added\":%d,\"total\":%d}", added, s->art_count);
        send_json(fd, 200, out);
    } else if (strcmp(method, "POST") == 0 && (strcmp(raw_path, "/api/art/seen") == 0 || strcmp(raw_path, "/api/art/history/reset") == 0)) {
        send_json(fd, 200, "{\"ok\":true}");
    } else if (strcmp(method, "POST") == 0 && strcmp(raw_path, "/api/wifi/configure") == 0) {
        char ssid[128] = {0}, psk[128] = {0}, country[8] = "AU";
        bool ok = (form_get(body, "ssid", ssid, sizeof(ssid)) && form_get(body, "psk", psk, sizeof(psk))) ||
                  (wf_json_get_str(body, "ssid", ssid, sizeof(ssid)) && wf_json_get_str(body, "psk", psk, sizeof(psk)));
        form_get(body, "country", country, sizeof(country));
        if (!ok || !ssid[0]) {
            send_json(fd, 400, "{\"ok\":false,\"error\":\"ssid and psk required\"}");
        } else {
            mkdir("/data", 0755); mkdir("/data/wifi", 0700);
            FILE *f = fopen("/data/wifi/wpa_supplicant.conf.tmp", "w");
            if (f) {
                fprintf(f, "ctrl_interface=/var/run/wpa_supplicant\nupdate_config=1\ncountry=%s\n\n"
                           "network={\n\tssid=\"%s\"\n\tpsk=\"%s\"\n}\n", country, ssid, psk);
                fclose(f);
                chmod("/data/wifi/wpa_supplicant.conf.tmp", 0600);
                rename("/data/wifi/wpa_supplicant.conf.tmp", "/data/wifi/wpa_supplicant.conf");
                unlink("/run/wallfish-onboarding");
                (void)system("/etc/init.d/S45network restart >/dev/null 2>&1 &");
                send_http(fd, 200, "text/html",
                    "<html><body style='background:#0b1220;color:#fff;font:16px sans-serif;padding:40px'>"
                    "<h2>Wi-Fi saved to /data</h2><p>Connecting now. <a href=/ style='color:#7cc8ff'>Open Console</a></p></body></html>", 174);
            } else send_json(fd, 500, "{\"ok\":false,\"error\":\"write failed\"}");
        }
    } else if (strcmp(method, "POST") == 0 && strcmp(raw_path, "/api/ssh/key") == 0) {
        char key[1024] = {0};
        if (!form_get(body, "key", key, sizeof(key))) wf_json_get_str(body, "key", key, sizeof(key));
        if (strncmp(key, "ssh-", 4) != 0) {
            send_json(fd, 400, "{\"ok\":false,\"error\":\"invalid ssh key\"}");
        } else {
            mkdir("/data", 0755); mkdir("/data/ssh", 0700);
            FILE *f = fopen("/data/ssh/authorized_keys", "a");
            if (f) {
                fprintf(f, "%s\n", key);
                fclose(f);
                chmod("/data/ssh/authorized_keys", 0600);
                mkdir("/root/.ssh", 0700);
                unlink("/root/.ssh/authorized_keys");
                (void)symlink("/data/ssh/authorized_keys", "/root/.ssh/authorized_keys");
                send_json(fd, 200, "{\"ok\":true}");
            } else send_json(fd, 500, "{\"ok\":false}");
        }
    } else {
        send_json(fd, 404, "{\"ok\":false,\"error\":\"not found\"}");
    }

    close(fd);
    return NULL;
}

/* ---- Blood FFI surface ---- */
uint64_t wf_srv_start(int32_t default_port) {
    signal(SIGPIPE, SIG_IGN);
    Server *s = calloc(1, sizeof(Server));
    if (!s) return 0;
    pthread_mutex_init(&s->mu, NULL);
    pthread_mutex_init(&s->sse_mu, NULL);
    g_srv = s;

    const char *env_p = getenv("PORT");
    s->port = (env_p && *env_p) ? atoi(env_p) : default_port;
    if (s->port <= 0) s->port = 8099;

    snprintf(s->mode, sizeof(s->mode), "art");
    s->presence = true;
    s->idle_seconds = 120;
    s->art_interval_seconds = 15;
    s->brightness_pct = 100;
    s->boot_ms = s->mode_since_ms = s->last_touch_ms = mono_ms();

    const char *sf = getenv("PORTAL_STATE_FILE");
    snprintf(s->state_file, sizeof(s->state_file), "%s",
             (sf && *sf) ? sf : (access("/data", W_OK) == 0 ? "/data/config/portal-state.json" : "/tmp/wallfish-portal-state.json"));
    const char *ad = getenv("ART_DIR");
    snprintf(s->art_dir, sizeof(s->art_dir), "%s", (ad && *ad) ? ad : "/data/cache/local-art");
    snprintf(s->cache_dir, sizeof(s->cache_dir), "%s",
             access("/data", W_OK) == 0 ? "/data/cache/art" : "/tmp/wallfish-art-cache");
    const char *mh = getenv("MQTT_HOST");
    if (mh && *mh) snprintf(s->mqtt_host, sizeof(s->mqtt_host), "%s", mh);
    const char *mp = getenv("MQTT_PORT");
    s->mqtt_port = (mp && *mp) ? atoi(mp) : 1883;
    const char *uu = getenv("WALL_UPDATE_URL");
    snprintf(s->update_url, sizeof(s->update_url), "%s",
             (uu && *uu) ? uu : "https://github.com/PylotLight/wallfish/releases/latest/download/manifest.json");

    mkdir("/data/config", 0755);
    mkdir(s->cache_dir, 0755);
    wf_ext_init(&s->ext, s->state_file);
    parse_portal_config(s);
    load_state_file(s);
    init_art_reservoir(s);

    if (s->mqtt_host[0]) {
        wf_mqtt_start(s->mqtt_host, s->mqtt_port, on_mqtt_msg);
        wf_mqtt_subscribe(s->presence_topic);
        wf_mqtt_subscribe("kiosk/sim/living_temp");
        for (int i = 0; i < s->device_count; i++) {
            if (s->devices[i].state_topic[0]) wf_mqtt_subscribe(s->devices[i].state_topic);
            /* LIFX command topics: glowfish/kiosk publish ON/OFF here
               (old TS portal's contract — dispatch in on_mqtt_msg). */
            if (strcmp(s->devices[i].type, "lifx") == 0 && s->devices[i].command_topic[0])
                wf_mqtt_subscribe(s->devices[i].command_topic);
        }
    }

    int fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0) { free(s); return 0; }
    int opt = 1;
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &opt, sizeof(opt));
    struct sockaddr_in addr = {0};
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = INADDR_ANY;
    addr.sin_port = htons((uint16_t)s->port);
    if (bind(fd, (struct sockaddr *)&addr, sizeof(addr)) < 0 || listen(fd, 32) < 0) {
        fprintf(stderr, "wallfish-server: bind/listen :%d failed: %s\n", s->port, strerror(errno));
        close(fd); free(s); return 0;
    }
    s->listen_fd = fd;
    s->running = true;

    pthread_t th;
    pthread_create(&th, NULL, bg_worker, s);
    pthread_detach(th);

    fprintf(stderr, "wallfish-server v%s (Blood 0.0.21 native) listening on :%d (devices=%d art=%d)\n",
            WF_VERSION, s->port, s->device_count, s->art_count);
    fflush(stderr);
    return (uint64_t)(uintptr_t)s;
}

uint32_t wf_srv_tick(uint64_t handle) {
    Server *s = (Server *)(uintptr_t)handle;
    if (!s || !s->running) return 0;
    struct sockaddr_in cli;
    socklen_t clen = sizeof(cli);
    int cfd = accept(s->listen_fd, (struct sockaddr *)&cli, &clen);
    if (cfd < 0) {
        if (errno == EINTR) return 1;
        usleep(10000);
        return 1;
    }
    ClientArg *ca = malloc(sizeof(ClientArg));
    if (!ca) { close(cfd); return 1; }
    ca->srv = s;
    ca->fd = cfd;
    pthread_attr_t attr;
    pthread_attr_init(&attr);
    pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
    pthread_attr_setstacksize(&attr, 256 * 1024);
    pthread_t th;
    if (pthread_create(&th, &attr, client_thread, ca) != 0) {
        free(ca); close(cfd);
    }
    pthread_attr_destroy(&attr);
    return 1;
}

void wf_srv_stop(uint64_t handle) {
    Server *s = (Server *)(uintptr_t)handle;
    if (!s) return;
    s->running = false;
    close(s->listen_fd);
    free(s);
}
