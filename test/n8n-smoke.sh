#!/bin/sh
set -eu
TARBALL=$(ls n8n-nodes-ha-websockets-*.tgz)
trap 'docker logs n8n-smoke 2>&1 || true; docker rm -f n8n-smoke >/dev/null 2>&1 || true' EXIT
# N8N_LISTEN_ADDRESS: n8n's default address needs IPv6, which the container may not have.
# N8N_UNVERIFIED_PACKAGES_ENABLED: this package is not a verified one, and n8n has announced that the default will become false.
# N8N_DIAGNOSTICS_ENABLED: keeps CI runs out of n8n's usage statistics.
docker run -d --name n8n-smoke -p 5678:5678 -e N8N_LISTEN_ADDRESS=0.0.0.0 -e N8N_UNVERIFIED_PACKAGES_ENABLED=true -e N8N_DIAGNOSTICS_ENABLED=false -v "$PWD/$TARBALL:/tmp/package.tgz:ro" --entrypoint sh docker.n8n.io/n8nio/n8n:latest -c \
  'mkdir -p ~/.n8n/nodes && cd ~/.n8n/nodes && npm install --omit=peer /tmp/package.tgz && exec n8n start'
healthy=
for attempt in $(seq 1 60); do curl -sf http://localhost:5678/healthz/readiness >/dev/null && healthy=1 && break; sleep 2; done
[ -n "$healthy" ] || { echo "n8n did not become healthy"; exit 1; }
curl -sSf -c /tmp/jar -H 'Content-Type: application/json' \
  -d '{"email":"ci@example.com","firstName":"CI","lastName":"Smoke","password":"Smoke-test-1"}' \
  http://localhost:5678/rest/owner/setup >/dev/null
curl -sSf -b /tmp/jar http://localhost:5678/types/nodes.json >/tmp/nodes.json
for node in homeAssistantWs homeAssistantWsTrigger homeAssistantWsGeneric homeAssistantWsGenericTrigger; do
  grep -q "\"n8n-nodes-ha-websockets.$node\"" /tmp/nodes.json || { echo "n8n did not load $node"; exit 1; }
done
echo "n8n loaded all four nodes"
