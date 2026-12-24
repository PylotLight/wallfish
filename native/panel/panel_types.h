#ifndef WF_PANEL_TYPES_H
#define WF_PANEL_TYPES_H

#include <GLES3/gl3.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdint.h>

#define WF_PANEL_VERSION "0.3.1"
#define PANEL_MAX_DEVICES 16
#define PANEL_MAX_SCENES 8
#define PANEL_MAX_NEWS 12
#define PANEL_MAX_ART 64
#define PANEL_MAX_HITS 48

typedef struct {
    char id[48];
    char name[64];
    char type[16];
    bool on;
    bool reachable;
    int brightness_pct;
    int kelvin;
    double value;
    char mode[16];
} PanelDevice;

typedef struct {
    char id[48];
    char name[64];
} PanelScene;

typedef struct {
    char date[16];
    char label[32];
    double max_c;
    double min_c;
    int rain_pct;
} PanelForecast;

typedef struct {
    char title[160];
    char source[32];
} PanelNews;

typedef struct {
    char url[512];
    char label[96];
    bool favourite;
} PanelArt;

typedef enum {
    UI_ART = 0,          /* Rest: artwork + floating glass clock/weather/news */
    UI_OVERLAY = 1,      /* Single tap: quick glass dock over artwork */
    UI_CONTROLS = 2,     /* Full frosted-glass Controls sheet over artwork */
    UI_FORECAST = 3,     /* Frosted-glass Weather Forecast & News sheet over artwork */
    UI_SYSTEM = 4        /* Frosted-glass Status / Settings / Updates sheet over artwork */
} UiView;

typedef enum {
    ACT_NONE = 0,
    ACT_TOGGLE_DEV,
    ACT_DEV_PLUS,
    ACT_DEV_MINUS,
    ACT_SCENE,
    ACT_FAV_ART,
    ACT_PREV_ART,
    ACT_NEXT_ART,
    ACT_SET_VIEW,
    ACT_NIGHT,
    ACT_CHECK_UPDATE,
    ACT_APPLY_UPDATE,
    ACT_CLOSE
} HitAction;

typedef struct {
    float x, y, w, h;
    HitAction action;
    int param;
} HitBox;

typedef struct {
    uint8_t *rgba;
    int w, h;
    bool ready;
} PendingImage;

typedef struct {
    pthread_mutex_t mu;
    volatile bool running;
    volatile bool need_redraw;
    volatile int exit_code; /* 0 normal, 75 self-update restart */

    /* Portal connection */
    char portal_url[256];
    char update_url[256];
    bool portal_ok;
    bool onboarding;
    char server_version[32];
    char slot[24];
    char app_version[48];
    bool mqtt_connected;
    char mode[16];       /* off | art | dashboard */
    int brightness_pct;
    int art_interval_sec;
    int idle_seconds;
    bool update_available;
    char update_latest[32];
    char update_status[96];

    /* Weather */
    bool weather_valid;
    double temp_c, max_c, min_c;
    char weather_label[32];
    char weather_place[48];
    PanelForecast forecast[5];
    int forecast_count;

    /* Devices, scenes, news, art */
    PanelDevice devices[PANEL_MAX_DEVICES];
    int device_count;
    PanelScene scenes[PANEL_MAX_SCENES];
    int scene_count;
    PanelNews news[PANEL_MAX_NEWS];
    int news_count;
    PanelArt art[PANEL_MAX_ART];
    int art_count;
    int art_index;
    volatile int art_req_index;
    uint64_t last_art_switch_ms;

    /* Pending decoded artwork handed from net thread -> GL thread */
    PendingImage pending_img;

    /* Interactive UI state */
    UiView view;
    float sheet_alpha;
    float art_fade;
    int news_idx;
    char toast[96];
    uint64_t toast_until_ms;

    /* Hit boxes rebuilt during render */
    HitBox hits[PANEL_MAX_HITS];
    int hit_count;
} PanelState;

/* Renderer API (panel_render.c) */
typedef struct PanelRenderer PanelRenderer;
PanelRenderer *wf_render_create(uint32_t w, uint32_t h);
void wf_render_resize(PanelRenderer *r, uint32_t w, uint32_t h);
void wf_render_upload_art(PanelRenderer *r, const uint8_t *rgba, int w, int h);
void wf_render_frame(PanelRenderer *r, PanelState *st, uint32_t w, uint32_t h, uint64_t now_ms, bool force_live_blur);
void wf_render_destroy(PanelRenderer *r);

/* Actions dispatched from host input -> portal */
void wf_panel_dispatch_action(PanelState *st, HitAction act, int param);
uint64_t wf_panel_now_ms(void);

#endif
