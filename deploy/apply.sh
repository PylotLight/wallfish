#!/usr/bin/env bash
# Deploy (or update) the production native Blood WallFish server in namespace wallfish.
# Usage: KUBECTL_CONTEXT=pylot ./deploy/apply.sh
set -euo pipefail
cd "$(dirname "$0")/.."
NS=wallfish
K=(kubectl)
[ -n "${KUBECTL_CONTEXT:-}" ] && K=(kubectl --context "$KUBECTL_CONTEXT")

"${K[@]}" create namespace "$NS" --dry-run=client -o yaml | "${K[@]}" apply --server-side --force-conflicts -f - >/dev/null

PORTAL_JSON=portal/portal.json
[ -f portal/portal.local.json ] && PORTAL_JSON=portal/portal.local.json
VER="$(tr -d '[:space:]' < VERSION)"

"${K[@]}" create configmap wallfish-config -n "$NS" \
  --from-file=portal.json="$PORTAL_JSON" \
  --from-literal=version="$VER" \
  --dry-run=client -o yaml | "${K[@]}" apply --server-side --force-conflicts -f - >/dev/null

"${K[@]}" apply -f deploy/k8s/base.yaml
"${K[@]}" rollout restart deploy/wallfish-server -n "$NS"
"${K[@]}" rollout status deploy/mosquitto -n "$NS" --timeout=180s
"${K[@]}" rollout status deploy/wallfish-server -n "$NS" --timeout=180s

echo
echo "=== Services (LAN) ==="
"${K[@]}" get svc -n "$NS" | grep -E 'NAME|lb'
NODE_IP=$("${K[@]}" get svc wallfish-server-lb -n "$NS" -o jsonpath='{.status.loadBalancer.ingress[0].ip}')
echo
echo "WallFish production portal (v$VER Blood 0.0.21): http://${NODE_IP}:8099"
echo "Health: http://${NODE_IP}:8099/api/health"
echo "State:  http://${NODE_IP}:8099/api/state"
