#define _GNU_SOURCE
#include "lifx_mqtt_wfrac.h"
#include "wf_http.h"

#include <arpa/inet.h>
#include <errno.h>
#include <math.h>
#include <netdb.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>

/* ============================================================================
 * 1. LIFX LAN UDP 56700 (GetColor 101 -> LightState 107, SetLightPower 117, SetColor 102)
 * ============================================================================ */
static uint32_t g_lifx_src = 0x57463031u;
static uint8_t  g_lifx_seq = 1u;

static void hex_to_6(const char *hex, uint8_t out[6]) {
    memset(out, 0, 6);
    if (!hex) return;
    for (int i = 0; i < 6 && hex[i * 2] && hex[i * 2 + 1]; i++) {
        char b[3] = { hex[i * 2], hex[i * 2 + 1], 0 };
        out[i] = (uint8_t)strtoul(b, NULL, 16);
    }
}

static size_t lifx_build(uint8_t *buf, uint16_t type, const uint8_t *payload, size_t plen,
                         const char *serial_hex, bool ack, uint8_t seq) {
    size_t sz = 36 + plen;
    memset(buf, 0, sz);
    buf[0] = (uint8_t)(sz & 0xFF);
    buf[1] = (uint8_t)((sz >> 8) & 0xFF);
    uint16_t proto = (uint16_t)(1024 | (1 << 12));
    buf[2] = (uint8_t)(proto & 0xFF);
    buf[3] = (uint8_t)((proto >> 8) & 0xFF);
    memcpy(buf + 4, &g_lifx_src, 4);
    hex_to_6(serial_hex, buf + 8);
    buf[22] = ack ? 0x02 : 0x00;
    buf[23] = seq;
    buf[32] = (uint8_t)(type & 0xFF);
    buf[33] = (uint8_t)((type >> 8) & 0xFF);
    if (payload && plen > 0) memcpy(buf + 36, payload, plen);
    return sz;
}

static int lifx_exchange(const char *ip, const uint8_t *pkt, size_t plen,
                         uint16_t expect_type, uint8_t *rx, size_t rx_cap, size_t *rx_len) {
    int fd = socket(AF_INET, SOCK_DGRAM, 0);
    if (fd < 0) return -1;
    struct timeval tv = { .tv_sec = 1, .tv_usec = 500000 };
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));

    struct sockaddr_in dst = {0};
    dst.sin_family = AF_INET;
    dst.sin_port = htons(56700);
    if (inet_pton(AF_INET, ip, &dst.sin_addr) != 1) { close(fd); return -1; }

    for (int attempt = 0; attempt < 2; attempt++) {
        if (sendto(fd, pkt, plen, 0, (struct sockaddr *)&dst, sizeof(dst)) < 0) {
            close(fd); return -1;
        }
        for (int tries = 0; tries < 4; tries++) {
            ssize_t n = recvfrom(fd, rx, rx_cap, 0, NULL, NULL);
            if (n < 36) break;
            uint16_t t = (uint16_t)(rx[32] | ((uint16_t)rx[33] << 8));
            if (t == expect_type) {
                if (rx_len) *rx_len = (size_t)n;
                close(fd);
                return 0;
            }
        }
    }
    close(fd);
    return -1;
}

bool wf_lifx_get_color(const char *ip, const char *serial_hex, WfLifxState *out) {
    uint8_t pkt[64], rx[256];
    size_t rx_len = 0;
    uint8_t seq = ++g_lifx_seq;
    size_t sz = lifx_build(pkt, 101, NULL, 0, serial_hex, false, seq);
    if (lifx_exchange(ip, pkt, sz, 107, rx, sizeof(rx), &rx_len) != 0 || rx_len < 36 + 52) {
        out->reachable = false;
        return false;
    }
    const uint8_t *p = rx + 36;
    uint16_t hue = (uint16_t)(p[0] | (p[1] << 8));
    uint16_t sat = (uint16_t)(p[2] | (p[3] << 8));
    uint16_t bri = (uint16_t)(p[4] | (p[5] << 8));
    uint16_t kel = (uint16_t)(p[6] | (p[7] << 8));
    uint16_t pwr = (uint16_t)(p[10] | (p[11] << 8));
    out->reachable = true;
    out->on = pwr > 0;
    out->hue = hue;
    out->sat = sat;
    out->brightness_pct = (int)lround((double)bri * 100.0 / 65535.0);
    out->kelvin = kel ? kel : 2700;
    memcpy(out->label, p + 12, 32);
    out->label[32] = '\0';
    return true;
}

