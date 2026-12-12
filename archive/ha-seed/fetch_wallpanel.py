#!/usr/bin/env python3
"""Best-effort: download latest WallPanel lovelace-wallpanel.js into /config/www/.
Failure is non-fatal (dashboard still works without the screensaver overlay)."""
import json, os, sys, urllib.request

DEST = "/config/www/wallpanel.js"
if os.path.exists(DEST) and os.path.getsize(DEST) > 1000:
    print("wallpanel.js already present, skipping")
    sys.exit(0)

def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "kiosk-test-seed/1.0"})
    return urllib.request.urlopen(req, timeout=30)

try:
    rel = json.loads(get("https://api.github.com/repos/j-a-n/lovelace-wallpanel/releases/latest").read())
    asset = next(a for a in rel["assets"] if a["name"] == "wallpanel.js")
    data = get(asset["browser_download_url"]).read()
    os.makedirs(os.path.dirname(DEST), exist_ok=True)
    with open(DEST, "wb") as fh:
        fh.write(data)
    print(f"downloaded wallpanel.js ({len(data)} bytes) from {rel.get('tag_name')}")
except Exception as e:
    print(f"WARNING: could not download wallpanel.js: {e}")
