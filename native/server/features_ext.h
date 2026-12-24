#ifndef WF_FEATURES_EXT_H
#define WF_FEATURES_EXT_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define MAX_NOTES 64
#define MAX_TIMERS 24
#define MAX_TOKENS 32

typedef struct {
    char id[48];
    char title[128];
    char body[2048];
    long updated;
} WfNote;

typedef struct {
    char dev_id[48];
    int64_t at_ms;
    bool on;
    bool active;
} WfDeviceTimer;

typedef struct {
    /* Showflow */
    char showflow_url[256];
    char *showflow_cal_json;
    char *showflow_grabs_json;
    char showflow_cal_err[64];
    char showflow_grabs_err[64];
    long showflow_updated;

    /* Notes */
    WfNote notes[MAX_NOTES];
    int note_count;
    char notes_file[256];

    /* Device timers */
    WfDeviceTimer timers[MAX_TIMERS];

    /* Auth */
    char remote_password[128];
    char tokens[MAX_TOKENS][72];
    int token_count;

    /* Chat */
    char tg_token[128];
    char tg_chat_id[64];
    char dc_webhook[256];
    char dc_bot_token[128];
    char dc_channel_id[64];

    /* Wake-on-LAN / Panel hardware info */
    char panel_mac[32];
    char panel_ip[64];
    bool demo_mode;
} WfExtState;

/* Init & persistence */
void wf_ext_init(WfExtState *e, const char *state_file);

/* Showflow */
void wf_ext_refresh_showflow(WfExtState *e);
char *wf_ext_build_showflow_json(WfExtState *e);

/* Notes */
void wf_ext_save_notes(WfExtState *e);
char *wf_ext_build_notes_json(WfExtState *e);
void wf_ext_upsert_note(WfExtState *e, const char *id, const char *title, const char *body);
void wf_ext_delete_note(WfExtState *e, const char *id);

/* Device Timers */
bool wf_ext_set_timer(WfExtState *e, const char *dev_id, int64_t at_ms, bool on);
void wf_ext_clear_timer(WfExtState *e, const char *dev_id);
size_t wf_ext_append_timers_json(WfExtState *e, char *buf, size_t cap);

/* Remote Auth */
bool wf_ext_auth_required(WfExtState *e);
bool wf_ext_check_cookie(WfExtState *e, const char *raw_req_hdrs);
bool wf_ext_login(WfExtState *e, const char *password, char out_token[72]);
void wf_ext_logout(WfExtState *e, const char *raw_req_hdrs);

/* Wake-on-LAN */
int wf_ext_send_wol(const char *mac_str, const char *opt_ip, int port);

/* Telegram & Discord */
bool wf_ext_send_telegram(WfExtState *e, const char *text, char *err, size_t esz);
bool wf_ext_send_discord(WfExtState *e, const char *text, char *err, size_t esz);
char *wf_ext_fetch_telegram(WfExtState *e);
char *wf_ext_fetch_discord(WfExtState *e);

/* Multi-provider Online Art scraper (Wallhaven + Wikimedia Commons + Immich) */
typedef void (*WfArtAddCb)(void *ctx, const char *url, const char *label, const char *source);
int wf_ext_fetch_online_art(WfArtAddCb cb, void *ctx);

#endif