bool wf_lifx_set_power(const char *ip, const char *serial_hex, bool on) {
    uint8_t payload[6] = {0};
    uint16_t lvl = on ? 65535u : 0u;
    uint32_t dur = 250u;
    payload[0] = (uint8_t)(lvl & 0xFF);
    payload[1] = (uint8_t)((lvl >> 8) & 0xFF);
    memcpy(payload + 2, &dur, 4);
    uint8_t pkt[64], rx[128];
    size_t sz = lifx_build(pkt, 117, payload, sizeof(payload), serial_hex, true, ++g_lifx_seq);
    return lifx_exchange(ip, pkt, sz, 45, rx, sizeof(rx), NULL) == 0;
}

bool wf_lifx_set_color(const char *ip, const char *serial_hex, int brightness_pct, int kelvin) {
    if (brightness_pct < 1) brightness_pct = 1;
    if (brightness_pct > 100) brightness_pct = 100;
    if (kelvin < 1500) kelvin = 1500;
    if (kelvin > 9000) kelvin = 9000;
    uint16_t bri = (uint16_t)lround((double)brightness_pct * 65535.0 / 100.0);
    uint16_t kel = (uint16_t)kelvin;
    uint32_t dur = 250u;
    uint8_t payload[13] = {0};
    /* byte 0 reserved, hue=0, sat=0 */
    payload[5] = (uint8_t)(bri & 0xFF);
    payload[6] = (uint8_t)((bri >> 8) & 0xFF);
    payload[7] = (uint8_t)(kel & 0xFF);
    payload[8] = (uint8_t)((kel >> 8) & 0xFF);
    memcpy(payload + 9, &dur, 4);
    uint8_t pkt[64], rx[128];
    size_t sz = lifx_build(pkt, 102, payload, sizeof(payload), serial_hex, true, ++g_lifx_seq);
    bool ok = lifx_exchange(ip, pkt, sz, 45, rx, sizeof(rx), NULL) == 0;
    if (ok) wf_lifx_set_power(ip, serial_hex, true);
    return ok;
}

/* ============================================================================
 * 2. WF-RAC ("beaver" / Smart M-Air) HTTP :51443
 * ============================================================================ */
static const float WFRAC_INDOOR_TEMP[256] = {
    -30,-30,-30,-30,-30,-30,-30,-30,-30,-30,-30,-30,-30,-30,-30,-30,
    -29,-28,-27,-26,-25,-24,-23,-22.5f,-22,-21,-20,-19.5f,-19,-18,-17.5f,-17,
    -16.5f,-16,-15,-14.5f,-14,-13.5f,-13,-12.5f,-12,-11.5f,-11,-10.5f,-10,-9.5f,-9,-8.6f,
    -8.3f,-8,-7.5f,-7,-6.5f,-6,-5.6f,-5.3f,-5,-4.5f,-4,-3.6f,-3.3f,-3,-2.6f,-2.3f,
    -2,-1.6f,-1.3f,-1,-0.5f,0,0.3f,0.6f,1,1.3f,1.6f,2,2.3f,2.6f,3,3.2f,
    3.5f,3.7f,4,4.3f,4.6f,5,5.3f,5.6f,6,6.3f,6.6f,7,7.2f,7.5f,7.7f,8,
    8.3f,8.6f,9,9.2f,9.5f,9.7f,10,10.3f,10.6f,11,11.2f,11.5f,11.7f,12,12.3f,12.6f,
    13,13.2f,13.5f,13.7f,14,14.2f,14.5f,14.7f,15,15.3f,15.6f,16,16.2f,16.5f,16.7f,17,
    17.2f,17.5f,17.7f,18,18.2f,18.5f,18.7f,19,19.2f,19.5f,19.7f,20,20.2f,20.5f,20.7f,21,
    21.2f,21.5f,21.7f,22,22.2f,22.5f,22.7f,23,23.2f,23.5f,23.7f,24,24.2f,24.5f,24.7f,25,
    25.2f,25.5f,25.7f,26,26.2f,26.5f,26.7f,27,27.2f,27.5f,27.7f,28,28.2f,28.5f,28.7f,29,
    29.2f,29.5f,29.7f,30,30.2f,30.5f,30.7f,31,31.3f,31.6f,32,32.2f,32.5f,32.7f,33,33.2f,
    33.5f,33.7f,34,34.2f,34.5f,34.7f,35,35.3f,35.6f,36,36.2f,36.5f,36.7f,37,37.2f,37.5f,
    37.7f,38,38.3f,38.6f,39,39.2f,39.5f,39.7f,40,40.3f,40.6f,41,41.2f,41.5f,41.7f,42,
    42.3f,42.6f,43,43.2f,43.5f,43.7f,44,44.3f,44.6f,45,45.3f,45.6f,46,46.2f,46.5f,46.7f,
    47,47.3f,47.6f,48,48.3f,48.6f,49,49.3f,49.6f,50,50.3f,50.6f,51,51.3f,51.6f,52
};

