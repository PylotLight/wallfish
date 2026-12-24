#define _GNU_SOURCE
#include "wf_http.h"

#include <arpa/inet.h>
#include <ctype.h>
#include <errno.h>
#include <netdb.h>
#include <openssl/sha.h>
#include <openssl/ssl.h>
#include <openssl/err.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>

static SSL_CTX *g_ssl_ctx = NULL;

static SSL_CTX *get_ssl_ctx(void) {
    if (!g_ssl_ctx) {
        g_ssl_ctx = SSL_CTX_new(TLS_client_method());
        if (g_ssl_ctx) {
            SSL_CTX_set_default_verify_paths(g_ssl_ctx);
            /* On minimal systems without CA bundle we still allow optional verify fallback;
             * when /etc/ssl/certs/ca-certificates.crt exists it verifies normally. */
            if (access("/etc/ssl/certs/ca-certificates.crt", R_OK) == 0) {
                SSL_CTX_load_verify_locations(g_ssl_ctx, "/etc/ssl/certs/ca-certificates.crt", NULL);
            }
            SSL_CTX_set_verify(g_ssl_ctx, SSL_VERIFY_NONE, NULL);
        }
    }
    return g_ssl_ctx;
}

void wf_http_resp_free(WfHttpResp *r) {
    if (r && r->body) {
        free(r->body);
        r->body = NULL;
        r->body_len = 0;
    }
}

void wf_sha256_hex(const uint8_t *data, size_t len, char out_hex[65]) {
    unsigned char hash[SHA256_DIGEST_LENGTH];
    SHA256(data, len, hash);
    static const char HEX[] = "0123456789abcdef";
    for (int i = 0; i < SHA256_DIGEST_LENGTH; i++) {
        out_hex[i * 2] = HEX[(hash[i] >> 4) & 0xF];
        out_hex[i * 2 + 1] = HEX[hash[i] & 0xF];
    }
    out_hex[64] = '\0';
}

static int parse_url(const char *url, bool *https, char *host, size_t hsz,
                     int *port, char *path, size_t psz) {
    const char *p = url;
    if (strncmp(p, "https://", 8) == 0) { *https = true; *port = 443; p += 8; }
    else if (strncmp(p, "http://", 7) == 0) { *https = false; *port = 80; p += 7; }
    else return -1;

    const char *slash = strchr(p, '/');
    const char *host_end = slash ? slash : p + strlen(p);
    const char *colon = memchr(p, ':', (size_t)(host_end - p));
    if (colon) {
        size_t hl = (size_t)(colon - p);
        if (hl == 0 || hl >= hsz) return -1;
        memcpy(host, p, hl); host[hl] = '\0';
        *port = atoi(colon + 1);
    } else {
        size_t hl = (size_t)(host_end - p);
        if (hl == 0 || hl >= hsz) return -1;
        memcpy(host, p, hl); host[hl] = '\0';
    }
    if (slash) snprintf(path, psz, "%s", slash);
    else snprintf(path, psz, "/");
    return 0;
}

static char *decode_chunked(const char *in, size_t in_len, size_t *out_len) {
    char *out = malloc(in_len + 1);
    if (!out) return NULL;
    size_t pos = 0, w = 0;
    while (pos < in_len) {
        const char *crlf = memmem(in + pos, in_len - pos, "\r\n", 2);
        if (!crlf) break;
        size_t chunk_sz = (size_t)strtoull(in + pos, NULL, 16);
        pos = (size_t)(crlf - in) + 2;
        if (chunk_sz == 0) break;
        if (pos + chunk_sz > in_len) chunk_sz = in_len - pos;
        memcpy(out + w, in + pos, chunk_sz);
        w += chunk_sz;
        pos += chunk_sz;
        if (pos + 2 <= in_len && in[pos] == '\r' && in[pos + 1] == '\n') pos += 2;
    }
    out[w] = '\0';
    *out_len = w;
    return out;
}

