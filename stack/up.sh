#!/usr/bin/env bash
# Starts 1 platform and 3 clients with flnet on this machine, creates the test accounts and writes
# .stack/stack.json for the Playwright tests. Re-running it reconfigures and restarts the same stack.
set -euo pipefail
source "$(dirname "$0")/lib.sh"

for tool in docker openssl keytool jq curl unzip; do
    command -v "$tool" >/dev/null || fail "$tool is required"
done
flnet_cli --version >/dev/null || fail "flnet not found: install it or set FLNET (see README)"
mkdir -p "$STACK_DIR" "$CERT_DIR" "$LOG_DIR"

# IP of this machine as every container sees it, also inside DinD boxes and kind pods, where host-gateway
# would point at the box itself: the gateway of the default bridge, the platform publishes on all interfaces
HOST_IP="${E2E_HOST_IP:-$(docker network inspect bridge -f '{{(index .IPAM.Config 0).Gateway}}')}"

image_flags=()
if [ -n "${E2E_IMAGE_TAG:-}" ]; then
    image_flags=(--image-tag "$E2E_IMAGE_TAG")
fi

create_certificates() {
    if [ -s "$CERT_DIR/truststore.p12" ] \
        && grep -q "DNS:$PLATFORM_HOST$" <<< "$(openssl x509 -in "$CERT_DIR/platform.crt" -noout -ext subjectAltName 2>/dev/null)"; then
        return
    fi
    log "Test CA and certificate for $PLATFORM_HOST"
    openssl req -x509 -newkey rsa:2048 -nodes -days 365 -subj "/CN=FL-Net E2E Test CA" \
        -keyout "$CERT_DIR/ca.key" -out "$CERT_DIR/ca.pem" 2>/dev/null
    openssl req -newkey rsa:2048 -nodes -subj "/CN=$PLATFORM_HOST" \
        -keyout "$CERT_DIR/platform.key" -out "$CERT_DIR/platform.csr" 2>/dev/null
    printf 'subjectAltName=DNS:%s\nextendedKeyUsage=serverAuth\n' "$PLATFORM_HOST" > "$CERT_DIR/platform.ext"
    openssl x509 -req -days 365 -in "$CERT_DIR/platform.csr" -CA "$CERT_DIR/ca.pem" -CAkey "$CERT_DIR/ca.key" \
        -CAcreateserial -extfile "$CERT_DIR/platform.ext" -out "$CERT_DIR/platform.crt" 2>/dev/null
    cat "$CERT_DIR/platform.crt" "$CERT_DIR/ca.pem" > "$CERT_DIR/platform.fullchain.pem"
    chmod 644 "$CERT_DIR/platform.key"

    # JVM truststore of the clients: the public CAs plus the test CA
    local cacerts
    cacerts="$(java -XshowSettings:properties -version 2>&1 | sed -n 's/^ *java.home = //p')/lib/security/cacerts"
    [ -f "$cacerts" ] || fail "no cacerts at $cacerts"
    rm -f "$CERT_DIR/truststore.p12"
    keytool -importkeystore -noprompt -srckeystore "$cacerts" -srcstorepass changeit \
        -destkeystore "$CERT_DIR/truststore.p12" -deststoretype PKCS12 -deststorepass changeit >/dev/null 2>&1
    keytool -importcert -noprompt -alias flnet-e2e-ca -file "$CERT_DIR/ca.pem" \
        -keystore "$CERT_DIR/truststore.p12" -storepass changeit >/dev/null
}

# files the overrides mount, inside the deployment directory: DinD mounts and Kubernetes copies only that one
copy_certificates() {
    mkdir -p "$1/e2e-certs"
    cp "$CERT_DIR/ca.pem" "$CERT_DIR/truststore.p12" "$1/e2e-certs/"
}