static const char *WFRAC_MODES[5] = { "auto", "dry", "cool", "fan", "heat" };

static uint16_t crc16_ccitt(const uint8_t *d, size_t n) {
    uint16_t crc = 0xFFFFu;
    for (size_t i = 0; i < n; i++) {
        crc ^= (uint16_t)d[i] << 8;
        for (int b = 0; b < 8; b++)
            crc = (crc & 0x8000u) ? (uint16_t)((crc << 1) ^ 0x1021u) : (uint16_t)(crc << 1);
    }
    return crc;
}

static void wfrac_encode_block(const uint8_t st[18], uint8_t blk[25]) {
    memcpy(blk, st, 18);
    blk[18] = 1;
    blk[19] = 0xFF; blk[20] = 0xFF; blk[21] = 0xFF; blk[22] = 0xFF;
    uint16_t crc = crc16_ccitt(blk, 23);
    blk[23] = (uint8_t)(crc & 0xFF);
    blk[24] = (uint8_t)((crc >> 8) & 0xFF);
}

static uint8_t fan_to_bits(const char *f) {
    if (!f || strcmp(f, "auto") == 0) return 0x07;
    if (strcmp(f, "1") == 0) return 0x00;
    if (strcmp(f, "2") == 0) return 0x01;
    if (strcmp(f, "3") == 0) return 0x02;
    if (strcmp(f, "4") == 0) return 0x06;
    return 0x07;
}

static const char *fan_from_bits(uint8_t b) {
    switch (b & 0x0F) {
        case 0x07: return "auto";
        case 0x00: return "1";
        case 0x01: return "2";
        case 0x02: return "3";
        case 0x06: return "4";
        default: return "auto";
    }
}

static int mode_to_idx(const char *m) {
    if (!m) return -1;
    for (int i = 0; i < 5; i++) if (strcmp(m, WFRAC_MODES[i]) == 0) return i;
    return -1;
}

