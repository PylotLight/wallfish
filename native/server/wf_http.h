#ifndef WF_HTTP_H
#define WF_HTTP_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct {
    int status;
    char *body;
    size_t body_len;
    char content_type[128];
} WfHttpResp;

/* Perform HTTP or HTTPS GET/POST request (follows up to 4 redirects, handles chunked transfer).
 * Caller must free resp->body via wf_http_resp_free(). Returns 0 on transport success (check resp->status). */
int wf_http_request(const char *method, const char *url,
                    const char *content_type, const char *req_body, size_t req_len,
                    const char *extra_headers, int timeout_sec,
                    size_t max_bytes, WfHttpResp *out);

void wf_http_resp_free(WfHttpResp *r);

/* Compute lowercase hex SHA-256 of memory buffer (out_hex must be >= 65 bytes). */
void wf_sha256_hex(const uint8_t *data, size_t len, char out_hex[65]);

/* URL helpers */
void wf_url_decode(const char *in, char *out, size_t out_sz);
void wf_url_encode(const char *in, char *out, size_t out_sz);

/* JSON helpers (minimal, zero-dependency, safe bounds) */
void wf_json_escape(const char *in, char *out, size_t out_sz);
bool wf_json_get_str(const char *json, const char *key, char *out, size_t out_sz);
bool wf_json_get_num(const char *json, const char *key, double *out);
bool wf_json_get_bool(const char *json, const char *key, bool *out);

/* Base64 encode/decode */
size_t wf_b64_encode(const uint8_t *in, size_t len, char *out, size_t out_sz);
size_t wf_b64_decode(const char *in, uint8_t *out, size_t out_sz);

#endif
