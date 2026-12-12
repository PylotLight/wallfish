#!/usr/bin/env python3
"""Custom wall-panel portal (stdlib only, no Home Assistant).

Server-authoritative state machine:
  off --presence--> art --touch--> dashboard --idle(presence or not)--> art
  art --no presence for idle_seconds (from entering art)--> off
  any --touch--> dashboard ; manual night override -> off until touch/presence.

Automation backbone is MQTT: this process publishes commands, subscribes to
device state topics / presence topic, and fires simple topic rules from
portal.json. Art comes from /art (local files) + generated SVGs, optionally
proxied from a real Immich server (disabled unless configured).
"""
import ipaddress, json, os, random, socket, struct, threading, time, urllib.request, urllib.error
import xml.etree.ElementTree as ET
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, unquote

APP_DIR = os.path.dirname(os.path.abspath(__file__))
ART_DIR = os.environ.get("ART_DIR", "/art")
MQTT_HOST = os.environ.get("MQTT_HOST", "mosquitto")
MQTT_PORT = int(os.environ.get("MQTT_PORT", "1883"))
PORT = int(os.environ.get("PORT", "8080"))

with open(os.path.join(APP_DIR, "portal.json")) as fh:
    CONFIG = json.load(fh)

lock = threading.Lock()
events = deque(maxlen=50)
_last_mqtt_fail = [0.0]

def log_event(msg):
    ts = time.strftime("%H:%M:%S")
    events.appendleft(f"{ts} {msg}")
    print(f"[{ts}] {msg}", flush=True)

def log_mqtt_fail(e, topic):
    now = time.time()
    if now - _last_mqtt_fail[0] > 60:
        _last_mqtt_fail[0] = now
        log_event(f"MQTT problem ({topic}): {e}")

devices = {}
for d in CONFIG.get("devices", []):
    dev = dict(d)
    dev["on"] = bool(dev.get("initial_on", False))
    if dev.get("type") == "lifx":
        dev.update({"brightness_pct": None, "kelvin": None, "hue": None,
                    "saturation_pct": None, "available": False})
    if dev.get("type") == "climate":
        try:
            dev["value"] = float(dev.get("initial_value", 21.0))
        except (TypeError, ValueError):
            dev["value"] = 21.0
    devices[dev["id"]] = dev

sensors = {}
for s in CONFIG.get("sensors", []):
    sensors[s["id"]] = {**s, "value": None}

START = int(time.time())
state = {
    "version": 0,
    "mode": "off",               # art | dashboard | off  (computed by evaluate())
    "manual_off": False,
    "presence": False,
    "presence_since": START,
    "mode_since": START,
    "last_touch": START,
    "idle_seconds": 60,
}
weather = {"data": None, "fetched": 0}
news_state = {"items": [], "fetched": 0}
immich_cache = {"items": [], "fetched": 0}

# ---------------------------------------------------------------- MQTT client
def _enc_len(n):
    out = bytearray()
    while True:
        b = n % 128
        n //= 128
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)

def _packet(first, body):
    return bytes([first]) + _enc_len(len(body)) + body

