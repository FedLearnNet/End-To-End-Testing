# Shared settings and helpers of the stack scripts (bash 3.2 compatible, for macOS).

E2E_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STACK_DIR="$E2E_DIR/.stack"
CERT_DIR="$STACK_DIR/certs"
SECRET_DIR="$STACK_DIR/secrets"
LOG_DIR="$STACK_DIR/logs"
STACK_FILE="$STACK_DIR/stack.json"

# own instances home, so ~/fl-net stays untouched
export FLNET_HOME="$STACK_DIR/home"

# public DNS resolves *.localtest.me to 127.0.0.1: the docker daemon of this machine reaches the platform's tool
# registry without hosts entry, and treats it like every loopback registry as insecure, so without the test CA
PLATFORM_HOST="${E2E_PLATFORM_HOST:-platform.localtest.me}"
PLATFORM_NAME="e2e-platform"
# clients read the websocket address without port from the platform domain, so the platform has to be on 443
PLATFORM_PORT=443
PLATFORM_BIND_IP="${E2E_PLATFORM_BIND_IP:-0.0.0.0}"
SITES="${E2E_SITES:-site-a site-b site-c}"
# runtime of each site: docker (this machine's daemon), dind (own DinD container) or kubernetes (DinD pod)
SITE_RUNTIMES="${E2E_RUNTIMES:-site-a=docker site-b=dind site-c=kubernetes}"
WAIT_TIMEOUT="${E2E_WAIT_TIMEOUT:-900}"
# memory of the local-learning-api of each client: its JVM takes 80% of what it sees, without limit of the whole
# machine, which the platform, three clients and the kind node share here
CLIENT_MEMORY="${E2E_CLIENT_MEMORY:-3g}"

# kind cluster of the tests, created on demand; E2E_KUBE_CONTEXT uses an existing cluster instead
KIND_CLUSTER="${E2E_KIND_CLUSTER:-flnet-e2e}"
KUBE_CONTEXT="${E2E_KUBE_CONTEXT:-kind-$KIND_CLUSTER}"
export FLNET_KUBERNETES_CONTEXT="$KUBE_CONTEXT"
export FLNET_KUBERNETES_STORAGE="${FLNET_KUBERNETES_STORAGE:-20Gi}"

# schema of the datamodeler imports shipped in the datamodeler-api image
US130_SCHEMA_FILE="2026-04us130_diabetes_schema.json"
# registry of the platform, published on this machine for the tool images up.sh pushes
REGISTRY_PORT="${E2E_REGISTRY_PORT:-5077}"
# tools of the global-learning-api tool imports used by the app scenarios
TOOL_IMPORTS="import-diabetes-130-us-hospitals-for-years-1999-2008.json,transformer-combine-rows.json,transformer-split-rows.json"

PLATFORM_REALM="FLNet-Platform"
CLIENT_REALM="FLNet-Client"
ADMIN_USER="e2e-admin"

log() {
    printf '\033[1;34m==>\033[0m %s\n' "$*" >&2
}

fail() {
    printf '\033[1;31mxx\033[0m %s\n' "$*" >&2
    exit 1
}

# also an annotation of the run in GitHub Actions
warn() {
    printf '\033[1;33m!!\033[0m %s\n' "$*" >&2
    if [ -n "${GITHUB_ACTIONS:-}" ]; then
        echo "::warning::$*"
    fi
}

# $FLNET may hold a whole command, e.g. "java -jar ../FL-Net-CLI/target/quarkus-app/quarkus-run.jar"
flnet_cli() {
    # shellcheck disable=SC2086
    ${FLNET:-flnet} "$@"
}

# whether a command of the CLI has an option; the help is read whole, since 'grep -q' on the pipe would end it early
# and fail the pipe under pipefail
cli_has_option() {
    local option=$1 help
    shift
    help="$(flnet_cli "$@" --help 2>&1)" || true
    case "$help" in
        *"$option"*) return 0 ;;
        *) return 1 ;;
    esac
}

client_name() {
    echo "e2e-$1"
}