# test-only additions, picked up by 'docker compose' next to the generated docker-compose.yml:
# the platform host name resolves to this machine, and the test CA is trusted like an internal hospital CA
write_platform_override() {
    copy_certificates "$(platform_dir)"
    cat > "$(platform_dir)/docker-compose.override.yml" <<EOF
# written by end-to-end-testing/stack/up.sh
services:
  global-learning-api:
    environment:
      - FLNET_OBSERVER_ENABLED=true
      # tools of the app scenarios only, imported without build: seed_tool_images pushes their images
      - FLNET_TOOL_IMPORTS_WHITELIST=$TOOL_IMPORTS
      - FLNET_TOOL_IMPORTS_BUILD_ON_IMPORT=NEVER
      - FLNET_WORKFLOW_IMPORTS_ENABLED=false
  registry:
    ports:
      - "127.0.0.1:$REGISTRY_PORT:5000"
  # the US-130 schema the connector scenario maps to, imported at startup as in the dev profile
  datamodeler-api:
    environment:
      - FLNET_ONTOLOGY_IMPORTS_ENABLED=true
      - FLNET_ONTOLOGY_IMPORTS_CREATE_EMBEDDINGS=false
      - FLNET_ONTOLOGY_IMPORTS_WHITELIST=$US130_SCHEMA_FILE
      - FLNET_DATATYPE_IMPORTS_ENABLED=true
      - FLNET_DATATYPE_IMPORTS_WHITELIST=$US130_SCHEMA_FILE
      - FLNET_SCHEMA_IMPORTS_ENABLED=true
      - FLNET_SCHEMA_IMPORTS_WHITELIST=$US130_SCHEMA_FILE
  controller:
    extra_hosts:
      - "$PLATFORM_HOST:$HOST_IP"
    environment:
      - SSL_CERT_FILE=/flnet-e2e/ca.pem
    volumes:
      - ./e2e-certs/ca.pem:/flnet-e2e/ca.pem:ro
  # the relay refuses to start with a certificate it cannot verify itself
  relay-server:
    environment:
      - SSL_CERT_FILE=/flnet-e2e/ca.pem
    volumes:
      - ./e2e-certs/ca.pem:/flnet-e2e/ca.pem:ro
EOF
}

# 'up --wait' can pass while a service without healthcheck crash-loops
check_no_restarts() {
    local dir=$1 restarting
    restarting="$(container_states "$dir" | awk '$4 > 0 || $2 != "running" {print $1 " (restarts: " $4 ", " $2 ")"}')"
    if [ -n "$restarting" ]; then
        fail "$(basename "$dir") has failing services, see 'npm run stack:logs':
$restarting"
    fi
}

write_client_override() {
    copy_certificates "$(client_dir "$1")"
    local java_options="-Djavax.net.ssl.trustStore=/flnet-e2e/truststore.p12 -Djavax.net.ssl.trustStorePassword=changeit -Djavax.net.ssl.trustStoreType=PKCS12"
    cat > "$(client_dir "$1")/docker-compose.override.yml" <<EOF
# written by end-to-end-testing/stack/up.sh
services:
  local-learning-api:
    mem_limit: $CLIENT_MEMORY
    extra_hosts:
      - "$PLATFORM_HOST:$HOST_IP"
    environment:
      - JAVA_TOOL_OPTIONS=$java_options
    volumes:
      - ./e2e-certs/truststore.p12:/flnet-e2e/truststore.p12:ro
  orch-api:
    extra_hosts:
      - "$PLATFORM_HOST:$HOST_IP"
    environment:
      - JAVA_TOOL_OPTIONS=$java_options
    volumes:
      - ./e2e-certs/truststore.p12:/flnet-e2e/truststore.p12:ro
  controller:
    extra_hosts:
      - "$PLATFORM_HOST:$HOST_IP"
    environment:
      - SSL_CERT_FILE=/flnet-e2e/ca.pem
    volumes:
      - ./e2e-certs/ca.pem:/flnet-e2e/ca.pem:ro
EOF
}

# psql in the database of the platform's global-learning-api, one row per line, columns separated by spaces;
# without stdin, so it does not read the input of a loop around it
platform_sql() {
    in_box "$(platform_dir)" docker compose exec -T global-learning-db \
        sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -F " " -c "$0"' "$1" < /dev/null
}

# slug and image of every imported tool version, "-" without image
tool_images() {
    platform_sql "select a.slug, coalesce(v.image_name, '-')
        from federated_apps a join federated_app_versions v on v.federated_app_id = a.id"
}