class Mqtt:
    def __init__(self, host, port, topics, on_message):
        self.host, self.port = host, port
        self.topics = topics
        self.on_message = on_message
        self.sock = None
        self.buf = bytearray()
        self.send_lock = threading.Lock()
        self.connected = False
        self.last_ping = time.time()

    def _fill(self):
        chunk = self.sock.recv(4096)
        if not chunk:
            raise ConnectionError("broker closed connection")
        self.buf.extend(chunk)

    def _read_packet(self):
        while len(self.buf) < 2:
            self._fill()
        idx, mult, length = 1, 1, 0
        while True:
            while len(self.buf) <= idx:
                self._fill()
            b = self.buf[idx]
            idx += 1
            length += (b & 0x7F) * mult
            mult *= 128
            if not (b & 0x80):
                break
        while len(self.buf) < idx + length:
            self._fill()
        body = bytes(self.buf[idx:idx + length])
        del self.buf[:idx + length]
        return self.buf and body, body

    def _read_packet_typed(self):
        while len(self.buf) < 2:
            self._fill()
        first = self.buf[0]
        idx, mult, length = 1, 1, 0
        while True:
            while len(self.buf) <= idx:
                self._fill()
            b = self.buf[idx]
            idx += 1
            length += (b & 0x7F) * mult
            mult *= 128
            if not (b & 0x80):
                break
        while len(self.buf) < idx + length:
            self._fill()
        body = bytes(self.buf[idx:idx + length])
        del self.buf[:idx + length]
        return first, body

    def connect(self):
        self.sock = socket.create_connection((self.host, self.port), timeout=5)
        self.sock.settimeout(2)
        self.buf = bytearray()
        cid = b"wallportal01"
        var = b"\x00\x04MQTT\x04\x02\x00\x3c" + len(cid).to_bytes(2, "big") + cid
        self.sock.sendall(_packet(0x10, var))
        first, body = self._read_packet_typed()
        if first >> 4 != 2:
            raise ConnectionError(f"bad CONNACK type {first >> 4}")
        # SUBSCRIBE qos0 to all topics
        payload = (1).to_bytes(2, "big")
        for t in self.topics:
            payload += len(t).to_bytes(2, "big") + t.encode() + b"\x00"
        with self.send_lock:
            self.sock.sendall(_packet(0x82, payload))
        self.connected = True
        self.last_ping = time.time()
        log_event(f"MQTT connected, subscribed to {len(self.topics)} topics")

    def publish(self, topic, payload, retain=False):
        body = len(topic).to_bytes(2, "big") + topic.encode() + payload.encode()
        pkt = _packet(0x30 | (0x01 if retain else 0x00), body)
        if self.connected and self.sock is not None:
            try:
                with self.send_lock:
                    self.sock.sendall(pkt)
                return True
            except Exception as e:
                log_mqtt_fail(e, topic)
                self.connected = False
        # one-shot fallback (distinct client id so it doesn't kick the persistent connection)
        try:
            cid = b"wallportal01p"
            var = b"\x00\x04MQTT\x04\x02\x00\x3c" + len(cid).to_bytes(2, "big") + cid
            s = socket.create_connection((self.host, self.port), timeout=3)
            s.sendall(_packet(0x10, var))
            s.recv(4)
            s.sendall(pkt)
            s.sendall(b"\xe0\x00")
            s.close()
            return True
        except Exception as e:
            log_mqtt_fail(e, topic)
            return False

    def run(self):
        while True:
            try:
                if not self.connected:
                    self.connect()
                try:
                    first, body = self._read_packet_typed()
                except socket.timeout:
                    if time.time() - self.last_ping > 20:
                        with self.send_lock:
                            self.sock.sendall(b"\xc0\x00")
                        self.last_ping = time.time()
                    continue
                ptype = first >> 4
                if ptype == 3:  # PUBLISH
                    tlen = int.from_bytes(body[:2], "big")
                    topic = body[2:2 + tlen].decode(errors="replace")
                    off = 2 + tlen
                    qos = (first >> 1) & 0x3
                    if qos:
                        off += 2
                    payload = body[off:].decode(errors="replace")
                    try:
                        self.on_message(topic, payload)
                    except Exception as e:
                        log_event(f"MQTT message handler error ({topic}): {e}")
                elif ptype == 13:  # PINGRESP
                    pass
                elif ptype == 14:  # DISCONNECT
                    raise ConnectionError("broker disconnected us")
            except Exception as e:
                if self.connected:
                    log_event(f"MQTT connection lost ({e}); will reconnect")
                else:
                    log_mqtt_fail(e, "connect")
                self.connected = False
                try:
                    if self.sock:
                        self.sock.close()
                except Exception:
                    pass
                self.sock = None
                time.sleep(3)

def subscription_topics():
    topics = set()
    if CONFIG.get("presence_topic"):
        topics.add(CONFIG["presence_topic"])
    for d in devices.values():
        if d.get("state_topic"):
            topics.add(d["state_topic"])
        if d.get("type") == "lifx" and d.get("command_topic"):
            topics.add(d["command_topic"])
    for s in sensors.values():
        if s.get("state_topic"):
            topics.add(s["state_topic"])
    for r in CONFIG.get("rules", []):
        if r.get("trigger_topic"):
            topics.add(r["trigger_topic"])
    return sorted(topics)

mqtt = Mqtt(MQTT_HOST, MQTT_PORT, subscription_topics(), lambda t, p: None)

def publish(topic, payload, retain=False):
    return mqtt.publish(topic, payload, retain)

def publish_all_state(reason=""):
    publish("wallportal/availability", "online", retain=True)
    publish("wallportal/mode", state["mode"], retain=True)
    publish("wallportal/presence", "PRESENT" if state["presence"] else "AWAY", retain=True)
    publish("wallportal/last_touch_epoch", str(state["last_touch"]), retain=True)
    publish("wallportal/idle_seconds", str(state["idle_seconds"]), retain=True)
    for d in devices.values():
        if d.get("state_topic"):
            if d.get("type") == "climate":
                publish(d["state_topic"], str(d.get("value")), retain=True)
            else:
                publish(d["state_topic"], d["payload_on"] if d["on"] else d["payload_off"], retain=True)
    if reason:
        publish("wallportal/activity", reason)