bool wf_wfrac_status(const char *ip, const char *aircon_id, WfWfracState *out) {
    char url[256], body[512];
    snprintf(url, sizeof(url), "http://%s:51443/beaver/command/getAirconStat", ip);
    snprintf(body, sizeof(body),
        "{\"apiVer\":\"1.0\",\"command\":\"getAirconStat\",\"deviceId\":\"wall-portal-wfrac\","
        "\"operatorId\":\"wall-portal-op\",\"timestamp\":%ld,\"contents\":{\"airconId\":\"%s\"}}",
        (long)time(NULL), aircon_id);

    WfHttpResp resp;
    if (wf_http_request("POST", url, "application/json", body, strlen(body),
                        "User-Agent: okhttp/5.1.0\r\n", 5, 65536, &resp) != 0) {
        out->reachable = false;
        return false;
    }
    double res_code = -1;
    char stat_b64[512] = {0};
    bool ok = (resp.status == 200) && wf_json_get_num(resp.body, "result", &res_code) &&
              ((int)res_code == 0) && wf_json_get_str(resp.body, "airconStat", stat_b64, sizeof(stat_b64));
    wf_http_resp_free(&resp);
    if (!ok) { out->reachable = false; return false; }

    uint8_t raw[384];
    size_t rlen = wf_b64_decode(stat_b64, raw, sizeof(raw));
    if (rlen < 25) { out->reachable = false; return false; }
    size_t rx_start = (size_t)raw[18] * 4 + 21;
    if (rx_start + 19 > rlen) { out->reachable = false; return false; }
    const uint8_t *st = raw + rx_start;
    memcpy(out->recv_state, st, 18);

    out->reachable = true;
    out->operation = (st[2] & 0x03) == 1;
    int midx = (st[2] & 0x3C) >> 2;
    snprintf(out->mode, sizeof(out->mode), "%s", (midx >= 0 && midx < 5) ? WFRAC_MODES[midx] : "auto");
    out->preset_temp = (double)st[4] / 2.0;
    snprintf(out->fan, sizeof(out->fan), "%s", fan_from_bits(st[3]));

    int indoor_raw = st[5];
    int rx_seg = raw[rx_start + 18];
    out->has_outdoor = false;
    for (int i = 0; i < rx_seg; i++) {
        size_t o = rx_start + 19 + (size_t)i * 4;
        if (o + 4 > rlen) break;
        if (raw[o] == 0x80 && raw[o + 1] == 0x20) indoor_raw = raw[o + 2];
    }
    out->has_indoor = true;
    out->indoor_temp = WFRAC_INDOOR_TEMP[indoor_raw & 0xFF];
    return true;
}

bool wf_wfrac_set(const char *ip, const char *aircon_id,
                  int set_op, bool op, const char *mode,
                  int set_temp, double temp_c, const char *fan,
                  WfWfracState *out) {
    WfWfracState cur = {0};
    if (!wf_wfrac_status(ip, aircon_id, &cur)) return false;

    const uint8_t *recv = cur.recv_state;
    uint8_t cmd[18] = {0};
    int midx = mode ? mode_to_idx(mode) : ((recv[2] & 0x3C) >> 2);
    if (midx < 0) midx = 0;
    bool on = set_op ? op : ((recv[2] & 0x03) == 1);
    uint8_t fbits = fan ? fan_to_bits(fan) : (recv[3] & 0x0F);
    double preset = set_temp ? temp_c : ((double)recv[4] / 2.0);
    if (preset < 18.0) preset = 18.0;
    if (preset > 30.0) preset = 30.0;

    cmd[2] = (uint8_t)((recv[2] & 0x40) | 0x80 | 0x20 | (midx << 2) | 0x02 | (on ? 1 : 0));
    cmd[3] = (uint8_t)((recv[3] & 0x30) | 0x80 | 0x08 | fbits);
    cmd[4] = (uint8_t)(0x80 | (int)lround(preset * 2.0));
    cmd[5] = 0xFF;
    if (recv[8] & 0x08) cmd[8] |= 0x08;

    int model_raw = recv[0] & 0x7F;
    int mgrp = (model_raw == 5) ? 0 : ((model_raw == 3 || model_raw == 4 || model_raw == 6) ? 2 : (model_raw <= 2 ? model_raw : -1));
    int wind_lr = ((recv[12] & 0x03) == 1) ? 0 : ((recv[11] & 0x1F) + 1);
    if (wind_lr < 0 || wind_lr > 7) wind_lr = 0;
    static const uint8_t LR12[8] = { 3, 2, 2, 2, 2, 2, 2, 2 };
    static const uint8_t LR11[8] = { 16, 16, 17, 18, 19, 20, 21, 22 };
    cmd[11] |= LR11[wind_lr];
    cmd[12] |= LR12[wind_lr];
    cmd[12] |= ((recv[12] & 0x0C) == 0x04) ? 12 : 8;
    if (mgrp == 1 && (recv[10] & 0x01)) cmd[10] |= 1;
    if (mgrp == 1 || mgrp == 2) {
        if (recv[10] & 0x04) cmd[10] |= 4;
        cmd[12] |= (recv[15] & 0x01) ? 144 : 128;
    }

    uint8_t echo[18] = {0};
    echo[0] = (uint8_t)model_raw;
    echo[5] = 0xFF;
    if (on) echo[2] |= 0x01;
    echo[2] |= (uint8_t)(midx * 4);
    echo[3] |= fbits;
    if ((recv[2] & 0xC0) == 0x40) echo[2] |= 64;
    else echo[3] |= (recv[3] & 0xF0);
    if (wind_lr == 0) echo[12] |= 1;
    else echo[11] |= (uint8_t)(wind_lr - 1);
    echo[4] = (uint8_t)lround(preset * 2.0);
    if ((recv[12] & 0x0C) == 0x04) echo[12] |= 4;
    if (recv[8] & 0x08) echo[8] |= 8;
    if (mgrp == 1 && (recv[10] & 0x01)) echo[10] |= 1;
    if (mgrp == 1 || mgrp == 2) echo[12] |= (recv[15] & 0x01) ? 144 : 128;

    uint8_t blob[50];
    wfrac_encode_block(cmd, blob);
    wfrac_encode_block(echo, blob + 25);
    char b64[128];
    wf_b64_encode(blob, 50, b64, sizeof(b64));

    usleep(1100 * 1000); /* single-threaded module throttle */
    char url[256], body[768];
    snprintf(url, sizeof(url), "http://%s:51443/beaver/command/setAirconStat", ip);
    snprintf(body, sizeof(body),
        "{\"apiVer\":\"2.0\",\"command\":\"setAirconStat\",\"deviceId\":\"wall-portal-wfrac\","
        "\"operatorId\":\"%s\",\"timestamp\":%ld,\"opemode\":0,"
        "\"contents\":{\"airconId\":\"%s\",\"airconStat\":\"%s\"}}",
        aircon_id, (long)time(NULL), aircon_id, b64);

    WfHttpResp resp;
    if (wf_http_request("POST", url, "application/json", body, strlen(body),
                        "User-Agent: okhttp/5.1.0\r\n", 8, 65536, &resp) != 0) return false;
    double res_code = -1;
    bool ok = (resp.status == 200) && wf_json_get_num(resp.body, "result", &res_code) && ((int)res_code == 0);
    wf_http_resp_free(&resp);
    if (!ok) return false;

    usleep(1100 * 1000);
    return wf_wfrac_status(ip, aircon_id, out);
}