platform_dir() {
    echo "$FLNET_HOME/platforms/$PLATFORM_NAME"
}

client_dir() {
    echo "$FLNET_HOME/clients/$(client_name "$1")"
}

# value of a key in the .env of a deployment directory
env_value() {
    sed -n "s/^$2=//p" "$1/.env" | tail -1 | sed -e 's/^"//' -e 's/"$//'
}

# runtime a site is asked for in $SITE_RUNTIMES, docker if not listed
requested_runtime() {
    local entry
    for entry in $SITE_RUNTIMES; do
        if [ "${entry%%=*}" = "$1" ]; then
            echo "${entry#*=}"
            return
        fi
    done
    echo docker
}

# runtime a deployment directory was initialized with
deployed_runtime() {
    local runtime
    runtime="$(env_value "$1" FLNET_RUNTIME | tr '[:upper:]' '[:lower:]')"
    echo "${runtime:-docker}"
}

project_of() {
    env_value "$1" COMPOSE_PROJECT_NAME
}

# a command in the deployment directory, next to its docker daemon: on this machine, in its DinD container
# (directory mounted at the same path) or in its Kubernetes pod (directory copied to /flnet/files)
in_box() {
    local dir=$1 project
    shift
    project="$(project_of "$dir")"
    case "$(deployed_runtime "$dir")" in
        dind)
            docker exec -i "$project-dind" sh -c 'cd "$0" && exec "$@"' "$dir" "$@" ;;
        kubernetes)
            kubectl --context "$KUBE_CONTEXT" --namespace "$project" exec -i "$project-0" --container docker -- \
                sh -c 'cd "$0" && exec "$@"' /flnet/files "$@" ;;
        *)
            (cd "$dir" && "$@") ;;
    esac
}

# kcadm.sh in the keycloak container of a deployment, logged in as its bootstrap admin
kcadm() {
    local dir=$1
    shift
    in_box "$dir" docker compose exec -T keycloak bash -c \
        'exec /opt/keycloak/bin/kcadm.sh "$@" --no-config --server "http://localhost:8080${KC_HTTP_RELATIVE_PATH:-}" --realm master --user "$KC_BOOTSTRAP_ADMIN_USERNAME" --password "$KC_BOOTSTRAP_ADMIN_PASSWORD" 2> >(grep -v -e "^Logging into" -e "^$" >&2)' \
        kcadm "$@"
}

# password of a test account, created on first use and kept for later runs
password_of() {
    local file="$SECRET_DIR/$1"
    if [ ! -s "$file" ]; then
        mkdir -p "$SECRET_DIR"
        (umask 077 && openssl rand -hex 12 > "$file")
    fi
    cat "$file"
}

# user with a password and optional realm role; existing users only get the password again.
# The password is stored under the secret name (default: the username).
ensure_user() {
    local dir=$1 realm=$2 username=$3 role=${4:-} secret=${5:-$3}
    if [ -z "$(kcadm "$dir" get users -r "$realm" -q "username=$username" -q exact=true --fields id --format csv --noquotes)" ]; then
        kcadm "$dir" create users -r "$realm" -s "username=$username" -s enabled=true \
            -s "email=$username@flnet.test" -s emailVerified=true -s firstName=E2E -s "lastName=$username" >/dev/null
    fi
    kcadm "$dir" set-password -r "$realm" --username "$username" --new-password "$(password_of "$secret")"
    if [ -n "$role" ]; then
        kcadm "$dir" add-roles -r "$realm" --uusername "$username" --rolename "$role"
    fi
}

# containers of a deployment as "name status health", health "none" without healthcheck
container_states() {
    # shellcheck disable=SC2016
    in_box "$1" sh -c 'docker ps -aq --filter "label=com.docker.compose.project=$0" \
        | xargs docker inspect -f "{{.Name}} {{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}} {{.RestartCount}}"' \
        "$(project_of "$1")" | sed 's#^/##'
}

