# The macOS half of deploy.sh: Homebrew and launchd, without sudo. Not run by itself.
# The services are launch agents: they run as you, and only while you are logged in.

HOMEBREW=/opt/homebrew
POSTGRESQL=postgresql@18
INSTALLED=$HOMEBREW/var/$PROJECT
NODE_DIRECTORY=$INSTALLED/node-v$NODE_VERSION
AGENTS=$HOME/Library/LaunchAgents
LOGS=$HOME/Library/Logs/$PROJECT
LAUNCHD_DOMAIN=gui/$(id -u)

# Everything belongs to the user here, so no privileges are needed.
as_root() {
    "$@"
}

check_platform() {
    [ "$(sysctl -in hw.optional.arm64)" = 1 ] || fail "an Apple Silicon Mac is required"
    [ -x "$HOMEBREW/bin/brew" ] || fail "Homebrew is not in $HOMEBREW; see https://brew.sh"
}

run_homebrew() {
    HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_UPGRADE=1 arch -arm64 "$HOMEBREW/bin/brew" "$@"
}

install_system_packages() {
    [ -d "$HOMEBREW/opt/$POSTGRESQL" ] || run_homebrew install "$POSTGRESQL"
    run_homebrew services start "$POSTGRESQL"
    for _ in $(seq 1 20); do
        "$HOMEBREW/opt/$POSTGRESQL/bin/pg_isready" -q && break
        sleep 1
    done
    "$HOMEBREW/opt/$POSTGRESQL/bin/pg_isready" -q || fail "$POSTGRESQL does not answer; see: $HOMEBREW/var/log/$POSTGRESQL.log"
    echo "OK system packages"
}

# uname reports x86_64 in a shell that runs under Rosetta, so it is not asked.
get_node_platform() {
    echo darwin-arm64
}

run_sql() {
    "$HOMEBREW/opt/$POSTGRESQL/bin/psql" -d postgres -qAt -v ON_ERROR_STOP=1
}

get_label() {
    echo "$PROJECT.$1"
}

describe_service() {
    launchctl print "$LAUNCHD_DOMAIN/$(get_label "$1")" 2> /dev/null
}

stop_service() {
    describe_service "$1" > /dev/null || return 0
    launchctl bootout "$LAUNCHD_DOMAIN/$(get_label "$1")"
    for _ in $(seq 1 20); do
        describe_service "$1" > /dev/null || return 0
        sleep 1
    done
    fail "$1 does not stop"
}

write_launch_agent() {
    sed -e "s#@LABEL@#$(get_label "$1")#g" -e "s#@SERVICE@#$1#g" -e "s#@VERSION@#$version_directory#g" \
        -e "s#@NODE@#$NODE_DIRECTORY/bin/node#g" -e "s#@LOGS@#$LOGS#g" "$ROOT/util/$PROJECT.plist.template" > "$AGENTS/$(get_label "$1").plist"
    plutil -lint -s "$AGENTS/$(get_label "$1").plist"
}

install_services() {
    local service
    mkdir -p "$AGENTS" "$LOGS"
    ln -sfn "$version_directory" "$INSTALLED/current"
    for service in $SERVICES; do
        write_launch_agent "$service"
        stop_service "$service"
        launchctl bootstrap "$LAUNCHD_DOMAIN" "$AGENTS/$(get_label "$service").plist"
    done
}

service_is_running() {
    describe_service "$1" | grep 'state = running' > /dev/null
}

service_is_stable() {
    service_is_running "$1" && describe_service "$1" | grep -E '^[[:space:]]*runs = 1$' > /dev/null
}

describe_log() {
    echo "tail -n 50 $LOGS/$1.log"
}