# slug, source and commit of the tool imports in the deployed global-learning-api, as the platform builds them
tool_sources() {
    local jar
    jar="$(in_box "$(platform_dir)" docker compose exec -T global-learning-api sh -c 'ls /deployments/app/*.jar' < /dev/null)"
    in_box "$(platform_dir)" docker compose cp "global-learning-api:$jar" "$STACK_DIR/global-learning-api.jar" >/dev/null
    echo "$TOOL_IMPORTS" | tr ',' '\n' | while read -r file; do
        unzip -p "$STACK_DIR/global-learning-api.jar" "tool-imports/$file" \
            | jq -r '[.slug, .sourceUrl, .versions[0].publishInfo.commitHash] | join(" ")'
    done
    rm -f "$STACK_DIR/global-learning-api.jar"
}

# The platform's own build pipeline pushes with buildx from a BuildKit container, which can neither resolve the
# platform host to this machine nor trust the test CA. So the tools are imported without build, their images built
# here from the commit of the import and pushed to the registry directly; the import at the next start finds them,
# and the clients pull them through the platform's nginx as usual.
seed_tool_images() {
    local expected deadline slug source commit image pushed=0
    expected="$(echo "$TOOL_IMPORTS" | tr ',' '\n' | grep -c .)"
    deadline=$(($(date +%s) + 300))
    until [ "$(tool_images | grep -c .)" -ge "$expected" ]; do
        [ "$(date +%s)" -ge "$deadline" ] && fail "the platform has not imported $TOOL_IMPORTS"
        sleep 5
    done
    while read -r slug source commit; do
        grep -q "^$slug -$" <<< "$(tool_images)" || continue
        image="127.0.0.1:$REGISTRY_PORT/tools/$slug:$commit"
        log "Tool $slug from ${source%.git}.git#$commit"
        docker build --progress plain -t "$image" "${source%.git}.git#$commit" > "$LOG_DIR/tool-$slug.log" 2>&1 \
            || fail "build of $slug failed, see $LOG_DIR/tool-$slug.log"
        docker push "$image" >> "$LOG_DIR/tool-$slug.log" 2>&1 || fail "push of $slug failed, see $LOG_DIR/tool-$slug.log"
        pushed=1
    done < <(tool_sources)
    [ "$pushed" = 1 ] || return 0

    log "Platform imports the tools again"
    in_box "$(platform_dir)" docker compose restart global-learning-api
    deadline=$(($(date +%s) + 300))
    while grep -q ' -$' <<< "$(tool_images)"; do
        [ "$(date +%s)" -ge "$deadline" ] && fail "the platform does not find the tool images:
$(tool_images)"
        sleep 5
    done
}

# a docker site pulls tools with the daemon of this machine: Docker Desktop skips verification for the loopback
# registry, a Linux daemon with the containerd image store does not, so it gets the test CA in certs.d (with sudo)
trust_host_registry() {
    local dir="/etc/docker/certs.d/$PLATFORM_HOST"
    [ "$(uname -s)" = Linux ] || return 0
    cmp -s "$CERT_DIR/ca.pem" "$dir/ca.crt" && return
    if ! sudo -n true 2>/dev/null; then
        warn "no sudo: copy $CERT_DIR/ca.pem to $dir/ca.crt, else docker sites cannot pull tools"
        return
    fi
    log "Docker daemon trusts the test CA for $PLATFORM_HOST"
    sudo mkdir -p "$dir"
    sudo cp "$CERT_DIR/ca.pem" "$dir/ca.crt"
}

# a DinD box pulls tools with its own daemon, which resolves the platform to itself and does not know the test CA;
# both are lost when the box is recreated, so they are set after every up
configure_box_registry() {
    local dir=$1
    [ "$(deployed_runtime "$dir")" = docker ] && return
    in_box "$dir" sh -c 'grep -q " $1\$" /etc/hosts || echo "$0 $1" >> /etc/hosts
        mkdir -p "/etc/docker/certs.d/$1" && cp e2e-certs/ca.pem "/etc/docker/certs.d/$1/ca.crt"' "$HOST_IP" "$PLATFORM_HOST"
}