# 'flnet <kind> up', waiting for healthy services; CLIs before 1.2 have no --wait, so it is polled here
up_instance() {
    local kind=$1 name=$2 dir=$3 deadline pending
    deadline=$(($(date +%s) + WAIT_TIMEOUT))
    if cli_has_option --wait-timeout "$kind" up; then
        # compose gives up as soon as a dependency is unhealthy, e.g. Keycloak still importing its realms on a busy
        # machine; it becomes healthy later, so up runs again until the timeout
        until flnet_cli "$kind" up --name "$name" --wait --wait-timeout "$WAIT_TIMEOUT"; do
            [ "$(date +%s)" -ge "$deadline" ] && fail "$name not up after ${WAIT_TIMEOUT}s"
            warn "$name is not up yet, trying again"
            sleep 15
        done
        return
    fi
    flnet_cli "$kind" up --name "$name"
    while :; do
        pending="$(container_states "$dir" | awk '$2 != "running" || ($3 != "healthy" && $3 != "none") {print $1 " (" $2 ", " $3 ")"}')"
        [ -z "$pending" ] && return
        if [ "$(date +%s)" -ge "$deadline" ]; then
            fail "$name not healthy after ${WAIT_TIMEOUT}s:
$pending"
        fi
        sleep 5
    done
}

# cluster for the kubernetes sites: the kind cluster of the tests, or the context in E2E_KUBE_CONTEXT
ensure_kube_cluster() {
    if [ -z "${E2E_KUBE_CONTEXT:-}" ] && ! grep -qx "$KIND_CLUSTER" <<< "$(kind get clusters 2>/dev/null)"; then
        command -v kind >/dev/null || fail "kind is required for kubernetes sites (or set E2E_KUBE_CONTEXT)"
        log "kind cluster $KIND_CLUSTER"
        kind create cluster --name "$KIND_CLUSTER" --wait 180s
    fi
    kubectl --context "$KUBE_CONTEXT" get nodes >/dev/null || fail "kubectl context $KUBE_CONTEXT does not work"
}

port_forward_pid_file() {
    echo "$STACK_DIR/port-forward-$1.pid"
}

stop_port_forward() {
    local pid_file
    pid_file="$(port_forward_pid_file "$1")"
    if [ -s "$pid_file" ]; then
        # the restart loop and its kubectl
        pkill -P "$(cat "$pid_file")" 2>/dev/null || true
        kill "$(cat "$pid_file")" 2>/dev/null || true
        rm -f "$pid_file"
    fi
}

# the CLI exposes a kubernetes client listening on localhost as ClusterIP service: forward its port to this machine
start_port_forward() {
    local site=$1 dir project port i
    dir="$(client_dir "$site")"
    project="$(project_of "$dir")"
    port="$(env_value "$dir" DEPLOYED_ON_ADDRESS)"
    port="${port##*:}"
    port="${port%/}"
    stop_port_forward "$site"
    mkdir -p "$LOG_DIR"
    # kubectl ends the forward when it loses the connection to the pod, e.g. on a busy machine; so it runs again
    nohup sh -c 'while :; do kubectl --context "$0" --namespace "$1" port-forward --address localhost "service/$1" "$2:$2"
            echo "port-forward ended with $?, restarting"; sleep 1; done' \
        "$KUBE_CONTEXT" "$project" "$port" > "$LOG_DIR/port-forward-$site.log" 2>&1 &
    echo $! > "$(port_forward_pid_file "$site")"
    # the proxy of the client only answers for its own address
    for i in $(seq 1 30); do
        [ "$(curl -s -o /dev/null -w '%{http_code}' -H "Host: localhost:$port" "http://127.0.0.1:$port/")" != 000 ] && return
        sleep 1
    done
    fail "port-forward of $project to localhost:$port does not answer, see $LOG_DIR/port-forward-$site.log"
}

instance_dirs() {
    local site
    [ -d "$(platform_dir)" ] && platform_dir
    for site in $SITES; do
        [ -d "$(client_dir "$site")" ] && client_dir "$site"
    done
    return 0
}