# ---------------------------------------------------------------- LIFX LAN client
# Mirrors the user's lifx-cli (packet.ts/client.ts) wire semantics: UDP 56700,
# unicast to configured IP+serial, GetColor(101)->LightState(107),
# SetLightPower(117)/SetColor(102) with ack_required (expect Acknowledgement 45).
LIFX_PORT = 56700
LIFX_SOURCE = random.randint(2, 0x7FFFFFFF)
_lifx_sock = None
_lifx_seq = {}
_lifx_seq_lock = threading.Lock()

def _lifx_socket():
    global _lifx_sock
    if _lifx_sock is None:
        _lifx_sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        _lifx_sock.bind(("0.0.0.0", 0))
    return _lifx_sock

def _lifx_encode(msg_type, payload, serial, sequence, tagged=False, ack=False):
    buf = bytearray(36 + len(payload))
    struct.pack_into("<H", buf, 0, len(buf))
    struct.pack_into("<H", buf, 2, 1024 | (1 << 12) | ((1 if tagged else 0) << 13))
    struct.pack_into("<I", buf, 4, LIFX_SOURCE)
    if serial:
        buf[8:14] = bytes.fromhex(serial)
    buf[22] = 2 if ack else 0
    buf[23] = sequence & 0xFF
    struct.pack_into("<H", buf, 32, msg_type)
    buf[36:] = payload
    return bytes(buf)

def _lifx_decode(data):
    if len(data) < 36:
        return None
    size = struct.unpack_from("<H", data, 0)[0]
    if size < 36 or size > len(data):
        return None
    proto = struct.unpack_from("<H", data, 2)[0]
    if (proto & 0x0FFF) != 1024 or not ((proto >> 12) & 1):
        return None
    return {"type": struct.unpack_from("<H", data, 32)[0],
            "payload": data[36:size],
            "source": struct.unpack_from("<I", data, 4)[0],
            "sequence": data[23],
            "serial": data[8:14].hex()}

def _lifx_next_seq(key):
    with _lifx_seq_lock:
        _lifx_seq[key] = (_lifx_seq.get(key, 0) + 1) & 0xFF
        return _lifx_seq[key]

def lifx_request(ip, serial, msg_type, payload=b"", expect=None, timeout=1.2, retries=1, ack=False, tagged=False):
    seq = _lifx_next_seq(serial or ip)
    pkt = _lifx_encode(msg_type, payload, serial, seq, tagged=tagged, ack=ack)
    sock = _lifx_socket()
    sock.settimeout(0.25)
    for _attempt in range(retries + 1):
        sock.sendto(pkt, (ip, LIFX_PORT))
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                data, _addr = sock.recvfrom(2048)
            except socket.timeout:
                continue
            dec = _lifx_decode(data)
            if dec and dec["source"] == LIFX_SOURCE and dec["sequence"] == seq and \
                    (expect is None or dec["type"] == expect):
                return dec
    raise TimeoutError(f"no reply from {ip} for msg {msg_type}")

def lifx_get_state(dev):
    r = lifx_request(dev["ip"], dev.get("serial"), 101, expect=107)
    p = r["payload"]
    hue_raw, sat_raw, bright_raw, kelvin = struct.unpack_from("<HHHH", p, 0)
    power = struct.unpack_from("<H", p, 10)[0]
    label = p[12:44].split(b"\x00")[0].decode(errors="replace")
    return {"on": power > 0, "hue": round(hue_raw * 360 / 0x10000),
            "saturation_pct": round(sat_raw / 0xFFFF * 100),
            "brightness_pct": round(bright_raw / 0xFFFF * 100),
            "kelvin": kelvin, "label": label}

def _lifx_set(dev, msg_type, payload):
    try:
        lifx_request(dev["ip"], dev.get("serial"), msg_type, payload,
                     expect=45, timeout=0.8, retries=2, ack=True)
        return True
    except Exception:
        return False  # may still have applied; poll verifies

def lifx_set_power(dev, on, duration_ms=400):
    payload = struct.pack("<HI", 0xFFFF if on else 0, max(0, int(duration_ms)))
    ack = _lifx_set(dev, 117, payload)
    log_event(f"lifx {dev.get('name')} power -> {'ON' if on else 'OFF'} (ack={ack})")
    return ack