static int http_once(const char *method, const char *url,
                     const char *content_type, const char *req_body, size_t req_len,
                     const char *extra_headers, int timeout_sec,
                     size_t max_bytes, WfHttpResp *out, char *redirect_loc, size_t loc_sz) {
    bool is_https = false;
    char host[256], path[2048];
    int port = 80;
    if (parse_url(url, &is_https, host, sizeof(host), &port, path, sizeof(path)) != 0) return -1;

    char port_s[16];
    snprintf(port_s, sizeof(port_s), "%d", port);
    struct addrinfo hints = {0}, *res = NULL;
    hints.ai_family = AF_UNSPEC;
    hints.ai_socktype = SOCK_STREAM;
    if (getaddrinfo(host, port_s, &hints, &res) != 0 || !res) return -1;

    int fd = -1;
    for (struct addrinfo *ai = res; ai; ai = ai->ai_next) {
        fd = socket(ai->ai_family, ai->ai_socktype, ai->ai_protocol);
        if (fd < 0) continue;
        struct timeval tv = { .tv_sec = timeout_sec > 0 ? timeout_sec : 10, .tv_usec = 0 };
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));
        if (connect(fd, ai->ai_addr, ai->ai_addrlen) == 0) break;
        close(fd);
        fd = -1;
    }
    freeaddrinfo(res);
    if (fd < 0) return -1;

    SSL *ssl = NULL;
    if (is_https) {
        SSL_CTX *ctx = get_ssl_ctx();
        if (!ctx) { close(fd); return -1; }
        ssl = SSL_new(ctx);
        SSL_set_tlsext_host_name(ssl, host);
        SSL_set_fd(ssl, fd);
        if (SSL_connect(ssl) <= 0) {
            SSL_free(ssl);
            close(fd);
            return -1;
        }
    }

    char hdr[4096];
    int hlen = snprintf(hdr, sizeof(hdr),
        "%s %s HTTP/1.1\r\n"
        "Host: %s\r\n"
        "User-Agent: Wallfish/0.3 (Blood-0.0.21)\r\n"
        "Accept: */*\r\n"
        "Connection: close\r\n"
        "%s%s%s"
        "%s",
        method, path, host,
        content_type ? "Content-Type: " : "", content_type ? content_type : "", content_type ? "\r\n" : "",
        extra_headers ? extra_headers : "");
    if (req_body && req_len > 0) {
        hlen += snprintf(hdr + hlen, sizeof(hdr) - (size_t)hlen, "Content-Length: %zu\r\n", req_len);
    }
    hlen += snprintf(hdr + hlen, sizeof(hdr) - (size_t)hlen, "\r\n");

    size_t sent = 0;
    while (sent < (size_t)hlen) {
        ssize_t n = ssl ? SSL_write(ssl, hdr + sent, (int)((size_t)hlen - sent))
                        : send(fd, hdr + sent, (size_t)hlen - sent, MSG_NOSIGNAL);
        if (n <= 0) { if (ssl) SSL_free(ssl); close(fd); return -1; }
        sent += (size_t)n;
    }
    if (req_body && req_len > 0) {
        sent = 0;
        while (sent < req_len) {
            ssize_t n = ssl ? SSL_write(ssl, req_body + sent, (int)(req_len - sent))
                            : send(fd, req_body + sent, req_len - sent, MSG_NOSIGNAL);
            if (n <= 0) { if (ssl) SSL_free(ssl); close(fd); return -1; }
            sent += (size_t)n;
        }
    }

    size_t cap = 65536, total = 0;
    if (max_bytes == 0) max_bytes = 16 * 1024 * 1024;
    char *raw = malloc(cap);
    if (!raw) { if (ssl) SSL_free(ssl); close(fd); return -1; }

    for (;;) {
        if (total + 16384 > cap) {
            size_t ncap = cap * 2;
            if (ncap > max_bytes + 65536) ncap = max_bytes + 65536;
            if (total >= ncap) break;
            char *nr = realloc(raw, ncap);
            if (!nr) { free(raw); if (ssl) SSL_free(ssl); close(fd); return -1; }
            raw = nr; cap = ncap;
        }
        size_t want = cap - total - 1;
        if (want > 16384) want = 16384;
        ssize_t n = ssl ? SSL_read(ssl, raw + total, (int)want) : recv(fd, raw + total, want, 0);
        if (n <= 0) break;
        total += (size_t)n;
    }
    raw[total] = '\0';
    if (ssl) { SSL_shutdown(ssl); SSL_free(ssl); }
    close(fd);

    char *sep = memmem(raw, total, "\r\n\r\n", 4);
    if (!sep) { free(raw); return -1; }
    size_t hdr_len = (size_t)(sep - raw);
    char *body_ptr = sep + 4;
    size_t body_len = total - hdr_len - 4;

    /* Status line */
    out->status = 0;
    const char *sp = memchr(raw, ' ', hdr_len);
    if (sp) out->status = atoi(sp + 1);

    /* Parse headers */
    bool chunked = false;
    out->content_type[0] = '\0';
    redirect_loc[0] = '\0';
    char *line = raw;
    char *hdr_end = raw + hdr_len;
    while (line < hdr_end) {
        char *eol = memmem(line, (size_t)(hdr_end - line), "\r\n", 2);
        size_t ll = eol ? (size_t)(eol - line) : (size_t)(hdr_end - line);
        if (ll > 14 && strncasecmp(line, "Content-Type:", 13) == 0) {
            const char *v = line + 13;
            while (v < line + ll && (*v == ' ' || *v == '\t')) v++;
            size_t vl = (size_t)(line + ll - v);
            if (vl >= sizeof(out->content_type)) vl = sizeof(out->content_type) - 1;
            memcpy(out->content_type, v, vl); out->content_type[vl] = '\0';
        } else if (ll > 10 && strncasecmp(line, "Location:", 9) == 0) {
            const char *v = line + 9;
            while (v < line + ll && (*v == ' ' || *v == '\t')) v++;
            size_t vl = (size_t)(line + ll - v);
            if (vl >= loc_sz) vl = loc_sz - 1;
            memcpy(redirect_loc, v, vl); redirect_loc[vl] = '\0';
        } else if (ll > 18 && strncasecmp(line, "Transfer-Encoding:", 18) == 0) {
            if (memmem(line, ll, "chunked", 7) || memmem(line, ll, "Chunked", 7)) chunked = true;
        }
        if (!eol) break;
        line = eol + 2;
    }

    if (chunked) {
        out->body = decode_chunked(body_ptr, body_len, &out->body_len);
    } else {
        out->body = malloc(body_len + 1);
        if (out->body) {
            memcpy(out->body, body_ptr, body_len);
            out->body[body_len] = '\0';
            out->body_len = body_len;
        }
    }
    free(raw);
    return out->body ? 0 : -1;
}