start_platform() {
    log "Platform $PLATFORM_NAME at https://$PLATFORM_HOST"
    flnet_cli platform init --no-input --yes --name "$PLATFORM_NAME" \
        --domain "https://$PLATFORM_HOST" --port "$PLATFORM_PORT" --bind-ip "$PLATFORM_BIND_IP" \
        --ssl-cert "$CERT_DIR/platform.fullchain.pem" --ssl-key "$CERT_DIR/platform.key" \
        --no-sapbert --min-clients 3 ${image_flags[@]+"${image_flags[@]}"}
    write_platform_override
    up_instance platform "$PLATFORM_NAME" "$(platform_dir)"
    seed_tool_images

    log "Platform accounts: $ADMIN_USER and one per site"
    ensure_user "$(platform_dir)" "$PLATFORM_REALM" "$ADMIN_USER" Admin
    local site
    for site in $SITES; do
        ensure_user "$(platform_dir)" "$PLATFORM_REALM" "$(client_name "$site")"
    done
}

# runtime of a site the CLI can deploy: releases before 1.2 only know docker
effective_runtime() {
    local runtime
    runtime="$(requested_runtime "$1")"
    if [ "$runtime" != docker ] && ! cli_has_option --runtime client init; then
        warn "$1: $(flnet_cli --version | head -1) has no --runtime, so it runs on docker instead of $runtime"
        runtime=docker
    fi
    echo "$runtime"
}

start_client() {
    local site=$1 name relay_port runtime mode_flags=() runtime_flags=()
    name="$(client_name "$site")"
    runtime="$(effective_runtime "$site")"
    if [ "$runtime" = kubernetes ]; then
        ensure_kube_cluster
    fi
    if cli_has_option --runtime client init; then
        runtime_flags=(--runtime "$runtime")
    fi
    relay_port="$(env_value "$(platform_dir)" EXPOSED_RELAY_TCP_PORT)"
    relay_port="${relay_port##*:}"
    [ -d "$(client_dir "$site")" ] && mode_flags=(--mode reconfigure)

    log "Client $name on $runtime joins with platform account $name (relay port $relay_port)"
    FLNET_PLATFORM_PASSWORD="$(password_of "$name")" flnet_cli client init --no-input --yes --name "$name" \
        --network custom --platform-url "https://$PLATFORM_HOST" --platform-relay-port "$relay_port" \
        --platform-username "$name" --listen localhost \
        ${mode_flags[@]+"${mode_flags[@]}"} ${runtime_flags[@]+"${runtime_flags[@]}"} ${image_flags[@]+"${image_flags[@]}"}
    write_client_override "$site"
    up_instance client "$name" "$(client_dir "$site")"
    configure_box_registry "$(client_dir "$site")"
    if [ "$runtime" = kubernetes ]; then
        start_port_forward "$site"
    fi
    ensure_user "$(client_dir "$site")" "$CLIENT_REALM" "$ADMIN_USER" Admin "$ADMIN_USER@$site"
}

write_stack_file() {
    local sites_json='[]' site dir
    for site in $SITES; do
        dir="$(client_dir "$site")"
        sites_json="$(jq -c --arg name "$site" --arg account "$(client_name "$site")" \
            --arg url "$(env_value "$dir" DEPLOYED_ON_ADDRESS)" \
            --arg runtime "$(deployed_runtime "$dir")" \
            --arg user "$ADMIN_USER" --arg password "$(password_of "$ADMIN_USER@$site")" \
            '. + [{name: $name, runtime: $runtime, platformAccount: $account, url: $url,
                   admin: {username: $user, password: $password}}]' \
            <<< "$sites_json")"
    done
    local relay_port
    relay_port="$(env_value "$(platform_dir)" EXPOSED_RELAY_TCP_PORT)"
    (umask 077 && jq -n --arg host "$PLATFORM_HOST" --arg user "$ADMIN_USER" --arg password "$(password_of "$ADMIN_USER")" \
        --argjson relayPort "${relay_port##*:}" --arg caFile "$CERT_DIR/ca.pem" --argjson sites "$sites_json" \
        '{platform: {host: $host, url: "https://\($host)", relayPort: $relayPort, caFile: $caFile,
          admin: {username: $user, password: $password}}, sites: $sites}' \
        > "$STACK_FILE")
    log "Stack ready: $STACK_FILE"
}

create_certificates
trust_host_registry
start_platform
for site in $SITES; do
    start_client "$site"
done
for dir in $(instance_dirs); do
    check_no_restarts "$dir"
done
write_stack_file
