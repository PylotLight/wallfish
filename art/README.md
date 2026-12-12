# Local artwork

Drop `.jpg/.png/.webp` files here (1920×1080 or larger works best) and the
portal serves them in the art slideshow alongside generated pieces.
Files in this folder are intentionally **not tracked by git** — they are
user content. In the cluster deployment, sample photos are downloaded to
an ephemeral volume at startup instead (see `deploy/k8s/base.yaml`).

Planned: sync from a real Immich library (optional portal proxy, see
`portal/portal.json` → `immich`) so the household photo library is the source.