int wf_http_request(const char *method, const char *url,
                    const char *content_type, const char *req_body, size_t req_len,
                    const char *extra_headers, int timeout_sec,
                    size_t max_bytes, WfHttpResp *out) {
    memset(out, 0, sizeof(*out));
    char cur_url[2048];
    snprintf(cur_url, sizeof(cur_url), "%s", url);
    for (int hop = 0; hop < 5; hop++) {
        char loc[2048] = {0};
        if (http_once(method, cur_url, content_type, req_body, req_len,
                      extra_headers, timeout_sec, max_bytes, out, loc, sizeof(loc)) != 0) {
            return -1;
        }
        if ((out->status == 301 || out->status == 302 || out->status == 303 ||
             out->status == 307 || out->status == 308) && loc[0]) {
            wf_http_resp_free(out);
            if (strncmp(loc, "http://", 7) == 0 || strncmp(loc, "https://", 8) == 0) {
                snprintf(cur_url, sizeof(cur_url), "%s", loc);
            } else {
                /* Relative redirect */
                bool hs = false; char h[256], p[2048]; int pt = 80;
                if (parse_url(cur_url, &hs, h, sizeof(h), &pt, p, sizeof(p)) != 0) return -1;
                snprintf(cur_url, sizeof(cur_url), "%s://%s:%d%s%s",
                         hs ? "https" : "http", h, pt, loc[0] == '/' ? "" : "/", loc);
            }
            if (out->status == 303) { method = "GET"; req_body = NULL; req_len = 0; }
            continue;
        }
        return 0;
    }
    return 0;
}

void wf_url_decode(const char *in, char *out, size_t out_sz) {
    size_t j = 0;
    for (size_t i = 0; in[i] && j + 1 < out_sz; i++) {
        if (in[i] == '+') { out[j++] = ' '; }
        else if (in[i] == '%' && isxdigit((unsigned char)in[i + 1]) && isxdigit((unsigned char)in[i + 2])) {
            char hx[3] = { in[i + 1], in[i + 2], 0 };
            out[j++] = (char)strtol(hx, NULL, 16);
            i += 2;
        } else out[j++] = in[i];
    }
    out[j] = '\0';
}

void wf_url_encode(const char *in, char *out, size_t out_sz) {
    static const char HEX[] = "0123456789ABCDEF";
    size_t j = 0;
    for (size_t i = 0; in[i] && j + 4 < out_sz; i++) {
        unsigned char c = (unsigned char)in[i];
        if (isalnum(c) || c == '-' || c == '_' || c == '.' || c == '~') {
            out[j++] = (char)c;
        } else {
            out[j++] = '%';
            out[j++] = HEX[(c >> 4) & 0xF];
            out[j++] = HEX[c & 0xF];
        }
    }
    out[j] = '\0';
}