def lifx_set_color(dev, hue_deg, sat_pct, bright_pct, kelvin, duration_ms=400):
    def raw_pct(v):
        return round(max(0, min(100, float(v))) / 100 * 0xFFFF)
    payload = b"\x00" + struct.pack(
        "<HHHHI",
        round((float(hue_deg) % 360) / 360 * 0x10000) % 0x10000,
        raw_pct(sat_pct), raw_pct(bright_pct), round(float(kelvin)),
        max(0, int(duration_ms)))
    ack = _lifx_set(dev, 102, payload)
    log_event(f"lifx {dev.get('name')} color -> h={hue_deg} s={sat_pct} b={bright_pct} k={kelvin} (ack={ack})")
    return ack

def lifx_scan(cidr):
    try:
        hosts = [str(x) for x in ipaddress.ip_network(cidr, strict=False).hosts()]
    except Exception as e:
        log_event(f"lifx scan skipped ({cidr}): {e}")
        return
    sock = _lifx_socket()
    sock.settimeout(0.25)
    for ip in hosts:
        seq = _lifx_next_seq(f"discover:{ip}")
        try:
            sock.sendto(_lifx_encode(2, b"", None, seq, tagged=True), (ip, LIFX_PORT))
        except Exception:
            pass
    found = {}
    deadline = time.time() + 4
    while time.time() < deadline:
        try:
            data, addr = sock.recvfrom(2048)
        except socket.timeout:
            continue
        dec = _lifx_decode(data)
        if dec and dec["type"] == 3 and dec["source"] == LIFX_SOURCE and dec["serial"] != "000000000000":
            found[dec["serial"]] = addr[0]
    with lock:
        for d in devices.values():
            if d.get("type") == "lifx" and d.get("serial") in found and found[d["serial"]] != d.get("ip"):
                log_event(f"lifx {d.get('name')} ip {d.get('ip')} -> {found[d['serial']]} (scan)")
                d["ip"] = found[d["serial"]]
    log_event(f"lifx scan {cidr}: {len(found)} device(s) answered")

def lifx_poll_loop():
    cfg = CONFIG.get("lifx") or {}
    if cfg.get("scan_cidr"):
        lifx_scan(cfg["scan_cidr"])
    poll_s = int(cfg.get("poll_seconds", 20))
    while True:
        for dev in [d for d in list(devices.values()) if d.get("type") == "lifx"]:
            try:
                st = lifx_get_state(dev)
            except Exception as e:
                with lock:
                    was = dev.get("available")
                    dev["available"] = False
                if was:
                    log_event(f"lifx {dev.get('name')} unreachable ({e})")
                continue
            changed = False
            with lock:
                for k in ("on", "brightness_pct", "kelvin", "hue", "saturation_pct"):
                    if dev.get(k) != st[k]:
                        changed = True
                    dev[k] = st[k]
                if not dev.get("available"):
                    dev["available"] = True
                    changed = True
                dev["label"] = st["label"]
                if changed:
                    state["version"] += 1
            if changed:
                log_event(f"lifx {dev.get('name')}: {'ON' if st['on'] else 'OFF'} "
                          f"{st['brightness_pct']}% {st['kelvin']}K")
                if dev.get("state_topic"):
                    publish(dev["state_topic"], "ON" if st["on"] else "OFF", retain=True)
        time.sleep(poll_s)

# ------------------------------------------------------------------- state machine
def set_mode_locked(new_mode, why):
    if state["mode"] != new_mode:
        state["mode"] = new_mode
        state["mode_since"] = int(time.time())
        state["version"] += 1
        log_event(f"mode -> {new_mode} ({why})")
        return True
    return False

def evaluate():
    """Server-side transitions. Returns True if mode changed."""
    changed = False
    now = int(time.time())
    with lock:
        if state["manual_off"]:
            changed |= set_mode_locked("off", "manual night/off")
        elif state["mode"] == "dashboard" and now - state["last_touch"] > state["idle_seconds"]:
            # Idle goes to art whether or not presence is currently reported:
            # someone standing at the panel without touching still gets art,
            # and a walk-away is handled by the art -> off rule below.
            changed |= set_mode_locked("art", f"idle > {state['idle_seconds']}s")
        elif state["mode"] == "art" and not state["presence"] and now - state["mode_since"] > state["idle_seconds"]:
            changed |= set_mode_locked("off", "no presence")
        elif state["mode"] == "off" and state["presence"]:
            changed |= set_mode_locked("art", "presence")
    return changed

def ticker():
    while True:
        time.sleep(1)
        if evaluate():
            publish("wallportal/mode", state["mode"], retain=True)
            publish("wallportal/activity", "mode-change")

