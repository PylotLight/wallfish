#!/usr/bin/env bash
# Deploy (or update) the custom portal test stack into namespace kiosk-test.
# No Home Assistant in this stack (see docs/decisions/0001); a dormant
# ha-config PVC from the first iteration is intentionally left alone.
set -euo pipefail
cd "$(dirname "$0")/.."
NS=kiosk-test

kubectl create namespace "$NS" --dry-run=client -o yaml | kubectl apply --server-side --force-conflicts -f - >/dev/null

# Real device registry (your IPs/serials) stays local + gitignored; the
# tracked portal/portal.json is only an example with placeholder values.
PORTAL_JSON=portal/portal.json
[ -f portal/portal.local.json ] && PORTAL_JSON=portal/portal.local.json

kubectl create configmap kiosk-sim-app -n "$NS" \
  --from-file=server.ts=portal/server.ts \
  --from-file=wfrac.ts=portal/wfrac.ts \
  --from-file=weather.ts=portal/weather.ts \
  --from-file=index.html=portal/index.html \
  --from-file=app.ts=portal/app.ts \
  --from-file=style.css=portal/style.css \
  --from-file=imports.d.ts=portal/imports.d.ts \
  --from-file=portal.json="$PORTAL_JSON" \
  --from-file=package.json=portal/package.json \
  --dry-run=client -o yaml | kubectl apply --server-side --force-conflicts -f - >/dev/null

kubectl apply -f deploy/k8s/base.yaml
# ConfigMaps are mounted as files; restart so the portal picks up app/config changes.
kubectl rollout restart deploy/mosquitto deploy/kiosk-sim -n "$NS"
kubectl rollout status deploy/mosquitto -n "$NS" --timeout=180s
kubectl rollout status deploy/kiosk-sim -n "$NS" --timeout=300s

echo
echo "=== Services (LAN) ==="
kubectl get svc -n "$NS" | grep -E 'NAME|lb'
echo
NODE_IP=$(kubectl get svc kiosk-sim-lb -n "$NS" -o jsonpath='{.status.loadBalancer.ingress[0].ip}')
echo "Custom portal:  http://${NODE_IP}:8099"
echo "Portal state:   http://${NODE_IP}:8099/api/state"
echo "MQTT:           mqtt://${NODE_IP}:1883  (anonymous, LAN test only)"
echo "Teardown:       kubectl delete namespace $NS"
