#ifndef WF_PROTO_H
#define WF_PROTO_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/* ---- LIFX LAN UDP 56700 ---- */
typedef struct {
    bool reachable;
    bool on;
    int brightness_pct;
    int kelvin;
    int hue;
    int sat;
    char label[48];
} WfLifxState;

bool wf_lifx_get_color(const char *ip, const char *serial_hex, WfLifxState *out);
bool wf_lifx_set_power(const char *ip, const char *serial_hex, bool on);
bool wf_lifx_set_color(const char *ip, const char *serial_hex, int brightness_pct, int kelvin);

/* ---- WF-RAC ("beaver" / Smart M-Air) HTTP :51443 ---- */
typedef struct {
    bool reachable;
    bool operation;
    char mode[16];      /* auto | dry | cool | fan | heat */
    double preset_temp;
    double indoor_temp;
    double outdoor_temp;
    bool has_indoor;
    bool has_outdoor;
    char fan[16];       /* auto | 1 | 2 | 3 | 4 */
    uint8_t recv_state[18];
} WfWfracState;

bool wf_wfrac_status(const char *ip, const char *aircon_id, WfWfracState *out);
bool wf_wfrac_set(const char *ip, const char *aircon_id,
                  int set_op, bool op, const char *mode,
                  int set_temp, double temp_c, const char *fan,
                  WfWfracState *out);

/* ---- MQTT 3.1.1 client ---- */
typedef void (*WfMqttMsgCb)(const char *topic, const char *payload);
void wf_mqtt_start(const char *host, int port, WfMqttMsgCb on_msg);
bool wf_mqtt_connected(void);
bool wf_mqtt_publish(const char *topic, const char *payload, bool retain);
void wf_mqtt_subscribe(const char *topic);

#endif