/* ============================================================================
 * 3. Minimal MQTT 3.1.1 TCP client
 * ============================================================================ */
static char g_mqtt_host[128] = {0};
static int  g_mqtt_port = 1883;
static int  g_mqtt_fd = -1;
static volatile bool g_mqtt_ok = false;
static WfMqttMsgCb g_mqtt_cb = NULL;
static pthread_mutex_t g_mqtt_mu = PTHREAD_MUTEX_INITIALIZER;
static char g_subs[32][128];
static int  g_sub_count = 0;
static uint16_t g_mqtt_pkt_id = 1;

static int mqtt_write_all(int fd, const uint8_t *buf, size_t n) {
    size_t sent = 0;
    while (sent < n) {
        ssize_t w = send(fd, buf + sent, n - sent, MSG_NOSIGNAL);
        if (w <= 0) return -1;
        sent += (size_t)w;
    }
    return 0;
}

static size_t mqtt_enc_len(uint8_t *dst, size_t x) {
    size_t i = 0;
    do {
        uint8_t b = (uint8_t)(x % 128);
        x /= 128;
        if (x > 0) b |= 0x80;
        dst[i++] = b;
    } while (x > 0 && i < 4);
    return i;
}

static void mqtt_send_sub_locked(int fd, const char *topic) {
    size_t tlen = strlen(topic);
    uint8_t pkt[256];
    size_t rem = 2 + 2 + tlen + 1;
    if (rem + 6 > sizeof(pkt)) return;
    size_t p = 0;
    pkt[p++] = 0x82;
    p += mqtt_enc_len(pkt + p, rem);
    uint16_t id = ++g_mqtt_pkt_id;
    pkt[p++] = (uint8_t)(id >> 8); pkt[p++] = (uint8_t)(id & 0xFF);
    pkt[p++] = (uint8_t)(tlen >> 8); pkt[p++] = (uint8_t)(tlen & 0xFF);
    memcpy(pkt + p, topic, tlen); p += tlen;
    pkt[p++] = 0x00;
    mqtt_write_all(fd, pkt, p);
}

