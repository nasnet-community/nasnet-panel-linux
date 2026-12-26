#!/usr/bin/env bash
# Mock-only regression tests. Never invokes apt, systemctl, sudo, or installers.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TEST_DIR=$(mktemp -d)
trap 'rm -rf "$TEST_DIR"' EXIT
fail() { echo "FAIL: $*" >&2; return 1; }
contains() { grep -Fq -- "$1" "$2" || fail "missing $1 in $2"; }
absent() { if grep -Fq -- "$1" "$2"; then fail "unexpected $1 in $2"; fi; }
setup() {
    source "$ROOT/nasnet-tool.sh"
    PROJECT_DIR="$TEST_DIR/$case_name"; mkdir -p "$PROJECT_DIR"
    INSTALL_DIR="$PROJECT_DIR/install"; mkdir -p "$INSTALL_DIR"
    ENV_FILE="$PROJECT_DIR/.env"; EVENT_LOG="$PROJECT_DIR/events"; : > "$EVENT_LOG"
    OFFLINE_MODE=false; NASNET_HEALTH_ATTEMPTS=1
    clear() { :; }; press_any_key() { :; }; draw_box() { :; }; draw_header() { :; }; draw_table() { :; }
    router_problems() { :; }; SAVED_COPIES_DIR="$PROJECT_DIR/saved"; PGSQL_INSTALL_DIR="$PROJECT_DIR/pgsql"
    show_service_logs() { :; }; action_view_status_inline() { :; }
    sudo() { echo "unexpected sudo: $*" >> "$EVENT_LOG"; return 99; }
    systemctl() { echo "unexpected systemctl: $*" >> "$EVENT_LOG"; return 99; }
    curl() { echo "unexpected curl: $*" >> "$EVENT_LOG"; return 99; }
}
answers() {
    WIZ_DEPLOY_MODE=systemd; WIZ_DB_DRIVER=postgres; WIZ_INSTALL_METHOD=release
    WIZ_ROUTER_MODE=false; WIZ_MODE=domain; WIZ_BASE_PATH=/secret
    WIZ_APP_PORT=12345; WIZ_APP_BASE_URL=https://panel.example:12345
    WIZ_SUB_PANEL_URL=https://panel.example:12345/secret
    WIZ_COOKIE_DOMAIN=''; WIZ_COOKIE_SECURE=true; WIZ_ACME_ENABLED=true
    WIZ_ACME_STAGING=false; WIZ_ACME_EMAIL=admin@example.com
    WIZ_TELEGRAM_ENABLED=false; WIZ_BOT_TOKEN=''; WIZ_ADMIN_IDS=''
    WIZ_ADMIN_HASH='$2a$10$already-hashed'; WIZ_JWT_SECRET=existing-jwt
    WIZ_DB_USER=nasnet_panel; WIZ_DB_PASSWORD=existing-password
    WIZ_DB_HOST=localhost; WIZ_DB_PORT=5432; WIZ_DB_NAME=nasnet_panel
    WIZ_PGSQL_SERVICE_NAME=postgresql; WIZ_INSTALL_STATUS=pending
    WIZ_ADMIN_PASS=''; WIZ_TLS_CERT_FILE=''; WIZ_TLS_KEY_FILE=''
}
test_root_sudo() {
    runuser() { printf '%s\n' "$*" >> "$EVENT_LOG"; }
    _nasnet_root_sudo -u postgres psql -c 'SELECT 1' || return 1
    contains '-u postgres -- psql -c SELECT 1' "$EVENT_LOG" || return 1
    sudo() { _nasnet_root_sudo "$@"; }; export -f sudo _nasnet_root_sudo runuser
    export EVENT_LOG
    bash -c 'sudo -E true && sudo -u postgres psql' || return 1
    contains '-u postgres -- psql' "$EVENT_LOG"
}
test_tls_probe() {
    answers; APP_BASE_URL="$WIZ_APP_BASE_URL"; ACME_ENABLED=true
    curl() { printf '%s\n' "$*" >> "$EVENT_LOG"; return 60; }
    if _health_ok 12345; then fail 'bad certificate accepted'; return 1; fi
    contains '--resolve panel.example:12345:127.0.0.1' "$EVENT_LOG" || return 1
    absent '-k' "$EVENT_LOG" || return 1
    absent 'http://' "$EVENT_LOG"
}
test_panel_marker() {
    SUB_PANEL_URL=https://panel.example/secret
    local html='<html>Welcome to nginx</html>'
    curl() { local out=''; while [[ $# -gt 0 ]]; do if [[ "$1" == -o ]]; then out="$2"; shift; fi; shift; done; printf '%s' "$html" > "$out"; printf '200 text/html'; }
    if _panel_url_ok; then fail 'unrelated web server accepted'; return 1; fi
    html='<html><title>NasNet Panel</title><script>window.__CONFIG__={}</script></html>'
    _panel_url_ok
}
test_readiness_failure() {
    APP_PORT=12345; DEPLOY_MODE=systemd
    _health_ok() { return 1; }; _panel_url_ok() { echo public >> "$EVENT_LOG"; return 0; }
    if wizard_verify_install; then fail 'unready service accepted'; return 1; fi
    absent public "$EVENT_LOG"
}
test_slow_start_is_waited_for() {
    APP_PORT=12345; DEPLOY_MODE=systemd; NASNET_HEALTH_ATTEMPTS=2; APP_STEP=verify; APP_DETAIL=''
    sleep() { :; }; _panel_url_ok() { return 0; }
    app_event() { printf '%s %s %s\n' "$1" "$2" "${3:-}" >> "$EVENT_LOG"; }
    sudo() { printf 'ActiveState=active\nMainPID=%s\n' "$(cat "$PROJECT_DIR/pid")"; }
    _health_ok() { echo probe >> "$PROJECT_DIR/probes"; (( $(wc -l < "$PROJECT_DIR/probes") >= 6 )); }
    echo 41 > "$PROJECT_DIR/pid"
    wizard_verify_install || { fail 'a slow start was given up on'; return 1; }
    contains 'verify running Still starting, up to 5 minutes' "$EVENT_LOG" || return 1
    [[ "$APP_DETAIL" == 'Started after '* ]] || { fail "detail: $APP_DETAIL"; return 1; }
    # a panel that crashes and comes back as another process isn't waited for
    : > "$EVENT_LOG"; : > "$PROJECT_DIR/probes"
    _health_ok() { echo probe >> "$PROJECT_DIR/probes"; [[ $(wc -l < "$PROJECT_DIR/probes") -lt 4 ]] || echo 42 > "$PROJECT_DIR/pid"; return 1; }
    if wizard_verify_install; then fail 'a crashed panel was accepted'; return 1; fi
    [[ $(wc -l < "$PROJECT_DIR/probes") -eq 4 ]] || { fail 'it went on waiting for a crashed panel'; return 1; }
    # and one that never answers is given up on in the end
    NASNET_START_TIMEOUT=0; echo 41 > "$PROJECT_DIR/pid"; : > "$PROJECT_DIR/probes"
    _health_ok() { echo probe >> "$PROJECT_DIR/probes"; return 1; }
    if wizard_verify_install; then fail 'a silent panel was accepted'; return 1; fi
    [[ $(wc -l < "$PROJECT_DIR/probes") -eq 2 ]] || fail 'no limit'
}
test_path_validation() {
    answers; WIZ_SUB_PANEL_URL=https://panel.example/wrong
    if wizard_validate_access; then fail 'wrong path accepted'; return 1; fi
    WIZ_SUB_PANEL_URL=https://panel.example/secret; wizard_validate_access
}
test_config_roundtrip() {
    answers; WIZ_DB_HOST=db.example; WIZ_DB_PORT=6543; WIZ_PGSQL_SERVICE_NAME=external
    WIZ_TLS_CERT_FILE='/etc/certs/panel.pem'; WIZ_TLS_KEY_FILE='/etc/certs/panel.key'
    WIZ_DB_PASSWORD='apostrophe'"'"' dollar$ backtick` slash\ quote"'
    local expected="$WIZ_DB_PASSWORD"
    wizard_write_env systemd test || return 1
    source "$ENV_FILE"
    [[ "$DB_PASSWORD" == "$expected" && "$DB_USER" == nasnet_panel && "$DB_HOST" == db.example && "$DB_PORT" == 6543 ]] || return 1
    [[ "$INSTALL_METHOD" == release && "$PGSQL_SERVICE_NAME" == external && "$TLS_KEY_FILE" == /etc/certs/panel.key ]] || return 1
    # Reconfiguration callers do not define these WIZ_* fields.
    unset WIZ_DB_USER WIZ_DB_HOST WIZ_DB_PORT WIZ_PGSQL_SERVICE_NAME WIZ_TLS_CERT_FILE WIZ_TLS_KEY_FILE WIZ_INSTALL_METHOD
    wizard_write_env systemd reconfigure || return 1
    source "$ENV_FILE"
    [[ "$DB_USER" == nasnet_panel && "$DB_HOST" == db.example && "$TLS_KEY_FILE" == /etc/certs/panel.key ]]
}
test_config_failure() {
    answers; ENV_FILE="$PROJECT_DIR/missing/.env"
    if wizard_write_env systemd test; then fail 'failed config write accepted'; return 1; fi
}
test_cancel_before_changes() {
    answers; wizard_write_env systemd test >/dev/null || return 1
    arrow_menu() { if [[ "$1" == "Ready to install" ]]; then printf -v "$2" -2; else printf -v "$2" 0; fi; }; confirm_action() { return 1; }
    wizard_apply_install() { echo mutation >> "$EVENT_LOG"; return 0; }
    if wizard_install; then fail 'cancel reported success'; return 1; fi
    [[ ! -s "$EVENT_LOG" ]]
}
test_template_rejected() {
    # A saved config without a password gets a generated one, shown before install.
    answers; WIZ_ADMIN_HASH=''; wizard_write_env systemd test >/dev/null || return 1
    wizard_gen_password() { echo fixture-generated-password; }
    local seen=''
    arrow_menu() { [[ "$1" == "Ready to install" ]] && seen=$("$ARROW_MENU_DETAILS"); printf -v "$2" 1; }
    wizard_apply_install() { echo mutation >> "$EVENT_LOG"; return 0; }
    if wizard_install > /dev/null; then fail 'cancel reported success'; return 1; fi
    [[ "$seen" == *fixture-generated-password* && ! -s "$EVENT_LOG" ]]
}
test_prereq_stops_install() {
    answers
    wizard_prereqs_systemd() { echo prereq >> "$EVENT_LOG"; return 1; }
    wizard_write_env() { echo config >> "$EVENT_LOG"; return 0; }
    wizard_build_start_systemd() { echo build >> "$EVENT_LOG"; return 0; }
    if wizard_apply_install; then fail 'failed prerequisite accepted'; return 1; fi
    absent config "$EVENT_LOG" && absent build "$EVENT_LOG"
}
test_write_stops_install() {
    answers
    wizard_prereqs_systemd() { return 0; }; wizard_write_env() { return 1; }
    wizard_setup_postgres() { echo database >> "$EVENT_LOG"; }
    if wizard_apply_install; then fail 'failed config write accepted'; return 1; fi
    absent database "$EVENT_LOG"
}
test_start_failure() {
    answers; OFFLINE_MODE=true; DB_DRIVER=sqlite
    wizard_deploy_artifacts() { return 0; }; install_xray_core() { return 0; }
    sudo() { if [[ "$1" == tee ]]; then cat >/dev/null; elif [[ "$*" == 'systemctl restart '* ]]; then return 1; fi; }
    wizard_verify_install() { echo verified >> "$EVENT_LOG"; return 0; }
    if wizard_build_start_systemd 12345; then fail 'failed service start accepted'; return 1; fi
    absent verified "$EVENT_LOG"
}
test_deploy_failure() {
    answers; OFFLINE_MODE=true
    wizard_deploy_artifacts() { return 1; }; install_xray_core() { echo xray >> "$EVENT_LOG"; }
    if wizard_build_start_systemd 12345; then fail 'failed deploy accepted'; return 1; fi
    [[ ! -s "$EVENT_LOG" ]]
}
test_no_access_bypass() {
    answers; wizard_write_env systemd test >/dev/null || return 1
    local menu_count=0
    arrow_menu() { menu_count=$((menu_count+1)); case $menu_count in 1|2) printf -v "$2" 0 ;; 3) printf -v "$2" 1 ;; *) printf -v "$2" 2 ;; esac; }
    confirm_action() { return 0; }; sudo() { return 0; }
    wizard_apply_install() { WIZ_PROVISIONED=false; return 1; }
    wizard_verify_install() { echo verified >> "$EVENT_LOG"; return 0; }
    if wizard_install; then fail 'access-only bypass accepted unfinished provisioning'; return 1; fi
    absent verified "$EVENT_LOG"
}
test_xray_dirs() {
    XRAY_CONFIG_DIR="$PROJECT_DIR/etc-xray"; XRAY_LOG_DIR="$PROJECT_DIR/log-xray"; XRAY_STATE_DIR="$PROJECT_DIR/state"
    sudo() { echo "$*" >> "$EVENT_LOG"; }
    wizard_prepare_xray_dirs || return 1
    contains "chown -R" "$EVENT_LOG" && contains "$XRAY_STATE_DIR" "$EVENT_LOG" && contains 'chmod 750' "$EVENT_LOG"
}
test_offline_xray() {
    OFFLINE_MODE=true; XRAY_BINARY="$PROJECT_DIR/xray"; XRAY_CONFIG_DIR="$PROJECT_DIR/config"
    mkdir -p "$INSTALL_DIR/bin/xray/v$XRAY_VERSION"
    printf binary > "$INSTALL_DIR/bin/xray/v$XRAY_VERSION/xray-linux-amd64"
    detect_arch() { echo amd64; }; wizard_prepare_xray_dirs() { :; }; _install_geofiles() { :; }
    sudo() { echo "$*" >> "$EVENT_LOG"; }
    _download_xray_core() { echo download >> "$EVENT_LOG"; return 1; }
    install_xray_core || return 1
    contains "install -m 755 $INSTALL_DIR/bin/xray/v$XRAY_VERSION/xray-linux-amd64" "$EVENT_LOG" || return 1
    absent download "$EVENT_LOG"
}
test_pg_preserves_role() {
    answers
    sudo() { echo "$*" >> "$EVENT_LOG"; echo 1; }
    psql() { return 0; }
    wizard_setup_postgres nasnet_panel existing-password nasnet_panel || return 1
    absent 'ALTER USER' "$EVENT_LOG" && absent 'CREATE USER' "$EVENT_LOG"
}
test_existing_pg_dependency() {
    PGSQL_INSTALL_DIR="$PROJECT_DIR/pgsql"; mkdir -p "$PGSQL_INSTALL_DIR/bin"
    printf '#!/bin/sh\nexit 0\n' > "$PGSQL_INSTALL_DIR/bin/pg_ctl"; chmod +x "$PGSQL_INSTALL_DIR/bin/pg_ctl"
    systemctl() { [[ "$*" == 'is-active --quiet postgresql' ]]; }
    arrow_menu() { printf -v "$2" 0; }
    wizard_setup_postgres() { echo setup >> "$EVENT_LOG"; return 0; }
    wizard_setup_postgres_offline nasnet_panel existing-password nasnet_panel || return 1
    [[ "$WIZ_PGSQL_SERVICE_NAME" == postgresql ]]
}
# Scripted menu choices exercise real wizard navigation without touching the host.
# An unexpected prompt aborts the test instead of allowing a runaway loop.
scripted_menu() {
    local expected="${menu_script[$menu_index]:-unexpected}" title="${1}" target="${2}"
    [[ "$title" == "${expected%|*}" ]] || { fail "menu $menu_index: expected ${expected%|*}, got $title"; exit 1; }
    menu_index=$((menu_index+1))
    printf -v "$target" '%s' "${expected##*|}"
}
test_navigation_text_commands() {
    local WIZ_NAVIGATION=true value=retained status=0
    wizard_read_answer value <<< ':back' || status=$?
    [[ $status -eq 2 && "$value" == retained ]] || return 1
    status=0; wizard_read_answer value true <<< ':cancel' || status=$?
    [[ $status -eq 3 && "$value" == retained ]] || return 1
    wizard_read_answer value <<< '' || return 1
    [[ "$value" == retained ]] || return 1
    status=0; wizard_read_answer value < /dev/null || status=$?
    [[ $status -eq 3 ]]
}
test_navigation_access_back() {
    answers
    local WIZ_API_DOMAIN='' WIZ_PANEL_DOMAIN='' WIZ_PATH_GENERATED=true
    local WIZ_DERIVED_API='' WIZ_DERIVED_PANEL='' WIZ_ACCESS_PROTO=https
    local menu_index=0 menu_script=(
        'How will users access this server?|0' 'Select protocol|-1'
        'How will users access this server?|0' 'Select protocol|1'
        'Select protocol|1' 'Public URLs|0'
    )
    arrow_menu() { scripted_menu "$@"; }
    # Back from the first domain prompt returns to protocol; back from the
    # panel-domain text prompt returns to port, retaining the entered domain.
    wizard_prompt_access_mode <<'INPUT'
:back
api.example.com

:back

panel.example.com

INPUT
    [[ $menu_index -eq ${#menu_script[@]} && "$WIZ_API_DOMAIN" == api.example.com ]] || return 1
    [[ "$WIZ_APP_BASE_URL" == http://api.example.com:12345 && "$WIZ_SUB_PANEL_URL" == http://panel.example.com:12345/secret ]] || return 1
    [[ "$WIZ_TLS_CERT_FILE" == '' && "$WIZ_ACME_ENABLED" == false ]]
}
test_navigation_access_tls() {
    answers
    local WIZ_API_DOMAIN=api.example.com WIZ_PANEL_DOMAIN=panel.example.com WIZ_PATH_GENERATED=true
    local WIZ_DERIVED_API='' WIZ_DERIVED_PANEL='' WIZ_ACCESS_PROTO=https
    local menu_index=0 menu_script=(
        'How will users access this server?|0' 'Select protocol|0' 'Public URLs|0'
        'HTTPS termination|2' 'HTTPS termination|0'
    )
    arrow_menu() { scripted_menu "$@"; }
    # Certificate input Back returns to TLS selection; ACME clears stale files.
    WIZ_TLS_CERT_FILE=/old/cert; WIZ_TLS_KEY_FILE=/old/key
    wizard_prompt_access_mode <<'INPUT'




:back
admin@example.com
INPUT
    [[ $menu_index -eq ${#menu_script[@]} && "$WIZ_ACME_ENABLED" == true ]] || return 1
    [[ "$WIZ_TLS_CERT_FILE" == '' && "$WIZ_TLS_KEY_FILE" == '' ]]
}
test_navigation_access_cancel() {
    answers
    local menu_index=0 menu_script=('How will users access this server?|-2') status=0
    arrow_menu() { scripted_menu "$@"; }
    wizard_prompt_access_mode || status=$?
    [[ $status -eq 3 && ! -s "$EVENT_LOG" ]]
}
test_navigation_saved_back() {
    answers; wizard_write_env systemd test >/dev/null || return 1
    local before="$(cat "$ENV_FILE")" menu_index=0 menu_script=('Ready to install|1')
    arrow_menu() { scripted_menu "$@"; }
    wizard_apply_install() { echo mutation >> "$EVENT_LOG"; }
    if wizard_install > /dev/null; then fail 'cancel after saved review accepted'; return 1; fi
    [[ $menu_index -eq ${#menu_script[@]} && "$(cat "$ENV_FILE")" == "$before" && ! -s "$EVENT_LOG" ]]
}
test_navigation_access_preserves_urls() {
    answers
    local WIZ_API_DOMAIN=api.example.com WIZ_PANEL_DOMAIN=panel.example.com WIZ_PATH_GENERATED=true
    local WIZ_DERIVED_API='' WIZ_DERIVED_PANEL='' WIZ_ACCESS_PROTO=https
    local menu_index=0 menu_script=(
        'How will users access this server?|0' 'Select protocol|0' 'Public URLs|0' 'HTTPS termination|1'
        'How will users access this server?|0' 'Select protocol|0' 'Public URLs|0' 'HTTPS termination|1'
    )
    arrow_menu() { scripted_menu "$@"; }
    wizard_prompt_access_mode <<'INPUT' || return 1




https://api.example.com:8443
https://panel.example.com:8443/secret
INPUT
    wizard_prompt_access_mode <<'INPUT' || return 1






INPUT
    [[ $menu_index -eq ${#menu_script[@]} ]] || return 1
    [[ "$WIZ_APP_BASE_URL" == https://api.example.com:8443 && "$WIZ_SUB_PANEL_URL" == https://panel.example.com:8443/secret ]]
}
test_navigation_install_after_review() {
    # --vpn-server asks nothing: the IP, a random port and path, self-signed HTTPS.
    INSTALL_ROLE=vpn-server
    local menu_index=0 menu_script=('Ready to install|0')
    arrow_menu() { scripted_menu "$@"; }
    wizard_read_answer() { fail 'the install asked a question'; exit 1; }
    wizard_random_port() { echo 12345; }; wizard_detect_ip() { echo 192.0.2.1; }
    wizard_gen_password() { echo fixture-generated-password; }
    sudo() { case "$1" in -v) return 0 ;; mkdir|install) command "$@" ;; *) return 1 ;; esac; }
    wizard_apply_install() {
        [[ $menu_index -eq ${#menu_script[@]} && "$WIZ_ADMIN_PASS" == fixture-generated-password ]] || return 1
        [[ "$WIZ_SUB_PANEL_URL" == http://192.0.2.1:12345/* && "$WIZ_DB_DRIVER" == sqlite && "$WIZ_ROUTER_MODE" == false ]] || return 1
        WIZ_ADMIN_HASH=fixture-hash; WIZ_JWT_SECRET=fixture-secret
        echo applied >> "$EVENT_LOG"
    }
    _sync_env_to_install_dir() { :; }
    curl() { printf '{"status":"ok","tls_fingerprint":"AB:CD:EF"}'; }
    wizard_install < /dev/null > "$PROJECT_DIR/ip-output" || return 1
    contains applied "$EVENT_LOG" || return 1
    contains 'INSTALL_STATUS=complete' "$ENV_FILE" || return 1
    # Subscription links stay on http; the panel and nodes use https.
    contains 'SUB_PANEL_URL=http://192.0.2.1:12345/' "$ENV_FILE" || return 1
    contains 'TLS_SELF_SIGNED=true' "$ENV_FILE" || return 1
    contains 'ROUTER_MODE=false' "$ENV_FILE" || return 1
    contains 'AGENT_HUB_URL=https://192.0.2.1:12345' "$ENV_FILE" || return 1
    contains 'Web panel: https://192.0.2.1:12345/' "$PROJECT_DIR/ip-output" || return 1
    contains 'Password: fixture-generated-password' "$PROJECT_DIR/ip-output"
}
test_password_masking() {
    local WIZ_NAVIGATION=true value='' status=0
    wizard_read_answer value true <<< 'a b\$c' > "$PROJECT_DIR/mask" || return 1
    [[ "$value" == 'a b\$c' ]] || return 1
    [[ "$(cat "$PROJECT_DIR/mask")" == '******' ]] || return 1
    # Backspace/Delete erase one star, including when the input is empty.
    wizard_read_answer value true <<< $'\177abc\177\bd\n' > "$PROJECT_DIR/mask" || return 1
    [[ "$value" == ad ]] || return 1
    [[ "$(cat "$PROJECT_DIR/mask")" == $'***\b \b\b \b*' ]] || return 1
    wizard_read_answer value true <<< $'abc\025xy\033[DZ' > "$PROJECT_DIR/mask" || return 1
    [[ "$value" == xyZ ]] || return 1
    [[ "$(cat "$PROJECT_DIR/mask")" == $'***\b \b\b \b\b \b***' ]] || return 1
    wizard_read_answer value true <<< $'éی\177界' > "$PROJECT_DIR/mask" || return 1
    [[ "$value" == 'é界' ]] || return 1
    [[ "$(cat "$PROJECT_DIR/mask")" == $'**\b \b*' ]] || return 1
    wizard_read_answer value true <<< ':back' > "$PROJECT_DIR/mask" || status=$?
    [[ $status -eq 2 && "$value" == é界 ]] || return 1
    status=0; wizard_read_answer value true < /dev/null > "$PROJECT_DIR/mask" || status=$?
    [[ $status -eq 3 && "$value" == é界 ]]
}
test_first_run_default_yes() {
    confirm_action 'Run the installation wizard now?' yes <<< '' > "$PROJECT_DIR/confirm" || return 1
    contains '[Y/n]' "$PROJECT_DIR/confirm" || return 1
    if confirm_action 'Run the installation wizard now?' yes <<< n > /dev/null; then return 1; fi
    if confirm_action 'Other confirmation' <<< '' > "$PROJECT_DIR/confirm"; then return 1; fi
    contains '[y/N]' "$PROJECT_DIR/confirm" || return 1
    if confirm_action 'Run the installation wizard now?' yes < /dev/null > /dev/null; then return 1; fi
}
test_router_address_detection() {
    local SSH_CONNECTION='198.51.100.4 1234 192.168.8.1 22'
    local address_list=$'2: eth0    inet 192.168.8.1/24 scope global eth0\n3: mgmt0    inet 192.168.99.1/24 scope global mgmt0'
    ip() { printf '%s\n' "$address_list"; }
    [[ "$(wizard_detect_router_ip)" == 192.168.99.1 ]] || return 1
    address_list=$'2: docker0    inet 172.17.0.1/16 scope global docker0\n3: eth1    inet 192.168.4.1/24 scope global eth1\n4: eth0    inet 192.168.8.1/24 scope global eth0'
    [[ "$(wizard_detect_router_ip)" == 192.168.8.1 ]] || return 1
    SSH_CONNECTION=''
    [[ "$(wizard_detect_router_ip)" == 192.168.4.1 ]] || return 1
    address_list=$'2: br-abc123    inet 172.18.0.1/16 scope global br-abc123\n3: br-lan    inet 192.168.5.1/24 scope global br-lan'
    [[ "$(wizard_detect_router_ip)" == 192.168.5.1 ]] || return 1
    address_list=''
    if wizard_detect_router_ip; then fail 'missing router address accepted'; return 1; fi
    [[ ! -s "$EVENT_LOG" ]]
}
test_router_defaults_and_credentials() {
    local menu_index=0 menu_script=('Ready to install|0') review=''
    arrow_menu() {
        [[ "$1" != 'Ready to install' ]] || review=$("$ARROW_MENU_DETAILS")
        scripted_menu "$@"
    }
    cloud_server_signal() { return 1; }
    wizard_detect_router_ip() { echo 192.168.4.1; }
    wizard_prompt_access_mode() { fail 'Router requested an address'; exit 1; }
    wizard_read_answer() { fail 'Router requested credentials'; exit 1; }
    wizard_prereqs_systemd() { [[ "$1" == sqlite ]]; }
    wizard_gen_password() { echo generated >> "$EVENT_LOG"; echo fixture-generated-password; }
    wizard_gen_secret() { echo fixture-jwt; }
    wizard_gen_bcrypt() { [[ "$1" == fixture-generated-password ]] || return 1; echo fixture-hash; }
    wizard_open_firewall() { :; }
    wizard_build_start_systemd() { WIZ_PROVISIONED=true; return 0; }
    _sync_env_to_install_dir() { :; }
    curl() { printf '{"status":"ok","tls_fingerprint":"AB:CD:EF"}'; }
    sudo() {
        case "$1" in
            -v) return 0 ;;
            mkdir|install) command "$@" ;;
            *) fail "unexpected sudo: $*"; return 1 ;;
        esac
    }
    wizard_install < /dev/null > "$PROJECT_DIR/router-output" || return 1
    [[ $menu_index -eq ${#menu_script[@]} ]] || return 1
    # The review shows the address and the password, and warns about the services.
    [[ "$review" == *https://192.168.4.1:9761/* && "$review" == *fixture-generated-password* && "$review" == *dnsmasq* ]] || return 1
    contains 'APP_BASE_URL=http://192.168.4.1:9761' "$ENV_FILE" || return 1
    contains 'SUB_PANEL_URL=http://192.168.4.1:9761/' "$ENV_FILE" || return 1
    contains 'ROUTER_MODE=true' "$ENV_FILE" || return 1
    contains 'TLS_SELF_SIGNED=true' "$ENV_FILE" || return 1
    contains 'AGENT_HUB_URL=' "$ENV_FILE" || return 1
    absent 'AGENT_HUB_URL=https' "$ENV_FILE" || return 1
    contains 'Web panel: https://192.168.4.1:9761/' "$PROJECT_DIR/router-output" || return 1
    contains 'AB:CD:EF' "$PROJECT_DIR/router-output" || return 1
    contains 'DB_DRIVER=sqlite' "$ENV_FILE" || return 1
    contains 'DEPLOY_MODE=systemd' "$ENV_FILE" || return 1
    contains 'TELEGRAM_ENABLED=false' "$ENV_FILE" || return 1
    absent fixture-generated-password "$ENV_FILE" || return 1
    contains 'Password: fixture-generated-password' "$PROJECT_DIR/router-output" || return 1
    contains 'ADMIN_PASSWORD="fixture-generated-password"' "$INSTALL_DIR/admin-credentials.env" || return 1
    local mode
    mode=$(stat -f '%Lp' "$INSTALL_DIR/admin-credentials.env" 2>/dev/null) || mode=$(stat -c '%a' "$INSTALL_DIR/admin-credentials.env")
    [[ "$mode" == 600 ]] || return 1
    # Running it again keeps the settings and the password.
    local first_url; first_url=$(env_value SUB_PANEL_URL)
    menu_index=0; menu_script=('Ready to install|0')
    wizard_install < /dev/null > "$PROJECT_DIR/retry-output" || return 1
    [[ "$(cat "$EVENT_LOG")" == generated && "$(env_value SUB_PANEL_URL)" == "$first_url" ]] || return 1
    [[ "$review" == *"unchanged (in $INSTALL_DIR/admin-credentials.env)"* ]] || return 1
    contains 'Saved login details:' "$PROJECT_DIR/retry-output"
}
test_navigation_menu_keys() {
    local key_result=-1 ARROW_MENU_DEFAULT=1 WIZ_NAVIGATION=true status=0
    tput() { :; }
    arrow_menu 'Example' key_result 'First' 'Second' <<< '' > /dev/null
    [[ $key_result -eq 1 ]] || return 1
    wizard_navigation_menu 'Example' key_result 'First' <<< q > /dev/null || status=$?
    [[ $status -eq 2 ]] || return 1
    status=0
    wizard_navigation_menu 'Example' key_result 'First' < /dev/null > /dev/null || status=$?
    [[ $status -eq 3 ]]
}
test_unit_runs_as_root() {
    answers; BACKEND_UNIT_FILE="$PROJECT_DIR/unit"
    sudo() { if [[ "$1" == tee ]]; then cat > "$2"; else echo "$*" >> "$EVENT_LOG"; fi; }
    write_backend_unit > /dev/null || return 1
    contains 'User=root' "$BACKEND_UNIT_FILE" || return 1
    contains 'Group=root' "$BACKEND_UNIT_FILE" || return 1
    contains 'CapabilityBoundingSet=CAP_NET_ADMIN CAP_NET_RAW CAP_NET_BIND_SERVICE' "$BACKEND_UNIT_FILE" || return 1
    absent 'NASNET_ROUTER_MODE' "$BACKEND_UNIT_FILE"
}
test_router_unit_caps() {
    answers; WIZ_ROUTER_MODE=true; BACKEND_UNIT_FILE="$PROJECT_DIR/unit"
    sudo() { if [[ "$1" == tee ]]; then cat > "$2"; else echo "$*" >> "$EVENT_LOG"; fi; }
    write_backend_unit > /dev/null || return 1
    contains 'User=root' "$BACKEND_UNIT_FILE" || return 1
    contains 'CapabilityBoundingSet=CAP_NET_ADMIN CAP_NET_RAW CAP_NET_BIND_SERVICE' "$BACKEND_UNIT_FILE" || return 1
    contains 'Environment=NASNET_ROUTER_MODE=1' "$BACKEND_UNIT_FILE"
}
test_router_unit_waits_for_no_line() {
    answers; BACKEND_UNIT_FILE="$PROJECT_DIR/unit"
    sudo() { if [[ "$1" == tee ]]; then cat > "$2"; else echo "$*" >> "$EVENT_LOG"; fi; }
    write_backend_unit > /dev/null || return 1
    contains 'After=network-online.target postgresql.service' "$BACKEND_UNIT_FILE" || return 1
    contains 'Wants=network-online.target' "$BACKEND_UNIT_FILE" || return 1
    # A line that is out keeps network-online away for two minutes.
    WIZ_ROUTER_MODE=true
    write_backend_unit > /dev/null || return 1
    absent 'network-online' "$BACKEND_UNIT_FILE" || return 1
    contains 'After=network.target systemd-networkd.service postgresql.service' "$BACKEND_UNIT_FILE"
}
test_guard_unit() {
    GUARD_UNIT_FILE="$PROJECT_DIR/guard"; BACKEND_UNIT_FILE="$PROJECT_DIR/unit"
    sudo() { if [[ "$1" == tee ]]; then cat > "$2"; else echo "$*" >> "$EVENT_LOG"; fi; }
    install_guard_unit > /dev/null || return 1
    contains 'Before=network-pre.target' "$GUARD_UNIT_FILE" || return 1
    contains 'After=nftables.service' "$GUARD_UNIT_FILE" || return 1
    # Only for the next boot: started now, it could shut a working home.
    contains 'systemctl enable nasnet-guard.service' "$EVENT_LOG" || return 1
    absent '--now' "$EVENT_LOG" || return 1

    # Run what systemd would run, with a fake nft.
    local conf="$PROJECT_DIR/sysctl" run
    run=$(sed -n "s|^ExecStart=/bin/sh -c '\(.*\)'\$|\1|p" "$GUARD_UNIT_FILE" | sed "s|/etc/sysctl.d/99-nasnet-router.conf|$conf|")
    mkdir -p "$PROJECT_DIR/bin"
    printf '#!/bin/sh\n[ "$1" = list ] && { [ -f "%s/table" ]; exit; }\ncat >> "%s/loaded"\n' "$PROJECT_DIR" "$PROJECT_DIR" > "$PROJECT_DIR/bin/nft"
    chmod +x "$PROJECT_DIR/bin/nft"
    guard() { rm -f "$PROJECT_DIR/loaded"; PATH="$PROJECT_DIR/bin:$PATH" sh -c "$run"; }
    echo 'Environment=NASNET_ROUTER_MODE=1' > "$BACKEND_UNIT_FILE"; echo 'net.ipv4.ip_forward = 1' > "$conf"
    guard || return 1
    contains 'hook forward priority filter; policy drop' "$PROJECT_DIR/loaded" || return 1
    touch "$PROJECT_DIR/table"; guard || return 1
    [[ ! -e "$PROJECT_DIR/loaded" ]] || { fail 'a table with rules was replaced'; return 1; }
    rm "$PROJECT_DIR/table"; echo 'net.ipv4.ip_forward = 0' > "$conf"; guard || return 1
    [[ ! -e "$PROJECT_DIR/loaded" ]] || { fail 'loaded without a home network'; return 1; }
    echo 'net.ipv4.ip_forward = 1' > "$conf"; : > "$BACKEND_UNIT_FILE"; guard || return 1
    [[ ! -e "$PROJECT_DIR/loaded" ]] || { fail 'loaded on a box that is no router'; return 1; }
}
test_old_unit_switched_to_root() {
    answers; DEPLOY_MODE=systemd; WIZ_ROUTER_MODE=true; BACKEND_UNIT_FILE="$PROJECT_DIR/unit"
    printf '[Service]\nUser=ubuntu\nEnvironment=NASNET_ROUTER_MODE=1\n' > "$BACKEND_UNIT_FILE"
    sudo() { if [[ "$1" == tee ]]; then cat > "$2"; else echo "$*" >> "$EVENT_LOG"; fi; }
    wizard_prepare_xray_dirs() { echo xray-dirs >> "$EVENT_LOG"; }
    install_netrollback_units() { echo netrollback >> "$EVENT_LOG"; }; install_guard_unit() { echo guard >> "$EVENT_LOG"; }
    root_service_stale || { fail 'login-user unit not seen as stale'; return 1; }
    ensure_root_service > /dev/null || return 1
    contains 'User=root' "$BACKEND_UNIT_FILE" || return 1
    contains "chown -R root:root $INSTALL_DIR" "$EVENT_LOG" || return 1
    contains "chmod 600 $INSTALL_DIR/.env" "$EVENT_LOG" || return 1
    contains xray-dirs "$EVENT_LOG" && contains netrollback "$EVENT_LOG" && contains guard "$EVENT_LOG" && contains 'systemctl daemon-reload' "$EVENT_LOG"
}
test_root_unit_left_alone() {
    answers; DEPLOY_MODE=systemd; BACKEND_UNIT_FILE="$PROJECT_DIR/unit"
    printf '[Service]\nUser=root\nCapabilityBoundingSet=CAP_NET_BIND_SERVICE\n' > "$BACKEND_UNIT_FILE"
    root_service_stale || { fail 'unit that cannot reach the firewall not seen as stale'; return 1; }
    printf '[Service]\nUser=root\nCapabilityBoundingSet=CAP_NET_ADMIN CAP_NET_RAW CAP_NET_BIND_SERVICE\n' > "$BACKEND_UNIT_FILE"
    if root_service_stale; then fail 'root unit seen as stale'; return 1; fi
    ensure_root_service || return 1
    [[ ! -s "$EVENT_LOG" ]]
}
test_missing_guard_is_stale() {
    answers; DEPLOY_MODE=systemd; ROUTER_MODE=true; WIZ_ROUTER_MODE=true
    BACKEND_UNIT_FILE="$PROJECT_DIR/unit"; GUARD_UNIT_FILE="$PROJECT_DIR/guard"
    # What install.sh --update leaves of a v1.4.0 router
    printf '[Service]\nUser=root\nCapabilityBoundingSet=CAP_NET_ADMIN\nEnvironment=NASNET_ROUTER_MODE=1\n' > "$BACKEND_UNIT_FILE"
    root_service_stale || { fail 'router without a guard not seen as stale'; return 1; }
    sudo() { if [[ "$1" == tee ]]; then cat > "$2"; else echo "$*" >> "$EVENT_LOG"; fi; }
    wizard_prepare_xray_dirs() { :; }; install_netrollback_units() { :; }
    ensure_root_service > /dev/null || return 1
    contains 'systemctl enable nasnet-guard.service' "$EVENT_LOG" || return 1
    if root_service_stale; then fail 'still stale with a guard'; return 1; fi
    # A VPN server has no home network to shut
    rm "$GUARD_UNIT_FILE"; ROUTER_MODE=false; WIZ_ROUTER_MODE=false
    if root_service_stale; then fail 'server without a guard seen as stale'; return 1; fi
}
test_offline_update_writes_units() {
    local script="$ROOT/scripts/offline-install.sh"
    BUNDLE_VERSION=v9; BUNDLE_PGSQL_VERSION=17; PGSQL_INSTALL_DIR="$PROJECT_DIR/pgsql"; UNIT_DIR="$PROJECT_DIR/units"; mkdir -p "$UNIT_DIR"
    eval "$(sed -n '/^update_service_files() {/,/^}/p;/^do_update() {/,/^}/p' "$script")"
    header() { :; }; ok() { :; }; info() { :; }; warn() { echo "warn $*" >> "$EVENT_LOG"; }
    backup_database() { :; }; backup_current() { :; }; wait_ready() { :; }
    systemctl() { echo "systemctl $1" >> "$EVENT_LOG"; }
    # The tool that counts is the one this bundle just put in place
    deploy_artifacts() { printf 'echo "tool $1" >> "%s"; [[ "$1" != "%s" ]]\n' "$EVENT_LOG" "$broken" > "$INSTALL_DIR/nasnet-tool.sh"; }
    local broken=none
    echo "ExecStart=$INSTALL_DIR/bin/nasnet-panel serve" > "$UNIT_DIR/nasnet-panel.service"
    do_update > /dev/null || return 1
    [[ "$(cat "$EVENT_LOG")" == $'systemctl stop\ntool repair-service\ntool update-system\nsystemctl start' ]] || { fail 'units not written between stop and start'; return 1; }

    broken=update-system; : > "$EVENT_LOG"
    do_update > /dev/null || { fail 'a failure stopped the update'; return 1; }
    contains 'warn The service files' "$EVENT_LOG" && contains 'systemctl start' "$EVENT_LOG" || return 1

    echo 'ExecStart=/usr/bin/docker compose up' > "$UNIT_DIR/nasnet-panel.service"; : > "$EVENT_LOG"
    do_update > /dev/null || return 1
    absent tool "$EVENT_LOG"
}
test_uninstall_keeps_the_home_names() {
    INSTALL_DIR="$PROJECT_DIR/none"; BACKEND_UNIT_FILE="$PROJECT_DIR/none.service"
    DNS_DIR="$PROJECT_DIR/dns"; DNS_UNIT_FILE="$PROJECT_DIR/dns.service"; DNSMASQ_CONF="$PROJECT_DIR/lan.conf"; NAMES_DIR="$PROJECT_DIR/names"
    mkdir -p "$DNS_DIR" "$NAMES_DIR"
    sudo() { case "$1" in cp|rm|find) "$@" ;; *) echo "$*" >> "$EVENT_LOG" ;; esac; }
    echo 'server=127.53.0.1' > "$DNSMASQ_CONF"; echo 'server=127.53.0.1' > "$NAMES_DIR/guest.conf"; dns_without_forwarder || return 1
    [[ ! -s "$EVENT_LOG" ]] || { fail 'dnsmasq restarted for nothing'; return 1; }
    echo 'server=1.1.1.1@wg0' > "$DNS_DIR/direct.conf"; echo 'server=8.8.8.8@wg0' > "$NAMES_DIR/guest.direct"; touch "$DNS_UNIT_FILE"
    _remove_systemd_install > /dev/null || return 1
    contains 'server=1.1.1.1@wg0' "$DNSMASQ_CONF" && absent '127.53' "$DNSMASQ_CONF" && contains 'try-restart dnsmasq' "$EVENT_LOG" || return 1
    contains 'server=8.8.8.8@wg0' "$NAMES_DIR/guest.conf" && contains 'try-restart nasnet-names@guest' "$EVENT_LOG" || return 1
    contains 'disable --now nasnet-dns' "$EVENT_LOG" && [[ ! -e "$DNS_DIR" && ! -e "$DNS_UNIT_FILE" ]]
}
test_docker_unit_ignored() {
    answers; DEPLOY_MODE=docker; BACKEND_UNIT_FILE="$PROJECT_DIR/unit"
    printf '[Service]\nUser=ubuntu\n' > "$BACKEND_UNIT_FILE"
    if root_service_stale; then fail 'docker wrapper unit seen as stale'; return 1; fi
}
test_update_system_writes_units() {
    answers; DEPLOY_MODE=systemd; WIZ_ROUTER_MODE=true; BACKEND_UNIT_FILE="$PROJECT_DIR/unit"
    sudo() { if [[ "$1" == tee ]]; then cat > "$2"; else echo "$*" >> "$EVENT_LOG"; fi; }
    install_netrollback_units() { echo netrollback >> "$EVENT_LOG"; }; install_guard_unit() { echo guard >> "$EVENT_LOG"; }
    update_system_files > /dev/null || return 1
    contains 'User=root' "$BACKEND_UNIT_FILE" || return 1
    contains 'Environment=NASNET_ROUTER_MODE=1' "$BACKEND_UNIT_FILE" || return 1
    contains netrollback "$EVENT_LOG" || return 1
    contains guard "$EVENT_LOG" || return 1
    contains "mv -f /usr/local/bin/.nasnet-new" "$EVENT_LOG" || return 1
    contains 'systemctl daemon-reload' "$EVENT_LOG" || return 1
    absent 'restart' "$EVENT_LOG"
}
fake_panel() {
    BACKEND_BINARY="$PROJECT_DIR/nasnet-panel"
    cat > "$BACKEND_BINARY" <<FAKE
#!/usr/bin/env bash
echo "panel \$*" >> "$EVENT_LOG"
[[ "\$1 \$2" == "update status" ]] && printf '{\n  "current": "v1.1.0",\n  "available": {\n    "version": "v1.2.0",\n    "notes": "a } b"\n  }\n}\n'
exit 0
FAKE
    chmod +x "$BACKEND_BINARY"
}
test_auto_update_delegates() {
    fake_panel; echo v1.1.0 > "$INSTALL_DIR/.version"
    sudo() { "$@"; }
    action_auto_update > /dev/null || return 1
    contains 'panel update apply' "$EVENT_LOG" || return 1
    absent 'unexpected' "$EVENT_LOG"
}
test_menu_reads_the_panel_check() {
    fake_panel
    [[ "$(panel_offered_update)" == v1.2.0 ]] || { fail "offered: $(panel_offered_update)"; return 1; }
    absent 'update check' "$EVENT_LOG"
}
test_release_manifest_fields() {
    printf '{\n  "schema": 1,\n  "version": "v1.2.0",\n  "assets": {\n    "nasnet-panel-offline-linux-amd64.tar.gz": {\n      "sha256": "%s",\n      "size": 5\n    },\n    "nasnet-tool.sh": {\n      "sha256": "%s",\n      "size": 7\n    }\n  }\n}\n' \
        "$(printf 'a%.0s' {1..64})" "$(printf 'b%.0s' {1..64})" > "$PROJECT_DIR/release.json"
    [[ "$(manifest_field "$PROJECT_DIR/release.json" version)" == v1.2.0 ]] || { fail version; return 1; }
    [[ "$(manifest_sha "$PROJECT_DIR/release.json" nasnet-tool.sh)" == "$(printf 'b%.0s' {1..64})" ]] || { fail tool; return 1; }
    [[ "$(manifest_sha "$PROJECT_DIR/release.json" nasnet-panel-offline-linux-amd64.tar.gz)" == "$(printf 'a%.0s' {1..64})" ]] || { fail bundle; return 1; }
    [[ -z "$(manifest_sha "$PROJECT_DIR/release.json" nasnet-panel-offline-linux-arm64.tar.gz)" ]]
}
test_unverifiable_signature_is_said() {
    RELEASE_KEYS=()
    : > "$PROJECT_DIR/f"; : > "$PROJECT_DIR/f.sig"
    local rc=0
    verify_release_sig "$PROJECT_DIR/f" "$PROJECT_DIR/f.sig" || rc=$?
    [[ $rc -eq 2 ]] || { fail "rc $rc"; return 1; }
}
test_release_signature_checked() {
    openssl version 2>/dev/null | grep -q '^OpenSSL 3' || { echo "  (no OpenSSL 3 here, skipped)"; return 0; }
    local d="$PROJECT_DIR"
    openssl genpkey -algorithm ed25519 -out "$d/k.pem" 2>/dev/null || return 1
    RELEASE_KEYS=("$(openssl pkey -in "$d/k.pem" -pubout -outform DER 2>/dev/null | base64 | tr -d '\n')")
    echo release > "$d/f"
    openssl pkeyutl -sign -inkey "$d/k.pem" -rawin -in "$d/f" 2>/dev/null | base64 > "$d/f.sig" || return 1
    verify_release_sig "$d/f" "$d/f.sig" || { fail 'good signature refused'; return 1; }
    echo tampered > "$d/f"
    if verify_release_sig "$d/f" "$d/f.sig"; then fail 'bad signature accepted'; return 1; fi
}
test_cli_fetch_takes_the_release_copy() {
    RELEASE_KEYS=()
    local tool="$PROJECT_DIR/tool.sh" sha
    printf '#!/usr/bin/env bash\necho new\n' > "$tool"
    sha=$(sha256sum "$tool" | awk '{print $1}')
    printf '{"version":"v1.2.0","assets":{"nasnet-tool.sh":{"sha256":"%s","size":1}}}' "$sha" > "$PROJECT_DIR/rel.json"
    curl() {
        local out="" url="${*: -1}"
        while [[ $# -gt 0 ]]; do [[ "$1" == -o ]] && out="$2"; shift; done
        echo "curl $url" >> "$EVENT_LOG"
        case "$url" in
            */releases/latest/download/release.json) cp "$PROJECT_DIR/rel.json" "$out" ;;
            */releases/latest/download/release.json.sig) echo sig > "$out" ;;
            */releases/latest/download/nasnet-tool.sh) cp "$tool" "$out" ;;
            *) return 22 ;;
        esac
    }
    fetch_release_tool "$PROJECT_DIR/got" || { fail 'release copy refused'; return 1; }
    contains 'echo new' "$PROJECT_DIR/got" || return 1
    absent 'raw.githubusercontent.com' "$EVENT_LOG" || return 1
    printf '#!/usr/bin/env bash\necho evil\n' > "$tool"
    if fetch_release_tool "$PROJECT_DIR/got"; then fail 'a copy that does not match was taken'; return 1; fi
}
test_sources_without_home() {
    # the panel's update runner is a bare systemd unit: no HOME
    ( unset HOME; set -u; source "$ROOT/nasnet-tool.sh" ) >/dev/null 2>&1 || { fail 'the script needs HOME'; return 1; }
}
test_file_run_copies_itself() {
    sudo() { "$@"; }
    save_self "$PROJECT_DIR/installed" || { fail 'no copy saved'; return 1; }
    cmp -s "$ROOT/nasnet-tool.sh" "$PROJECT_DIR/installed" || { fail 'saved copy differs'; return 1; }
    absent 'curl' "$EVENT_LOG"
}
test_pipe_run_fetches_its_copy() {
    # bash <(curl …) runs the script from a pipe, which can't be copied
    local dir="$PROJECT_DIR"
    source <(cat "$ROOT/nasnet-tool.sh")
    curl() {
        local out="" url="${*: -1}"
        while [[ $# -gt 0 ]]; do [[ "$1" == -o ]] && out="$2"; shift; done
        echo "curl $url" >> "$EVENT_LOG"
        cp "$ROOT/nasnet-tool.sh" "$out"
    }
    sudo() { "$@"; }
    save_self "$dir/installed" || { fail 'no copy saved'; return 1; }
    cmp -s "$ROOT/nasnet-tool.sh" "$dir/installed" || { fail 'saved copy differs'; return 1; }
    contains 'curl https://raw.githubusercontent.com/nasnet-community/nasnet-panel-linux/main/nasnet-tool.sh' "$EVENT_LOG" || return 1
    # a box with the nasnet command hints that instead
    [[ -x /usr/local/bin/nasnet || "$(install_command)" == "bash <(curl -fsSL $TOOL_URL) install" ]] || { fail "hint was $(install_command)"; return 1; }
}
test_runs_from_a_pipe() {
    # a root-owned install makes it fetch a copy and rerun under sudo
    [[ -d /usr/local/nasnet-panel/data && ! -w /usr/local/nasnet-panel/data ]] && return 0
    bash <(cat "$ROOT/nasnet-tool.sh") --help > "$PROJECT_DIR/out" 2>&1 || { fail 'help failed from a pipe'; return 1; }
    contains 'Usage: nasnet-tool.sh' "$PROJECT_DIR/out" || return 1
    if bash <(cat "$ROOT/nasnet-tool.sh") < /dev/null > "$PROJECT_DIR/out" 2>&1; then fail 'menu ran without a terminal'; return 1; fi
    contains 'bash <(curl -fsSL https://raw.githubusercontent.com/' "$PROJECT_DIR/out"
}
RESET_HASH='$2a$10$YN/ZfhKoWOGMv98B.8KvTO.q6TzrGFve34zI9kEwTQ42lCcaobdC2'
# Default install: systemd + SQLite. The fake panel binary logs how it was run.
reset_fixture() {
    DEPLOY_MODE=systemd; DB_DRIVER=sqlite; DB_PATH="$INSTALL_DIR/data/nasnet_panel.db"
    BACKEND_BINARY="$INSTALL_DIR/bin/nasnet-panel"; mkdir -p "$INSTALL_DIR/data" "$INSTALL_DIR/bin"
    printf '%s\n' 'ADMIN_USERNAME=admin' "ADMIN_PASSWORD_HASH='\$2a\$10\$old-hash'" 'OTHER=kept' > "$ENV_FILE"
    chmod 600 "$ENV_FILE"
    printf 'ADMIN_USERNAME=admin\nADMIN_PASSWORD="generated-at-install"\n' > "$INSTALL_DIR/admin-credentials.env"
    wizard_gen_bcrypt() { [[ "$1" == new-password-1 ]] && printf '%s' "$RESET_HASH"; }
    _sync_env_to_install_dir() { echo synced >> "$EVENT_LOG"; }
}
fake_panel_binary() {
    {
        echo '#!/usr/bin/env bash'
        echo '{ echo "args=$*"; echo "cwd=$PWD"; echo "driver=${DB_DRIVER:-} path=${DB_PATH:-} dbpass=${DB_PASSWORD:-}"; echo "stdin=$(cat)"; } >> "'"$EVENT_LOG"'"'
        [[ -z "${2:-}" ]] || printf 'echo %q >&2\n' "$2"
        echo "exit ${1:-0}"
    } > "$BACKEND_BINARY"
    chmod +x "$BACKEND_BINARY"
}
reset_password() {
    action_reset_admin_password > "$PROJECT_DIR/reset-screen" 2>&1 <<'INPUT'
new-password-1
new-password-1
INPUT
}
reset_env_hash() { (set +u; source "$ENV_FILE"; printf '%s' "$ADMIN_PASSWORD_HASH"); }
logged_before() {
    local first second
    first=$(grep -Fn -m1 -- "$1" "$3" | cut -d: -f1); second=$(grep -Fn -m1 -- "$2" "$3" | cut -d: -f1)
    [[ -n "$first" && -n "$second" && $first -lt $second ]] || fail "$1 not before $2 in $3"
}
env_value() { (set +u; source "$ENV_FILE"; printf '%s' "${!1:-}"); }
# An install whose password was later changed in the panel: that settings row
# wins over .env, so a password chosen in the wizard must reach it too.
# $1 deploy mode, $2 database; RERUN_CHOICE picks the existing-config menu entry.
wizard_rerun_fixture() {
    answers; WIZ_DEPLOY_MODE="$1"; WIZ_DB_DRIVER="$2"; WIZ_ADMIN_HASH='$2a$10$old-hash'
    RERUN_DEPLOY="$1"; RERUN_DRIVER="$2"; RERUN_CHOICE=1; RERUN_ROUTER=false
    [[ "$1" == systemd ]] || WIZ_INSTALL_METHOD=source
    wizard_write_env "$1" test > /dev/null || return 1
    BACKEND_BINARY="$INSTALL_DIR/bin/nasnet-panel"; mkdir -p "$INSTALL_DIR/data" "$INSTALL_DIR/bin"
    : > "$INSTALL_DIR/data/nasnet_panel.db"; fake_panel_binary 0
    wizard_prereqs_systemd() { :; }; wizard_prereqs_docker() { :; }; wizard_setup_postgres() { :; }
    wizard_clone_repo() { :; }; wizard_open_firewall() { :; }; _sync_env_to_install_dir() { :; }
    wizard_gen_secret() { echo fixture-jwt; }; wizard_gen_password() { echo fixture-generated-password; }
    wizard_gen_bcrypt() { [[ "$1" == new-password-1 || "$1" == fixture-generated-password ]] && printf '%s' "$RESET_HASH"; }
    wizard_build_start_systemd() { WIZ_PROVISIONED=true; echo started >> "$EVENT_LOG"; }
    wizard_build_start_docker() { WIZ_PROVISIONED=true; echo started >> "$EVENT_LOG"; }
    sudo() { case "$1" in -v) return 0 ;; mkdir|install) command "$@" ;; *) echo "sudo $*" >> "$EVENT_LOG" ;; esac; }
    docker() {
        case "$1" in
            ps) echo nasnet_panel_backend ;;
            exec) echo "docker $* stdin=$(cat)" >> "$EVENT_LOG" ;;
        esac
    }
    # Without a .env the install starts from defaults and generates a password.
    wizard_default_settings() {
        answers; WIZ_DEPLOY_MODE="$RERUN_DEPLOY"; WIZ_DB_DRIVER="$RERUN_DRIVER"; WIZ_ROUTER_MODE="$RERUN_ROUTER"
        WIZ_JWT_SECRET=''; WIZ_ADMIN_HASH=''; WIZ_ADMIN_PASS=new-password-1; WIZ_ADMIN_GENERATED=true
        [[ "$RERUN_ROUTER" != true ]] || WIZ_ADMIN_PASS=$(wizard_gen_password)
    }
    arrow_menu() {
        case "$1" in
            'Ready to install') printf -v "$2" 0 ;;
            'Retry installation') printf -v "$2" 2 ;;
            *) fail "unexpected menu $1"; exit 1 ;;
        esac
    }
}
rerun_wizard() { wizard_install < /dev/null > "$PROJECT_DIR/wizard-screen" 2>&1; }
test_reset_password_takes_effect() {
    reset_fixture; fake_panel_binary 0; : > "$DB_PATH"
    reset_password || return 1
    # The panel binary writes the row login reads on every request.
    contains 'args=set-admin-password-hash' "$EVENT_LOG" && contains "cwd=$INSTALL_DIR" "$EVENT_LOG" || return 1
    contains "driver=sqlite path=$DB_PATH" "$EVENT_LOG" && contains "stdin=$RESET_HASH" "$EVENT_LOG" || return 1
    [[ "$(reset_env_hash)" == "$RESET_HASH" ]] || return 1
    [[ $(grep -c '^ADMIN_PASSWORD_HASH=' "$ENV_FILE") -eq 1 ]] && contains 'OTHER=kept' "$ENV_FILE" || return 1
    [[ ! -e "$ENV_FILE.bak" && ! -e "$INSTALL_DIR/admin-credentials.env" ]] && contains synced "$EVENT_LOG" || return 1
    local mode
    mode=$(stat -f '%Lp' "$ENV_FILE" 2>/dev/null) || mode=$(stat -c '%a' "$ENV_FILE")
    [[ "$mode" == 600 ]] || return 1
    contains 'It works now, no restart needed' "$PROJECT_DIR/reset-screen" || return 1
    absent 'Restart the backend' "$PROJECT_DIR/reset-screen" && absent 'Could not' "$PROJECT_DIR/reset-screen" || return 1
    absent new-password-1 "$PROJECT_DIR/reset-screen"
}
test_reset_password_failure_changes_nothing() {
    reset_fixture; fake_panel_binary 1 'Error: connect to database: disk I/O error'; : > "$DB_PATH"
    local before; before=$(cat "$ENV_FILE")
    reset_password || return 1
    contains 'Could not save the new password in the panel database: Error: connect to database: disk I/O error' "$PROJECT_DIR/reset-screen" || return 1
    contains 'The password was not changed' "$PROJECT_DIR/reset-screen" || return 1
    [[ "$(cat "$ENV_FILE")" == "$before" && -f "$INSTALL_DIR/admin-credentials.env" ]] && absent synced "$EVENT_LOG"
}
test_reset_password_before_first_start() {
    reset_fixture; fake_panel_binary 0
    reset_password || return 1
    # No database yet: .env is all the panel will read, and nothing creates the file.
    absent args= "$EVENT_LOG" && [[ ! -e "$DB_PATH" ]] || return 1
    [[ "$(reset_env_hash)" == "$RESET_HASH" ]] || return 1
    contains 'the panel uses it when it starts' "$PROJECT_DIR/reset-screen"
}
# Older panel binaries lack the subcommand: fall back to SQL on the real schema
# (GORM's DDL for settings), replacing a password set earlier in the panel.
test_reset_password_sql_fallback_sqlite() {
    command -v sqlite3 > /dev/null || { echo 'SKIP: sqlite3 not installed'; return 0; }
    reset_fixture; fake_panel_binary 1 'Error: unknown command "set-admin-password-hash" for "nasnet-panel"'
    sqlite3 "$DB_PATH" 'CREATE TABLE `settings` (`key` text,`value` text,`type` text,`category` text,`description` text,`label` text,`sensitive` numeric DEFAULT false,`requires_restart` numeric DEFAULT false,PRIMARY KEY (`key`));' || return 1
    sqlite3 "$DB_PATH" "INSERT INTO settings VALUES ('admin_password_hash', 'panel-set-hash', 'string', 'admin', 'd', 'l', 0, 0);" || return 1
    reset_password || return 1
    [[ "$(sqlite3 "$DB_PATH" "SELECT value FROM settings WHERE key = 'admin_password_hash';")" == "$RESET_HASH" ]] || return 1
    contains 'It works now' "$PROJECT_DIR/reset-screen" || return 1
    # No row yet (password never changed in the panel): insert one.
    sqlite3 "$DB_PATH" "DELETE FROM settings;" && : > "$EVENT_LOG" || return 1
    reset_password || return 1
    [[ "$(sqlite3 "$DB_PATH" "SELECT value || '|' || category || '|' || sensitive FROM settings;")" == "$RESET_HASH|admin|0" ]]
}
test_reset_password_postgres_systemd() {
    reset_fixture; fake_panel_binary 0; DB_DRIVER=postgres; DB_PASSWORD='db-s3cret'
    reset_password || return 1
    contains 'driver=postgres path=' "$EVENT_LOG" && contains 'dbpass=db-s3cret' "$EVENT_LOG" || return 1
    # Passed in the environment, never as an argument visible in ps.
    contains 'args=set-admin-password-hash' "$EVENT_LOG" && absent 'args=set-admin-password-hash db-s3cret' "$EVENT_LOG" || return 1
    contains 'It works now' "$PROJECT_DIR/reset-screen"
}
# The panel comes finished from ghcr.io: nothing gets built, and no token is needed.
test_docker_downloads_the_panel() {
    answers; DEPLOY_MODE=docker; WIZ_DEPLOY_MODE=docker
    get_compose_cmd() { echo compose; }
    compose() { echo "compose $*" >> "$EVENT_LOG"; [[ "${pull_fails:-}" != true || "$*" != *' pull app' ]]; }
    wizard_verify_install() { :; }
    wizard_build_start_docker > /dev/null || return 1
    logged_before ' pull app' ' up -d' "$EVENT_LOG" || return 1
    absent ' build' "$EVENT_LOG" || return 1
    : > "$EVENT_LOG"; local pull_fails=true
    if wizard_build_start_docker > /dev/null; then fail 'started without the panel'; return 1; fi
    absent ' up -d' "$EVENT_LOG" || return 1
    contains "image: $PANEL_IMAGE:" "$ROOT/docker-compose.yml"
}
test_docker_sees_a_new_image() {
    local runs=sha256:old newest=sha256:old
    docker() {
        echo "docker $*" >> "$EVENT_LOG"
        case "$1" in
            inspect) [[ -n "$runs" ]] && echo "$runs" ;;
            image) echo "$newest" ;;
        esac
    }
    if _docker_panel_outdated; then fail 'the same image is seen as another'; return 1; fi
    contains "$PANEL_IMAGE:latest" "$EVENT_LOG" || return 1
    newest=sha256:new; _docker_panel_outdated || return 1
    runs=''; _docker_panel_outdated || return 1
    runs=sha256:old; PANEL_VERSION=v1.4.0; _docker_panel_outdated || return 1
    contains "$PANEL_IMAGE:v1.4.0" "$EVENT_LOG"
}
# A rerun of the installer writes .env again and keeps the version somebody picked.
test_docker_keeps_the_picked_version() {
    answers; PANEL_VERSION=v1.4.0
    wizard_write_env docker test > /dev/null || return 1
    contains 'PANEL_VERSION=v1.4.0' "$ENV_FILE" || return 1
    wizard_write_env systemd test > /dev/null || return 1
    absent PANEL_VERSION "$ENV_FILE"
}
test_reset_password_docker() {
    reset_fixture; DEPLOY_MODE=docker; DB_DRIVER=postgres
    local running="nasnet_panel_backend" panel_binary=new
    docker() {
        case "$1" in
            ps) printf '%s\n' $running ;;
            exec)
                echo "docker $* stdin=$(cat)" >> "$EVENT_LOG"
                if [[ "$*" == *' ./main '* && "$panel_binary" == old ]]; then
                    echo 'Error: unknown command "set-admin-password-hash" for "nasnet-panel"' >&2; return 1
                fi ;;
        esac
    }
    reset_password || return 1
    contains "docker exec -i nasnet_panel_backend ./main set-admin-password-hash stdin=$RESET_HASH" "$EVENT_LOG" || return 1
    contains 'It works now' "$PROJECT_DIR/reset-screen" || return 1
    # Old image: the same upsert through psql in the database container.
    : > "$EVENT_LOG"; panel_binary=old; running="nasnet_panel_backend nasnet_panel_db"
    reset_password || return 1
    contains 'docker exec -i nasnet_panel_db psql -U postgres -d nasnet_panel -v ON_ERROR_STOP=1 -q -c INSERT INTO settings' "$EVENT_LOG" || return 1
    contains "'admin_password_hash', '$RESET_HASH'" "$EVENT_LOG" && contains 'ON CONFLICT ("key") DO UPDATE SET "value" = excluded."value";' "$EVENT_LOG" || return 1
    contains 'It works now' "$PROJECT_DIR/reset-screen" || return 1
    # Stopped container: say so and change nothing.
    : > "$EVENT_LOG"; running=''; local before; before=$(cat "$ENV_FILE")
    reset_password || return 1
    contains 'is not running; start it and retry' "$PROJECT_DIR/reset-screen" && [[ "$(cat "$ENV_FILE")" == "$before" ]]
}
# Panel login is a single admin; users.is_admin only marks Telegram bot admins,
# and the old action could not create a login (it was PostgreSQL-only, too).
test_security_menu_has_no_create_admin() {
    local items=''
    arrow_menu() { items="$*"; printf -v "$2" %s -1; }
    menu_security || return 1
    [[ "$items" == *'Reset Admin Password'* && "$items" != *'Create Admin User'* ]] || return 1
    if declare -F action_create_admin_user > /dev/null; then fail 'action_create_admin_user still defined'; return 1; fi
}
test_wizard_new_password_systemd_sqlite() {
    wizard_rerun_fixture systemd sqlite || return 1
    rm -f "$ENV_FILE"
    rerun_wizard || return 1
    # Stored by the panel binary once the service runs, then recorded as done.
    logged_before started 'args=set-admin-password-hash' "$EVENT_LOG" || return 1
    contains "driver=sqlite path=$INSTALL_DIR/data/nasnet_panel.db" "$EVENT_LOG" && contains "stdin=$RESET_HASH" "$EVENT_LOG" || return 1
    [[ "$(env_value ADMIN_PASSWORD_HASH)" == "$RESET_HASH" && "$(env_value ADMIN_PASSWORD_PENDING)" == false ]] || return 1
    contains 'Password: new-password-1' "$PROJECT_DIR/wizard-screen"
}
test_wizard_new_password_systemd_postgres() {
    wizard_rerun_fixture systemd postgres || return 1
    rm -f "$ENV_FILE"
    rerun_wizard || return 1
    logged_before started 'args=set-admin-password-hash' "$EVENT_LOG" || return 1
    contains 'driver=postgres path=' "$EVENT_LOG" && contains 'dbpass=existing-password' "$EVENT_LOG" || return 1
    contains "stdin=$RESET_HASH" "$EVENT_LOG" && [[ "$(env_value ADMIN_PASSWORD_PENDING)" == false ]]
}
test_wizard_new_password_docker() {
    local driver
    for driver in postgres sqlite; do
        (
            wizard_rerun_fixture docker "$driver" || exit 1
            rm -f "$ENV_FILE"
            rerun_wizard || exit 1
            logged_before started "docker exec -i nasnet_panel_backend ./main set-admin-password-hash stdin=$RESET_HASH" "$EVENT_LOG" || exit 1
            [[ "$(env_value ADMIN_PASSWORD_PENDING)" == false ]]
        ) || { fail "docker $driver"; return 1; }
        rm -rf "$INSTALL_DIR" && mkdir -p "$INSTALL_DIR" && : > "$EVENT_LOG"
    done
}
# A router install shows its generated password; it must work.
test_wizard_generated_password_router() {
    wizard_rerun_fixture systemd sqlite || return 1
    RERUN_ROUTER=true; rm -f "$ENV_FILE"
    rerun_wizard || return 1
    contains 'Password: fixture-generated-password' "$PROJECT_DIR/wizard-screen" || return 1
    logged_before started "stdin=$RESET_HASH" "$EVENT_LOG"
}
# A fresh install has no row yet; the panel reads .env until one is saved.
test_wizard_password_fresh_install() {
    wizard_rerun_fixture systemd sqlite || return 1
    rm -f "$ENV_FILE" "$INSTALL_DIR/data/nasnet_panel.db"
    rerun_wizard || return 1
    contains started "$EVENT_LOG" && absent 'args=' "$EVENT_LOG" || return 1
    [[ "$(env_value ADMIN_PASSWORD_HASH)" == "$RESET_HASH" && "$(env_value ADMIN_PASSWORD_PENDING)" == false ]] || return 1
    # Once the panel has created its database, the same hash goes there too.
    rm -f "$ENV_FILE"; : > "$EVENT_LOG"
    wizard_build_start_systemd() { WIZ_PROVISIONED=true; : > "$INSTALL_DIR/data/nasnet_panel.db"; echo started >> "$EVENT_LOG"; }
    rerun_wizard || return 1
    logged_before started "stdin=$RESET_HASH" "$EVENT_LOG"
}
# Keeping the saved password must not undo a change made in the panel since.
test_wizard_saved_settings_keep_panel_password() {
    wizard_rerun_fixture systemd sqlite || return 1
    rerun_wizard || return 1
    contains started "$EVENT_LOG" && absent 'args=' "$EVENT_LOG" || return 1
    [[ "$(env_value ADMIN_PASSWORD_HASH)" == '$2a$10$old-hash' && "$(env_value ADMIN_PASSWORD_PENDING)" == false ]]
}
# A failed save is retried in the same run, or on the next run with saved settings.
test_wizard_password_store_retry() {
    wizard_rerun_fixture systemd sqlite || return 1
    rm -f "$ENV_FILE"
    fake_panel_binary 1 'Error: connect to database: disk I/O error'
    if rerun_wizard; then fail 'unsaved password reported complete'; return 1; fi
    contains 'not saved in the panel database: Error: connect to database: disk I/O error' "$PROJECT_DIR/wizard-screen" || return 1
    [[ "$(env_value ADMIN_PASSWORD_HASH)" == "$RESET_HASH" && "$(env_value ADMIN_PASSWORD_PENDING)" == true ]] || return 1
    # The next run keeps the saved settings and stores the pending password.
    : > "$EVENT_LOG"; fake_panel_binary 0
    rerun_wizard || return 1
    logged_before started "stdin=$RESET_HASH" "$EVENT_LOG" && [[ "$(env_value ADMIN_PASSWORD_PENDING)" == false ]] || return 1
    # "Retry access checks only" also saves it once the panel answers.
    rm -f "$ENV_FILE"; : > "$EVENT_LOG"; fake_panel_binary 1 'Error: database is locked'
    arrow_menu() {
        case "$1" in
            'Ready to install') printf -v "$2" 0 ;;
            'Retry installation') : > "$EVENT_LOG"; fake_panel_binary 0; printf -v "$2" 1 ;;
        esac
    }
    wizard_verify_install() { echo verified >> "$EVENT_LOG"; }
    rerun_wizard || return 1
    logged_before verified "stdin=$RESET_HASH" "$EVENT_LOG" && [[ "$(env_value ADMIN_PASSWORD_PENDING)" == false ]]
}
test_install_flags() {
    parse_install_flags > /dev/null || return 1
    [[ -z "$INSTALL_ROLE" && -z "$INSTALL_DB" && "$INSTALL_DOCKER" == false ]] || return 1
    parse_install_flags --vpn-server --postgres --source --yes > /dev/null || return 1
    [[ "$INSTALL_ROLE" == vpn-server && "$INSTALL_DB" == postgres && "$INSTALL_SOURCE" == true && "$INSTALL_YES" == true ]] || return 1
    INSTALL_ROLE=''; parse_install_flags --docker > /dev/null || return 1
    [[ "$INSTALL_ROLE" == vpn-server ]] || return 1
    INSTALL_ROLE=''; parse_install_flags --domain panel.example.com --email=me@example.com > /dev/null || return 1
    [[ "$INSTALL_ROLE" == vpn-server && "$INSTALL_DOMAIN" == panel.example.com && "$INSTALL_EMAIL" == me@example.com ]] || return 1
    local bad
    for bad in '--router --docker' '--domain panel.example.com' '--email me@example.com' '--domain 203.0.113.9 --email me@example.com' \
        '--domain' '--wat' '--offline --docker'; do
        ( INSTALL_ROLE=''; INSTALL_DOMAIN=''; INSTALL_EMAIL=''; INSTALL_DOCKER=false; OFFLINE_MODE=false
          parse_install_flags $bad > "$PROJECT_DIR/flags" ) && { fail "accepted: $bad"; return 1; }
    done
    return 0
}
test_cloud_guard() {
    local dmi="$PROJECT_DIR/dmi" route='' addrs=''
    mkdir -p "$dmi"; NASNET_DMI_DIR="$dmi"
    ip() { if [[ "$2" == route ]]; then printf '%s\n' "$route"; else printf '%s\n' "$addrs"; fi; }
    # A one-port home router behind a modem passes.
    echo 'Raspberry Pi Foundation' > "$dmi/sys_vendor"
    route='default via 192.168.1.1 dev eth0 proto dhcp'; addrs='2: eth0    inet 192.168.1.20/24 brd 192.168.1.255 scope global eth0'
    if cloud_server_signal > /dev/null; then fail 'home router flagged'; return 1; fi
    # So does PPPoE with a public address.
    route='default dev ppp0 scope link'; addrs='5: ppp0    inet 203.0.113.7 peer 10.0.0.1/32 scope global ppp0'
    if cloud_server_signal > /dev/null; then fail 'PPPoE flagged'; return 1; fi
    # A public address right on the wired uplink looks like a VPS.
    route='default via 203.0.113.1 dev eth0'; addrs='2: eth0    inet 203.0.113.7/24 scope global eth0'
    [[ "$(cloud_server_signal)" == *'eth0 holds the public address 203.0.113.7'* ]] || return 1
    # So does a known cloud vendor, whatever the address.
    route='default via 10.0.0.1 dev eth0'; addrs='2: eth0    inet 10.0.0.5/24 scope global eth0'
    echo 'Hetzner' > "$dmi/sys_vendor"
    [[ "$(cloud_server_signal)" == *Hetzner* ]] || return 1
    # The guard stops a default router install there; --router or --vpn-server go on.
    local WIZ_ROUTER_MODE=true
    if wizard_router_guard > "$PROJECT_DIR/guard"; then fail 'cloud router install allowed'; return 1; fi
    contains '--vpn-server' "$PROJECT_DIR/guard" || return 1
    INSTALL_FORCE_ROUTER=true; wizard_router_guard > /dev/null || return 1
    INSTALL_FORCE_ROUTER=false; WIZ_ROUTER_MODE=false; wizard_router_guard > /dev/null
}
test_install_vpn_domain() {
    INSTALL_ROLE=vpn-server; INSTALL_DOMAIN=panel.example.com; INSTALL_EMAIL=me@example.com
    local WIZ_ROUTER_MODE WIZ_DEPLOY_MODE WIZ_INSTALL_METHOD WIZ_DB_DRIVER WIZ_DB_USER=nasnet_panel WIZ_MODE WIZ_ACCESS_PROTO
    local WIZ_SELF_SIGNED WIZ_DOMAIN WIZ_API_DOMAIN WIZ_PANEL_DOMAIN WIZ_APP_BASE_URL WIZ_SUB_PANEL_URL WIZ_APP_PORT WIZ_BASE_PATH
    local WIZ_PATH_GENERATED WIZ_COOKIE_DOMAIN WIZ_COOKIE_SECURE WIZ_ACME_ENABLED WIZ_ACME_EMAIL WIZ_ACME_STAGING WIZ_TLS_CERT_FILE
    local WIZ_TLS_KEY_FILE WIZ_AGENT_HUB_URL WIZ_DERIVED_API WIZ_DERIVED_PANEL WIZ_ADMIN_PASS WIZ_ADMIN_HASH WIZ_ADMIN_GENERATED WIZ_IP=''
    wizard_random_port() { echo 23456; }; wizard_gen_password() { echo fixture-generated-password; }
    wizard_default_settings > /dev/null || return 1
    [[ "$WIZ_APP_BASE_URL" == https://panel.example.com:23456 && "$WIZ_SUB_PANEL_URL" == https://panel.example.com:23456/* ]] || return 1
    [[ "$WIZ_ACME_ENABLED" == true && "$WIZ_ACME_EMAIL" == me@example.com && "$WIZ_COOKIE_SECURE" == true && "$WIZ_SELF_SIGNED" == false ]] || return 1
    [[ "$WIZ_ROUTER_MODE" == false && "$WIZ_DEPLOY_MODE" == systemd && "$WIZ_ADMIN_PASS" == fixture-generated-password ]]
}
test_install_docker_postgres() {
    INSTALL_ROLE=vpn-server; INSTALL_DOCKER=true; INSTALL_DB=postgres
    local WIZ_ROUTER_MODE WIZ_DEPLOY_MODE WIZ_INSTALL_METHOD WIZ_DB_DRIVER WIZ_DB_USER=nasnet_panel WIZ_MODE WIZ_ACCESS_PROTO
    local WIZ_SELF_SIGNED WIZ_DOMAIN WIZ_API_DOMAIN WIZ_PANEL_DOMAIN WIZ_APP_BASE_URL WIZ_SUB_PANEL_URL WIZ_APP_PORT WIZ_BASE_PATH
    local WIZ_PATH_GENERATED WIZ_COOKIE_DOMAIN WIZ_COOKIE_SECURE WIZ_ACME_ENABLED WIZ_ACME_EMAIL WIZ_ACME_STAGING WIZ_TLS_CERT_FILE
    local WIZ_TLS_KEY_FILE WIZ_AGENT_HUB_URL WIZ_DERIVED_API WIZ_DERIVED_PANEL WIZ_ADMIN_PASS WIZ_ADMIN_HASH WIZ_ADMIN_GENERATED WIZ_IP=''
    wizard_random_port() { echo 23456; }; wizard_detect_ip() { echo 192.0.2.1; }; wizard_gen_password() { echo fixture-generated-password; }
    wizard_default_settings > /dev/null || return 1
    [[ "$WIZ_DEPLOY_MODE" == docker && "$WIZ_INSTALL_METHOD" == source && "$WIZ_DB_DRIVER" == postgres && "$WIZ_DB_USER" == postgres ]]
}
test_saved_engine_change_blocked() {
    answers; WIZ_DB_DRIVER=sqlite; wizard_write_env systemd test >/dev/null || return 1
    INSTALL_DB=postgres
    arrow_menu() { fail "unexpected menu $1"; exit 1; }
    wizard_apply_install() { echo mutation >> "$EVENT_LOG"; }
    if wizard_install > "$PROJECT_DIR/out"; then fail 'engine change accepted'; return 1; fi
    contains 'requires a separate data migration' "$PROJECT_DIR/out" && [[ ! -s "$EVENT_LOG" ]]
}
test_install_yes_skips_review() {
    INSTALL_ROLE=vpn-server; INSTALL_YES=true
    arrow_menu() { fail "unexpected menu $1"; exit 1; }
    wizard_random_port() { echo 12345; }; wizard_detect_ip() { echo 192.0.2.1; }
    wizard_gen_password() { echo fixture-generated-password; }
    sudo() { [[ "$1" == -v ]]; }
    wizard_apply_install() { WIZ_ADMIN_HASH=fixture-hash; WIZ_JWT_SECRET=fixture-secret; echo applied >> "$EVENT_LOG"; }
    _sync_env_to_install_dir() { :; }
    curl() { printf '{"status":"ok"}'; }
    wizard_install < /dev/null > "$PROJECT_DIR/out" 2>&1 || return 1
    contains applied "$EVENT_LOG" && contains fixture-generated-password "$PROJECT_DIR/out"
}
# ── What a router needs ──
not_a_router() {
    unset -f router_problems; source <(sed -n '/^router_problems() {/,/^}/p' "$ROOT/nasnet-tool.sh")
    NASNET_OS_RELEASE="$PROJECT_DIR/os-release"
    printf 'PRETTY_NAME="%s"\nID=%s\nVERSION_ID="%s"\n' "$1" "$2" "$3" > "$NASNET_OS_RELEASE"
    in_container() { return 1; }; has_systemd() { return 0; }; systemctl() { [[ "$1" == is-active ]]; }
    bounded() { shift; "$@"; }; cloud_server_signal() { return 1; }
    wizard_apply_install() { echo applied >> "$EVENT_LOG"; return 1; }
}
test_router_needs_ubuntu_2404() {
    not_a_router 'Debian GNU/Linux 12 (bookworm)' debian 12
    local try
    for try in '--yes' '--yes --router' '' '--offline --yes' '--yes --postgres'; do
        INSTALL_ROLE=""; INSTALL_FORCE_ROUTER=false; INSTALL_YES=false; INSTALL_DB=""; OFFLINE_MODE=false
        parse_install_flags $try || return 1
        if wizard_install < /dev/null > "$PROJECT_DIR/out" 2>&1; then fail "installed a router: $try"; return 1; fi
        contains 'A router needs Ubuntu 24.04. This machine runs Debian GNU/Linux 12 (bookworm).' "$PROJECT_DIR/out" || return 1
        grep -Eq 'install.* --vpn-server --yes$' "$PROJECT_DIR/out" || { fail "no command for: $try"; return 1; }
    done
    contains '--postgres --vpn-server --yes' "$PROJECT_DIR/out" || return 1
    # saved settings of a router too
    answers; WIZ_ROUTER_MODE=true; wizard_write_env systemd test > /dev/null; INSTALL_YES=true; INSTALL_ROLE=""
    if wizard_install < /dev/null > "$PROJECT_DIR/out" 2>&1; then fail 'installed from saved settings'; return 1; fi
    contains 'A router needs Ubuntu 24.04' "$PROJECT_DIR/out" && [[ ! -s "$EVENT_LOG" ]]
}
test_router_needs_the_rest() {
    not_a_router 'Ubuntu 24.04.3 LTS' ubuntu 24.04
    [[ -z "$(router_problems)" ]] || return 1
    in_container() { return 0; }; systemctl() { return 3; }
    router_problems > "$PROJECT_DIR/out"
    contains "can't run in a container" "$PROJECT_DIR/out" && contains 'systemctl enable --now systemd-networkd' "$PROJECT_DIR/out" || return 1
    has_systemd() { return 1; }; WIZ_ROUTER_MODE=true
    if wizard_router_check > "$PROJECT_DIR/out"; then return 1; fi
    contains "doesn't use systemd" "$PROJECT_DIR/out" && absent '--vpn-server' "$PROJECT_DIR/out"
}
test_router_check_offers_a_vpn_server() {
    not_a_router 'Ubuntu 26.04 LTS' ubuntu 26.04
    somebody_to_ask() { return 0; }; confirm_action() { echo "$1" >> "$EVENT_LOG"; return "$ANSWER"; }
    wizard_random_port() { echo 12345; }; wizard_detect_ip() { echo 192.0.2.1; }
    wizard_gen_password() { echo fixture-generated-password; }
    arrow_menu() { [[ "$1" == 'Ready to install' ]] && echo "ready router=$WIZ_ROUTER_MODE" >> "$EVENT_LOG"; printf -v "$2" 1; }
    local ANSWER=1
    if wizard_install > "$PROJECT_DIR/out"; then return 1; fi
    absent ready "$EVENT_LOG" || return 1
    ANSWER=0
    if wizard_install > "$PROJECT_DIR/out"; then return 1; fi
    contains 'Install a VPN server here instead?' "$EVENT_LOG" && contains 'ready router=false' "$EVENT_LOG" && absent applied "$EVENT_LOG"
}

# ── Backups, restoring and uninstalling, on real databases ──
PANEL_SQL="CREATE TABLE settings (key text, value text); CREATE TABLE users (id int); CREATE TABLE nodes (id int); CREATE TABLE subscriptions (id int);"
data_fixture() {
    DEPLOY_MODE=systemd; DB_DRIVER="$1"; SAVED_COPIES_DIR="$PROJECT_DIR/saved"; NASNET_RESTORE_TIMEOUT=1
    BACKUP_DIR="$INSTALL_DIR/data/backups"; mkdir -p "$BACKUP_DIR" "$INSTALL_DIR/data/acme" "$INSTALL_DIR/bin"
    BACKEND_UNIT_FILE="$PROJECT_DIR/nasnet-panel.service"; touch "$BACKEND_UNIT_FILE"
    ROUTER_STATE_DIR="$PROJECT_DIR/state"; ROUTER_SYSCTL_FILE="$PROJECT_DIR/sysctl"; ROLLBACK_UNIT_DIR="$PROJECT_DIR/units"; GUARD_UNIT_FILE="$PROJECT_DIR/units/guard"
    DNS_DIR="$PROJECT_DIR/dns"; DNS_UNIT_FILE="$PROJECT_DIR/dns.service"; DNSMASQ_CONF="$PROJECT_DIR/lan.conf"; NAMES_DIR="$PROJECT_DIR/names"
    DB_PATH="$INSTALL_DIR/data/nasnet_panel.db"
    if [[ "$1" == postgres ]]; then DB_HOST="${TEST_POSTGRES%%:*}"; DB_PORT="${TEST_POSTGRES##*:}"; DB_USER=postgres; DB_PASSWORD=postgres; DB_NAME=postgres; fi
    printf 'DEPLOY_MODE=systemd\nDB_DRIVER=%s\nDB_PATH=%s\nROUTER_MODE=false\nJWT_SECRET_KEY=kept\nAPP_PORT=9761\n' "$1" "$DB_PATH" > "$ENV_FILE"
    # "sudo -v" only asks for the password, and CI isn't root
    sudo() { [[ "$1" == -v ]] || "$@"; }; run_as_root() { :; }; remove_cli_command() { :; }; sleep() { :; }
    systemctl() { echo "systemctl $*" >> "$EVENT_LOG"; }
    _health_ok() { [[ "$(value)" != unusable ]]; }; curl() { return 7; }
    db_run "$PANEL_SQL INSERT INTO settings VALUES ('v', 'old');"
}
db_run() { if is_sqlite; then sqlite3 "$DB_PATH" "$1" > /dev/null; else psql_exec -q -v ON_ERROR_STOP=1 -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;" -c "$1" > /dev/null 2>&1; fi; }
value() { _stored_setting v; }
set_value() { if is_sqlite; then sqlite3 "$DB_PATH" "UPDATE settings SET value='$1'"; else psql_exec -q -c "UPDATE settings SET value='$1'"; fi; }
skip_data_test() {
    if [[ "$1" == sqlite ]]; then command -v sqlite3 > /dev/null || { echo 'SKIP: sqlite3 not installed'; return 0; }
    else [[ -n "${TEST_POSTGRES:-}" ]] || { echo 'SKIP: TEST_POSTGRES not set'; return 0; }; fi
    return 1
}
refused() {
    if restore_database "$1" > "$PROJECT_DIR/out" 2>&1; then fail "restored: $2"; return 1; fi
    [[ "$(value)" == current ]] || { fail "$2 changed the data to '$(value)'"; return 1; }
    absent 'Database restored' "$PROJECT_DIR/out"
}
restore_round_trip() {
    data_fixture "$1"
    local good="$PROJECT_DIR/good" bad="$PROJECT_DIR/bad"
    pg_dump_to_file "$good" && [[ -z "$(backup_problem "$good")" ]] || { fail "$(backup_problem "$good")"; return 1; }
    set_value current
    echo hello > "$bad"; refused "$bad" 'a text file' || return 1
    : > "$bad"; refused "$bad" 'an empty file' || return 1
    head -c "$(( $(wc -c < "$good") * 2 / 3 ))" "$good" > "$bad"; refused "$bad" 'half a file' || return 1
    if is_sqlite; then
        cp "$good" "$bad"; dd if=/dev/zero of="$bad" bs=1 seek=4096 count=2000 conv=notrunc 2> /dev/null; refused "$bad" 'a damaged file' || return 1
        rm "$bad"; sqlite3 "$bad" 'CREATE TABLE other (id int)'; refused "$bad" 'another database' || return 1
    else
        sed 's/subscriptions/other/' "$good" > "$bad"; refused "$bad" 'another database' || return 1
        sed '0,/^SET /s//\\! touch pwned\nSET /' "$good" > "$bad"; refused "$bad" 'a psql command' || return 1
        sed '0,/^SET /s//SELECT 1; \\! touch pwned\nSET /' "$good" > "$bad"; refused "$bad" 'a psql command in a line' || return 1
        sed "0,/^SET /s//SELECT '\nCOPY t FROM stdin;\n'; \\\\! touch pwned\nSET /" "$good" > "$bad"; refused "$bad" 'a psql command behind a quote' || return 1
        sed '0,/^SET /s//SELECT 1; COMMIT;\nSET /' "$good" > "$bad"; refused "$bad" 'a COMMIT in a line' || return 1
        sed 's/^CREATE TABLE public.users/CREATE TABLE public.oops (id nonsense);\n&/' "$good" > "$bad"; refused "$bad" 'an SQL error' || return 1
        contains 'The old data is back' "$PROJECT_DIR/out" || return 1
    fi
    absent 'systemctl stop' <(is_sqlite && cat "$EVENT_LOG") || return 1
    # a good file the panel doesn't start on
    set_value unusable; pg_dump_to_file "$bad"; set_value current
    refused "$bad" 'data the panel fails on' || return 1
    contains 'The old data is back' "$PROJECT_DIR/out" && [[ ! -e "$BACKUP_DIR/.reseed_after_restore" ]] || return 1
    restore_database "$good" > "$PROJECT_DIR/out" 2>&1 || { cat "$PROJECT_DIR/out"; return 1; }
    [[ "$(value)" == old && -e "$BACKUP_DIR/.reseed_after_restore" && ! -e "$DB_PATH.old" ]] || { fail "value $(value)"; return 1; }
    tail -1 "$EVENT_LOG" | grep -q 'systemctl start' || return 1
    contains 'pre_restore_' <(ls "$BACKUP_DIR")
}
test_restore_sqlite() { skip_data_test sqlite || restore_round_trip sqlite; }
test_restore_postgres() { skip_data_test postgres || restore_round_trip postgres; }
uninstall_and_back() {
    data_fixture "$1"
    [[ "$1" != sqlite ]] || sqlite3 "$DB_PATH" 'PRAGMA journal_mode=WAL' > /dev/null
    echo cert > "$INSTALL_DIR/data/acme/key.pem"; echo b > "$BACKUP_DIR/backup_1.sql"; echo ADMIN_PASSWORD=x > "$INSTALL_DIR/admin-credentials.env"
    mkdir "$INSTALL_DIR/certs"; echo own > "$INSTALL_DIR/certs/own.pem"; TLS_CERT_FILE="$INSTALL_DIR/certs/own.pem"
    local env_before copy; env_before=$(cat "$ENV_FILE")
    # the copy fails: nothing goes
    ( _save_into() { return 1; }; if action_uninstall --yes > "$PROJECT_DIR/out"; then exit 1; fi ) || { fail 'uninstalled without a copy'; return 1; }
    [[ -f "$ENV_FILE" && -f "$BACKEND_UNIT_FILE" && "$(value)" == old && -z "$(ls "$SAVED_COPIES_DIR")" ]] || { fail 'a failed copy removed something'; return 1; }
    tail -1 "$EVENT_LOG" | grep -q 'systemctl start' || return 1

    _local_postgres() { return 1; }
    action_uninstall --yes > "$PROJECT_DIR/out" 2>&1 || { cat "$PROJECT_DIR/out"; return 1; }
    copy=$(latest_saved_copy)
    [[ -n "$copy" && ! -e "$INSTALL_DIR" && ! -e "$ENV_FILE" && ! -e "$BACKEND_UNIT_FILE" ]] || { fail 'not uninstalled'; return 1; }
    contains "$copy" "$PROJECT_DIR/out" && [[ "$(ls -ld "$copy")" == drwx------* && "$(ls -ld "$SAVED_COPIES_DIR")" == drwx------* ]] || return 1
    [[ "$(cat "$copy/.env")" == "$env_before" && "$(cat "$copy/data/acme/key.pem")" == cert && -f "$copy/data/backups/backup_1.sql" ]] || return 1

    # an install finds it
    INSTALL_YES=true; WIZ_SAVED_COPY=""
    wizard_offer_saved_copy > "$PROJECT_DIR/out" && contains '--use-copy' "$PROJECT_DIR/out" && [[ -z "$WIZ_SAVED_COPY" ]] || return 1
    INSTALL_USE_COPY=true; JWT_SECRET_KEY=""; WIZ_DEPLOY_MODE=systemd
    wizard_offer_saved_copy > /dev/null || return 1
    [[ "$WIZ_SAVED_COPY" == "$copy" && "$JWT_SECRET_KEY" == kept ]] || return 1
    wizard_place_saved_files || return 1
    [[ "$(cat "$INSTALL_DIR/data/acme/key.pem")" == cert && "$(cat "$INSTALL_DIR/certs/own.pem")" == own && -f "$INSTALL_DIR/admin-credentials.env" ]] || return 1
    BACKUP_DIR="$INSTALL_DIR/data/backups"
    db_run "$PANEL_SQL INSERT INTO settings VALUES ('v', 'fresh');"
    wizard_restore_saved_database > "$PROJECT_DIR/out" 2>&1 || { cat "$PROJECT_DIR/out"; return 1; }
    [[ "$(value)" == old && -z "$WIZ_SAVED_COPY" ]]
}
test_uninstall_keeps_the_data_sqlite() { skip_data_test sqlite || uninstall_and_back sqlite; }
test_uninstall_keeps_the_data_postgres() { skip_data_test postgres || uninstall_and_back postgres; }
test_uninstall_deletes_only_after_a_second_yes() {
    skip_data_test sqlite && return 0
    data_fixture sqlite
    local answers_left=()
    confirm_dangerous() { echo "asked $2" >> "$EVENT_LOG"; local a="${answers_left[0]:-no}"; answers_left=("${answers_left[@]:1}"); [[ "$a" == yes ]]; }
    # --delete-data asks twice before anything goes
    answers_left=(yes no)
    if action_uninstall --delete-data > /dev/null; then return 1; fi
    [[ "$(value)" == old ]] || return 1
    # keep is the default
    ( answers_left=(yes no); action_uninstall > /dev/null ) || return 1
    [[ -n "$(latest_saved_copy)" ]] || return 1
    # and without a person, only when told
    setup; data_fixture sqlite; SAVED_COPIES_DIR="$PROJECT_DIR/saved2"
    action_uninstall --yes --delete-data > /dev/null || return 1
    [[ ! -e "$SAVED_COPIES_DIR" && ! -e "$INSTALL_DIR" ]]
}
# A home runs on without its panel, but nothing may stay that needs it to be safe.
router_fixture() {
    data_fixture sqlite
    mkdir -p "$ROUTER_STATE_DIR" "$ROLLBACK_UNIT_DIR"
    echo 'Environment=NASNET_ROUTER_MODE=1' > "$BACKEND_UNIT_FILE"
    printf 'net.ipv4.ip_forward = 1\nnet.ipv6.conf.eth0.disable_ipv6 = 1\n' > "$ROUTER_SYSCTL_FILE"
    touch "$ROLLBACK_UNIT_DIR/nasnet-netrollback.timer" "$ROLLBACK_UNIT_DIR/nasnet-netrollback.service" "$GUARD_UNIT_FILE"
    echo 'a key' > "$ROUTER_STATE_DIR/snap-7.json"; echo 'a key' > "$ROUTER_STATE_DIR/snap-8.json.tmp"; echo '{}' > "$ROUTER_STATE_DIR/ranges.json"
    # what the panel's own undo does: the row is back and nothing waits
    printf '#!/bin/sh\necho "$*" >> "%s"\nsqlite3 "%s" "UPDATE settings SET value = \x27undone\x27"\nrm "%s/net-pending.json"\n' \
        "$EVENT_LOG" "$DB_PATH" "$ROUTER_STATE_DIR" > "$INSTALL_DIR/bin/nasnet-panel"
    chmod +x "$INSTALL_DIR/bin/nasnet-panel"
}
test_uninstall_leaves_no_open_router() {
    skip_data_test sqlite && return 0
    router_fixture
    echo '{}' > "$ROUTER_STATE_DIR/net-pending.json"
    action_uninstall --yes > "$PROJECT_DIR/out" 2>&1 || { cat "$PROJECT_DIR/out"; return 1; }
    contains 'net rollback' "$EVENT_LOG" || return 1
    [[ "$(sqlite3 "$(latest_saved_copy)/database.db" "SELECT value FROM settings WHERE key = 'v'")" == undone ]] || { fail 'the copy has a change nobody kept'; return 1; }
    contains 'net.ipv4.ip_forward = 0' "$ROUTER_SYSCTL_FILE" && contains 'disable_ipv6 = 1' "$ROUTER_SYSCTL_FILE" || return 1
    contains 'systemctl disable --now nasnet-netrollback.timer' "$EVENT_LOG" || return 1
    [[ -z "$(ls "$ROLLBACK_UNIT_DIR")" && "$(ls "$ROUTER_STATE_DIR")" == ranges.json ]] || { fail 'units or snapshots stayed'; return 1; }
    contains 'until the next restart' "$PROJECT_DIR/out" || return 1

    setup; router_fixture; SAVED_COPIES_DIR="$PROJECT_DIR/saved2"
    action_uninstall --yes --delete-data > /dev/null || return 1
    absent 'net rollback' "$EVENT_LOG" && [[ -z "$(ls "$ROUTER_STATE_DIR")" ]] || return 1

    # a VPN server has none of this
    setup; router_fixture; : > "$BACKEND_UNIT_FILE"; SAVED_COPIES_DIR="$PROJECT_DIR/saved3"
    action_uninstall --yes > "$PROJECT_DIR/out" 2>&1 || return 1
    contains 'net.ipv4.ip_forward = 1' "$ROUTER_SYSCTL_FILE" && absent 'next restart' "$PROJECT_DIR/out"
}
# The menu's "Delete Service": the same clean-up, whether the panel stays or goes.
test_delete_service_leaves_no_open_router() {
    skip_data_test sqlite && return 0
    local answer unit
    for answer in no yes; do
        for unit in 'Environment=NASNET_ROUTER_MODE=1' 'an older unit'; do
            rm -rf "$TEST_DIR/$case_name/install"
            setup; router_fixture; SAVED_COPIES_DIR="$PROJECT_DIR/saved-$answer-${unit:0:2}"
            BACKEND_UNIT_FILE="$ROLLBACK_UNIT_DIR/$BACKEND_SERVICE.service"; echo "$unit" > "$BACKEND_UNIT_FILE"
            # The older one is known by .env alone
            [[ "$unit" == Env* ]] || { echo ROUTER_MODE=true >> "$ENV_FILE"; ROUTER_MODE=true; }
            # And the newer one also when .env doesn't say how it was installed
            [[ "$unit" != Env* ]] || DEPLOY_MODE=""
            echo '{}' > "$ROUTER_STATE_DIR/net-pending.json"
            mkdir -p "$DNS_DIR" "$ROLLBACK_UNIT_DIR/iwd.service.d"; touch "$DNS_UNIT_FILE" "$ROLLBACK_UNIT_DIR/iwd.service.d/10-nasnet.conf"
            detect_systemd_services() { SYSTEMD_SERVICES=("$BACKEND_SERVICE"); SYSTEMD_DEPLOY_TYPE=wizard; }
            systemd_status_inline() { :; }; confirm_dangerous() { :; }; confirm_action() { [[ "$answer" == yes ]]; }
            action_systemd_delete > "$PROJECT_DIR/out" 2>&1 || { cat "$PROJECT_DIR/out"; return 1; }
            contains 'net.ipv4.ip_forward = 0' "$ROUTER_SYSCTL_FILE" || { fail "$answer, $unit: it forwards after a restart"; return 1; }
            [[ -z "$(find "$ROLLBACK_UNIT_DIR" -name 'nasnet*' -o -name guard)" && ! -e "$DNS_UNIT_FILE" ]] || { fail "$answer: units stayed"; return 1; }
            [[ "$(ls "$ROUTER_STATE_DIR")" == ranges.json ]] || { fail "$answer: keys stayed"; return 1; }
            contains 'net rollback' "$EVENT_LOG" && contains 'until the next restart' "$PROJECT_DIR/out" || return 1
            if [[ "$answer" == yes ]]; then [[ ! -e "$INSTALL_DIR" && -n "$(latest_saved_copy)" ]] || { fail 'not uninstalled'; return 1; }
            else [[ -f "$DB_PATH" && ! -e "$SAVED_COPIES_DIR" ]] || { fail 'the data went'; return 1; }; fi
        done
    done
}
# An install with saved data that stopped halfway goes on with that data.
test_saved_copy_survives_a_broken_install() {
    skip_data_test sqlite && return 0
    data_fixture sqlite
    action_uninstall --yes > /dev/null || return 1
    local copy tries=0; copy=$(latest_saved_copy)
    wizard_validate_access() { :; }; wizard_confirm_install() { :; }; wizard_saved_settings() { :; }; wizard_prepare_prereqs() { :; }
    arrow_menu() { case "$1" in 'An earlier'*) printf -v "$2" 0 ;; *) printf -v "$2" 2 ;; esac; }
    wizard_default_settings() { fail 'starts empty'; exit 1; }
    wizard_apply_install() {
        tries=$((tries + 1)); echo "copy ${WIZ_SAVED_COPY:-none}" >> "$EVENT_LOG"
        WIZ_ADMIN_HASH=x; WIZ_JWT_SECRET=x; WIZ_ACME_CACHE_DIR=x; WIZ_PROM_TARGET=x; WIZ_INSTALL_STATUS=pending; wizard_write_env systemd test || return 1
        [[ $tries -gt 1 ]] || return 1
        restore_database() { echo "restored $1" >> "$EVENT_LOG"; }
        wizard_restore_saved_database && return 1
    }
    INSTALL_USE_COPY=true
    if wizard_install > "$PROJECT_DIR/out" 2>&1; then return 1; fi
    contains "copy $copy" "$EVENT_LOG" || { cat "$PROJECT_DIR/out"; return 1; }
    # "nasnet install", as the message says
    INSTALL_USE_COPY=false; : > "$EVENT_LOG"
    if wizard_install > "$PROJECT_DIR/out" 2>&1; then return 1; fi
    contains "copy $copy" "$EVENT_LOG" && contains "restored $copy/database.db" "$EVENT_LOG" && contains 'Going on with the data' "$PROJECT_DIR/out" || { cat "$PROJECT_DIR/out"; return 1; }
    # it is in now, so a third try leaves it alone
    : > "$EVENT_LOG"
    if wizard_install > "$PROJECT_DIR/out" 2>&1; then return 1; fi
    contains 'copy none' "$EVENT_LOG" || return 1
    # a whole panel is never written over, and that is said
    sed -i.bak 's/^INSTALL_STATUS=.*/INSTALL_STATUS=complete/' "$ENV_FILE"; INSTALL_USE_COPY=true; : > "$EVENT_LOG"
    if wizard_install > "$PROJECT_DIR/out" 2>&1; then return 1; fi
    contains 'would replace its data' "$PROJECT_DIR/out" && absent copy "$EVENT_LOG"
}
# An offline machine has no sqlite3 tool. The panel's own program reads the journal.
test_restore_without_sqlite3() {
    skip_data_test sqlite && return 0
    local PANEL_SQL="${PANEL_SQL/TABLE settings/TABLE \`settings\`}" # as the panel makes it
    data_fixture sqlite
    local good="$PROJECT_DIR/good.db" real; real=$(command -v sqlite3)
    sqlite3 "$DB_PATH" "INSERT INTO settings VALUES ('v2', 'x')"; cp "$DB_PATH" "$good"
    set_value current
    # a panel that was killed: its last change is only in the journal
    "$real" "$DB_PATH" "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; UPDATE settings SET value='newest' WHERE key='v';" ".shell cp '$DB_PATH-wal' '$PROJECT_DIR/wal'" > /dev/null
    "$real" "$DB_PATH" "PRAGMA journal_mode=DELETE; UPDATE settings SET value='current' WHERE key='v'; PRAGMA journal_mode=WAL;" > /dev/null; cp "$PROJECT_DIR/wal" "$DB_PATH-wal"
    command() { if [[ "$*" == '-v sqlite3' ]]; then return 1; fi; builtin command "$@"; }
    sqlite3() { echo 'no such tool' >&2; return 127; }
    _stored_setting() { :; }; _health_ok() { true; }; docker() { return 1; }
    systemctl() { echo "systemctl $*" >> "$EVENT_LOG"; }
    restore_database "$good" same-machine > "$PROJECT_DIR/out" 2>&1 || { cat "$PROJECT_DIR/out"; return 1; }
    [[ "$("$real" "$DB_PATH" "SELECT value FROM settings WHERE key='v'")" == old && ! -e "$DB_PATH-wal" ]] || { fail 'not restored'; return 1; }
    local safety; safety=$(ls "$BACKUP_DIR"/pre_restore_*.db)
    [[ -s "$safety-wal" ]] || { fail 'the safety copy lost what was in the journal'; return 1; }
    # the panel stops for the copy
    [[ "$(grep -n 'stop nasnet' "$EVENT_LOG" | head -1 | cut -d: -f1)" -lt "$(grep -n 'start nasnet' "$EVENT_LOG" | head -1 | cut -d: -f1)" ]] || return 1
    # and back again, journal and all
    : > "$EVENT_LOG"
    restore_database "$safety" same-machine > "$PROJECT_DIR/out" 2>&1 || { cat "$PROJECT_DIR/out"; return 1; }
    cmp -s "$safety-wal" "$DB_PATH-wal" || { fail 'the journal stayed behind'; return 1; }
}
# The forwarder runs the panel's program while it is replaced.
test_running_program_is_replaced() {
    local dir="$PROJECT_DIR/bin" pid
    mkdir -p "$dir"; cp "$(command -v sleep)" "$dir/panel"; echo new > "$PROJECT_DIR/new"
    "$dir/panel" 30 & pid=$!
    sudo() { "$@"; }
    put_program "$PROJECT_DIR/new" "$dir/panel" || { kill $pid; return 1; }
    [[ "$(cat "$dir/panel")" == new && -x "$dir/panel" && ! -e "$dir/panel.new" ]] || { kill $pid; return 1; }
    eval "$(sed -n '/^put_program() {/,/^}/p' "$ROOT/scripts/offline-install.sh")"
    rm "$dir/panel"; cp "$(command -v sleep)" "$dir/panel"; "$dir/panel" 30 & kill $pid; pid=$!
    put_program "$PROJECT_DIR/new" "$dir/panel"; local status=$?
    kill $pid; [[ $status -eq 0 && "$(cat "$dir/panel")" == new ]] || return 1
    # no other way to write a program anywhere
    if grep -nE '(^| )cp .*(bin/nasnet-panel|bin/nasnet-tool|nasnet-agent-|"\$dest)"?$' "$ROOT/scripts/offline-install.sh" "$ROOT/nasnet-tool.sh" | grep -v ROLLBACK_DIR; then fail 'copied over'; return 1; fi
}
test_offline_rollback_says_when_it_fails() {
    local script="$ROOT/scripts/offline-install.sh" broken
    PGSQL_INSTALL_DIR="$PROJECT_DIR/pgsql"; ROLLBACK_DIR="$INSTALL_DIR/rollback"; BACKEND_SERVICE=nasnet-panel; PGSQL_SERVICE=nasnet-postgresql
    eval "$(sed -n '/^put_program() {/,/^}/p;/^restore_dir() {/,/^}/p;/^panel_pid() {/,/^}/p;/^wait_ready() {/,/^}/p;/^do_rollback() {/,/^}/p' "$script")"
    header() { echo "$*"; }; ok() { echo "ok $*"; }; info() { :; }; warn() { :; }; fail() { echo "fail $*"; }; sleep() { :; }; curl() { :; }
    systemctl() { echo "systemctl $*" >> "$EVENT_LOG"; [[ "$broken" != start || "$1 $2" != "start nasnet-panel" ]]; }
    for broken in none program xray start; do
        rm -rf "$INSTALL_DIR"; mkdir -p "$ROLLBACK_DIR/bin/xray" "$INSTALL_DIR/bin/xray"; : > "$EVENT_LOG"
        echo old > "$ROLLBACK_DIR/bin/nasnet-panel"; echo v1 > "$ROLLBACK_DIR/.version"; echo old > "$ROLLBACK_DIR/bin/xray/x"
        echo new > "$INSTALL_DIR/bin/nasnet-panel"; echo v2 > "$INSTALL_DIR/.version"; echo new > "$INSTALL_DIR/bin/xray/x"
        [[ $broken != program ]] || mkdir "$INSTALL_DIR/bin/nasnet-panel.new"
        [[ $broken != xray ]] || rm -r "$ROLLBACK_DIR/bin/xray"
        local status=0
        ( do_rollback ) > "$PROJECT_DIR/out" 2>&1 || status=$?
        if [[ $broken == none ]]; then
            [[ $status -eq 0 && "$(cat "$INSTALL_DIR/bin/nasnet-panel" "$INSTALL_DIR/.version" "$INSTALL_DIR/bin/xray/x" | tr '\n' ' ')" == 'old v1 old ' ]] || { cat "$PROJECT_DIR/out"; return 1; }
            continue
        fi
        if [[ $status -eq 0 ]] || grep -q 'Rollback Complete' "$PROJECT_DIR/out" || ! grep -q '^fail' "$PROJECT_DIR/out"; then echo "$broken: nobody hears of it"; return 1; fi
        [[ -f "$INSTALL_DIR/bin/xray/x" ]] || return 1
        [[ $broken != program || "$(cat "$INSTALL_DIR/.version")" == v2 ]] || return 1
        grep -q 'start nasnet-panel' "$EVENT_LOG" || return 1
    done
}
# Update and rollback on a slow PC, like the install.
test_offline_slow_start_is_waited_for() {
    BACKEND_SERVICE=nasnet-panel
    eval "$(sed -n '/^panel_pid() {/,/^}/p;/^wait_ready() {/,/^}/p' "$ROOT/scripts/offline-install.sh")"
    ok() { :; }; info() { echo "$*" >> "$EVENT_LOG"; }; sleep() { :; }
    systemctl() { cat "$PROJECT_DIR/pid"; }
    curl() { echo x >> "$PROJECT_DIR/probes"; (( $(wc -l < "$PROJECT_DIR/probes") >= 60 )); }
    echo 41 > "$PROJECT_DIR/pid"
    wait_ready || { fail 'a slow start was given up on'; return 1; }
    [[ $(grep -c 'still starting' "$EVENT_LOG") -eq 1 ]] || return 1
    # it came back as another process: it crashed
    : > "$PROJECT_DIR/probes"
    curl() { echo x >> "$PROJECT_DIR/probes"; [[ $(wc -l < "$PROJECT_DIR/probes") -lt 40 ]] || echo 42 > "$PROJECT_DIR/pid"; return 1; }
    if wait_ready; then fail 'a crashed panel was accepted'; return 1; fi
    [[ $(wc -l < "$PROJECT_DIR/probes") -eq 40 ]] || { fail 'it went on waiting for a crashed panel'; return 1; }
    NASNET_START_TIMEOUT=0; : > "$PROJECT_DIR/probes"; curl() { echo x >> "$PROJECT_DIR/probes"; return 1; }
    if wait_ready; then fail 'a silent panel was accepted'; return 1; fi
    [[ $(wc -l < "$PROJECT_DIR/probes") -eq 30 ]] || fail 'no limit'
}
# The database an earlier panel left in PostgreSQL has a password nobody knows here.
test_pg_new_panel_beside_an_old_one() {
    [[ -n "${TEST_POSTGRES:-}" ]] || { echo 'SKIP: TEST_POSTGRES not set'; return 0; }
    local host="${TEST_POSTGRES%%:*}" port="${TEST_POSTGRES##*:}"
    admin() { PGPASSWORD=postgres command psql -h "$host" -p "$port" -U postgres -d postgres -v ON_ERROR_STOP=1 -tAc "$1"; }
    admin 'DROP DATABASE IF EXISTS old_panel' > /dev/null; admin 'DROP DATABASE IF EXISTS old_panel_2' > /dev/null
    admin 'DROP ROLE IF EXISTS old_panel' > /dev/null; admin 'DROP ROLE IF EXISTS old_panel_2' > /dev/null
    admin "CREATE USER old_panel WITH PASSWORD 'lost'" > /dev/null && admin 'CREATE DATABASE old_panel OWNER old_panel' > /dev/null || return 1
    sudo() { shift 3; PGPASSWORD=postgres command psql -h "$host" -U postgres "$@"; }
    psql() { local a=() ; while [[ $# -gt 0 ]]; do if [[ "$1" == -h ]]; then a+=(-h "$host"); shift 2; else a+=("$1"); shift; fi; done; command psql "${a[@]}"; }
    WIZ_DB_PORT="$port"; WIZ_DB_USER=old_panel; WIZ_DB_NAME=old_panel
    # an install that brings its password is never given another database
    WIZ_NEW_DB=false
    if wizard_setup_postgres old_panel wrong old_panel > "$PROJECT_DIR/out"; then return 1; fi
    contains 'its password was not changed' "$PROJECT_DIR/out" || return 1
    WIZ_NEW_DB=true
    wizard_setup_postgres old_panel fresh old_panel > "$PROJECT_DIR/out" || { cat "$PROJECT_DIR/out"; return 1; }
    [[ "$WIZ_DB_USER $WIZ_DB_NAME $WIZ_NEW_DB" == 'old_panel_2 old_panel_2 false' ]] || return 1
    # a second try goes on with its own
    wizard_setup_postgres "$WIZ_DB_USER" fresh "$WIZ_DB_NAME" > /dev/null || return 1
    [[ "$(admin "SELECT count(*) FROM pg_database WHERE datname LIKE 'old_panel%'")" == 2 ]] || return 1
    PGPASSWORD=lost command psql -h "$host" -p "$port" -U old_panel -d old_panel -tAc 'SELECT 1' > /dev/null
}
test_restore_waits_for_the_network() {
    skip_data_test sqlite && return 0
    router_fixture
    pg_dump_to_file "$PROJECT_DIR/good" && set_value current
    echo '{}' > "$ROUTER_STATE_DIR/net-pending.json"
    refused "$PROJECT_DIR/good" 'while a change waited' && contains 'network change is waiting' "$PROJECT_DIR/out" && absent 'systemctl stop' "$EVENT_LOG"
}
test_guarded_removals() {
    SAVED_COPIES_DIR="$PROJECT_DIR/saved"; mkdir -p "$SAVED_COPIES_DIR/20260101_000000" "$PROJECT_DIR/20260101_000000"
    local bad
    for bad in '' / "$SAVED_COPIES_DIR" "$SAVED_COPIES_DIR/" "$SAVED_COPIES_DIR/../20260101_000000" "$PROJECT_DIR/20260101_000000"; do
        if remove_saved_copy "$bad"; then fail "removed '$bad'"; return 1; fi
    done
    sudo() { echo "$*" >> "$EVENT_LOG"; }
    for bad in '' / /usr /usr/local /usr/local/../x/y; do
        if INSTALL_DIR="$bad" remove_install_dir > /dev/null; then fail "removed '$bad'"; return 1; fi
    done
    [[ ! -s "$EVENT_LOG" ]] && remove_saved_copy "$SAVED_COPIES_DIR/20260101_000000" && [[ -d "$PROJECT_DIR/20260101_000000" ]]
}
# ── The installer app: --progress and check ──────────────────────────────────
events() { grep '^@nasnet ' "$1" | sed 's/^@nasnet //'; }
last_event() { tail -n 1 "$1" | sed 's/^@nasnet //'; }
test_json_escaping() {
    local want='"a \"b\" \\ c\nd\te\u0001\u001b[0m é"'
    [[ "$(json_str $'a "b" \\ c\nd\te\001\033[0m é')" == "$want" ]] || { fail "$(json_str $'a "b" \\ c\nd\te\001\033[0m é')"; return 1; }
}
test_progress_never_asks() {
    # start_progress closes stdin, so a read would fail rather than wait
    start_progress
    local picked=9
    press_any_key || return 1
    arrow_menu 'Retry installation' picked 'Again' 'Stop'; [[ $picked -eq -2 ]] || return 1
    confirm_action 'Go on?' yes || return 1
    if confirm_action 'Delete it?'; then fail 'took yes for a question that defaults to no'; return 1; fi
    if confirm_dangerous 'Really?' UNINSTALL; then fail 'confirmed something dangerous'; return 1; fi
    if read -r _; then fail 'stdin is open'; return 1; fi
}
test_progress_ends_with_the_reason() {
    local out="$PROJECT_DIR/out"
    ( start_progress; trap cleanup EXIT
      app_step download
      step_fail 'Failed to download "x"'; step_fail 'Release download failed'
      step_fail 'Installation is incomplete; your saved settings will be reused'
      exit 1 ) > "$out" && { fail 'exit 0'; return 1; }
    [[ "$(last_event "$out")" == '{"event":"error","message":"Failed to download \"x\".","step":"download"}' ]] || { fail "$(last_event "$out")"; return 1; }
    contains '"id":"download","status":"failed"' "$out" || return 1
    # set -e, and an exit 0 that forgot its result, are failures too
    ( start_progress; trap cleanup EXIT; set -e; app_step files; run_logged 'Copying' bash -c 'echo "disk full" >&2; exit 3'; echo no ) > "$out" && { fail 'set -e ended well'; return 1; }
    [[ "$(last_event "$out")" == *'"message":"disk full."'* && $(events "$out" | grep -c '"error"') -eq 1 ]] || { fail "$(cat "$out")"; return 1; }
    ( start_progress; trap cleanup EXIT; exit 0 ) > "$out" && { fail 'no result ended well'; return 1; }
    [[ "$(last_event "$out")" == *'"event":"error"'* ]]
}
test_progress_outlives_its_reader() {
    # the SSH connection drops while the script is changing the machine
    ( start_progress; detach_output; trap cleanup EXIT
      echo first; sleep 0.3
      for _ in 1 2 3 4 5; do step_ok 'still going'; sleep 0.05; done
      bash -c 'echo from a child'
      echo done > "$PROJECT_DIR/reached"
      app_result '"action":"install"' ) | head -n 1 > /dev/null || true
    [[ -f "$PROJECT_DIR/reached" ]] || fail 'the script died with its reader'
}
test_progress_keeps_the_password_out_of_the_log() {
    INSTALL_ROLE=vpn-server; INSTALL_YES=true
    wizard_random_port() { echo 12345; }; wizard_detect_ip() { echo 192.0.2.1; }
    wizard_gen_password() { echo fixture-generated-password; }
    sudo() { [[ "$1" == -v ]]; }
    wizard_apply_install() { WIZ_ADMIN_HASH=fixture-hash; WIZ_JWT_SECRET=fixture-secret; echo v1.5.0 > "$INSTALL_DIR/.version"; }
    _sync_env_to_install_dir() { :; }
    curl() { printf '{"status":"ok","tls_fingerprint":"AB:CD"}'; }
    start_progress
    wizard_install > "$PROJECT_DIR/out" 2>&1 || return 1
    local result; result=$(last_event "$PROJECT_DIR/out")
    [[ "$result" == *'"password":"fixture-generated-password"'* && "$result" == *'"fingerprint":"AB:CD","version":"v1.5.0"}' ]] || { fail "$result"; return 1; }
    [[ $(grep -c fixture-generated-password "$PROJECT_DIR/out") -eq 1 ]] || { fail 'password in the log'; return 1; }
    [[ $(grep -ci 'AB:CD\|fingerprint' "$PROJECT_DIR/out") -eq 1 ]] || { fail 'fingerprint in the log'; return 1; }
}
test_offline_packages_come_from_the_bundle() {
    OFFLINE_MODE=true; WIZ_ROUTER_MODE=true; NASNET_OS_RELEASE="$PROJECT_DIR/os-release"
    printf 'ID=ubuntu\nVERSION_ID="24.04"\n' > "$NASNET_OS_RELEASE"
    mkdir -p "$INSTALL_DIR/packages"; : > "$INSTALL_DIR/packages/Packages"
    pkg_installed() { [[ "$1" != curl && "$1" != dnsmasq ]]; }
    apt-get() { :; }
    sudo() { echo "$*" >> "$EVENT_LOG"; [[ "$*" != *sourcelist=* ]] || cat "$WORK_DIR/sources.list" >> "$EVENT_LOG"; }
    wizard_offline_packages sqlite > /dev/null || return 1
    contains "deb [trusted=yes] file:$INSTALL_DIR/packages ./" "$EVENT_LOG" || return 1
    contains 'sourceparts=/dev/null' "$EVENT_LOG" && contains 'install -y curl dnsmasq' "$EVENT_LOG" || return 1
    [[ -z "$WORK_DIR" && ${#APT_OPTS[@]} -eq 0 ]] || return 1
    # no bundle: a router asks the mirrors, a VPN server goes without
    rm -r "$INSTALL_DIR/packages"; : > "$EVENT_LOG"
    wizard_offline_packages sqlite > /dev/null || return 1
    contains 'apt-get install -y curl dnsmasq' "$EVENT_LOG" || return 1
    : > "$EVENT_LOG"; WIZ_ROUTER_MODE=false
    wizard_offline_packages sqlite && [[ ! -s "$EVENT_LOG" ]]
}
test_uninstall_tells_the_app() {
    skip_data_test sqlite && return 0
    router_fixture; start_progress
    if action_uninstall --progress > "$PROJECT_DIR/out"; then fail 'removed without --yes'; return 1; fi
    [[ -d "$INSTALL_DIR" && -f "$BACKEND_UNIT_FILE" ]] && contains '"id":"stop","status":"running"' "$PROJECT_DIR/out" || return 1
    # no copy, nothing removed, and the app hears both
    ( trap cleanup EXIT; _save_into() { step_fail 'The disk is full'; return 1; }; action_uninstall --yes --progress || exit 1 ) > "$PROJECT_DIR/out" && { fail 'uninstalled without a copy'; return 1; }
    [[ "$(value)" == old && -f "$BACKEND_UNIT_FILE" ]] || return 1
    [[ "$(last_event "$PROJECT_DIR/out")" == '{"event":"error","message":"The disk is full. So nothing was removed.","step":"data"}' ]] || { fail "$(last_event "$PROJECT_DIR/out")"; return 1; }
    mkdir -p "$PGSQL_INSTALL_DIR/bin"
    action_uninstall --yes --progress > "$PROJECT_DIR/out" 2>&1 || { cat "$PROJECT_DIR/out"; return 1; }
    local copy; copy=$(latest_saved_copy)
    [[ -n "$copy" && ! -e "$INSTALL_DIR" && ! -e "$PGSQL_INSTALL_DIR" ]] || { fail 'not uninstalled'; return 1; }
    [[ "$(events "$PROJECT_DIR/out" | grep -o '"id":"[a-z]*","status":"ok"' | tr -d '\n')" == '"id":"stop","status":"ok""id":"data","status":"ok""id":"remove","status":"ok"' ]] || { events "$PROJECT_DIR/out"; return 1; }
    [[ "$(last_event "$PROJECT_DIR/out")" == "{\"event\":\"result\",\"action\":\"uninstall\",\"path\":\"$copy\"}" ]] || { fail "$(last_event "$PROJECT_DIR/out")"; return 1; }
    if action_uninstall --yes --progress > /dev/null; then fail 'uninstalled nothing'; return 1; fi
}
test_uninstall_keeps_a_used_postgres() {
    skip_data_test sqlite && return 0
    data_fixture sqlite; mkdir -p "$PGSQL_INSTALL_DIR/data"
    action_uninstall --yes > /dev/null || return 1
    [[ -d "$PGSQL_INSTALL_DIR/data" ]]
}
# The app shows what check says, the install stops on router_problems.
test_check_and_install_agree() {
    not_a_router 'Ubuntu 24.04.3 LTS' ubuntu 24.04
    github_answers() { :; }; mirror_answers() { :; }; pkg_installed() { :; }; detect_arch() { echo amd64; }
    wizard_detect_router_ip() { echo 192.0.2.1; }
    BACKEND_BINARY="$PROJECT_DIR/none"; BACKEND_UNIT_FILE="$PROJECT_DIR/none"
    local line try
    for try in fine container networkd systemd debian; do
        case $try in
            container) in_container() { return 0; } ;;
            networkd) in_container() { return 1; }; systemctl() { return 3; } ;;
            systemd) has_systemd() { return 1; } ;;
            debian) has_systemd() { return 0; }; printf 'PRETTY_NAME="Debian 12"\nID=debian\nVERSION_ID="12"\n' > "$NASNET_OS_RELEASE" ;;
        esac
        action_check > "$PROJECT_DIR/check"; router_problems > "$PROJECT_DIR/problems"
        [[ $try == fine || -s "$PROJECT_DIR/problems" ]] || { fail "no problem: $try"; return 1; }
        [[ $(grep -oE '"code":"(os|container|systemd|networkd)"' "$PROJECT_DIR/check" | wc -l) -eq $(wc -l < "$PROJECT_DIR/problems") ]] || { fail "$try: $(cat "$PROJECT_DIR/check")"; return 1; }
        while IFS= read -r line; do contains "\"message\":\"$line\"" "$PROJECT_DIR/check" || return 1; done < "$PROJECT_DIR/problems"
    done
}
test_backup_archive() {
    command -v sqlite3 > /dev/null || { echo 'SKIP: sqlite3 not installed'; return 0; }
    DEPLOY_MODE=systemd; DB_DRIVER=sqlite; DB_PATH="$INSTALL_DIR/panel.db"; ACTION_FILE="$PROJECT_DIR/b.tar.gz"
    printf 'DEPLOY_MODE=systemd\nJWT_SECRET_KEY=kept\n' > "$ENV_FILE"
    sqlite3 "$DB_PATH" "PRAGMA journal_mode=WAL; CREATE TABLE t (v); INSERT INTO t VALUES ('row');" > /dev/null || return 1
    start_progress
    action_backup_file > "$PROJECT_DIR/out" || { cat "$PROJECT_DIR/out"; return 1; }
    mkdir "$PROJECT_DIR/x"; tar -xzf "$ACTION_FILE" -C "$PROJECT_DIR/x" || return 1
    contains 'JWT_SECRET_KEY=kept' "$PROJECT_DIR/x/nasnet-panel-backup/.env" || return 1
    [[ "$(sqlite3 "$PROJECT_DIR"/x/nasnet-panel-backup/backup_*.db 'SELECT v FROM t;')" == row ]] || return 1
    contains "$(sha256sum "$ACTION_FILE" | awk '{print $1}')" "$PROJECT_DIR/out" || return 1
    [[ "$(ls -l "$ACTION_FILE")" == -rw-------* ]] || return 1
    if action_backup_file > /dev/null; then fail 'overwrote a backup'; return 1; fi
}
test_backup_archive_without_sqlite3() {
    DEPLOY_MODE=systemd; DB_DRIVER=sqlite; DB_PATH="$INSTALL_DIR/panel.db"; ACTION_FILE="$PROJECT_DIR/b.tar.gz"
    printf 'DEPLOY_MODE=systemd\n' > "$ENV_FILE"; echo data > "$DB_PATH"; echo newest > "$DB_PATH-wal"
    command() { if [[ "$*" == '-v sqlite3' ]]; then return 1; fi; builtin command "$@"; }
    sudo() { "$@"; }; systemctl() { echo "systemctl $*" >> "$EVENT_LOG"; }
    action_backup_file > "$PROJECT_DIR/out" || { cat "$PROJECT_DIR/out"; return 1; }
    mkdir "$PROJECT_DIR/x"; tar -xzf "$ACTION_FILE" -C "$PROJECT_DIR/x" || return 1
    [[ "$(cat "$PROJECT_DIR"/x/nasnet-panel-backup/backup_*.db-wal)" == newest ]] || { fail 'the journal is missing'; return 1; }
    contains 'db-wal with it' "$PROJECT_DIR/x/nasnet-panel-backup/RESTORE.txt" && contains 'systemctl start' "$EVENT_LOG"
}
test_check_prints_one_object() {
    NASNET_OS_RELEASE="$PROJECT_DIR/os-release"
    printf 'PRETTY_NAME="Debian \\"12\\""\nID=debian\nVERSION_ID="12"\n' > "$NASNET_OS_RELEASE"
    github_answers() { echo noise; }; mirror_answers() { return 1; }; bounded() { return 1; }
    pkg_installed() { [[ "$1" != dnsmasq ]]; }; cloud_server_signal() { return 1; }; detect_arch() { echo arm64; }
    BACKEND_BINARY="$PROJECT_DIR/none"; BACKEND_UNIT_FILE="$PROJECT_DIR/none"
    action_check > "$PROJECT_DIR/out" || return 1
    [[ $(wc -l < "$PROJECT_DIR/out") -eq 1 ]] || return 1
    contains '{"api":1,"os":{"id":"debian","version":"12"' "$PROJECT_DIR/out" || return 1
    contains '"github":true,"packages":{"missing":["dnsmasq"],"reachable":false}' "$PROJECT_DIR/out" || return 1
    contains '"state":"none"' "$PROJECT_DIR/out" && contains '{"code":"os","message":"A router needs Ubuntu 24.04.' "$PROJECT_DIR/out" || return 1
    ! command -v python3 > /dev/null || python3 -m json.tool < "$PROJECT_DIR/out" > /dev/null
}
for case_name in json_escaping progress_never_asks progress_ends_with_the_reason progress_outlives_its_reader progress_keeps_the_password_out_of_the_log offline_packages_come_from_the_bundle backup_archive backup_archive_without_sqlite3 check_prints_one_object uninstall_tells_the_app uninstall_keeps_a_used_postgres check_and_install_agree router_needs_ubuntu_2404 router_needs_the_rest router_check_offers_a_vpn_server restore_sqlite restore_postgres uninstall_keeps_the_data_sqlite uninstall_keeps_the_data_postgres uninstall_deletes_only_after_a_second_yes guarded_removals first_run_default_yes router_address_detection router_defaults_and_credentials password_masking navigation_access_preserves_urls navigation_install_after_review install_flags cloud_guard install_vpn_domain install_docker_postgres saved_engine_change_blocked install_yes_skips_review navigation_text_commands navigation_access_back navigation_access_tls navigation_access_cancel navigation_saved_back navigation_menu_keys root_sudo tls_probe panel_marker readiness_failure path_validation config_roundtrip config_failure cancel_before_changes template_rejected prereq_stops_install write_stops_install start_failure deploy_failure no_access_bypass xray_dirs offline_xray pg_preserves_role existing_pg_dependency unit_runs_as_root router_unit_caps old_unit_switched_to_root root_unit_left_alone docker_unit_ignored docker_downloads_the_panel docker_sees_a_new_image docker_keeps_the_picked_version update_system_writes_units auto_update_delegates menu_reads_the_panel_check release_manifest_fields unverifiable_signature_is_said release_signature_checked cli_fetch_takes_the_release_copy file_run_copies_itself pipe_run_fetches_its_copy runs_from_a_pipe sources_without_home reset_password_takes_effect reset_password_failure_changes_nothing reset_password_before_first_start reset_password_sql_fallback_sqlite reset_password_postgres_systemd reset_password_docker security_menu_has_no_create_admin wizard_new_password_systemd_sqlite wizard_new_password_systemd_postgres wizard_new_password_docker wizard_generated_password_router wizard_password_fresh_install wizard_saved_settings_keep_panel_password wizard_password_store_retry router_unit_waits_for_no_line guard_unit missing_guard_is_stale offline_update_writes_units uninstall_leaves_no_open_router delete_service_leaves_no_open_router uninstall_keeps_the_home_names saved_copy_survives_a_broken_install restore_without_sqlite3 running_program_is_replaced offline_rollback_says_when_it_fails pg_new_panel_beside_an_old_one restore_waits_for_the_network offline_slow_start_is_waited_for slow_start_is_waited_for; do
    if (setup; "test_$case_name"); then echo "PASS $case_name"; else echo "FAIL $case_name" >&2; exit 1; fi
done