def apply_presence(present, source):
    changed_mode = False
    with lock:
        if state["presence"] != present:
            state["presence"] = present
            state["presence_since"] = int(time.time())
            state["version"] += 1
            log_event(f"presence {'ON' if present else 'OFF'} ({source})")
        if present:
            state["manual_off"] = False
    if evaluate():
        changed_mode = True
    publish("wallportal/presence", "PRESENT" if present else "AWAY", retain=True)
    if changed_mode:
        publish("wallportal/mode", state["mode"], retain=True)

def on_mqtt_message(topic, payload):
    p = payload.strip()
    # rules first (they observe raw topics)
    for r in CONFIG.get("rules", []):
        if r.get("trigger_topic") == topic and p == str(r.get("trigger_payload", "")).strip():
            if publish(r["publish_topic"], str(r["payload"])):
                log_event(f"rule '{r.get('name','')}' fired: {r['publish_topic']} <- {r['payload']}")
                # optimistic state update if the target is a known device command topic
                with lock:
                    for d in devices.values():
                        if d.get("command_topic") == r["publish_topic"] and d.get("type") != "climate":
                            d["on"] = (str(r["payload"]) == d.get("payload_on"))
                            state["version"] += 1
    if topic == CONFIG.get("presence_topic"):
        present = p.upper() in ("PRESENT", "ON", "TRUE", "1", "OCCUPIED", "HOME")
        apply_presence(present, "mqtt")
        return
    for d in list(devices.values()):
        if d.get("type") == "lifx" and d.get("command_topic") == topic:
            want = (p == d.get("payload_on"))
            with lock:
                d["on"] = want
                state["version"] += 1
            log_event(f"lifx {d.get('name')} MQTT command -> {'ON' if want else 'OFF'}")
            threading.Thread(target=lifx_set_power, args=(d, want, 400), daemon=True).start()
            return
    with lock:
        hit = False
        for d in devices.values():
            if d.get("state_topic") == topic:
                hit = True
                if d.get("type") == "climate":
                    try:
                        d["value"] = float(p)
                    except ValueError:
                        pass
                else:
                    d["on"] = (p == d.get("payload_on"))
                state["version"] += 1
                log_event(f"device {d['id']} state <- {p} ({topic})")
        for s in sensors.values():
            if s.get("state_topic") == topic:
                hit = True
                s["value"] = p
                state["version"] += 1
                log_event(f"sensor {s['id']} <- {p}")
        return hit

mqtt.on_message = on_mqtt_message

# ----------------------------------------------------------------------- weather
WEATHER_LABELS = {0: "clear", 1: "mostly clear", 2: "partly cloudy", 3: "overcast",
                  45: "fog", 48: "fog", 51: "light drizzle", 53: "drizzle", 55: "drizzle",
                  61: "light rain", 63: "rain", 65: "heavy rain", 71: "light snow",
                  73: "snow", 75: "heavy snow", 80: "showers", 81: "showers", 82: "heavy showers",
                  95: "thunderstorm", 96: "thunderstorm", 99: "thunderstorm"}

def fetch_weather():
    w = CONFIG.get("weather") or {}
    if not w:
        return
    url = ("https://api.open-meteo.com/v1/forecast?latitude={}&longitude={}"
           "&current=temperature_2m,weather_code&timezone={}"
           "&daily=temperature_2m_max,temperature_2m_min,weather_code").format(
               w.get("latitude"), w.get("longitude"), w.get("timezone", "UTC"))
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "wallportal/1.0"})
        data = json.loads(urllib.request.urlopen(req, timeout=10).read())
        cur = data.get("current") or {}
        daily = data.get("daily") or {}
        weather["data"] = {
            "temp_c": cur.get("temperature_2m"),
            "code": cur.get("weather_code"),
            "label": WEATHER_LABELS.get(cur.get("weather_code"), ""),
            "max_c": (daily.get("temperature_2m_max") or [None])[0],
            "min_c": (daily.get("temperature_2m_min") or [None])[0],
            "place": w.get("label", ""),
        }
        weather["fetched"] = time.time()
    except Exception as e:
        log_event(f"weather fetch failed: {e}")

def weather_loop():
    while True:
        fetch_weather()
        time.sleep(900)