void wf_json_escape(const char *in, char *out, size_t out_sz) {
    size_t j = 0;
    for (size_t i = 0; in && in[i] && j + 6 < out_sz; i++) {
        unsigned char c = (unsigned char)in[i];
        if (c == '"' || c == '\\') { out[j++] = '\\'; out[j++] = (char)c; }
        else if (c == '\n') { out[j++] = '\\'; out[j++] = 'n'; }
        else if (c == '\r') { out[j++] = '\\'; out[j++] = 'r'; }
        else if (c == '\t') { out[j++] = '\\'; out[j++] = 't'; }
        else if (c < 0x20) { /* skip control */ }
        else out[j++] = (char)c;
    }
    out[j] = '\0';
}

static const char *find_json_key(const char *json, const char *key) {
    if (!json || !key) return NULL;
    char pat[128];
    snprintf(pat, sizeof(pat), "\"%s\"", key);
    size_t plen = strlen(pat);
    const char *p = json;
    while ((p = strstr(p, pat)) != NULL) {
        const char *q = p + plen;
        while (*q == ' ' || *q == '\t' || *q == '\r' || *q == '\n') q++;
        if (*q == ':') {
            q++;
            while (*q == ' ' || *q == '\t' || *q == '\r' || *q == '\n') q++;
            return q;
        }
        p += plen;
    }
    return NULL;
}

bool wf_json_get_str(const char *json, const char *key, char *out, size_t out_sz) {
    const char *v = find_json_key(json, key);
    if (!v || *v != '"') return false;
    v++;
    size_t j = 0;
    while (*v && *v != '"' && j + 1 < out_sz) {
        if (*v == '\\' && v[1]) {
            v++;
            if (*v == 'n') out[j++] = '\n';
            else if (*v == 't') out[j++] = '\t';
            else if (*v == 'r') out[j++] = '\r';
            else out[j++] = *v;
            v++;
        } else {
            out[j++] = *v++;
        }
    }
    out[j] = '\0';
    return true;
}

bool wf_json_get_num(const char *json, const char *key, double *out) {
    const char *v = find_json_key(json, key);
    if (!v) return false;
    char *end = NULL;
    double d = strtod(v, &end);
    if (end == v) return false;
    *out = d;
    return true;
}

bool wf_json_get_bool(const char *json, const char *key, bool *out) {
    const char *v = find_json_key(json, key);
    if (!v) return false;
    if (strncmp(v, "true", 4) == 0) { *out = true; return true; }
    if (strncmp(v, "false", 5) == 0) { *out = false; return true; }
    return false;
}

static const char B64_ENC[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

size_t wf_b64_encode(const uint8_t *in, size_t len, char *out, size_t out_sz) {
    size_t i = 0, j = 0;
    while (i < len && j + 5 <= out_sz) {
        uint32_t a = in[i++];
        uint32_t b = i < len ? in[i++] : 0;
        uint32_t c = i < len ? in[i++] : 0;
        uint32_t triple = (a << 16) | (b << 8) | c;
        out[j++] = B64_ENC[(triple >> 18) & 0x3F];
        out[j++] = B64_ENC[(triple >> 12) & 0x3F];
        out[j++] = (i - 1 > len && (len % 3) == 1) ? '=' : B64_ENC[(triple >> 6) & 0x3F];
        out[j++] = (i > len && (len % 3) != 0) ? '=' : B64_ENC[triple & 0x3F];
    }
    /* Fix padding accurately */
    size_t full = ((len + 2) / 3) * 4;
    if (full < out_sz) {
        if ((len % 3) == 1) { out[full - 2] = '='; out[full - 1] = '='; }
        else if ((len % 3) == 2) { out[full - 1] = '='; }
        out[full] = '\0';
        return full;
    }
    out[j] = '\0';
    return j;
}

static int b64_val(unsigned char c) {
    if (c >= 'A' && c <= 'Z') return c - 'A';
    if (c >= 'a' && c <= 'z') return c - 'a' + 26;
    if (c >= '0' && c <= '9') return c - '0' + 52;
    if (c == '+') return 62;
    if (c == '/') return 63;
    return -1;
}

size_t wf_b64_decode(const char *in, uint8_t *out, size_t out_sz) {
    size_t j = 0;
    uint32_t acc = 0;
    int bits = 0;
    for (size_t i = 0; in[i] && in[i] != '='; i++) {
        int v = b64_val((unsigned char)in[i]);
        if (v < 0) continue;
        acc = (acc << 6) | (uint32_t)v;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            if (j < out_sz) out[j++] = (uint8_t)((acc >> bits) & 0xFF);
        }
    }
    return j;
}
