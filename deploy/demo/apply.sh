#!/usr/bin/env bash
# Deploy (or update) the public demo instance into namespace wallfish-demo.
# Demo mode (WALL_DEMO=1 in base.yaml): virtual LIFX devices, POST allowlist —
# safe to expose via Caddy/voidauth at wallfish.<domain>. Teardown:
#   kubectl delete namespace wallfish-demo
set -euo pipefail
cd "$(dirname "$0")/../.."
NS=wallfish-demo

kubectl create namespace "$NS" --dry-run=client -o yaml | kubectl apply --server-side --force-conflicts -f - >/dev/null

kubectl create configmap wall-portal-demo-app -n "$NS" \
  --from-file=server.ts=portal/server.ts \
  --from-file=wfrac.ts=portal/wfrac.ts \
  --from-file=weather.ts=portal/weather.ts \
  --from-file=index.html=portal/index.html \
  --from-file=app.ts=portal/app.ts \
  --from-file=style.css=portal/style.css \
  --from-file=imports.d.ts=portal/imports.d.ts \
  --from-file=portal.json=deploy/demo/portal.json \
  --from-file=package.json=portal/package.json \
  --dry-run=client -o yaml | kubectl apply --server-side --force-conflicts -f - >/dev/null

kubectl apply -f deploy/demo/base.yaml
kubectl rollout restart deploy/mosquitto deploy/wall-portal-demo -n "$NS"
kubectl rollout status deploy/mosquitto -n "$NS" --timeout=180s
kubectl rollout status deploy/wall-portal-demo -n "$NS" --timeout=300s

echo
echo "Demo portal (in-cluster): http://wall-portal-demo.$NS.svc.cluster.local:8080"
echo "External: https://wallfish.myrtlelight.qzz.io  (Caddy in headnet ns)"
echo "Teardown: kubectl delete namespace $NS"