# ------------------------------------------------------------------------- news
def fetch_news():
    cfg = CONFIG.get("news") or {}
    per_feed = []
    for feed in cfg.get("feeds", []):
        try:
            req = urllib.request.Request(feed["url"], headers={"User-Agent": "wallportal/1.0"})
            root = ET.fromstring(urllib.request.urlopen(req, timeout=10).read())
            nodes = root.findall(".//item")
            ns = {"atom": "http://www.w3.org/2005/Atom"}
            if not nodes:
                nodes = root.findall(".//atom:entry", ns)
            feed_items = []
            for n in nodes:
                def txt(tag, ns=ns):
                    el = n.find(tag, ns) if ":" in tag else n.find(tag)
                    return (el.text or "").strip() if el is not None and el.text else ""
                title = txt("title")
                if not title:
                    continue
                feed_items.append({"feed": feed.get("label", ""), "title": title,
                                   "published": txt("pubDate") or txt("atom:published"),
                                   "link": txt("link") or txt("atom:id")})
            per_feed.append(feed_items)
        except Exception as e:
            log_event(f"news fetch failed ({feed.get('label','')}): {e}")
    items = []
    idx = 0
    while len(items) < int(cfg.get("max_items", 14)):
        progressed = False
        for feed_items in per_feed:
            if idx < len(feed_items) and len(items) < int(cfg.get("max_items", 14)):
                items.append(feed_items[idx])
                progressed = True
        if not progressed:
            break
        idx += 1
    if items:
        news_state["items"] = items
        news_state["fetched"] = time.time()
        log_event(f"news: {len(news_state['items'])} headlines cached")

def news_loop():
    cfg = CONFIG.get("news") or {}
    while True:
        fetch_news()
        time.sleep(int(cfg.get("refresh_seconds", 1800)))

# ----------------------------------------------------------------------- immich
def immich_items(force=False):
    cfg = CONFIG.get("immich") or {}
    if not cfg.get("enabled") or not cfg.get("base_url"):
        return []
    now = time.time()
    if not force and immich_cache["items"] and now - immich_cache["fetched"] < 600:
        return immich_cache["items"]
    key = os.environ.get("IMMICH_API_KEY", "")
    if not key:
        log_event("immich enabled but IMMICH_API_KEY is not set")
        return []
    try:
        req = urllib.request.Request(
            cfg["base_url"].rstrip("/") + f"/api/assets/random?count={int(cfg.get('count', 5))}",
            headers={"x-api-key": key, "Accept": "application/json"})
        assets = json.loads(urllib.request.urlopen(req, timeout=10).read())
        items = [{"url": f"/art/immich/{a['id']}", "label": f"immich {a['id'][:8]}"} for a in assets if a.get("id")]
        immich_cache["items"] = items
        immich_cache["fetched"] = now
        log_event(f"immich: fetched {len(items)} random assets")
        return items
    except Exception as e:
        log_event(f"immich fetch failed: {e}")
        return immich_cache["items"]