void wf_mqtt_subscribe(const char *topic) {
    if (!topic || !*topic) return;
    pthread_mutex_lock(&g_mqtt_mu);
    for (int i = 0; i < g_sub_count; i++) {
        if (strcmp(g_subs[i], topic) == 0) { pthread_mutex_unlock(&g_mqtt_mu); return; }
    }
    if (g_sub_count < 32) {
        snprintf(g_subs[g_sub_count++], 128, "%s", topic);
        if (g_mqtt_fd >= 0 && g_mqtt_ok) mqtt_send_sub_locked(g_mqtt_fd, topic);
    }
    pthread_mutex_unlock(&g_mqtt_mu);
}

bool wf_mqtt_connected(void) { return g_mqtt_ok; }

bool wf_mqtt_publish(const char *topic, const char *payload, bool retain) {
    if (!topic || !payload) return false;
    pthread_mutex_lock(&g_mqtt_mu);
    if (g_mqtt_fd < 0 || !g_mqtt_ok) {
        pthread_mutex_unlock(&g_mqtt_mu);
        return false;
    }
    size_t tlen = strlen(topic), plen = strlen(payload);
    size_t rem = 2 + tlen + plen;
    uint8_t *pkt = malloc(rem + 8);
    if (!pkt) { pthread_mutex_unlock(&g_mqtt_mu); return false; }
    size_t p = 0;
    pkt[p++] = retain ? 0x31 : 0x30;
    p += mqtt_enc_len(pkt + p, rem);
    pkt[p++] = (uint8_t)(tlen >> 8); pkt[p++] = (uint8_t)(tlen & 0xFF);
    memcpy(pkt + p, topic, tlen); p += tlen;
    memcpy(pkt + p, payload, plen); p += plen;
    bool ok = mqtt_write_all(g_mqtt_fd, pkt, p) == 0;
    free(pkt);
    pthread_mutex_unlock(&g_mqtt_mu);
    return ok;
}

