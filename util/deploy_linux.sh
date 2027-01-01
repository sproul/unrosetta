# The Linux half of deploy.sh: apt, systemd, and a separate user for each process. Not run by itself.

INSTALLED=/opt/$PROJECT
NODE_DIRECTORY=/opt/node-v$NODE_VERSION

as_root() {
    sudo "$@"
}

check_platform() {
    command -v apt-get > /dev/null || fail "apt-get not found; Ubuntu or Debian is required"
    [ -d /run/systemd/system ] || fail "systemd is not running"
}

install_system_packages() {
    local package missing=""
    for package in ca-certificates curl openssl postgresql xz-utils; do
        dpkg-query -W -f '${Status}' "$package" 2> /dev/null | grep -q 'ok installed' || missing="$missing $package"
    done
    if [ -n "$missing" ]; then
        sudo apt-get update -q
        # shellcheck disable=SC2086
        sudo DEBIAN_FRONTEND=noninteractive apt-get install -yq $missing
    fi
    sudo systemctl enable --now postgresql
    echo "OK system packages"
}

get_node_platform() {
    case "$(uname -m)" in
        aarch64) echo linux-arm64 ;;
        x86_64) echo linux-x64 ;;
        *) fail "no Node.js build for $(uname -m)" ;;
    esac
}

run_sql() {
    (cd / && sudo -u postgres psql -qAt -v ON_ERROR_STOP=1)
}

write_credentials_drop_in() {
    local service=$1 name directory
    directory=/etc/systemd/system/$PROJECT@$service.service.d
    sudo mkdir -p "$directory"
    {
        echo "[Service]"
        for name in $(list_secrets_for "$service"); do
            echo "LoadCredential=$name:$SECRETS/$name"
        done
    } | sudo tee "$directory/credentials.conf" > /dev/null
}

# A plain restart keeps the count of an earlier crash loop, which service_is_stable would then report.
restart_with_fresh_restart_count() {
    sudo systemctl stop "$PROJECT@$1"
    sudo systemctl reset-failed "$PROJECT@$1" 2> /dev/null || true
    sudo systemctl start "$PROJECT@$1"
}

install_services() {
    local service
    sed -e "s#@VERSION@#$version_directory#g" -e "s#@NODE@#$NODE_DIRECTORY/bin/node#g" "$ROOT/util/$PROJECT@.service.template" \
        | sudo tee "/etc/systemd/system/$PROJECT@.service" > /dev/null
    for service in $SERVICES; do
        write_credentials_drop_in "$service"
    done
    ln -sfn "$version_directory" "$INSTALLED/current"
    sudo systemctl daemon-reload
    for service in $SERVICES; do
        sudo systemctl enable --quiet "$PROJECT@$service"
        restart_with_fresh_restart_count "$service"
    done
}

service_is_running() {
    systemctl is-active --quiet "$PROJECT@$1"
}

service_is_stable() {
    service_is_running "$1" && [ "$(systemctl show -p NRestarts --value "$PROJECT@$1")" = 0 ]
}

describe_log() {
    echo "journalctl -u $PROJECT@$1 -n 50"
}
