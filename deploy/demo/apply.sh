#!/usr/bin/env bash
# Deploy (or update) the public demo instance (native Blood) into namespace wallfish-demo.
set -euo pipefail
cd "$(dirname "$0")/../.."
NS=wallfish-demo
K=(kubectl)
[ -n "${KUBECTL_CONTEXT:-}" ] && K=(kubectl --context "$KUBECTL_CONTEXT")
VER="$(tr -d '[:space:]' < VERSION)"

"${K[@]}" create namespace "$NS" --dry-run=client -o yaml | "${K[@]}" apply --server-side --force-conflicts -f - >/dev/null

"${K[@]}" create configmap wall-portal-demo-app -n "$NS" \
  --from-file=portal.json=deploy/demo/portal.json \
  --from-literal=version="$VER" \
  --dry-run=client -o yaml | "${K[@]}" apply --server-side --force-conflicts -f - >/dev/null

"${K[@]}" apply -f deploy/demo/base.yaml
"${K[@]}" rollout restart deploy/wall-portal-demo -n "$NS"
"${K[@]}" rollout status deploy/mosquitto -n "$NS" --timeout=180s
"${K[@]}" rollout status deploy/wall-portal-demo -n "$NS" --timeout=180s
echo "Demo portal (native Blood v$VER): http://wall-portal-demo.$NS.svc.cluster.local:8080"