# ------------------------------------------------------------------------ art
def gen_svg(seed):
    rng = random.Random(seed * 7919 + 13)
    palettes = [
        ("#0f2027", "#2c5364", "#ffd89b"), ("#41295a", "#2f0743", "#f7971e"),
        ("#134e5e", "#71b280", "#f1f2b5"), ("#232526", "#414345", "#e0e7ff"),
        ("#3a1c71", "#d76d77", "#ffaf7b"), ("#0ba360", "#3cba92", "#eaffea"),
        ("#7f7fd5", "#86a8e7", "#91eae4"), ("#141e30", "#243b55", "#f6d365"),
    ]
    a, b, accent = palettes[seed % len(palettes)]
    shapes = []
    for _ in range(7):
        cx, cy = rng.randint(100, 1820), rng.randint(80, 1000)
        r = rng.randint(40, 320)
        color = rng.choice([accent, "#ffffff", a, b])
        op = round(rng.uniform(0.15, 0.85), 2)
        if rng.random() < 0.55:
            shapes.append(f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="{color}" opacity="{op}"/>')
        else:
            shapes.append(f'<rect x="{cx-r}" y="{cy-r//2}" width="{2*r}" height="{r}" rx="18" fill="{color}" opacity="{op}"/>')
    y0 = rng.randint(550, 800)
    shapes.append(f'<path d="M0 {y0} Q 480 {y0-260} 960 {y0} T 1920 {y0-120} V1080 H0 Z" fill="{a}" opacity="0.55"/>')
    shapes.append(f'<path d="M0 {y0+180} Q 640 {y0-60} 1280 {y0+140} T 1920 {y0+40} V1080 H0 Z" fill="#000000" opacity="0.35"/>')
    svg = (f'<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">'
           f'<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">'
           f'<stop offset="0" stop-color="{a}"/><stop offset="1" stop-color="{b}"/></linearGradient></defs>'
           f'<rect width="1920" height="1080" fill="url(#g)"/>{"".join(shapes)}'
           f'<text x="48" y="1032" font-family="sans-serif" font-size="30" fill="#ffffff" opacity="0.75">generated art #{seed} · portal sample</text></svg>')
    return svg.encode()

def public_state():
    with lock:
        s = dict(state)
        s["devices"] = [{k: d.get(k) for k in ("id", "name", "type", "room", "icon", "unit", "on", "value",
                                                 "brightness_pct", "kelvin", "hue", "saturation_pct", "available")}
                        for d in devices.values()]
        s["sensors"] = [{k: v.get(k) for k in ("id", "name", "unit", "value")} for v in sensors.values()]
        s["scenes"] = CONFIG.get("scenes", [])
        s["server_time"] = int(time.time())
    s["events"] = list(events)
    s["weather"] = weather["data"]
    s["news"] = news_state["items"]
    s["mqtt_connected"] = mqtt.connected
    s["uptime_seconds"] = int(time.time()) - START
    return s

# ---------------------------------------------------------------------- HTTP
class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send_bytes(self, code, body, ctype):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, obj):
        self.send_bytes(200, json.dumps(obj).encode(), "application/json")

    def body_json(self):
        n = int(self.headers.get("Content-Length") or 0)
        if not n:
            return {}
        try:
            return json.loads(self.rfile.read(n).decode() or "{}")
        except Exception:
            return {}

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/state":
            return self.send_json(public_state())
        if path == "/api/artlist":
            items = []
            try:
                for f in sorted(os.listdir(ART_DIR)):
                    if f.lower().endswith((".jpg", ".jpeg", ".png", ".webp")):
                        items.append({"url": f"/art/{f}", "label": f})
            except FileNotFoundError:
                pass
            items.extend(immich_items())
            for n in range(1, int((CONFIG.get("art") or {}).get("generated_count", 6)) + 1):
                items.append({"url": f"/art/gen/{n}.svg", "label": f"generated-{n}"})
            return self.send_json(items)
        if path.startswith("/art/gen/"):
            try:
                seed = int(path.rsplit("/", 1)[1].split(".")[0])
            except ValueError:
                seed = 1
            return self.send_bytes(200, gen_svg(seed), "image/svg+xml")
        if path.startswith("/art/immich/"):
            cfg = CONFIG.get("immich") or {}
            key = os.environ.get("IMMICH_API_KEY", "")
            if not cfg.get("enabled") or not key:
                return self.send_bytes(404, b"immich proxy disabled", "text/plain")
            asset_id = os.path.basename(unquote(path))
            try:
                req = urllib.request.Request(
                    cfg["base_url"].rstrip("/") + f"/api/assets/{asset_id}/original",
                    headers={"x-api-key": key})
                data = urllib.request.urlopen(req, timeout=15).read()
                return self.send_bytes(200, data, "image/jpeg")
            except Exception as e:
                return self.send_bytes(502, f"immich proxy error: {e}".encode(), "text/plain")
        if path.startswith("/art/"):
            name = os.path.basename(unquote(path))
            fp = os.path.join(ART_DIR, name)
            if os.path.isfile(fp):
                with open(fp, "rb") as fh:
                    mime = "image/jpeg" if name.lower().endswith((".jpg", ".jpeg")) else "image/png"
                    return self.send_bytes(200, fh.read(), mime)
            return self.send_bytes(404, b"not found", "text/plain")
        rel = "index.html" if path in ("/", "") else path.lstrip("/")
        fp = os.path.normpath(os.path.join(APP_DIR, rel))
        if not fp.startswith(APP_DIR) or not os.path.isfile(fp):
            return self.send_bytes(404, b"not found", "text/plain")
        mime = {".html": "text/html", ".js": "text/javascript", ".css": "text/css"}.get(
            os.path.splitext(fp)[1], "application/octet-stream")
        with open(fp, "rb") as fh:
            return self.send_bytes(200, fh.read(), mime)

    def do_POST(self):
        path = urlparse(self.path).path
        data = self.body_json()
        if path == "/api/event":
            log_event(str(data.get("msg", ""))[:200])
            return self.send_json({"ok": True})
        if path == "/api/touch":
            with lock:
                state["last_touch"] = int(time.time())
                state["manual_off"] = False
                if not state["presence"]:
                    state["presence"] = True
                    state["presence_since"] = int(time.time())
                set_mode_locked("dashboard", "touch")
            log_event("touch -> dashboard")
            threading.Thread(target=publish_all_state, args=("touch",), daemon=True).start()
        elif path == "/api/presence":
            threading.Thread(target=apply_presence, args=(bool(data.get("present")), "simulator"), daemon=True).start()
            time.sleep(0.05)
        elif path == "/api/light":
            lid = str(data.get("id", ""))
            on = bool(data.get("on"))
            with lock:
                dev = devices.get(lid)
                state["last_touch"] = int(time.time())
                if dev and dev.get("type") != "climate":
                    dev["on"] = on
                    state["version"] += 1
            if dev and dev.get("type") == "lifx":
                log_event(f"device {lid} (lifx) -> {'ON' if on else 'OFF'}")
                threading.Thread(target=lifx_set_power, args=(dev, on, 400), daemon=True).start()
            elif dev and dev.get("command_topic"):
                payload = dev["payload_on"] if on else dev["payload_off"]
                publish(dev["command_topic"], payload)
                log_event(f"device {lid} command {payload} -> {dev['command_topic']}")
            else:
                log_event(f"light {lid} -> {'ON' if on else 'OFF'} (no device config)")
                threading.Thread(target=publish_all_state, args=("light",), daemon=True).start()
        elif path == "/api/scene":
            sid = str(data.get("id", ""))
            scene = next((s for s in CONFIG.get("scenes", []) if s.get("id") == sid), None)
            if scene and scene.get("command_topic"):
                publish(scene["command_topic"], "ON")
                log_event(f"scene {sid} fired -> {scene['command_topic']}")
            with lock:
                state["last_touch"] = int(time.time())
        elif path == "/api/thermostat":
            try:
                v = round(max(12, min(30, float(data.get("value")))), 1)
            except (TypeError, ValueError):
                v = None
            if v is not None:
                with lock:
                    dev = devices.get("thermostat")
                    if dev:
                        dev["value"] = v
                    state["last_touch"] = int(time.time())
                    state["version"] += 1
                dev = devices.get("thermostat") or {}
                if dev.get("command_topic"):
                    publish(dev["command_topic"], str(v))
                log_event(f"thermostat -> {v}")
        elif path == "/api/lifx":
            lid = str(data.get("id", ""))
            action = str(data.get("action", "power"))
            with lock:
                dev = devices.get(lid)
                state["last_touch"] = int(time.time())
                cur = dict(dev) if dev else {}
                state["version"] += 1
            if dev and dev.get("type") == "lifx":
                if action == "power":
                    on = bool(data.get("on"))
                    with lock:
                        dev["on"] = on
                    threading.Thread(target=lifx_set_power, args=(dev, on, 400), daemon=True).start()
                elif action in ("brightness", "temp", "color"):
                    bright = data.get("brightness_pct", cur.get("brightness_pct") or 60)
                    kelvin = data.get("kelvin", cur.get("kelvin") or 2700)
                    hue = data.get("hue", cur.get("hue") or 0)
                    sat = data.get("saturation_pct", cur.get("saturation_pct") or 0)
                    with lock:
                        dev["on"] = True
                        dev["brightness_pct"] = bright
                        dev["kelvin"] = kelvin
                    threading.Thread(target=lifx_set_color,
                                     args=(dev, hue, sat, bright, kelvin, 400), daemon=True).start()
                log_event(f"lifx api {lid} action={action}")
            else:
                log_event(f"lifx api: unknown/non-lifx device {lid}")
        elif path == "/api/mode":
            if data.get("mode") in ("art", "dashboard", "off"):
                with lock:
                    state["manual_off"] = (data["mode"] == "off")
                    set_mode_locked(data["mode"], "api")
                publish("wallportal/mode", state["mode"], retain=True)
                log_event(f"mode -> {state['mode']} (api)")
        elif path == "/api/idle":
            try:
                secs = max(5, min(3600, int(data.get("seconds", 60))))
                with lock:
                    state["idle_seconds"] = secs
                    state["version"] += 1
                publish("wallportal/idle_seconds", str(secs), retain=True)
                log_event(f"idle_seconds -> {secs}")
            except (TypeError, ValueError):
                pass
        elif path == "/api/night":
            with lock:
                state["manual_off"] = bool(data.get("on"))
                if state["manual_off"]:
                    set_mode_locked("off", "manual night/off")
            publish("wallportal/mode", state["mode"], retain=True)
            log_event(f"night override -> {state['manual_off']}")
        else:
            return self.send_bytes(404, b"not found", "text/plain")
        return self.send_json(public_state())

if __name__ == "__main__":
    log_event("wall portal started (no Home Assistant)")
    threading.Thread(target=mqtt.run, daemon=True).start()
    threading.Thread(target=ticker, daemon=True).start()
    threading.Thread(target=weather_loop, daemon=True).start()
    threading.Thread(target=news_loop, daemon=True).start()
    threading.Thread(target=lifx_poll_loop, daemon=True).start()
    threading.Thread(target=lambda: publish_all_state("boot"), daemon=True).start()
    ThreadingHTTPServer(("0.0.0.0", PORT), H).serve_forever()
