#!/usr/bin/env bash
# Removes the containers, volumes and directories of the test stack and the kind cluster of the tests.
# --keep-certs keeps CA, certificate and passwords.
set -euo pipefail
source "$(dirname "$0")/lib.sh"

for site in $SITES; do
    stop_port_forward "$site"
    if [ -d "$(client_dir "$site")" ]; then
        log "Removing client $(client_name "$site")"
        flnet_cli client clean --no-input --yes --purge --name "$(client_name "$site")" || true
    fi
done
if [ -d "$(platform_dir)" ]; then
    log "Removing platform $PLATFORM_NAME"
    flnet_cli platform clean --no-input --yes --purge --name "$PLATFORM_NAME" || true
fi
if [ -z "${E2E_KUBE_CONTEXT:-}" ] && command -v kind >/dev/null && grep -qx "$KIND_CLUSTER" <<< "$(kind get clusters 2>/dev/null)"; then
    log "Removing kind cluster $KIND_CLUSTER"
    kind delete cluster --name "$KIND_CLUSTER"
fi

rm -rf "$FLNET_HOME" "$STACK_FILE"
if [ "${1:-}" != "--keep-certs" ]; then
    rm -rf "$CERT_DIR" "$SECRET_DIR"
fi