static void *mqtt_thread(void *arg) {
    (void)arg;
    for (;;) {
        if (!g_mqtt_host[0]) { sleep(5); continue; }
        char ps[16];
        snprintf(ps, sizeof(ps), "%d", g_mqtt_port);
        struct addrinfo hints = {0}, *res = NULL;
        hints.ai_family = AF_UNSPEC;
        hints.ai_socktype = SOCK_STREAM;
        if (getaddrinfo(g_mqtt_host, ps, &hints, &res) != 0 || !res) { sleep(5); continue; }

        int fd = -1;
        for (struct addrinfo *ai = res; ai; ai = ai->ai_next) {
            fd = socket(ai->ai_family, ai->ai_socktype, ai->ai_protocol);
            if (fd < 0) continue;
            struct timeval tv = { .tv_sec = 5, .tv_usec = 0 };
            setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
            setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));
            if (connect(fd, ai->ai_addr, ai->ai_addrlen) == 0) break;
            close(fd); fd = -1;
        }
        freeaddrinfo(res);
        if (fd < 0) { sleep(5); continue; }
        fprintf(stderr, "[wf-mqtt] connected fd=%d\n", fd);

        /* Send CONNECT (MQTT 3.1.1, clean session, keepalive 30s). Unique
           client id per process: mosquitto drops the older connection when
           two clients share an id, so a fixed id churns between instances. */
        char cid[32];
        snprintf(cid, sizeof(cid), "wallfish-native-%d", (int)getpid());
        size_t clen = strlen(cid);
        uint8_t conn[64];
        size_t p = 0;
        conn[p++] = 0x10;
        conn[p++] = (uint8_t)(10 + 2 + clen);
        conn[p++] = 0; conn[p++] = 4; memcpy(conn + p, "MQTT", 4); p += 4;
        conn[p++] = 4;    /* level 3.1.1 */
        conn[p++] = 0x02; /* clean session */
        conn[p++] = 0; conn[p++] = 30;
        conn[p++] = 0; conn[p++] = (uint8_t)clen;
        memcpy(conn + p, cid, clen); p += clen;
        if (mqtt_write_all(fd, conn, p) != 0) { close(fd); sleep(5); continue; }

        uint8_t ack[4];
        if (recv(fd, ack, 4, MSG_WAITALL) != 4 || ack[0] != 0x20 || ack[3] != 0) {
            fprintf(stderr, "[wf-mqtt] connack bad (%d bytes, %02x %02x %02x %02x)\n",
                    4, ack[0], ack[1], ack[2], ack[3]);
            close(fd); sleep(5); continue;
        }
        fprintf(stderr, "[wf-mqtt] connack ok\n");

        pthread_mutex_lock(&g_mqtt_mu);
        g_mqtt_fd = fd;
        g_mqtt_ok = true;
        for (int i = 0; i < g_sub_count; i++) mqtt_send_sub_locked(fd, g_subs[i]);
        pthread_mutex_unlock(&g_mqtt_mu);

        time_t last_ping = time(NULL);
        for (;;) {
            uint8_t h = 0;
            ssize_t n = recv(fd, &h, 1, 0);
            if (n == 0) { fprintf(stderr, "[wf-mqtt] drop: peer closed fd=%d\n", fd); break; }
            if (n < 0) {
                if (errno == EAGAIN || errno == EWOULDBLOCK) {
                    if (time(NULL) - last_ping >= 20) {
                        uint8_t ping[2] = { 0xC0, 0x00 };
                        pthread_mutex_lock(&g_mqtt_mu);
                        int w = mqtt_write_all(fd, ping, 2);
                        pthread_mutex_unlock(&g_mqtt_mu);
                        if (w != 0) break;
                        last_ping = time(NULL);
                    }
                    continue;
                }
                fprintf(stderr, "[wf-mqtt] drop: recv err fd=%d errno=%d\n", fd, errno);
                break;
            }
            /* Decode remaining length */
            size_t rem = 0, mul = 1;
            uint8_t rb = 0;
            do {
                if (recv(fd, &rb, 1, MSG_WAITALL) != 1) { rem = (size_t)-1; break; }
                rem += (size_t)(rb & 0x7F) * mul;
                mul *= 128;
            } while ((rb & 0x80) && mul <= 128 * 128 * 128);
            if (rem == (size_t)-1 || rem > 65536) break;
            uint8_t *pay = rem ? malloc(rem + 1) : NULL;
            if (rem && (!pay || recv(fd, pay, rem, MSG_WAITALL) != (ssize_t)rem)) {
                free(pay); break;
            }
            if ((h & 0xF0) == 0x30 && pay && rem >= 2) {
                size_t tl = ((size_t)pay[0] << 8) | pay[1];
                size_t off = 2 + tl + ((h & 0x06) ? 2 : 0);
                if (off <= rem) {
                    char topic[256], msg[512];
                    size_t ctl = tl < sizeof(topic) - 1 ? tl : sizeof(topic) - 1;
                    memcpy(topic, pay + 2, ctl); topic[ctl] = '\0';
                    size_t ml = (rem - off) < sizeof(msg) - 1 ? (rem - off) : sizeof(msg) - 1;
                    memcpy(msg, pay + off, ml); msg[ml] = '\0';
                    if (g_mqtt_cb) g_mqtt_cb(topic, msg);
                }
            }
            free(pay);
        }
        pthread_mutex_lock(&g_mqtt_mu);
        g_mqtt_ok = false;
        g_mqtt_fd = -1;
        pthread_mutex_unlock(&g_mqtt_mu);
        close(fd);
        sleep(3);
    }
    return NULL;
}

void wf_mqtt_start(const char *host, int port, WfMqttMsgCb on_msg) {
    if (!host || !*host) return;
    snprintf(g_mqtt_host, sizeof(g_mqtt_host), "%s", host);
    g_mqtt_port = port > 0 ? port : 1883;
    g_mqtt_cb = on_msg;
    pthread_t th;
    pthread_create(&th, NULL, mqtt_thread, NULL);
    pthread_detach(th);
}
