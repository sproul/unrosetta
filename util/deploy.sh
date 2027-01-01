#!/bin/bash
#
# util/deploy.sh - install everything Unrosetta's server needs, then deploy and start it.
#
# Run on the server, from anywhere, as a normal user (who may use sudo, on Linux):
#     bash util/deploy.sh
#         -n | --no-pull   deploy the last commit in the checkout, without git pull
#         -h | --help
#
# Works on Ubuntu or Debian with systemd, and on an Apple Silicon Mac with Homebrew. What differs is
# in deploy_linux.sh and deploy_macos.sh. On a Mac the services run as you, without the separate
# users that protect the signing key on Linux, so use it for testing, not for a public site.
# Safe to run again: it installs only what is missing, and
# never replaces an existing password, signing key or database.
#
# Each commit is installed in its own directory, $INSTALLED/versions/COMMIT. The running services
# are not touched until the new version is complete and the database is migrated, so a deployment
# that fails before that leaves the site as it was. $INSTALLED/current points to the live version.
#
# Exit codes: 0 deployed, 1 FAIL, 3 WARN: you must supply something first (nothing was installed or started).
#
# VALUES ONLY A PERSON CAN SUPPLY
# Each name in OPERATOR_INPUTS is a file in $SECRETS. When one is missing, the script stops before
# installing anything and prints the steps in describe_steps_for_NAME. This happens once per project.
# To reuse this in another project: copy util/, change PROJECT, OPERATOR_INPUTS, SERVICES and
# list_secrets_for, and write one describe_steps_for_NAME function for each input. $SECRETS is named
# after the project, so a copied project asks for its own values instead of borrowing these.

set -euo pipefail

PROJECT=unrosetta
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
SECRETS=$HOME/.$PROJECT-server
VERSIONS_TO_KEEP=3
OPERATOR_INPUTS="anthropic_api_key github_client_id"
SERVICES="server signer worker"
PORT=3000
HEALTH_URL=http://127.0.0.1:$PORT/api/v1/health
NODE_VERSION=$(awk '$1 == "nodejs" { print $2 }' "$ROOT/.tool-versions")
version_directory=""
do_pull=1

fail() {
    echo "FAIL $*" 1>&2
    exit 1
}

# Each platform file sets INSTALLED and NODE_DIRECTORY, and defines as_root, check_platform,
# describe_log, get_node_platform, install_services, install_system_packages, run_sql,
# service_is_running and service_is_stable.
case "$(uname -s)" in
    Darwin) source "$ROOT/util/deploy_macos.sh" ;;
    Linux) source "$ROOT/util/deploy_linux.sh" ;;
    *) fail "unsupported system $(uname -s)" ;;
esac

describe_steps_for_anthropic_api_key() {
    cat <<STEPS
The AI reviewer needs an Anthropic API key.
    1. Create a key at https://platform.claude.com/settings/keys
    2. Save it; this prompts for the key, so that it stays out of your shell history:
           read -rsp 'API key: ' value && (umask 077; echo "\$value" > $SECRETS/anthropic_api_key); unset value
STEPS
}

describe_steps_for_github_client_id() {
    cat <<STEPS
Contributor sign-in needs a GitHub OAuth app. It is free, and you need only one per project.
    1. Open https://github.com/settings/applications/new and fill in:
           Application name              $PROJECT
           Homepage URL                  the address of your site, or of the GitHub repository
           Authorization callback URL    the same address (required by the form, but never used)
    2. Tick "Enable Device Flow". Sign-in does not work without it.
    3. Click "Register application" and copy the Client ID. Do not create a client secret; it is not needed.
    4. Save the client ID:
           (umask 077; echo 'PASTE_CLIENT_ID_HERE' > $SECRETS/github_client_id)
STEPS
}

# Which secrets each process may read. Only the signer gets the signing key.
list_secrets_for() {
    case "$1" in
        server) echo "database_url github_client_id" ;;
        signer) echo "database_url signing_key.pem" ;;
        worker) echo "anthropic_api_key database_url" ;;
        *) fail "unknown service $1" ;;
    esac
}

parse_arguments() {
    while [ $# -gt 0 ]; do
        case "$1" in
            -h|--help) sed -n '3,8p' "$0"; exit 0 ;;
            -n|--no-pull) do_pull=0 ;;
            *) fail "unrecognized argument: $1" ;;
        esac
        shift
    done
}

check_environment() {
    [ "$(id -u)" -ne 0 ] || fail "run this as a normal user, not as root"
    [ -n "$NODE_VERSION" ] || fail "no nodejs version in $ROOT/.tool-versions"
    check_platform
    service_is_running server || ! (exec 3<> "/dev/tcp/127.0.0.1/$PORT") 2> /dev/null || fail "another program is using port $PORT"
}

protect_secrets() {
    local exposed
    mkdir -p "$SECRETS"
    chmod 700 "$SECRETS"
    exposed=$(find "$SECRETS" -type f \( -perm -001 -o -perm -002 -o -perm -004 -o -perm -010 -o -perm -020 -o -perm -040 \))
    [ -z "$exposed" ] || fail "other users may have read these files; replace the secrets if that matters, then chmod 600:" $exposed
}

stop_if_operator_inputs_are_missing() {
    local name missing=""
    for name in $OPERATOR_INPUTS; do
        grep -qs '[^[:space:]]' "$SECRETS/$name" || missing="$missing $name"
    done
    [ -n "$missing" ] || return 0
    echo "WARN not deployed: you need to supply:$missing"
    for name in $missing; do
        echo
        "describe_steps_for_$name"
    done
    echo
    echo "Then run this again: bash $ROOT/util/deploy.sh"
    exit 3
}

