#!/usr/bin/env bash
# Writes the logs of every instance of the test stack to .stack/logs/<instance>.log, the ones of tool containers
# started by orch-api to .stack/logs/<instance>.tools.log.
set -euo pipefail
source "$(dirname "$0")/lib.sh"

mkdir -p "$LOG_DIR"
for dir in $(instance_dirs); do
    name="$(basename "$dir")"
    in_box "$dir" docker compose ps -a > "$LOG_DIR/$name.status.txt" 2>&1 || true
    in_box "$dir" docker compose logs --no-color --timestamps > "$LOG_DIR/$name.log" 2>&1 || true
    # tool containers run on the daemon of the box, so for docker instances on the one of this machine
    # shellcheck disable=SC2016
    in_box "$dir" sh -c 'docker ps -a --format "{{.ID}} {{.Image}}" | grep "/tools/" | while read -r id image; do
            echo "=== $id $image"; docker logs --timestamps "$id" 2>&1 | tail -200; done' \
        > "$LOG_DIR/$name.tools.log" 2>&1 || true
    log "$LOG_DIR/$name.log"
done
