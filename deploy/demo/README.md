# WallFish demo instance (externally hosted example)

Live at **https://wallfish.myrtlelight.qzz.io** (behind voidauth SSO, like the
other `*.myrtlelight.qzz.io` services). This is a *sandboxed example*, not the
real panel: it cannot reach or affect any real device.

## How it's put together

- Namespace `wallfish-demo`: its own Mosquitto + portal server
  (`deploy/demo/apply.sh`, `base.yaml`, `portal.json` demo registry).
- Server runs with `WALL_DEMO=1` ("demo mode" in `portal/server.ts`):
  - LIFX devices are **virtual** — seeded state in memory, no UDP traffic
    (`lifxSet` is a no-op ack, no scan/poll).
  - POSTs are **allowlisted** to harmless virtual interactions
    (touch, presence, mode, light/lifx/thermostat/scene, art favourite).
    Everything else — settings, notes, voice, chat, idle/night, updates —
    returns `403 {"demo":true}`.
  - State advertises `demo: true`; the UI shows a `DEMO · virtual lights` chip.
- Exposed through the existing `headnet` Caddy via the wildcard Cloudflare
  DNS record for `*.myrtlelight.qzz.io`; the site block in the
  `caddy-config` ConfigMap:

  ```caddyfile
  wallfish.myrtlelight.qzz.io {
    tls {
      dns cloudflare {env.CF_API_TOKEN}
      propagation_delay 60s
      propagation_timeout 10m
      resolvers 1.1.1.1 8.8.8.8
    }
    import voidauth_forwarder
    reverse_proxy wall-portal-demo.wallfish-demo.svc.cluster.local:8080 {
      header_up X-Forwarded-Proto https
    }
  }
  ```

## Update / teardown

```bash
./deploy/demo/apply.sh            # ship portal/ changes to the demo
kubectl delete namespace wallfish-demo   # teardown (also remove the Caddy block
                                         # above and re-apply caddy-config)
```

The demo intentionally shares nothing with `kiosk-test`: separate broker,
separate registry (placeholder serials, `127.0.0.1`), ephemeral state volume.
Even with demo mode off it could only talk to the placeholder IPs — but demo
mode stays on.