# Starts over afterwards, because the pull may have changed this script.
pull_and_restart_this_script() {
    git -C "$ROOT" pull --ff-only || fail "git pull"
    exec bash "$ROOT/util/deploy.sh" --no-pull
}

# Has its own directory, so that it cannot disturb other projects' Node.js on this machine.
install_node() {
    if [ ! -x "$NODE_DIRECTORY/bin/node" ]; then
        local archive download incomplete=$NODE_DIRECTORY.incomplete
        archive=node-v$NODE_VERSION-$(get_node_platform).tar.xz
        download=$(mktemp -d)
        curl -fsS --output-dir "$download" -O "https://nodejs.org/dist/v$NODE_VERSION/$archive" -O "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt"
        (cd "$download" && grep " $archive\$" SHASUMS256.txt | shasum -a 256 --check --quiet) || fail "$archive does not match its checksum"
        as_root rm -rf "$incomplete"
        as_root mkdir -p "$incomplete"
        as_root tar -xJf "$download/$archive" -C "$incomplete" --strip-components=1 --no-same-owner
        as_root mv "$incomplete" "$NODE_DIRECTORY"
        rm -r "$download"
    fi
    export PATH="$NODE_DIRECTORY/bin:$PATH"
    echo "OK Node.js $(node --version)"
}

# Releases are shared by all versions. Services run as other users, so everything must be readable.
install_version() {
    local commit incomplete
    commit=$(git -C "$ROOT" rev-parse --short=12 HEAD)
    version_directory=$INSTALLED/versions/$commit
    incomplete=$version_directory.incomplete
    as_root install -d -o "$(id -un)" -m 755 "$INSTALLED" "$INSTALLED/downloads" "$INSTALLED/versions"
    if [ ! -d "$version_directory" ]; then
        rm -rf "$incomplete"
        (
            umask 022
            mkdir "$incomplete"
            git -C "$ROOT" archive HEAD | tar -xf - -C "$incomplete"
            ln -s "$INSTALLED/downloads" "$incomplete/packages/server/releases"
            cd "$incomplete"
            npm ci --omit=dev --no-fund --no-audit --no-update-notifier
        ) || fail "could not install version $commit"
        mv "$incomplete" "$version_directory"
    fi
    echo "OK version $commit installed"
}

database_exists() {
    [ -n "$(echo "SELECT 1 FROM pg_database WHERE datname = '$PROJECT'" | run_sql)" ]
}

run_admin() {
    node "$version_directory/packages/server/src/admin.ts" "$@"
}

# An existing database belongs to an existing key: a new one would lock out every installed client.
require_secrets_of_existing_database() {
    local name
    for name in database_url signing_key.pem; do
        [ -s "$SECRETS/$name" ] || fail "database $PROJECT exists, but $SECRETS/$name does not; copy it from the account that deployed before, or from your backup"
    done
}

# The database comes last, so that an interrupted first deployment can simply be run again.
# The password goes through standard input, so that it never shows up in the process list.
create_database_and_its_secrets() {
    local password
    if [ ! -s "$SECRETS/signing_key.pem" ]; then
        run_admin generate_signing_key > /dev/null
        echo "WARN back up $SECRETS/signing_key.pem offline: without it, no installed client will ever accept another catalog"
    fi
    password=$(openssl rand -hex 24)
    (umask 077; echo "postgresql://$PROJECT:$password@127.0.0.1:$(echo "SHOW port" | run_sql)/$PROJECT" > "$SECRETS/database_url")
    [ -n "$(echo "SELECT 1 FROM pg_roles WHERE rolname = '$PROJECT'" | run_sql)" ] || echo "CREATE ROLE $PROJECT LOGIN" | run_sql
    echo "ALTER ROLE $PROJECT PASSWORD '$password'" | run_sql
    echo "CREATE DATABASE $PROJECT OWNER $PROJECT" | run_sql
}

prepare_database() {
    run_admin check_github || fail "GitHub does not accept $SECRETS/github_client_id; check the client ID and that \"Enable Device Flow\" is ticked"
    if database_exists; then
        require_secrets_of_existing_database
    else
        create_database_and_its_secrets
    fi
    run_admin migrate
}

wait_until_healthy() {
    local service
    for _ in $(seq 1 30); do
        sleep 1
        curl -fsS -m 2 "$HEALTH_URL" > /dev/null 2>&1 && break
    done
    curl -fsS -m 2 "$HEALTH_URL" > /dev/null || fail "no answer from $HEALTH_URL; see: $(describe_log server)"
    sleep 8 # Longer than a crash at startup plus the pause before a restart, so that a crash loop shows.
    for service in $SERVICES; do
        service_is_stable "$service" || fail "$service keeps stopping; see: $(describe_log "$service")"
    done
}

# Only versions that this script installed, and never the live one.
remove_old_versions() {
    ls -1dt "$INSTALLED"/versions/* | awk -v live="$version_directory" -v keep="$VERSIONS_TO_KEEP" '$0 != live && ++others >= keep' \
        | while IFS= read -r old_version; do rm -rf "$old_version"; done
}

print_public_key() {
    node -e 'console.log(crypto.createPublicKey(fs.readFileSync(process.argv[1])).export({ type: "spki", format: "pem" }).trim())' "$SECRETS/signing_key.pem"
}

report_success() {
    echo "OK deployed $(basename "$version_directory"); running: $SERVICES"
    echo "The server listens on $HEALTH_URL only. Put an https proxy in front of it, and give clients this public key:"
    print_public_key
}

main() {
    parse_arguments "$@"
    check_environment
    [ "$do_pull" = 0 ] || pull_and_restart_this_script
    protect_secrets
    stop_if_operator_inputs_are_missing
    install_system_packages
    install_node
    install_version
    prepare_database
    install_services
    wait_until_healthy
    remove_old_versions
    report_success
}

main "$@"
exit
