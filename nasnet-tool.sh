#!/usr/bin/env bash
# nasnet-tool.sh - Interactive Admin Operations Tool for nasnet-panel-linux
# Pure bash TUI with arrow-key navigation, colored output, spinners, and formatted tables.
set -euo pipefail

# The installer app (graphical-installer/) runs this script over SSH (check,
# --progress) and looks for this line first.
NASNET_APP_API=1

# ──────────────────────────────────────────────────────────────────────────────
# Section 1: Constants
# ──────────────────────────────────────────────────────────────────────────────

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$SCRIPT_DIR"
BACKUP_DIR="$PROJECT_DIR/data/backups"
ENV_FILE="$PROJECT_DIR/.env"
ENV_EXAMPLE="$PROJECT_DIR/.env.example"
COMPOSE_FILE="$PROJECT_DIR/docker-compose.yml"
SQLITE_COMPOSE_FILE="$PROJECT_DIR/docker-compose.sqlite.yml"
ACME_COMPOSE_FILE="$PROJECT_DIR/docker-compose.acme.yml"

CONTAINER_BACKEND="nasnet_panel_backend"
CONTAINER_DB="nasnet_panel_db"

SYSTEMD_SERVICE="nasnet-panel"
SYSTEMD_UNIT_FILE="/etc/systemd/system/${SYSTEMD_SERVICE}.service"
# Wizard-created services (bare-metal deploy)
BACKEND_SERVICE="nasnet-panel"
BACKEND_UNIT_FILE="/etc/systemd/system/${BACKEND_SERVICE}.service"
GUARD_UNIT_FILE="/etc/systemd/system/nasnet-guard.service"
INSTALL_DIR="/usr/local/nasnet-panel"
BACKEND_BINARY="$INSTALL_DIR/bin/nasnet-panel"

# xray-core. Compiled into the panel (internal/agent/config), not read from .env.
XRAY_BINARY="/usr/local/bin/xray"
XRAY_CONFIG_DIR="/usr/local/etc/xray"
XRAY_LOG_DIR="/var/log/xray"
XRAY_STATE_DIR="/var/lib/nasnet-agent"
# Must match the panel default and bin/xray/, or we ship a core it never expects.
# The panel pins xray-core (internal/xray/pin); these are that release's zip hashes.
XRAY_VERSION="${XRAY_VERSION:-26.11.9}"
XRAY_PINNED_VERSION="26.11.9"
XRAY_PINNED_ZIP_SHA256_amd64="b651f7e1d9966ee2c1b1ee1bf8b52c72771824d3065dce96bbc8bcc19ed95f82"
XRAY_PINNED_ZIP_SHA256_arm64="64ed6858982a7f5eb85d88b811089063bd4f17561f4c8f44e0f1dc8e6f6430be"

# GitHub release auto-update settings
GITHUB_REPO="${GITHUB_REPO:-nasnet-community/nasnet-panel-linux}"
# What the one-line install runs: bash <(curl -fsSL "$TOOL_URL")
TOOL_URL="https://raw.githubusercontent.com/${GITHUB_REPO}/main/nasnet-tool.sh"
GITHUB_TOKEN="${GITHUB_TOKEN:-}"
# Ed25519 keys releases are signed with, as base64 DER: "release-sign keygen"
# prints the line. Keep them in step with pkg/signing; a test checks.
RELEASE_KEYS=(
    "MCowBQYDK2VwAyEACZ4YjZukhQtDUIjbEgoV5uM8/dt7l2A+CHrd8PiU3HI="
)

# Offline mode (set by --offline flag or detected from .bundle-manifest)
OFFLINE_MODE="${OFFLINE_MODE:-false}"
PGSQL_INSTALL_DIR="/usr/local/nasnet-pgsql"
PGSQL_SERVICE="nasnet-postgresql"
# What an uninstall saves. Outside every install dir, so nothing removes it along.
SAVED_COPIES_DIR="/var/backups/nasnet-panel"
# The router's own notes: a change that waits to be kept, and its snapshot.
ROUTER_STATE_DIR="/var/lib/nasnet"
ROUTER_SYSCTL_FILE="/etc/sysctl.d/99-nasnet-router.conf"
ROLLBACK_UNIT_DIR="/etc/systemd/system"
DNS_DIR="/var/lib/nasnet-dns"
DNS_UNIT_FILE="/etc/systemd/system/nasnet-dns.service"
DNSMASQ_CONF="/etc/dnsmasq.d/nasnet-lan.conf"
NAMES_DIR="/run/nasnet-names"

# ── Standalone bootstrap ──────────────────────────────────────────────────────
# The script runs alone — a single curl'd nasnet-tool.sh, no repo clone — for
# the release-binary and offline installs; everything then lives in
# INSTALL_DIR. A checkout next to the script keeps the classic behavior.
# Source builds need the repo, and Docker its compose files; the wizard clones it.
STANDALONE_MODE=false
if [[ ! -f "$SCRIPT_DIR/go.mod" ]]; then
    STANDALONE_MODE=true
    PROJECT_DIR="$INSTALL_DIR"
    BACKUP_DIR="$PROJECT_DIR/data/backups"
    ENV_FILE="$PROJECT_DIR/.env"
    ENV_EXAMPLE="$PROJECT_DIR/.env.example"
    COMPOSE_FILE="$PROJECT_DIR/docker-compose.yml"
    SQLITE_COMPOSE_FILE="$PROJECT_DIR/docker-compose.sqlite.yml"
    ACME_COMPOSE_FILE="$PROJECT_DIR/docker-compose.acme.yml"
fi

# Minimal images often run as root with no sudo installed. Preserve user
# switching, including in the child shells used by prerequisite installers.
_nasnet_root_sudo() {
    local target="root"
    while [[ $# -gt 0 ]]; do
        case "$1" in
            -u|--user) target="$2"; shift 2 ;;
            -E|-H|-n) shift ;;
            -v) return 0 ;;
            --) shift; break ;;
            -*) echo "Unsupported sudo option: $1" >&2; return 1 ;;
            *) break ;;
        esac
    done
    [[ $# -gt 0 ]] || return 0
    if [[ "$target" == "root" ]]; then
        "$@"
    elif command -v runuser &>/dev/null; then
        runuser -u "$target" -- "$@"
    else
        echo "runuser is required to run commands as ${target}" >&2
        return 1
    fi
}
if [[ $EUID -eq 0 ]] && ! command -v sudo &>/dev/null; then
    sudo() { _nasnet_root_sudo "$@"; }
    export -f sudo _nasnet_root_sudo
fi

# Ensure common tool paths are available (Go, Node via nvm/fnm, pnpm, etc.)
# /etc/profile.d/ scripts are only sourced by login shells, so non-login
# sub-shells spawned by run_logged/bash -c won't see them.
[[ -d /usr/local/go/bin ]] && export PATH="/usr/local/go/bin:$PATH"
# HOME is unset under the panel's update runner, a bare systemd unit
[[ -n "${HOME:-}" && -d "$HOME/.local/bin" ]] && export PATH="$HOME/.local/bin:$PATH"

# Colors
RESET='\033[0m'
BOLD='\033[1m'
DIM='\033[2m'
UNDERLINE='\033[4m'
INVERT='\033[7m'

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
MAGENTA='\033[0;35m'
CYAN='\033[0;36m'
WHITE='\033[1;37m'

BG_RED='\033[41m'
BG_GREEN='\033[42m'
BG_BLUE='\033[44m'

# Symbols
CHECK="${GREEN}✔${RESET}"
CROSS="${RED}✘${RESET}"
ARROW="${CYAN}▸${RESET}"
DOT="${DIM}·${RESET}"
WARN="${YELLOW}⚠${RESET}"

# ──────────────────────────────────────────────────────────────────────────────
# Section 1.5: Output for the installer app
# ──────────────────────────────────────────────────────────────────────────────

# --progress: a program runs this and nobody is there to answer. Lines that
# start with "@nasnet " are events for it, everything else is its log.
PROGRESS=false
APP_STEP=""      # the step that is running
APP_DETAIL=""    # what goes with its "ok"
APP_REASON=""    # why it failed; the first one is the closest to the cause
APP_CAUSE=""     # the failed command's own words
APP_ENDED=false  # the result or the error is out
WORK_DIR=""      # removed on exit

# No meter, and a stalled download fails instead of hanging.
APP_CURL_ARGS=(-fsSL --retry 3 --connect-timeout 20 --speed-limit 1024 --speed-time 60)

start_progress() {
    PROGRESS=true
    exec </dev/null
    RESET=""; BOLD=""; DIM=""; UNDERLINE=""; INVERT=""
    RED=""; GREEN=""; YELLOW=""; BLUE=""; MAGENTA=""; CYAN=""; WHITE=""
    BG_RED=""; BG_GREEN=""; BG_BLUE=""
    CHECK="✔"; CROSS="✘"; ARROW="▸"; DOT="·"; WARN="⚠"
    clear() { :; }
    tput() { :; }
    draw_box() { echo "$1"; }
    draw_header() { echo ""; echo "── $1 ──"; }
}

# When the SSH connection drops, writing to it would kill whatever is running,
# apt halfway through included. So everything goes through a process that keeps
# reading after its own output is gone.
RELAY_PID=""

relay_output() {
    local line
    trap '' PIPE HUP INT TERM
    while IFS= read -r line || [[ -n "$line" ]]; do
        printf '%s\n' "$line" 2>/dev/null || { cat >/dev/null; return 0; }
    done
}

detach_output() {
    trap '' HUP
    exec > >(relay_output) 2>&1
    RELAY_PID="${!:-}"
}

# Lets the last lines out. Bounded: a stray child may still hold the pipe.
close_output() {
    local i
    [[ -n "$RELAY_PID" ]] || return 0
    exec >/dev/null 2>&1
    for (( i=0; i<50; i++ )); do
        kill -0 "$RELAY_PID" 2>/dev/null || return 0
        sleep 0.1
    done
    kill -9 "$RELAY_PID" 2>/dev/null || true
}

# json_str TEXT: TEXT as a JSON string.
json_str() {
    local s="$1" bs='\' c code i
    s=${s//"$bs"/"$bs$bs"}
    s=${s//'"'/"$bs"'"'}
    for (( i=1; i<32; i++ )); do
        printf -v c "\\$(printf '%03o' "$i")"
        [[ "$s" == *"$c"* ]] || continue
        case $i in
            9) code='\t' ;;
            10) code='\n' ;;
            13) code='\r' ;;
            *) printf -v code '\\u%04x' "$i" ;;
        esac
        s=${s//"$c"/"$code"}
    done
    printf '"%s"' "$s"
}

emit() {
    [[ "$PROGRESS" == true ]] || return 0
    printf '@nasnet %s\n' "$1"
}

# app_event STEP STATUS [DETAIL]
app_event() {
    local detail=""
    [[ "$PROGRESS" == true ]] || return 0
    [[ -z "${3:-}" ]] || detail=",\"detail\":$(json_str "$3")"
    emit "{\"event\":\"step\",\"id\":\"$1\",\"status\":\"$2\"${detail}}"
}

app_step() {
    APP_STEP="$1"; APP_DETAIL=""; APP_REASON=""; APP_CAUSE=""
    app_event "$1" running
}

app_step_ok() {
    app_event "$APP_STEP" ok "$APP_DETAIL"
    APP_STEP=""; APP_DETAIL=""; APP_REASON=""; APP_CAUSE=""
}

# app_reason TEXT: kept for the error event, unless this step already has one.
app_reason() {
    [[ "$PROGRESS" == true && -z "$APP_REASON" && "$1" != "Installation is incomplete"* ]] || return 0
    APP_REASON="$1${APP_CAUSE:+: $APP_CAUSE}"
    APP_CAUSE=""
}

# app_result FIELDS: the last event of a run that worked.
app_result() {
    emit "{\"event\":\"result\",$1}"
    APP_ENDED=true
}

# The last event of a run that didn't, however it ended.
app_error() {
    [[ "$PROGRESS" == true && "$APP_ENDED" != true ]] || return 0
    local why="${APP_REASON:-$APP_CAUSE}"
    [[ -n "$why" ]] || why="The script stopped before it was done; the end of its log may say why"
    [[ "$why" == *[.!?] ]] || why+="."
    [[ -z "$APP_STEP" ]] || app_event "$APP_STEP" failed "$why"
    emit "{\"event\":\"error\",\"message\":$(json_str "$why"),\"step\":\"${APP_STEP}\"}"
    APP_ENDED=true
}

# The line of a command's output that says what went wrong.
error_line() {
    { grep -m1 '^E: ' "$1" || grep -v '^[[:space:]]*$' "$1" | tail -1; } \
        | sed -E 's/^[[:space:]]*(E|Error): //; s/^[[:space:]]+//' | cut -c1-300 || true
}

# run_logged and spinner for the app: output goes to the log as it comes.
_run_for_app() {
    local msg="$1" out status=0
    shift
    step_info "$msg"
    out=$(mktemp) || return 1
    "$@" 2>&1 | tee "$out" || status=$?
    APP_CAUSE=""
    if [[ $status -ne 0 ]]; then
        APP_CAUSE=$(error_line "$out")
        echo "  ${CROSS} ${msg}"
    fi
    rm -f "$out"
    return "$status"
}

# ──────────────────────────────────────────────────────────────────────────────
# Section 2: UI Primitives
# ──────────────────────────────────────────────────────────────────────────────

# draw_box "Title"
draw_box() {
    local title="$1"
    local width=46
    local pad=$(( (width - ${#title} - 2) / 2 ))
    local pad_r=$(( width - ${#title} - 2 - pad ))
    echo ""
    echo -e "  ${CYAN}╔$(printf '═%.0s' $(seq 1 $width))╗${RESET}"
    echo -e "  ${CYAN}║${RESET}$(printf ' %.0s' $(seq 1 $pad))${BOLD}${WHITE}${title}${RESET}$(printf ' %.0s' $(seq 1 $pad_r))  ${CYAN}║${RESET}"
    echo -e "  ${CYAN}╚$(printf '═%.0s' $(seq 1 $width))╝${RESET}"
    echo ""
}

# draw_header "Section Name"
draw_header() {
    local title="$1"
    echo ""
    echo -e "  ${BOLD}${CYAN}── ${title} ──${RESET}"
    echo ""
}

# draw_separator
draw_separator() {
    echo -e "  ${DIM}$(printf '─%.0s' $(seq 1 50))${RESET}"
}

# step_ok "message"
step_ok() {
    echo -e "  ${CHECK} $1"
}

# step_fail "message"
step_fail() {
    app_reason "$1"
    echo -e "  ${CROSS} $1"
}

# step_warn "message"
step_warn() {
    echo -e "  ${WARN} $1"
}

# step_info "message"
step_info() {
    echo -e "  ${ARROW} $1"
}

# spinner "message" command [args...]
# Runs command in background and shows animated spinner
spinner() {
    if [[ "$PROGRESS" == true ]]; then _run_for_app "$@"; return; fi
    local msg="$1"
    shift
    local frames=('⠋' '⠙' '⠹' '⠸' '⠼' '⠴' '⠦' '⠧' '⠇' '⠏')
    local tmp
    tmp=$(mktemp)

    # Run command in background, capture output
    "$@" > "$tmp" 2>&1 &
    local pid=$!
    local i=0

    tput civis 2>/dev/null || true
    while kill -0 "$pid" 2>/dev/null; do
        printf "\r  ${CYAN}%s${RESET} %s" "${frames[$i]}" "$msg"
        i=$(( (i + 1) % ${#frames[@]} ))
        sleep 0.1
    done

    wait "$pid"
    local exit_code=$?
    tput cnorm 2>/dev/null || true

    if [[ $exit_code -eq 0 ]]; then
        printf "\r  ${CHECK} %s\n" "$msg"
    else
        printf "\r  ${CROSS} %s\n" "$msg"
        local output
        output=$(cat "$tmp")
        if [[ -n "$output" ]]; then
            echo -e "    ${DIM}${output}${RESET}" | head -5
        fi
    fi

    rm -f "$tmp"
    return $exit_code
}

# run_logged "message" command [args...]
# Runs command with stdout/stderr streamed live, shows ✔/✘ after.
run_logged() {
    if [[ "$PROGRESS" == true ]]; then _run_for_app "$@"; return; fi
    local msg="$1"
    shift
    echo ""
    echo -e "  ${CYAN}▸${RESET} ${BOLD}${msg}${RESET}"
    echo -e "  ${DIM}$(printf '─%.0s' $(seq 1 50))${RESET}"

    if "$@"; then
        echo -e "  ${DIM}$(printf '─%.0s' $(seq 1 50))${RESET}"
        echo -e "  ${CHECK} ${msg}"
        return 0
    else
        echo -e "  ${DIM}$(printf '─%.0s' $(seq 1 50))${RESET}"
        echo -e "  ${CROSS} ${msg}"
        return 1
    fi
}

# draw_table header_row data_rows...
# Usage: draw_table "Col1|Col2|Col3" "val1|val2|val3" "val4|val5|val6"
draw_table() {
    local header="$1"
    shift
    local rows=("$@")

    IFS='|' read -ra hcols <<< "$header"
    local ncols=${#hcols[@]}

    # Calculate column widths
    local -a widths=()
    for (( c=0; c<ncols; c++ )); do
        widths[$c]=${#hcols[$c]}
    done

    for row in "${rows[@]}"; do
        IFS='|' read -ra rcols <<< "$row"
        for (( c=0; c<ncols; c++ )); do
            local val="${rcols[$c]:-}"
            # Strip ANSI codes for length calculation
            local stripped
            stripped=$(echo -e "$val" | sed 's/\x1b\[[0-9;]*m//g')
            if (( ${#stripped} > ${widths[$c]} )); then
                widths[$c]=${#stripped}
            fi
        done
    done

    # Add padding
    for (( c=0; c<ncols; c++ )); do
        widths[$c]=$(( ${widths[$c]} + 2 ))
    done

    # Build top border
    local border_top="  ┌"
    local border_mid="  ├"
    local border_bot="  └"
    for (( c=0; c<ncols; c++ )); do
        local seg
        seg=$(printf '─%.0s' $(seq 1 "${widths[$c]}"))
        border_top+="$seg"
        border_mid+="$seg"
        border_bot+="$seg"
        if (( c < ncols - 1 )); then
            border_top+="┬"
            border_mid+="┼"
            border_bot+="┴"
        fi
    done
    border_top+="┐"
    border_mid+="┤"
    border_bot+="┘"

    echo -e "  ${DIM}${border_top#  }${RESET}"

    # Header row
    local hline="  │"
    for (( c=0; c<ncols; c++ )); do
        local w=${widths[$c]}
        local val=" ${hcols[$c]}"
        local pad=$(( w - ${#val} ))
        hline+="${BOLD}${val}$(printf ' %.0s' $(seq 1 $pad))${RESET}│"
    done
    echo -e "$hline"

    echo -e "  ${DIM}${border_mid#  }${RESET}"

    # Data rows
    for row in "${rows[@]}"; do
        IFS='|' read -ra rcols <<< "$row"
        local rline="  │"
        for (( c=0; c<ncols; c++ )); do
            local w=${widths[$c]}
            local val=" ${rcols[$c]:-}"
            local stripped
            stripped=$(echo -e "$val" | sed 's/\x1b\[[0-9;]*m//g')
            local pad=$(( w - ${#stripped} ))
            if (( pad < 0 )); then pad=0; fi
            rline+="${val}$(printf ' %.0s' $(seq 1 $pad))│"
        done
        echo -e "$rline"
    done

    echo -e "  ${DIM}${border_bot#  }${RESET}"
}

# press_any_key
press_any_key() {
    [[ "$PROGRESS" != true ]] || return 0
    echo ""
    echo -ne "  ${DIM}Press any key to continue...${RESET}"
    read -rsn1
    echo ""
}

# ──────────────────────────────────────────────────────────────────────────────
# Section 3: Menu Engine
# ──────────────────────────────────────────────────────────────────────────────

# arrow_menu "Title" result_var "Option 1" "Option 2" ...
# Sets the named variable to the selected index (0-based), -1 for Back, or -2 on EOF.
# Compatible with Bash 3.2+ (no namerefs).
arrow_menu() {
    local title="$1"
    local result_var="$2"
    shift 2
    # nobody to choose: the same as a closed terminal
    if [[ "$PROGRESS" == true ]]; then printf -v "$result_var" '%s' -2; return; fi
    local options=("$@")
    local count=${#options[@]}
    local selected="${ARROW_MENU_DEFAULT:-0}"
    [[ "$selected" =~ ^[0-9]+$ && $selected -lt $count ]] || selected=0

    tput civis 2>/dev/null || true

    while true; do
        clear
        draw_box "nasnet-panel-linux Admin Tool"

        if [[ -n "$title" ]]; then
            echo -e "  ${BOLD}${WHITE}${title}${RESET}"
            echo ""
        fi

        if [[ -n "${ARROW_MENU_DETAILS:-}" ]]; then
            "$ARROW_MENU_DETAILS"
        fi

        for (( i=0; i<count; i++ )); do
            if [[ $i -eq $selected ]]; then
                echo -e "  ${INVERT}${CYAN} ▸ ${options[$i]} ${RESET}"
            else
                echo -e "    ${DIM}${options[$i]}${RESET}"
            fi
        done

        echo ""
        echo -e "  ${DIM}↑/↓ Navigate  ⏎ Select  q/Esc Back${RESET}"

        if ! read -rsn1 key; then
            printf -v "$result_var" '%s' -2
            tput cnorm 2>/dev/null || true
            return
        fi
        case "$key" in
            $'\x1b')
                local seq=""
                read -rsn1 -t 1 _c1 || true
                read -rsn1 -t 1 _c2 || true
                seq="${_c1:-}${_c2:-}"
                case "$seq" in
                    '[A') # Up arrow
                        [[ $selected -gt 0 ]] && selected=$(( selected - 1 )) || true
                        ;;
                    '[B') # Down arrow
                        [[ $selected -lt $(( count - 1 )) ]] && selected=$(( selected + 1 )) || true
                        ;;
                esac
                # Bare Escape (no follow-up sequence)
                if [[ -z "$seq" ]]; then
                    eval "$result_var=-1"
                    tput cnorm 2>/dev/null || true
                    return
                fi
                ;;
            'q'|'Q')
                eval "$result_var=-1"
                tput cnorm 2>/dev/null || true
                return
                ;;
            '') # Enter
                eval "$result_var=$selected"
                tput cnorm 2>/dev/null || true
                return
                ;;
            'k') # vim up
                [[ $selected -gt 0 ]] && selected=$(( selected - 1 )) || true
                ;;
            'j') # vim down
                [[ $selected -lt $(( count - 1 )) ]] && selected=$(( selected + 1 )) || true
                ;;
        esac
    done
}

# ──────────────────────────────────────────────────────────────────────────────
# Section 4: Environment Loading
# ──────────────────────────────────────────────────────────────────────────────

load_env() {
    if [[ -f "$ENV_FILE" ]]; then
        # Temporarily disable nounset/errexit — .env values may contain
        # characters that bash interprets (e.g. $2a in bcrypt hashes).
        # Single-quoted values handle most cases, but this is a safety net.
        set +eu
        set -a
        # shellcheck disable=SC1090
        source "$ENV_FILE"
        set +a
        set -eu
    fi
    # For systemd deployments, runtime data lives in INSTALL_DIR
    if [[ "${DEPLOY_MODE:-}" == "systemd" ]] && [[ -d "$INSTALL_DIR" ]]; then
        BACKUP_DIR="$INSTALL_DIR/data/backups"
    fi
}

get_db_driver()   { echo "${DB_DRIVER:-postgres}"; }
is_sqlite()       { [[ "$(get_db_driver)" == "sqlite" ]]; }
get_db_user()     { echo "${DB_USER:-postgres}"; }
get_db_password() { echo "${DB_PASSWORD:-postgres}"; }
get_db_name()     { echo "${DB_NAME:-nasnet_panel}"; }
get_db_host()     { echo "${DB_HOST:-localhost}"; }
get_db_port()     { echo "${DB_PORT:-5432}"; }
get_db_path()     { echo "${DB_PATH:-/app/data/nasnet_panel.db}"; }
get_app_port()    { echo "${APP_PORT:-9761}"; }

# Check the configured listener. HTTPS uses the configured hostname for SNI
# and certificate validation while connecting locally; never hide TLS errors.
_health_ok() {
    local port="$1"
    if [[ "${ACME_ENABLED:-false}" == "true" || -n "${TLS_CERT_FILE:-}" ]]; then
        local host="${APP_BASE_URL:-}"
        host="${host#*://}"
        host="${host%%/*}"; host="${host%%:*}"
        [[ -n "$host" ]] || return 1
        curl -fsS --noproxy '*' --max-time "${NASNET_PROBE_TIMEOUT:-5}" --resolve "${host}:${port}:127.0.0.1" \
            "https://${host}:${port}/health/ready" &>/dev/null
    else
        curl -fsS --noproxy '*' --max-time "${NASNET_PROBE_TIMEOUT:-5}" "http://127.0.0.1:${port}/health/ready" &>/dev/null
    fi
}

# The address people open the panel at. A self-signed panel serves its pages
# over HTTPS on the same port, while subscription links keep SUB_PANEL_URL's
# plain http.
panel_login_url() {
    local url="${1:-${SUB_PANEL_URL:-}}" self_signed="${2:-${TLS_SELF_SIGNED:-false}}"
    if [[ "$self_signed" == true && "$url" == http://* ]]; then
        echo "https://${url#http://}"
    else
        echo "$url"
    fi
}

# The SHA-256 fingerprint of the running panel's self-signed certificate, for
# people to compare with their browser's; empty when it serves none.
panel_tls_fingerprint() {
    { curl -fsS --noproxy '*' --max-time 5 "http://127.0.0.1:${1:-$(get_app_port)}/health" 2>/dev/null \
        | sed -n 's/.*"tls_fingerprint":"\([0-9A-F:]*\)".*/\1/p'; } || true
}

# The self-signed choice the panel goes by: its database row, which wins over
# .env once it exists, else .env.
stored_self_signed() {
    local v="" sql="SELECT value FROM settings WHERE key='tls_self_signed';"
    if is_sqlite; then
        v=$(psql_exec "$sql" 2>/dev/null) || v=""
    else
        v=$(echo "$sql" | psql_exec -tA 2>/dev/null) || v=""
    fi
    v="${v//[[:space:]]/}"
    if [[ "$v" == true || "$v" == false ]]; then echo "$v"; else echo "${TLS_SELF_SIGNED:-false}"; fi
}

# A reinstall over an existing database keeps the HTTPS choice stored there,
# which the panel reads over .env. Bring it in line and restart once.
wizard_apply_https_choice() {
    local want="${WIZ_SELF_SIGNED:-false}" served=false health i
    # Nothing to compare with while the panel isn't answering.
    health=$(curl -fsS --noproxy '*' --max-time 5 "http://127.0.0.1:${WIZ_APP_PORT}/health" 2>/dev/null) || return 0
    [[ "$health" == *'"tls_fingerprint"'* ]] && served=true
    [[ "$served" == "$want" ]] && return 0
    step_info "Applying the HTTPS choice to the existing database..."
    sync_https_settings "$want" "${WIZ_AGENT_HUB_URL:-}"
    if [[ "$WIZ_DEPLOY_MODE" == docker ]]; then
        _compose_cmd_with_files restart app >/dev/null 2>&1 || true
    else
        sudo systemctl restart "$BACKEND_SERVICE" 2>/dev/null || true
    fi
    for i in $(seq 1 30); do
        curl -fsS --noproxy '*' --max-time 2 "http://127.0.0.1:${WIZ_APP_PORT}/health" &>/dev/null && break
        sleep 1
    done
}

# The panel reads tls_self_signed from its database once the row exists, so a
# choice made here goes there too. agent_hub_url is only filled when empty.
sync_https_settings() {
    local self_signed="${1:-false}" hub_url="${2:-}" sql
    sql="UPDATE settings SET value='${self_signed}' WHERE key='tls_self_signed';"
    [[ -n "$hub_url" ]] && sql+="UPDATE settings SET value='${hub_url}' WHERE key='agent_hub_url' AND value='';"
    if is_sqlite; then
        psql_exec "$sql" 2>/dev/null
    else
        echo "$sql" | psql_exec -q 2>/dev/null
    fi || step_warn "Couldn't save the HTTPS choice to the database: set it in the panel's settings"
}

_panel_url_ok() {
    local url="${SUB_PANEL_URL:-}" result body insecure=()
    [[ "$url" == http://* || "$url" == https://* ]] || return 1
    local redirects='=http,https'
    [[ "$url" == https://* ]] && redirects='=https'
    # a self-signed panel redirects its pages to a certificate curl can't check
    [[ "${WIZ_SELF_SIGNED:-${TLS_SELF_SIGNED:-false}}" == true ]] && insecure=(-k)
    body=$(mktemp) || return 1
    if ! result=$(curl -fsSL ${insecure[@]+"${insecure[@]}"} --max-time "${NASNET_PROBE_TIMEOUT:-10}" --proto '=http,https' --proto-redir "$redirects" \
        -o "$body" -w '%{http_code} %{content_type}' "$url"); then
        rm -f "$body"; return 1
    fi
    if [[ "$result" == '200 text/html'* ]] && grep -q 'window.__CONFIG__' "$body" \
        && grep -q 'NasNet Panel' "$body" && ! grep -q '__RUNTIME_CONFIG_PLACEHOLDER__' "$body"; then
        rm -f "$body"; return 0
    fi
    rm -f "$body"
    return 1
}

# Why the panel gave up, from its own log.
panel_start_error() {
    local line error='error="(([^"\\]|\\.)*)"' msg='msg="(([^"\\]|\\.)*)"'
    line=$(sudo journalctl -u "$BACKEND_SERVICE" -n 60 -o cat --no-pager 2>/dev/null | grep 'level=fatal' | tail -1) || return 0
    if [[ "$line" =~ $error || "$line" =~ $msg ]]; then echo "${BASH_REMATCH[1]//\\\"/\"}"; fi
}

# The panel's process while its service runs, or nothing.
_panel_pid() {
    local state
    [[ "$(_deploy_mode)" == systemd ]] || return 0
    state=$(sudo systemctl show -p ActiveState -p MainPID "$BACKEND_SERVICE" 2>/dev/null) || return 0
    [[ "$state" == *ActiveState=active* && "$state" =~ MainPID=([1-9][0-9]*) ]] && echo "${BASH_REMATCH[1]}"
    return 0
}

wizard_verify_install() {
    local attempts="${NASNET_HEALTH_ATTEMPTS:-15}" i remaining
    local begin=$SECONDS slow_limit="${NASNET_START_TIMEOUT:-300}" pid waited=false
    local deadline=$(( SECONDS + ${NASNET_HEALTH_TIMEOUT:-60} ))
    local NASNET_PROBE_TIMEOUT=5 answered=false
    pid=$(_panel_pid)
    for (( i=0; ; i++ )); do
        if (( i >= attempts || SECONDS >= deadline )); then
            # a slow PC: the same process still runs and hasn't answered yet
            [[ "$waited" == false && "$answered" == false && -n "$pid" && "$(_panel_pid)" == "$pid" ]] || break
            waited=true; attempts=100000; deadline=$(( begin + slow_limit ))
            (( SECONDS < deadline )) || break
            step_info "The panel is still starting. This can take up to $(( (slow_limit + 59) / 60 )) minutes on a slow PC"
            [[ -z "$APP_STEP" ]] || app_event "$APP_STEP" running "Still starting, up to $(( (slow_limit + 59) / 60 )) minutes on a slow PC"
        elif [[ "$waited" == true && "$answered" == false && "$(_panel_pid)" != "$pid" ]]; then
            break   # it crashed, so waiting won't help
        fi
        remaining=$(( deadline - SECONDS ))
        (( remaining > 0 )) || break
        NASNET_PROBE_TIMEOUT=$(( remaining < 5 ? remaining : 5 ))
        if _health_ok "$(get_app_port)"; then
            if [[ "$waited" == true && "$answered" == false ]]; then
                APP_DETAIL="Started after $(( SECONDS - begin )) seconds"
                # its page gets the usual minute from here
                (( deadline <= SECONDS + 60 )) || deadline=$(( SECONDS + 60 ))
            fi
            answered=true
            remaining=$(( deadline - SECONDS ))
            (( remaining > 0 )) || break
            NASNET_PROBE_TIMEOUT=$(( remaining < 10 ? remaining : 10 ))
            if _panel_url_ok; then
                step_ok "Backend ready and web panel reachable at $(panel_login_url "$SUB_PANEL_URL" "${WIZ_SELF_SIGNED:-${TLS_SELF_SIGNED:-false}}")"
                return 0
            fi
        fi
        (( i + 1 < attempts && SECONDS + 2 < deadline )) && sleep 2
    done
    if [[ "$answered" == true ]]; then
        app_reason "The panel runs, but its page didn't open at $(panel_login_url "$SUB_PANEL_URL" "${WIZ_SELF_SIGNED:-${TLS_SELF_SIGNED:-false}}")"
    elif [[ "$PROGRESS" == true ]]; then
        local why
        why=$(panel_start_error)
        [[ -n "$why" || "$waited" == false || "$(_panel_pid)" != "$pid" ]] || why="it runs, but didn't answer in $(( (SECONDS - begin) / 60 )) minutes"
        app_reason "The panel didn't start${why:+: $why}"
    fi
    step_fail "Installation is incomplete: the backend or public panel URL could not be verified"
    step_info "Check DNS, TLS, the configured panel path, and host/provider firewall rules"
    step_info "Configuration kept at ${ENV_FILE}; retry after correcting the problem"
    [[ "$(_deploy_mode)" == "systemd" ]] && show_service_logs "$BACKEND_SERVICE" 20
    return 1
}

# The finished panel, the same image docker-compose.yml names.
PANEL_IMAGE="ghcr.io/nasnet-community/nasnet-panel-linux"

# Compose downloads an image by itself only while there is none yet.
_pull_panel_image() {
    run_logged "Downloading the panel" _compose_cmd_with_files pull app
}

# True while the panel doesn't run the image that is downloaded.
_docker_panel_outdated() {
    local running wanted
    running=$(docker inspect --format '{{.Image}}' "$CONTAINER_BACKEND" 2>/dev/null) || return 0
    wanted=$(docker image inspect --format '{{.Id}}' "${PANEL_IMAGE}:${PANEL_VERSION:-latest}" 2>/dev/null) || return 0
    [[ "$running" != "$wanted" ]]
}

# The version of the panel that runs, empty for one that was built here.
_docker_panel_version() {
    docker inspect --format '{{index .Config.Labels "org.opencontainers.image.version"}}' "$CONTAINER_BACKEND" 2>/dev/null || true
}

# UID/GID baked into the Dockerfile for the appuser. Host bind mounts must
# be writable by this UID.
CONTAINER_APP_UID=1000

# Create host bind-mount dirs with ownership matching the container appuser.
# Falls back to chmod 0777 when chown fails (non-root invocation).
_prepare_docker_bind_mounts() {
    local dirs=("$PROJECT_DIR/data/backups")
    local d
    for d in "${dirs[@]}"; do
        mkdir -p "$d" 2>/dev/null || sudo mkdir -p "$d"
        if ! chown "$CONTAINER_APP_UID:$CONTAINER_APP_UID" "$d" 2>/dev/null; then
            if ! sudo chown "$CONTAINER_APP_UID:$CONTAINER_APP_UID" "$d" 2>/dev/null; then
                chmod 0777 "$d" 2>/dev/null || sudo chmod 0777 "$d"
            fi
        fi
    done
}

_compose_cmd_with_files() {
    local compose_cmd
    compose_cmd=$(get_compose_cmd)
    local files=(-f "$COMPOSE_FILE")
    is_sqlite && files+=(-f "$SQLITE_COMPOSE_FILE")
    # ACME needs :80 published so HTTP-01 challenges reach the panel
    if [[ "${ACME_ENABLED:-false}" == "true" && -f "$ACME_COMPOSE_FILE" ]]; then
        files+=(-f "$ACME_COMPOSE_FILE")
    fi
    $compose_cmd --env-file "$ENV_FILE" "${files[@]}" --project-directory "$PROJECT_DIR" "$@"
}

is_docker_running() {
    docker info &>/dev/null
}

# Compose derives volume names from the project directory; mirror its
# normalization (lowercase, strip anything outside [a-z0-9_-]).
_docker_project_name() {
    basename "$PROJECT_DIR" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9_-]//g'
}

_docker_pg_volume_exists() {
    docker volume ls -q 2>/dev/null | grep -qx "$(_docker_project_name)_postgres_data"
}

get_compose_cmd() {
    if docker compose version &>/dev/null 2>&1; then
        echo "docker compose"
    elif command -v docker-compose &>/dev/null; then
        echo "docker-compose"
    else
        echo ""
    fi
}

require_docker() {
    if ! is_docker_running; then
        step_fail "Docker is not running"
        press_any_key
        return 1
    fi
    local compose_cmd
    compose_cmd=$(get_compose_cmd)
    if [[ -z "$compose_cmd" ]]; then
        step_fail "docker compose not found"
        press_any_key
        return 1
    fi
    return 0
}

# ──────────────────────────────────────────────────────────────────────────────
# Section 5: Mode-Aware DB Helpers
# ──────────────────────────────────────────────────────────────────────────────

# Get current deploy mode (defaults to docker)
_deploy_mode() {
    echo "${DEPLOY_MODE:-docker}"
}

# Wizard answers win over the saved .env.
is_router_mode() {
    [[ "${WIZ_ROUTER_MODE:-${ROUTER_MODE:-false}}" == "true" ]]
}

# The panel runs as root and owns INSTALL_DIR. A router rewrites
# /etc/systemd/network and drives systemctl, which capabilities alone
# can't grant, and every install updates itself in place.
PANEL_USER=root

# Sync .env to INSTALL_DIR when in systemd mode
_sync_env_to_install_dir() {
    if [[ "$(_deploy_mode)" == "systemd" ]] && [[ -d "$INSTALL_DIR" ]]; then
        # Standalone runs already live in INSTALL_DIR — cp on itself fails.
        if [[ "$ENV_FILE" != "$INSTALL_DIR/.env" ]]; then
            sudo cp "$ENV_FILE" "$INSTALL_DIR/.env" || return 1
        fi
        sudo chmod 600 "$INSTALL_DIR/.env" || return 1
        # wizard_write_env may have taken the directory for the invoking user.
        sudo chown "$PANEL_USER:" "$INSTALL_DIR" "$INSTALL_DIR/.env" 2>/dev/null || true
    fi
}

# A PostgreSQL client program. The offline bundle has its own, outside PATH, that
# match its server's version.
_pg_tool() {
    local name="$1" bundled="$PGSQL_INSTALL_DIR/bin/$1"
    shift
    if [[ -x "$bundled" ]] && { [[ "${PGSQL_SERVICE_NAME:-}" == "$PGSQL_SERVICE" ]] || ! command -v "$name" &>/dev/null; }; then
        LD_LIBRARY_PATH="$PGSQL_INSTALL_DIR/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" "$bundled" "$@"
    else
        "$name" "$@"
    fi
}

# Execute SQL command (mode-aware, driver-aware)
psql_exec() {
    if is_sqlite; then
        if [[ "$(_deploy_mode)" == "systemd" ]]; then
            sqlite3 "$(get_db_path)" "$@"
        else
            docker exec -i "$CONTAINER_BACKEND" sqlite3 "$(get_db_path)" "$@"
        fi
    else
        if [[ "$(_deploy_mode)" == "systemd" ]]; then
            PGPASSWORD="$(get_db_password)" _pg_tool psql \
                -h "$(get_db_host)" \
                -p "$(get_db_port)" \
                -U "$(get_db_user)" \
                -d "$(get_db_name)" \
                "$@"
        else
            docker exec -i "$CONTAINER_DB" psql \
                -U "$(get_db_user)" \
                -d "$(get_db_name)" \
                "$@"
        fi
    fi
}

# Database dump (mode-aware, driver-aware)
pg_dump_exec() {
    if is_sqlite; then
        # SQLite: output is binary copy, not SQL dump
        return 0
    fi
    if [[ "$(_deploy_mode)" == "systemd" ]]; then
        PGPASSWORD="$(get_db_password)" _pg_tool pg_dump \
            -h "$(get_db_host)" \
            -p "$(get_db_port)" \
            -U "$(get_db_user)" \
            -d "$(get_db_name)" \
            --no-owner \
            --no-privileges
    else
        docker exec "$CONTAINER_DB" pg_dump \
            -U "$(get_db_user)" \
            -d "$(get_db_name)" \
            --no-owner \
            --no-privileges
    fi
}

# Without the sqlite3 tool a copy is only whole while nobody writes, so the panel
# stops for it. What is still in its journal comes along as FILE-wal.
_copy_stopped_db() {
    local db was_on=false ok=false
    db=$(get_db_path)
    ! systemctl is-active --quiet "$BACKEND_SERVICE" || was_on=true
    if ! $was_on || _panel_service stop; then
        if sudo cp -- "$db" "$1" && { sudo test ! -s "$db-wal" || sudo cp -- "$db-wal" "$1-wal"; }; then ok=true; fi
        ! $was_on || _panel_service start || ok=false
    fi
    $ok || sudo rm -f -- "$1" "$1-wal"
    $ok
}

# Dump database to a file (for use with spinner)
pg_dump_to_file() {
    local filepath="$1"
    if is_sqlite; then
        # SQLite's online backup, not a raw copy — the backend keeps the
        # file open and a mid-write cp hands back a torn database.
        if [[ "$(_deploy_mode)" == "systemd" ]]; then
            if command -v sqlite3 &>/dev/null; then
                sqlite3 "$(get_db_path)" ".backup '${filepath}'"
            else
                _copy_stopped_db "$filepath"
            fi
        else
            docker exec "$CONTAINER_BACKEND" sqlite3 "$(get_db_path)" ".backup '/tmp/nasnet-sqlite-backup.db'" || return 1
            docker cp "$CONTAINER_BACKEND:/tmp/nasnet-sqlite-backup.db" "$filepath" || return 1
            docker exec "$CONTAINER_BACKEND" rm -f /tmp/nasnet-sqlite-backup.db
        fi
    else
        pg_dump_exec > "$filepath"
    fi
}

# ── Checking and restoring a backup ───────────────────────────────────────────

# _sqlite_file FILE SQL: with this machine's sqlite3, else the panel image's.
_sqlite_file() {
    if command -v sqlite3 &>/dev/null; then sqlite3 "$1" "$2"; return; fi
    local image
    image=$(docker inspect -f '{{.Image}}' "$CONTAINER_BACKEND" 2>/dev/null) || return 127
    docker run --rm --user 0 -v "$(dirname "$1"):/check" --entrypoint sqlite3 "$image" "/check/$(basename "$1")" "$2"
}

# Why FILE isn't a whole backup of this panel's database, or nothing.
backup_problem() {
    local file="$1" dir out status=0
    [[ -r "$file" && -s "$file" ]] || { echo "the file is empty or can't be read"; return 0; }
    if is_sqlite; then
        [[ "$(head -c 15 "$file" | tr -d '\0')" == "SQLite format 3" ]] || { echo "it isn't a SQLite database"; return 0; }
        # the header says how long the file must be
        local h page
        h=($(od -An -v -tu1 -j16 -N16 "$file"))
        [[ ${#h[@]} -eq 16 ]] || { echo "the file is cut short"; return 0; }
        page=$(( h[0] * 256 + h[1] )); [[ $page -ne 1 ]] || page=65536
        # with a journal beside it, the newest pages may only be in there
        if [[ ! -s "$file-wal" ]] && (( page < 512 || $(wc -c < "$file") < page * ((h[12] << 24) + (h[13] << 16) + (h[14] << 8) + h[15]) )); then
            echo "the file is cut short"; return 0
        fi
        # checked on a copy: opening a database can write to it
        dir=$(mktemp -d "$(dirname "$file")/.check.XXXXXX" 2>/dev/null || mktemp -d) || { echo "there's no room to check it"; return 0; }
        if cp -- "$file" "$dir/check.db" && { [[ ! -s "$file-wal" ]] || cp -- "$file-wal" "$dir/check.db-wal"; }; then
            out=$(_sqlite_file "$dir/check.db" "PRAGMA quick_check; SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN ('settings','users','nodes','subscriptions');" 2>&1) || status=$?
        else
            status=1; out="there's no room to check it"
        fi
        rm -rf -- "$dir"
        if [[ $status -eq 127 ]]; then
            grep -aqs "CREATE TABLE .settings" "$file" "$file-wal" || echo "it isn't from this panel"
        elif [[ $status -ne 0 || "$out" != ok* ]]; then
            echo "the database in it is damaged ($(head -1 <<< "$out"))"
        elif [[ "$(tail -1 <<< "$out")" != 4 ]]; then
            echo "it isn't from this panel"
        fi
        return 0
    fi
    [[ "$(head -c 5 "$file" | tr -d '\0')" != PGDMP ]] || { echo "it's in pg_dump's binary format; this needs a plain SQL dump"; return 0; }
    # psql commands and COMMIT would get around the one transaction, wherever in a line
    # they are. This reads quotes and comments like psql does; backup_check.go has the same.
    LC_ALL=C awk '
        function scan(line,    i, c, n, rest) {
            for (i = 1; i <= length(line); i++) {
                c = substr(line, i, 1); n = substr(line, i + 1, 1)
                if (inside == "/") {
                    if (c n == "*/") { i++; if (--nested == 0) inside = "" } else if (c n == "/*") { i++; nested++ }
                } else if (inside == "$") {
                    if (substr(line, i, length(tag)) == tag) { i += length(tag) - 1; inside = "" }
                } else if (inside == "E") {
                    if (c == "\\") i++; else if (c == quote) inside = ""
                } else if (inside != "") {
                    # with the old way of quoting, a backslash keeps the string open
                    if (inside == quote && c == "\\" && n == quote) return 1
                    if (c == inside) inside = ""
                } else if (c n == "--") {
                    return 0
                } else if (c n == "/*") {
                    i++; nested = 1; inside = "/"
                } else {
                    if (c == "\\") return 1
                    if (c ~ /[ \t\r]/) { word = ""; continue }
                    if (c ~ /[A-Za-z0-9_\200-\377]/) {
                        word = word c
                        if (n ~ /[A-Za-z0-9_$\200-\377]/) continue
                        if (!open && toupper(word) ~ /^(BEGIN|START|COMMIT|END|ROLLBACK|ABORT|PREPARE)$/) return 1
                        if (toupper(word) == "ATOMIC") return 1
                        if (n == quote && toupper(word) == "E") { inside = "E"; i++ }
                        word = ""; open = 1; continue
                    }
                    if (c == "$") {
                        rest = substr(line, i)
                        if (word == "" && match(rest, /^\$([A-Za-z_\200-\377][A-Za-z0-9_\200-\377]*)?\$/)) { tag = substr(rest, 1, RLENGTH); inside = "$"; i += RLENGTH - 1 }
                        else word = word c
                        open = 1; continue
                    }
                    word = ""
                    if (c == quote || c == "\"") inside = c
                    if (c == "(") depth++
                    if (c == ")") depth--
                    if (c == ";" && depth <= 0) { open = 0; depth = 0 } else open = 1
                }
            }
            word = ""
            return 0
        }
        BEGIN { quote = sprintf("%c", 39) }
        copying { if ($0 == "\\.") copying = 0; next }
        BEGIN { id = "([A-Za-z0-9_]+|\"[^\"]*\")"; copy = "^COPY " id "(\\." id ")?( \\(" id "(, " id ")*\\))? FROM stdin;$" }
        inside == "" && !open && $0 ~ copy { copying = 1; next }
        inside == "" && !open && /^\\(un)?restrict [A-Za-z0-9]+$/ { next }
        { if (scan($0)) { odd = 1; exit } }
        /^-- PostgreSQL database dump$/ { head = 1 }
        /^-- PostgreSQL database dump complete/ { whole = 1 }
        /^CREATE TABLE (public\.)?(settings|users|nodes|subscriptions) \(/ { tables++ }
        END {
            if (odd) print "it has commands a panel backup never has"
            else if (!head) print "it isn'"'"'t a PostgreSQL dump"
            else if (!whole) print "the file is cut short"
            else if (tables < 4) print "it isn'"'"'t from this panel"
        }' "$file" || echo "the file can't be read"
}

# _panel_service stop|start
_panel_service() {
    if [[ "$(_deploy_mode)" == "systemd" ]]; then
        sudo systemctl "$1" "$BACKEND_SERVICE"
    else
        _compose_cmd_with_files "$1" app
    fi
}

# Runs a sh script where the panel's files are: here, or in its container's volumes.
_panel_files_sh() {
    local script="$1" image; shift
    if [[ "$(_deploy_mode)" == "systemd" ]]; then
        sudo sh -c "$script" sh "$@"
    else
        image=$(docker inspect -f '{{.Image}}' "$CONTAINER_BACKEND") || return 1
        docker run --rm -i --user 0 --volumes-from "$CONTAINER_BACKEND" --entrypoint sh "$image" -c "$script" sh "$@"
    fi
}

_stored_setting() {
    local sql="SELECT value FROM settings WHERE key='$1';"
    if is_sqlite; then psql_exec "$sql" 2>/dev/null; else psql_exec -tAc "$sql" 2>/dev/null; fi | tr -d '[:space:]'
}

# One look at whether the panel runs. The port in its database wins over .env.
_panel_answers() {
    local port status
    for port in "$(get_app_port)" "$(_stored_setting app_port || true)"; do
        [[ "$port" =~ ^[0-9]+$ ]] || continue
        ! _health_ok "$port" || return 0
        status=0
        curl -fsSk --noproxy '*' --max-time 5 "https://127.0.0.1:${port}/health/ready" &>/dev/null || status=$?
        # 35: it only shows a certificate for its name, so it is up
        [[ $status -ne 0 && $status -ne 35 ]] || return 0
    done
    return 1
}

_panel_wait() {
    local deadline=$(( SECONDS + ${NASNET_RESTORE_TIMEOUT:-120} ))
    until _panel_answers; do
        (( SECONDS < deadline )) || { echo "it didn't answer in time"; return 1; }
        sleep 2
    done
}

# The panel's settings follow this machine's .env after a restore from another one.
RESEED_SH='f="$1/.reseed_after_restore"; if [ "$2" = on ]; then echo 1 > "$f"; else rm -f "$f"; fi'
_restore_reseed() {
    local dir="$BACKUP_DIR"
    [[ "$(_deploy_mode)" == "systemd" ]] || dir=/app/data/backups
    _panel_files_sh "$RESEED_SH" "$dir" "$1"
}

# The new database goes in complete or not at all, and the old one waits next to it.
SQLITE_SWAP_SH='set -e
db=$1; new=$1.restore; old=$1.old
trap "rm -f \"\$new\"" EXIT
rm -f "$old" "$old-wal" "$old-shm"
if [ -e "$db" ]; then cp -p "$db" "$new"; fi
cat > "$new"
[ "$(wc -c < "$new")" -eq "$2" ]
[ -e "$db" ] || chown "$(stat -c %u:%g "$(dirname "$db")")" "$new"
sync
for s in -wal -shm ""; do [ ! -e "$db$s" ] || mv "$db$s" "$old$s"; done
mv "$new" "$db"'
SQLITE_UNDO_SH='set -e
db=$1; old=$1.old
if [ -e "$old" ]; then rm -f "$db" "$db-wal" "$db-shm"; mv "$old" "$db"; fi
for s in -wal -shm; do [ ! -e "$old$s" ] || mv "$old$s" "$db$s"; done'

# Replaces the stopped panel's data with FILE's.
_restore_into() {
    if is_sqlite; then
        _panel_files_sh "$SQLITE_SWAP_SH" "$(get_db_path)" "$(( $(wc -c < "$1") ))" < "$1" || return 1
        # a raw copy comes with its journal, and SQLite reads that at the next start
        [[ ! -s "$1-wal" ]] || _panel_files_sh 'cat > "$1-wal"' "$(get_db_path)" < "$1-wal"
    else
        psql_exec -q -v ON_ERROR_STOP=1 --single-transaction \
            -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;" -f - < "$1" > /dev/null
    fi
}

# restore_database FILE [same-machine]: FILE's data replaces the panel's. If
# anything goes wrong the old data comes back.
restore_database() {
    local file="$1" origin="${2:-}" problem safety ext=sql merged="" swapped=false ok=false
    ! is_sqlite || ext=db
    if is_sqlite && [[ -s "$file-wal" ]] && command -v sqlite3 &>/dev/null; then
        # a raw copy: fold its journal in first
        merged=$(mktemp -d) || return 1
        if ! cp -- "$file" "$merged/raw.db" || ! cp -- "$file-wal" "$merged/raw.db-wal" \
            || ! sqlite3 "$merged/raw.db" ".backup '$merged/whole.db'"; then
            rm -rf -- "$merged"
            step_fail "This backup can't be read; nothing was changed"
            return 1
        fi
        file="$merged/whole.db"
    fi
    problem=$(backup_problem "$file")
    if [[ -n "$problem" ]]; then
        [[ -z "$merged" ]] || rm -rf -- "$merged"
        step_fail "This backup can't be restored: ${problem}"
        step_info "Nothing was changed"
        return 1
    fi
    if _network_change_waits; then
        # its undo would write the old network into the restored data
        [[ -z "$merged" ]] || rm -rf -- "$merged"
        step_fail "A network change is waiting to be kept or undone. Decide in the panel first; nothing was changed"
        return 1
    fi
    mkdir -p "$BACKUP_DIR" 2>/dev/null || sudo mkdir -p "$BACKUP_DIR"
    safety="${BACKUP_DIR}/pre_restore_$(date +%Y%m%d_%H%M%S).${ext}"
    if ! spinner "Safety copy of the current data" pg_dump_to_file "$safety" || [[ ! -s "$safety" ]]; then
        rm -f "$safety" "$safety-wal"; [[ -z "$merged" ]] || rm -rf -- "$merged"
        step_fail "Couldn't make a safety copy, so nothing was changed"
        return 1
    fi
    chmod 600 "$safety"* 2>/dev/null || true
    if ! spinner "Stopping the panel" _panel_service stop; then
        _panel_service start &>/dev/null || true
        [[ -z "$merged" ]] || rm -rf -- "$merged"
        step_fail "Couldn't stop the panel, so nothing was changed"
        return 1
    fi
    if spinner "Restoring the database" _restore_into "$file"; then
        swapped=true
        if { [[ "$origin" == same-machine ]] || _restore_reseed on; } \
            && spinner "Starting the panel" _panel_service start && spinner "Waiting for the panel" _panel_wait; then
            ok=true
        fi
    fi
    [[ -z "$merged" ]] || rm -rf -- "$merged"
    if $ok; then
        ! is_sqlite || _panel_files_sh 'rm -f "$1.old" "$1.old-wal" "$1.old-shm"' "$(get_db_path)" || true
        step_ok "Database restored; the panel is running on it"
        step_info "The data from before is in ${safety}"
        return 0
    fi

    step_fail "The restore failed. Putting the old data back..."
    local back=true
    _panel_service stop &>/dev/null || true
    _restore_reseed off || true
    if is_sqlite; then
        _panel_files_sh "$SQLITE_UNDO_SH" "$(get_db_path)" || back=false
    elif $swapped; then
        # a failed psql changed nothing; this is for data the panel didn't start on
        _restore_into "$safety" || back=false
    fi
    if $back && _panel_service start &>/dev/null && spinner "Waiting for the panel" _panel_wait; then
        step_ok "The old data is back and the panel is running on it"
    elif $back; then
        step_warn "The old data is back, but the panel doesn't answer yet; see its log"
    else
        step_fail "The old data couldn't be put back. It is in ${safety}"
    fi
    return 1
}

# Check if database is accessible (mode-aware, driver-aware)
require_db() {
    if is_sqlite; then
        if [[ "$(_deploy_mode)" == "systemd" ]]; then
            if [[ ! -f "$(get_db_path)" ]]; then
                step_fail "SQLite database file not found at $(get_db_path)"
                press_any_key
                return 1
            fi
        else
            if ! docker ps --format '{{.Names}}' 2>/dev/null | grep -q "^${CONTAINER_BACKEND}$"; then
                step_fail "Backend container (${CONTAINER_BACKEND}) is not running"
                press_any_key
                return 1
            fi
        fi
    else
        if [[ "$(_deploy_mode)" == "systemd" ]]; then
            if ! PGPASSWORD="$(get_db_password)" _pg_tool pg_isready -h "$(get_db_host)" -p "$(get_db_port)" -U "$(get_db_user)" &>/dev/null; then
                step_fail "PostgreSQL is not running or not accessible"
                press_any_key
                return 1
            fi
        else
            if ! docker ps --format '{{.Names}}' 2>/dev/null | grep -q "^${CONTAINER_DB}$"; then
                step_fail "Database container (${CONTAINER_DB}) is not running"
                press_any_key
                return 1
            fi
        fi
    fi
    return 0
}

# ──────────────────────────────────────────────────────────────────────────────
# Section 6: Confirmation Helpers
# ──────────────────────────────────────────────────────────────────────────────

# confirm_action "message"
# Returns 0 if confirmed, 1 otherwise
confirm_action() {
    local msg="$1" default_answer="${2:-no}" answer=""
    if [[ "$PROGRESS" == true ]]; then [[ "$default_answer" == yes ]]; return; fi
    echo ""
    if [[ "$default_answer" == yes ]]; then
        echo -ne "  ${YELLOW}${msg}${RESET} [Y/n] "
    else
        echo -ne "  ${YELLOW}${msg}${RESET} [y/N] "
    fi
    read -r answer || return 1
    [[ "$answer" =~ ^[Yy]$ || ( -z "$answer" && "$default_answer" == yes ) ]]
}

# confirm_dangerous "message" "CONFIRMATION_WORD"
# Returns 0 if the user types the exact confirmation word
confirm_dangerous() {
    [[ "$PROGRESS" != true ]] || return 1
    local msg="$1"
    local word="$2"
    echo ""
    echo -e "  ${BG_RED}${WHITE}${BOLD} DANGER ${RESET} ${RED}${msg}${RESET}"
    echo ""
    echo -ne "  Type ${BOLD}${word}${RESET} to confirm: "
    read -r input
    [[ "$input" == "$word" ]]
}

# ──────────────────────────────────────────────────────────────────────────────
# Section 6.5: Setup Wizard — Utility Functions
# ──────────────────────────────────────────────────────────────────────────────

wizard_gen_secret() {
    openssl rand -hex 32 2>/dev/null || head -c 64 /dev/urandom | od -An -tx1 | tr -d ' \n' | head -c 64
}

# Letters and digits without look-alikes (0 O 1 l I): people type it on a phone.
wizard_gen_password() {
    local raw
    raw=$(head -c 96 /dev/urandom | base64 | tr -d '\n') || return 1
    raw="${raw//[^A-HJ-NP-Za-km-z2-9]/}"
    [[ ${#raw} -ge 20 ]] || return 1
    printf '%s' "${raw:0:20}"
}

wizard_gen_bcrypt() {
    local password="$1"
    if command -v htpasswd &>/dev/null; then
        htpasswd -nbBC 10 "" "$password" | tr -d ':\n' | sed 's/$2y/$2a/'
    elif [[ -x "$INSTALL_DIR/bin/nasnet-panel" ]]; then
        "$INSTALL_DIR/bin/nasnet-panel" hash-password "$password" 2>/dev/null
    elif is_docker_running; then
        docker run --rm httpd:2-alpine htpasswd -nbBC 10 "" "$password" 2>/dev/null | tr -d ':\n' | sed 's/$2y/$2a/'
    else
        echo ""
        return 1
    fi
}

wizard_detect_ip() {
    local ip=""
    if [[ "$OFFLINE_MODE" == "true" ]]; then
        # Air-gapped: skip external APIs, use local detection only
        ip=$(hostname -I 2>/dev/null | awk '{print $1}') || ip=""
    else
        ip=$(curl -sf --max-time 5 https://api.ipify.org 2>/dev/null) \
            || ip=$(curl -sf --max-time 5 https://ifconfig.me 2>/dev/null) \
            || ip=$(hostname -I 2>/dev/null | awk '{print $1}') \
            || ip=""
    fi
    echo "$ip"
}

wizard_install_docker() {
    if [[ "$(uname)" != "Linux" ]]; then
        step_fail "Automatic Docker install is only supported on Linux"
        step_info "Please install Docker manually: https://docs.docker.com/get-docker/"
        return 1
    fi

    step_info "Installing Docker via official script..."
    if curl -fsSL https://get.docker.com | sh; then
        step_ok "Docker installed"
        # Start Docker service
        if command -v systemctl &>/dev/null; then
            sudo systemctl enable docker --now 2>/dev/null || true
        fi
        # Add current user to docker group
        if [[ -n "${SUDO_USER:-}" ]]; then
            sudo usermod -aG docker "$SUDO_USER" 2>/dev/null || true
            step_info "Added $SUDO_USER to docker group (re-login required for group change)"
        fi
        return 0
    else
        step_fail "Docker installation failed"
        return 1
    fi
}

# Called only after configuration review. Keep the gathered settings when
# obtaining source instead of restarting the wizard from the checkout.
wizard_clone_repo() {
    local dest="${HOME}/nasnet-panel-linux"

    if ! command -v git &>/dev/null; then
        if ! run_logged "Installing git" apt_get install -y git; then
            step_fail "git is required to clone the repository"
            return 1
        fi
    fi

    if [[ -d "$dest/.git" ]]; then
        step_ok "Repository already at ${dest}"
    else
        if ! run_logged "Cloning repository to ${dest}" git clone "https://github.com/${GITHUB_REPO}.git" "$dest"; then
            return 1
        fi
    fi

    PROJECT_DIR="$dest"
    COMPOSE_FILE="$dest/docker-compose.yml"
    SQLITE_COMPOSE_FILE="$dest/docker-compose.sqlite.yml"
    ACME_COMPOSE_FILE="$dest/docker-compose.acme.yml"
    if [[ "${WIZ_DEPLOY_MODE:-}" == "docker" ]]; then
        ENV_FILE="$dest/.env"
    fi
    step_ok "Source ready at ${dest}"
}

wizard_read_env_value() {
    local key="$1"
    local file="${2:-$ENV_FILE}"
    if [[ -f "$file" ]]; then
        grep "^${key}=" "$file" 2>/dev/null | head -1 | cut -d'=' -f2-
    fi
}

wizard_mask_secret() {
    local val="$1"
    local show="${2:-4}"
    if [[ ${#val} -le $show ]]; then
        printf '%s' "****"
    else
        printf '%s%s' "${val:0:$show}" "$(printf '*%.0s' $(seq 1 $(( ${#val} - show ))))"
    fi
}

# Generate a random available port in the range 10000-60000.
# Tries up to 20 times to find an unused port.
# Usage: local port; port=$(wizard_random_port)
wizard_random_port() {
    local port attempts=0
    while (( attempts < 20 )); do
        port=$(( RANDOM % 50001 + 10000 ))
        # Check if port is in use via ss, netstat, or /proc/net fallback
        if command -v ss &>/dev/null; then
            if ! ss -tlnH 2>/dev/null | grep -qE ":${port}\b"; then
                echo "$port"
                return 0
            fi
        elif command -v netstat &>/dev/null; then
            if ! netstat -tln 2>/dev/null | grep -qE ":${port}\b"; then
                echo "$port"
                return 0
            fi
        else
            # No tool available — accept the port and hope for the best
            echo "$port"
            return 0
        fi
        (( attempts++ ))
    done
    # Exhausted attempts — return last generated port
    echo "$port"
}

# Validate an IPv4 address. Echoes nothing; returns 0/1.
wizard_valid_ip() {
    local ip="$1" i
    [[ "$ip" =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$ ]] || return 1
    for i in 1 2 3 4; do
        (( BASH_REMATCH[i] > 255 )) && return 1
    done
    return 0
}

# Validate a bare hostname — no scheme, port, path, and not an IP.
# Prints the reason it failed so callers can just relay it.
wizard_valid_domain() {
    local d="$1"
    if [[ -z "$d" ]]; then
        echo "Domain is required"; return 1
    fi
    if [[ "$d" == *"://"* || "$d" == *":"* || "$d" == *"/"* ]]; then
        echo "Enter the domain only (no http://, port, or path). Example: example.com"; return 1
    fi
    if [[ "$d" != *.* ]]; then
        echo "Invalid domain: ${d} (must contain at least one dot)"; return 1
    fi
    if wizard_valid_ip "$d"; then
        echo "That looks like an IP address — choose IP mode instead"; return 1
    fi
    if [[ ! "$d" =~ ^[a-zA-Z0-9]([a-zA-Z0-9.-]*[a-zA-Z0-9])?$ ]]; then
        echo "Invalid domain: ${d}"; return 1
    fi
    return 0
}

wizard_valid_port() {
    local p="$1"
    [[ "$p" =~ ^[0-9]+$ ]] && (( p >= 1 && p <= 65535 ))
}

# Print the tail of the backend's journal. Callers hit this right after a
# failure, so show the reason instead of a command to go run.
show_service_logs() {
    local svc="${1:-$BACKEND_SERVICE}" lines="${2:-15}"
    command -v journalctl &>/dev/null || return 0
    echo ""
    echo -e "  ${DIM}── last ${lines} lines of ${svc} ──${RESET}"
    sudo journalctl -u "$svc" -n "$lines" --no-pager 2>/dev/null \
        | sed 's/^/    /' || true
    echo -e "  ${DIM}── follow with: journalctl -u ${svc} -f ──${RESET}"
}

# Open the panel's port in whichever firewall is actually active. Silent
# no-op when none is — a closed port is the most common "it installed but
# I can't reach it" report.
wizard_open_firewall() {
    local port="$1" acme="${2:-false}"

    if command -v ufw &>/dev/null && sudo ufw status 2>/dev/null | grep -q "^Status: active"; then
        step_info "ufw is active — opening port ${port}"
        sudo ufw allow "${port}/tcp" >/dev/null 2>&1 && step_ok "ufw: ${port}/tcp allowed" \
            || step_warn "ufw: could not open ${port}/tcp"
        if [[ "$acme" == "true" ]]; then
            sudo ufw allow 80/tcp >/dev/null 2>&1 && step_ok "ufw: 80/tcp allowed (ACME)" || true
            sudo ufw allow 443/tcp >/dev/null 2>&1 && step_ok "ufw: 443/tcp allowed" || true
        fi
        return 0
    fi

    if command -v firewall-cmd &>/dev/null && sudo firewall-cmd --state &>/dev/null; then
        step_info "firewalld is active — opening port ${port}"
        sudo firewall-cmd --permanent --add-port="${port}/tcp" >/dev/null 2>&1 \
            && step_ok "firewalld: ${port}/tcp allowed" || step_warn "firewalld: could not open ${port}/tcp"
        if [[ "$acme" == "true" ]]; then
            sudo firewall-cmd --permanent --add-port=80/tcp >/dev/null 2>&1 || true
            sudo firewall-cmd --permanent --add-port=443/tcp >/dev/null 2>&1 || true
        fi
        sudo firewall-cmd --reload >/dev/null 2>&1 || true
        return 0
    fi

    return 0
}

# Put the tool on PATH as `nasnet`, the way x-ui and marzban ship theirs.
# A copy, not a symlink: standalone runs live wherever the user curl'd the
# script, and that path may not survive. Written via temp+mv so replacing
# it under a running copy of itself can't corrupt the read.
# fetch_release_tool DEST: the latest release's nasnet-tool.sh, checked
# against its release.json, or checksums.txt for an older release. Never
# main: what's on main may not match the binaries.
fetch_release_tool() {
    local dest="$1" dir sha="" rc=0
    dir=$(mktemp -d)
    release_manifest "$dir" >/dev/null 2>&1 || rc=$?
    if [[ $rc -eq 0 ]]; then
        sha=$(manifest_sha "$dir/release.json" nasnet-tool.sh)
    elif [[ $rc -eq 1 ]] && curl -fsSL --max-time 20 -o "$dir/checksums.txt" "$(release_url "" checksums.txt)" 2>/dev/null; then
        sha=$(awk '$2 == "nasnet-tool.sh" {print $1}' "$dir/checksums.txt")
    fi
    rm -rf "$dir"
    [[ -n "$sha" ]] || return 1
    curl -fsSL --max-time 20 -o "$dest" "$(release_url "" nasnet-tool.sh)" 2>/dev/null || return 1
    [[ "$(sha256sum "$dest" | awk '{print $1}')" == "$sha" ]] && bash -n "$dest" 2>/dev/null
}

# Run as bash <(curl …), this script is a pipe bash is still reading: there's
# nothing to copy and sudo can't reopen it, so fetch the link's copy again.
fetch_self() {
    curl -fsSL --max-time 30 -o "$1" "$TOOL_URL" 2>/dev/null && bash -n "$1" 2>/dev/null
}

# save_self DEST: this script, installed at DEST.
save_self() {
    local dest="$1" src="${BASH_SOURCE[0]}" tmp="" rc=0
    if [[ -f "$src" ]]; then
        [[ "$src" -ef "$dest" ]] && return 0
    else
        tmp=$(mktemp) || return 1
        fetch_self "$tmp" || { rm -f "$tmp"; return 1; }
        src="$tmp"
    fi
    sudo install -m 755 "$src" "$dest" || rc=1
    [[ -z "$tmp" ]] || rm -f "$tmp"
    return $rc
}

# install_cli_command [--fetch]
# Default installs the script that is running, so what you ran is what you
# get. --fetch takes the latest release's copy first (used by auto-update,
# so the CLI moves forward with the binaries) and falls back to the local one.
install_cli_command() {
    local target="/usr/local/bin/nasnet"
    local tmp="/usr/local/bin/.nasnet-new.$$"
    local src=""
    local downloaded=""

    if [[ "${1:-}" == "--fetch" && "$OFFLINE_MODE" != "true" ]]; then
        downloaded=$(mktemp)
        if fetch_release_tool "$downloaded"; then
            src="$downloaded"
        else
            rm -f "$downloaded"
            downloaded=""
        fi
    fi

    # Fall back to whichever local copy exists: the deployed one, else the
    # script currently executing.
    if [[ -z "$src" ]]; then
        if [[ -s "$INSTALL_DIR/nasnet-tool.sh" ]]; then
            src="$INSTALL_DIR/nasnet-tool.sh"
        elif [[ -f "${BASH_SOURCE[0]}" ]]; then
            src="${BASH_SOURCE[0]}"
        fi
    fi

    [[ -n "$src" && -s "$src" ]] || { step_warn "No script to install as ${target}"; return 0; }

    if sudo install -m 755 "$src" "$tmp" 2>/dev/null && sudo mv -f "$tmp" "$target" 2>/dev/null; then
        step_ok "Command installed: ${BOLD}nasnet${RESET}"
    else
        sudo rm -f "$tmp" 2>/dev/null || true
        step_warn "Could not install the ${target} command"
    fi
    [[ -n "$downloaded" ]] && rm -f "$downloaded"
    return 0
}

remove_cli_command() {
    if [[ -f /usr/local/bin/nasnet ]]; then
        sudo rm -f /usr/local/bin/nasnet && step_ok "Removed the nasnet command"
    fi
}

# ──────────────────────────────────────────────────────────────────────────────
# Section 6.6: Setup Wizard — Prerequisite Installers
# ──────────────────────────────────────────────────────────────────────────────

# Toolchain minimums match go.mod, packageManager, CI, and Docker.
WIZARD_GO_VERSION="1.27.4"
# Required Node.js major version
WIZARD_NODE_MAJOR="24"
WIZARD_NODE_VERSION="24.20.0"
WIZARD_PNPM_VERSION="12.3.4"

# Detect deployment mode from existing .env
wizard_get_deploy_mode() {
    if [[ -f "$ENV_FILE" ]]; then
        grep "^DEPLOY_MODE=" "$ENV_FILE" 2>/dev/null | cut -d'=' -f2- || echo ""
    fi
}

# ── Docker prerequisites ─────────────────────────────────────────────────────

wizard_prereqs_docker() {
    draw_header "Prerequisites — Docker Mode"

    # Check Docker
    local docker_ok=false
    if command -v docker &>/dev/null && docker info &>/dev/null 2>&1; then
        local docker_ver
        docker_ver=$(docker version --format '{{.Server.Version}}' 2>/dev/null || echo "unknown")
        step_ok "Docker ${docker_ver}"
        docker_ok=true
    else
        step_fail "Docker not found or not running"
        if confirm_action "Install Docker now?"; then
            if wizard_install_docker; then
                docker_ok=true
            fi
        fi
    fi

    if ! $docker_ok; then
        step_fail "Docker is required — cannot continue"
        return 1
    fi

    # Check Docker Compose
    local compose_cmd
    compose_cmd=$(get_compose_cmd)
    if [[ -n "$compose_cmd" ]]; then
        local compose_ver
        compose_ver=$(docker compose version --short 2>/dev/null || docker-compose version --short 2>/dev/null || echo "unknown")
        step_ok "Docker Compose ${compose_ver}"
    else
        step_fail "Docker Compose not found — cannot continue"
        step_info "Install: https://docs.docker.com/compose/install/"
        return 1
    fi

    # Check openssl
    if command -v openssl &>/dev/null; then
        step_ok "openssl"
    else
        step_warn "openssl not found — will use fallback for secret generation"
    fi

    # Check htpasswd
    if command -v htpasswd &>/dev/null; then
        step_ok "htpasswd"
    else
        if is_docker_running; then
            step_warn "htpasswd not found — will use Docker fallback for bcrypt"
        else
            step_fail "htpasswd not found and Docker not available for fallback"
            step_info "Install: apt install apache2-utils"
            return 1
        fi
    fi

    # Check git
    if command -v git &>/dev/null; then
        step_ok "git"
    else
        step_warn "git not found — updates will not work"
    fi

    return 0
}

# ── System packages ───────────────────────────────────────────────────────────

# wizard_system_packages DB_DRIVER ROUTER METHOD: what an install needs from
# apt. The offline bundle carries these, except the two for source builds.
wizard_system_packages() {
    local SYSTEM_PKGS=(openssl apache2-utils ca-certificates wget curl unzip)
    [[ "$3" == source ]] && SYSTEM_PKGS+=(git build-essential)
    [[ "$1" == sqlite ]] && SYSTEM_PKGS+=(sqlite3)
    [[ "$2" == true ]] && SYSTEM_PKGS+=(nftables dnsmasq hostapd iw ethtool conntrack iwd)
    printf '%s\n' "${SYSTEM_PKGS[@]}"
    # what the bundle's own PostgreSQL is linked to
    [[ "$3" != offline || "$1" == sqlite ]] || echo libxml2
}

# A removed package can leave its settings behind, and dpkg -s still knows it.
pkg_installed() {
    [[ "$(dpkg-query -W -f='${Status}' "$1" 2>/dev/null)" == *" ok installed" ]]
}

missing_packages() {
    local pkg
    for pkg in "$@"; do pkg_installed "$pkg" || echo "$pkg"; done
}

APT_OPTS=()

# Points apt_get at the bundle's packages. The machine's own sources and lists
# stay as they are. Returns 1 when there are none for this system.
use_bundled_packages() {
    local repo="$INSTALL_DIR/packages"
    [[ -f "$repo/Packages" && "$(os_field ID) $(os_field VERSION_ID)" == "ubuntu 24.04" ]] || return 1
    WORK_DIR=$(mktemp -d) || return 1
    mkdir -p "$WORK_DIR"/{lists,archives}/partial || return 1
    echo "deb [trusted=yes] file:${repo} ./" > "$WORK_DIR/sources.list" || return 1
    APT_OPTS=(-o "Dir::Etc::sourcelist=$WORK_DIR/sources.list" -o Dir::Etc::sourceparts=/dev/null
        -o "Dir::State::lists=$WORK_DIR/lists" -o "Dir::Cache::archives=$WORK_DIR/archives"
        -o Dir::Cache::pkgcache= -o Dir::Cache::srcpkgcache= -o APT::Sandbox::User=root)
}

# apt_get ARGS: apt-get as root. With --progress it never asks, keeps changed
# config files and waits for the updates a fresh Ubuntu runs on its own.
apt_get() {
    local opts=(${APT_OPTS[@]+"${APT_OPTS[@]}"})
    if [[ "$PROGRESS" != true ]]; then
        sudo apt-get ${opts[@]+"${opts[@]}"} "$@"
        return
    fi
    opts+=(-q -o DPkg::Lock::Timeout=300 -o Dpkg::Use-Pty=0
        -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold)
    # needrestart would restart services halfway, the network's among them
    local as_root=(sudo env LC_ALL=C.UTF-8 DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1)
    local out status repaired=false deadline=$(( SECONDS + 300 ))
    out=$(mktemp) || return 1
    while true; do
        status=0
        "${as_root[@]}" apt-get "${opts[@]}" "$@" 2>&1 | tee "$out" || status=$?
        [[ $status -ne 0 ]] || break
        if [[ "$repaired" == false ]] && grep -q 'dpkg --configure -a' "$out"; then
            # an earlier run was cut off halfway
            repaired=true
            "${as_root[@]}" dpkg --force-confdef --force-confold --configure -a || true
        elif (( SECONDS < deadline )) && grep -qE '^E: (Could not get lock|Unable to (lock|acquire))' "$out"; then
            # apt waits for dpkg's lock by itself, but not for the one on its lists
            step_info "Another program is using apt; waiting for it"
            sleep 5
        else
            break
        fi
    done
    rm -f "$out"
    return "$status"
}

# Installs whichever of these packages is missing.
wizard_install_packages() {
    local pkg missing=()
    for pkg in "$@"; do
        if pkg_installed "$pkg"; then step_ok "$pkg"; else missing+=("$pkg"); fi
    done
    APP_DETAIL="already installed"
    [[ ${#missing[@]} -gt 0 ]] || return 0
    if ! run_logged "Installing system packages: ${missing[*]}" apt_get install -y "${missing[@]}"; then
        step_fail "Failed to install system packages"
        return 1
    fi
    APP_DETAIL="${#missing[@]} installed"
}

# An offline install takes its packages from the bundle, or from the mirrors
# when the bundle has none. Without those a VPN server makes do with what's there.
wizard_offline_packages() {
    local pkgs missing status=0
    pkgs=($(wizard_system_packages "$1" "${WIZ_ROUTER_MODE:-false}" offline))
    missing=($(missing_packages "${pkgs[@]}"))
    if [[ ${#missing[@]} -gt 0 ]]; then
        if ! use_bundled_packages && [[ "${WIZ_ROUTER_MODE:-false}" != true ]]; then return 0; fi
        if ! command -v apt-get &>/dev/null; then
            step_fail "apt-get not found; a router needs Ubuntu 24.04"
            return 1
        fi
        if ! run_logged "Reading the package list" apt_get update; then
            step_fail "apt update failed"
            status=1
        fi
    fi
    [[ $status -ne 0 ]] || wizard_install_packages "${pkgs[@]}" || status=1
    [[ -z "$WORK_DIR" ]] || rm -rf "$WORK_DIR"
    WORK_DIR=""; APT_OPTS=()
    return "$status"
}

# Only a router install may touch existing network daemons — disabling
# dnsmasq on a box that relies on it takes its LAN down.
wizard_take_over_lan_services() {
    [[ "${WIZ_ROUTER_MODE:-false}" == "true" ]] || return 0
    # nasnet owns dnsmasq's, hostapd's and iwd's lifecycle
    sudo systemctl disable --now dnsmasq hostapd iwd 2>/dev/null || true
    step_ok "dnsmasq, hostapd and iwd left to nasnet"

    # One dnsmasq process serves both DNS and DHCP, and Ubuntu ships Restart=no,
    # so a crash takes the LAN down for good. StartLimitIntervalSec=0 because the
    # usual crash is "the bridge has no address yet" — it must keep retrying
    # until the address appears, not give up after five tries.
    sudo mkdir -p /etc/systemd/system/dnsmasq.service.d
    # StartLimitIntervalSec belongs to [Unit]; systemd ignores it under [Service].
    sudo tee /etc/systemd/system/dnsmasq.service.d/10-nasnet.conf >/dev/null <<'DNSMASQ_RESTART'
# Managed by nasnet.
[Unit]
StartLimitIntervalSec=0

[Service]
Restart=always
RestartSec=2
DNSMASQ_RESTART
    sudo systemctl daemon-reload 2>/dev/null || true
    step_ok "dnsmasq set to restart on failure"
}

# ── Systemd / bare-metal prerequisites ────────────────────────────────────────

wizard_prereqs_systemd() {
    local db_driver="${1:-postgres}"
    draw_header "Prerequisites — Systemd (Bare-Metal) Mode"

    # ── Offline mode: skip all downloads, just verify deployed artifacts ────
    if [[ "$OFFLINE_MODE" == "true" ]]; then
        draw_header "Prerequisites — Offline Mode"

        if [[ "$(uname)" != "Linux" ]]; then
            step_fail "Only Linux is supported"
            return 1
        fi
        step_ok "Linux"

        if ! command -v systemctl &>/dev/null; then
            step_fail "systemctl not found — systemd is required"
            return 1
        fi
        step_ok "systemd"

        # first: a bare Ubuntu has no curl, and the bundle brings it
        wizard_offline_packages "$db_driver" || return 1

        if ! command -v curl &>/dev/null; then
            step_fail "curl is required to verify this offline installation; install it before continuing"
            return 1
        fi

        if [[ -x "$INSTALL_DIR/bin/nasnet-panel" ]]; then
            step_ok "nasnet-panel-linux binary"
        else
            step_fail "nasnet-panel-linux binary not found at ${INSTALL_DIR}/bin/nasnet-panel"
            return 1
        fi

        if [[ "$db_driver" != "sqlite" ]]; then
            if [[ -x "$PGSQL_INSTALL_DIR/bin/pg_ctl" ]]; then
                step_ok "PostgreSQL standalone (${PGSQL_INSTALL_DIR})"
            else
                step_fail "PostgreSQL not found at ${PGSQL_INSTALL_DIR}"
                return 1
            fi
        else
            step_ok "SQLite — no database server needed"
        fi
        wizard_take_over_lan_services

        echo ""
        step_ok "All prerequisites verified (offline mode)"
        return 0
    fi

    if [[ "$(uname)" != "Linux" ]]; then
        step_fail "Systemd mode is only supported on Linux"
        return 1
    fi

    if ! command -v systemctl &>/dev/null; then
        step_fail "systemctl not found — systemd is not available on this system"
        return 1
    fi

    if ! command -v apt-get &>/dev/null; then
        step_fail "apt-get not found — only Debian/Ubuntu is supported for automatic setup"
        step_info "For other distros, install dependencies manually and use Docker mode"
        return 1
    fi

    # ── System packages ───────────────────────────────────────────────────
    local pkgs missing
    pkgs=($(wizard_system_packages "$db_driver" "${WIZ_ROUTER_MODE:-false}" "${WIZ_INSTALL_METHOD:-source}"))
    missing=($(missing_packages "${pkgs[@]}"))
    # A rerun by the app with everything in place needs no mirror.
    if [[ "$PROGRESS" != true || ${#missing[@]} -gt 0 || "$db_driver" != sqlite ]]; then
        if ! run_logged "Running apt update" apt_get update; then
            step_fail "apt update failed"
            return 1
        fi
    fi
    wizard_install_packages "${pkgs[@]}" || return 1
    wizard_take_over_lan_services

    echo ""

    # Toolchains only matter when building on this box.
    if [[ "${WIZ_INSTALL_METHOD:-source}" == "source" ]]; then

    # ── Go ────────────────────────────────────────────────────────────────
    local go_ok=false
    if command -v go &>/dev/null; then
        local go_ver
        go_ver=$(go version 2>/dev/null | awk '{print $3}')
        if dpkg --compare-versions "${go_ver#go}" ge "$WIZARD_GO_VERSION"; then
            step_ok "Go ${go_ver}"
            go_ok=true
        else
            step_warn "Go ${go_ver} found but ${WIZARD_GO_VERSION} or newer required"
        fi
    fi

    if ! $go_ok; then
        step_info "Installing Go ${WIZARD_GO_VERSION}..."
        local arch
        arch=$(dpkg --print-architecture 2>/dev/null || echo "amd64")

        # Dynamically resolve the latest patch version for the required major.minor
        local go_full_version
        local go_release_series="${WIZARD_GO_VERSION%.*}"
        go_full_version=$(curl -fsSL "https://go.dev/dl/?mode=json" 2>/dev/null \
            | grep -o '"version": *"go'"${go_release_series//./\\.}"'\.[0-9]*"' \
            | head -1 \
            | grep -o 'go[0-9.]*')

        if [[ -z "$go_full_version" ]] || ! dpkg --compare-versions "${go_full_version#go}" ge "$WIZARD_GO_VERSION"; then
            step_fail "Failed to resolve a Go patch release at or above ${WIZARD_GO_VERSION}"
            step_info "Download manually: https://go.dev/dl/"
            return 1
        fi

        step_info "Resolved ${go_full_version}"
        local go_tarball="${go_full_version}.linux-${arch}.tar.gz"
        local go_url="https://go.dev/dl/${go_tarball}"

        if run_logged "Downloading ${go_full_version}" curl -fSL -o "/tmp/${go_tarball}" "$go_url"; then
            true
        else
            step_fail "Failed to download Go from ${go_url}"
            step_info "Download manually: https://go.dev/dl/"
            return 1
        fi

        # Remove old Go installation and extract new one
        sudo rm -rf /usr/local/go
        if run_logged "Extracting Go to /usr/local/go" sudo tar -C /usr/local -xzf "/tmp/${go_tarball}"; then
            rm -f "/tmp/${go_tarball}"
        else
            step_fail "Failed to extract Go"
            return 1
        fi

        # Ensure Go is in PATH for current session
        export PATH="/usr/local/go/bin:$PATH"

        # Add to profile if not already there
        if ! grep -q '/usr/local/go/bin' /etc/profile.d/golang.sh 2>/dev/null; then
            echo 'export PATH="/usr/local/go/bin:$PATH"' | sudo tee /etc/profile.d/golang.sh >/dev/null
            step_ok "Go PATH added to /etc/profile.d/golang.sh"
        fi

        local installed_ver
        installed_ver=$(go version 2>/dev/null | awk '{print $3}')
        step_ok "Go ${installed_ver} ready"
    fi

    echo ""

    # ── Node.js ───────────────────────────────────────────────────────────
    local node_ok=false
    if command -v node &>/dev/null; then
        local node_ver
        node_ver=$(node --version 2>/dev/null)
        local node_major
        node_major=$(echo "$node_ver" | sed 's/v//' | cut -d. -f1)
        if { [[ "$node_major" == "$WIZARD_NODE_MAJOR" ]] && dpkg --compare-versions "${node_ver#v}" ge "$WIZARD_NODE_VERSION"; } || [[ "$node_major" -ge 26 ]]; then
            step_ok "Node.js ${node_ver}"
            node_ok=true
        else
            step_warn "Node.js ${node_ver} found but v${WIZARD_NODE_VERSION}+ (24.x) or v26+ required"
        fi
    fi

    if ! $node_ok; then
        step_info "Installing Node.js ${WIZARD_NODE_MAJOR}.x..."
        if run_logged "Setting up NodeSource repository" bash -c "curl -fsSL https://deb.nodesource.com/setup_${WIZARD_NODE_MAJOR}.x | sudo -E bash -"; then
            true
        else
            step_fail "Failed to add NodeSource repository"
            return 1
        fi

        if run_logged "Installing Node.js" sudo apt-get install -y nodejs; then
            local installed_node
            installed_node=$(node --version 2>/dev/null)
            step_ok "Node.js ${installed_node} installed"
        else
            step_fail "Failed to install Node.js"
            return 1
        fi
    fi

    # ── pnpm ──────────────────────────────────────────────────────────────
    local pnpm_ver
    pnpm_ver=$(pnpm --version 2>/dev/null || true)
    if [[ "$pnpm_ver" == "$WIZARD_PNPM_VERSION" ]]; then
        step_ok "pnpm ${pnpm_ver}"
    else
        step_info "Installing pnpm..."
        if run_logged "Installing pnpm" sudo npm install -g "pnpm@${WIZARD_PNPM_VERSION}"; then
            step_ok "pnpm $(pnpm --version 2>/dev/null) installed"
        else
            step_fail "Failed to install pnpm"
            return 1
        fi
    fi

    fi  # end source-build toolchains

    echo ""

    # ── Database engine ───────────────────────────────────────────────────
    if [[ "$db_driver" == "sqlite" ]]; then
        step_ok "SQLite selected — no separate database to install"
        sudo mkdir -p "$INSTALL_DIR/data" || return 1
    elif [[ "${WIZ_DB_HOST:-localhost}" != "localhost" && "${WIZ_DB_HOST:-localhost}" != "127.0.0.1" ]]; then
        run_logged "Installing PostgreSQL client" apt_get install -y postgresql-client || return 1
        step_ok "Using the configured external PostgreSQL server"
    else
        # ── PostgreSQL ────────────────────────────────────────────────────
        local pg_ok=false
        if command -v psql &>/dev/null && systemctl is-active postgresql &>/dev/null; then
            local pg_ver
            pg_ver=$(psql --version 2>/dev/null | awk '{print $3}' | cut -d. -f1)
            step_ok "PostgreSQL ${pg_ver} (running)"
            pg_ok=true
        elif command -v psql &>/dev/null; then
            step_warn "PostgreSQL installed but not running"
            step_info "Starting PostgreSQL..."
            if sudo systemctl enable postgresql --now 2>/dev/null; then
                step_ok "PostgreSQL started"
                pg_ok=true
            else
                step_fail "Failed to start PostgreSQL"
            fi
        fi

        if ! $pg_ok; then
            step_info "Installing PostgreSQL..."

            # Add official PostgreSQL APT repository for latest version. Not for
            # the app: Ubuntu's own does, and it's one server less that can fail.
            if [[ "$PROGRESS" != true && ! -f /etc/apt/sources.list.d/pgdg.list ]]; then
                step_info "Adding PostgreSQL APT repository..."
                if run_logged "Adding PostgreSQL APT repository" bash -c "
                    curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc | sudo gpg --dearmor -o /usr/share/keyrings/postgresql-keyring.gpg 2>/dev/null &&
                    echo 'deb [signed-by=/usr/share/keyrings/postgresql-keyring.gpg] https://apt.postgresql.org/pub/repos/apt $(lsb_release -cs)-pgdg main' | sudo tee /etc/apt/sources.list.d/pgdg.list >/dev/null &&
                    sudo apt-get update
                "; then
                    true
                else
                    step_warn "Could not add official repo — will use distro version"
                fi
            fi

            if run_logged "Installing PostgreSQL" apt_get install -y postgresql postgresql-client; then
                step_ok "PostgreSQL installed"
                APP_DETAIL="PostgreSQL installed"
            else
                step_fail "Failed to install PostgreSQL"
                return 1
            fi

            # Enable and start
            if sudo systemctl enable postgresql --now 2>/dev/null; then
                step_ok "PostgreSQL enabled and started"
            else
                step_fail "Failed to start PostgreSQL"
                return 1
            fi
        fi
    fi

    echo ""
    step_ok "All prerequisites installed"
    return 0
}

# A name that is neither a role nor a database yet: what an earlier panel left is kept.
PG_FREE_NAME=""
_pg_free_name() {
    local psql="$1" port="$2" name="$3" i taken
    for i in "" _2 _3 _4 _5 _6 _7 _8 _9; do
        PG_FREE_NAME="$name$i"
        taken=$(sudo -u postgres "$psql" -p "$port" -v ON_ERROR_STOP=1 -tAc "SELECT 1 FROM pg_roles WHERE rolname='${PG_FREE_NAME}' UNION SELECT 1 FROM pg_database WHERE datname='${PG_FREE_NAME}'") || {
            step_fail "Could not connect to PostgreSQL as its local administrator"
            return 1
        }
        [[ -n "$taken" ]] || return 0
    done
    step_fail "PostgreSQL has too many databases of earlier panels (${name}, ${name}_2, ...)"
    return 1
}

# Set up PostgreSQL database and user for systemd mode
wizard_setup_postgres() {
    local db_user="$1" db_pass="$2" db_name="$3" pg_psql="${4:-psql}"
    local db_port="${WIZ_DB_PORT:-${DB_PORT:-5432}}" escaped_pass user_exists db_exists
    if [[ ! "$db_user" =~ ^[a-zA-Z_][a-zA-Z0-9_]*$ || ! "$db_name" =~ ^[a-zA-Z_][a-zA-Z0-9_]*$ ]]; then
        step_fail "Database role and name must contain only letters, numbers and underscores"
        return 1
    fi
    if [[ "${WIZ_NEW_DB:-false}" == true ]]; then
        _pg_free_name "$pg_psql" "$db_port" "$db_name" || return 1
        [[ "$PG_FREE_NAME" == "$db_name" ]] || {
            step_info "An earlier panel's database is still in PostgreSQL and stays as it is. This panel uses ${PG_FREE_NAME}"
            db_user="$PG_FREE_NAME" db_name="$PG_FREE_NAME" WIZ_DB_USER="$PG_FREE_NAME" WIZ_DB_NAME="$PG_FREE_NAME"
        }
    fi
    escaped_pass=$(printf '%s' "$db_pass" | sed "s/'/''/g")
    step_info "Preparing PostgreSQL database ${db_name} for role ${db_user}"
    if ! user_exists=$(sudo -u postgres "$pg_psql" -p "$db_port" -v ON_ERROR_STOP=1 -tAc "SELECT 1 FROM pg_roles WHERE rolname='${db_user}'"); then
        step_fail "Could not connect to PostgreSQL as its local administrator"
        return 1
    fi
    if [[ "$user_exists" == "1" ]]; then
        # An existing role can serve other applications. Never rotate its
        # password as a side effect of installing/retrying this panel.
        if ! PGPASSWORD="$db_pass" "$pg_psql" -h localhost -p "$db_port" -U "$db_user" -d postgres -v ON_ERROR_STOP=1 -tAc 'SELECT 1' &>/dev/null; then
            step_fail "The saved password does not authenticate role ${db_user}; its password was not changed"
            return 1
        fi
        step_ok "Existing database credentials verified and preserved"
    elif ! sudo -u postgres "$pg_psql" -p "$db_port" -v ON_ERROR_STOP=1 -c "CREATE USER ${db_user} WITH PASSWORD '${escaped_pass}';" &>/dev/null; then
        step_fail "Failed to create the dedicated database role"
        return 1
    fi
    WIZ_NEW_DB=false # from here on it is this install's own
    if ! db_exists=$(sudo -u postgres "$pg_psql" -p "$db_port" -v ON_ERROR_STOP=1 -tAc "SELECT 1 FROM pg_database WHERE datname='${db_name}'"); then
        return 1
    fi
    if [[ "$db_exists" != "1" ]]; then
        sudo -u postgres "$pg_psql" -p "$db_port" -v ON_ERROR_STOP=1 -c "CREATE DATABASE ${db_name} OWNER ${db_user};" &>/dev/null || return 1
    fi
    if ! PGPASSWORD="$db_pass" "$pg_psql" -h localhost -p "$db_port" -U "$db_user" -d "$db_name" -v ON_ERROR_STOP=1 -tAc 'SELECT 1' &>/dev/null; then
        step_fail "The configured role cannot connect to ${db_name}"
        return 1
    fi
    step_ok "Database connection verified"
    return 0
}

# Set up bundled PostgreSQL for offline mode
wizard_setup_postgres_offline() {
    local db_user="$1"
    local db_pass="$2"
    local db_name="$3"

    step_info "Setting up bundled PostgreSQL..."

    local pg_bin="$PGSQL_INSTALL_DIR/bin"
    local pg_data="$PGSQL_INSTALL_DIR/data"

    # EnterpriseDB standalone binaries need LD_LIBRARY_PATH for shared libs
    export LD_LIBRARY_PATH="$PGSQL_INSTALL_DIR/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"

    # Verify bundled PostgreSQL exists
    if [[ ! -x "$pg_bin/pg_ctl" ]]; then
        step_fail "Bundled PostgreSQL not found at ${PGSQL_INSTALL_DIR}"
        step_info "Run install.sh first to extract PostgreSQL"
        return 1
    fi

    if systemctl is-active --quiet "$PGSQL_SERVICE"; then
        WIZ_PGSQL_SERVICE_NAME="$PGSQL_SERVICE"
        wizard_setup_postgres "$db_user" "$db_pass" "$db_name" "$pg_bin/psql"
        return $?
    fi
    # Track whether an existing listener is managed by the distro service.
    if systemctl is-active --quiet postgresql || { command -v ss &>/dev/null && ss -tln 2>/dev/null | grep -q ':5432 '; }; then
        step_warn "Port 5432 is already in use"
        local pg_choice
        if [[ "$PROGRESS" == true ]]; then
            # share a PostgreSQL, as an online install does; leave anything else alone
            if ! systemctl is-active --quiet postgresql; then
                step_fail "Port 5432 is already in use by another program"
                return 1
            fi
            pg_choice=0
        else
            echo ""
            echo -e "  An existing PostgreSQL may be running."
            echo -e "  You can use the existing instance instead of the bundled one."
            echo ""
            arrow_menu "PostgreSQL setup" pg_choice \
                "Use existing PostgreSQL on port 5432" \
                "Stop existing and use bundled PostgreSQL" \
                "← Cancel"
        fi

        case $pg_choice in
            0)
                # Use existing — just create user/database via system psql
                step_info "Using existing PostgreSQL..."
                WIZ_PGSQL_SERVICE_NAME="external"
                systemctl is-active --quiet postgresql && WIZ_PGSQL_SERVICE_NAME="postgresql"
                wizard_setup_postgres "$db_user" "$db_pass" "$db_name" "$pg_bin/psql"
                return $?
                ;;
            1)
                step_info "Stopping existing PostgreSQL..."
                sudo systemctl stop postgresql || return 1
                ;;
            *)
                return 1
                ;;
        esac
    fi

    # Initialize data directory if not already done
    if [[ ! -f "$pg_data/PG_VERSION" ]]; then
        step_info "Initializing PostgreSQL data directory..."
        # Write password to temp file (process substitution doesn't work through sudo)
        local pw_file
        pw_file=$(mktemp)
        wizard_gen_password > "$pw_file" || return 1
        chmod 600 "$pw_file"
        sudo chown postgres:postgres "$pw_file" || { rm -f "$pw_file"; return 1; }
        if sudo -u postgres "$pg_bin/initdb" -D "$pg_data" --auth=md5 --pwfile="$pw_file" --username=postgres &>/dev/null; then
            rm -f "$pw_file"
        else
            rm -f "$pw_file"
            step_fail "Failed to initialize PostgreSQL data directory"
            return 1
        fi
        step_ok "Data directory initialized"

        # Configure pg_hba.conf for local connections
        sudo tee "$pg_data/pg_hba.conf" >/dev/null << 'HBAEOF' || return 1
# TYPE  DATABASE        USER            ADDRESS                 METHOD
local   all             postgres                                peer
local   all             all                                     md5
host    all             all             127.0.0.1/32            md5
host    all             all             ::1/128                 md5
HBAEOF
        sudo chown postgres:postgres "$pg_data/pg_hba.conf" || return 1
        step_ok "pg_hba.conf configured"

        # Configure postgresql.conf
        sudo tee -a "$pg_data/postgresql.conf" >/dev/null << 'CONFEOF' || return 1

# nasnet-panel-linux offline bundle settings
listen_addresses = 'localhost'
port = 5432
max_connections = 100
shared_buffers = 128MB
log_destination = 'stderr'
logging_collector = off
CONFEOF
        sudo chown postgres:postgres "$pg_data/postgresql.conf" || return 1
        step_ok "postgresql.conf configured"
    else
        step_ok "Data directory already initialized"
    fi

    # Create systemd service
    step_info "Creating ${PGSQL_SERVICE}.service..."
    sudo tee "/etc/systemd/system/${PGSQL_SERVICE}.service" > /dev/null << PGSVCEOF
[Unit]
Description=nasnet-panel-linux PostgreSQL
After=network.target

[Service]
Type=forking
User=postgres
Group=postgres
Environment=LD_LIBRARY_PATH=${PGSQL_INSTALL_DIR}/lib
ExecStart=${pg_bin}/pg_ctl start -D ${pg_data} -l /var/log/nasnet-postgresql.log
ExecStop=${pg_bin}/pg_ctl stop -D ${pg_data} -m fast
ExecReload=${pg_bin}/pg_ctl reload -D ${pg_data}
TimeoutSec=60

[Install]
WantedBy=multi-user.target
PGSVCEOF
    sudo systemctl daemon-reload
    step_ok "${PGSQL_SERVICE}.service created"

    # Start PostgreSQL
    if sudo systemctl enable "$PGSQL_SERVICE" --now 2>/dev/null; then
        step_ok "PostgreSQL started"
    else
        step_fail "Failed to start PostgreSQL"
        step_info "Check logs: journalctl -u ${PGSQL_SERVICE} -n 20"
        step_info "Also check: cat /var/log/nasnet-postgresql.log"
        return 1
    fi

    # Wait for PostgreSQL to be ready
    local retries=0
    while (( retries < 10 )); do
        if sudo -u postgres "$pg_bin/pg_isready" -q 2>/dev/null; then
            break
        fi
        sleep 1
        retries=$(( retries + 1 ))
    done

    if ! sudo -u postgres "$pg_bin/pg_isready" -q 2>/dev/null; then
        step_fail "PostgreSQL did not become ready within 10 seconds"
        return 1
    fi

    WIZ_PGSQL_SERVICE_NAME="$PGSQL_SERVICE"
    wizard_setup_postgres "$db_user" "$db_pass" "$db_name" "$pg_bin/psql"

}

# ──────────────────────────────────────────────────────────────────────────────
# Section 6.7: Setup Wizard — Build & Start Helpers
# ──────────────────────────────────────────────────────────────────────────────

# detect_arch echoes the Go-style arch name, or fails loudly.
detect_arch() {
    case "$(uname -m)" in
        x86_64)        echo "amd64" ;;
        aarch64|arm64) echo "arm64" ;;
        *)             return 1 ;;
    esac
}

# install_xray_core puts the core where the panel expects it. Prefers the copy
# vendored in the repo, falls back to the upstream release.
# nasnet-dns runs the panel's program too, and a running program can't be written over
# ("Text file busy"). So the new one goes beside it and takes its name.
put_program() {
    sudo install -m 755 "$1" "$2.new" && sudo mv -f "$2.new" "$2" && return 0
    sudo rm -f "$2.new"
    return 1
}

install_xray_core() {
    local arch
    if ! arch=$(detect_arch); then
        step_fail "Unsupported architecture $(uname -m) for xray-core"
        return 1
    fi

    wizard_prepare_xray_dirs || return 1

    local vendored="${PROJECT_DIR:-}/bin/xray/v${XRAY_VERSION}/xray-linux-${arch}"
    if [[ "$OFFLINE_MODE" == "true" ]]; then
        vendored="$INSTALL_DIR/bin/xray/v${XRAY_VERSION}/xray-linux-${arch}"
        [[ -f "$vendored" ]] || vendored="$INSTALL_DIR/bin/xray/xray-linux-${arch}"
        if [[ ! -f "$vendored" ]]; then
            step_fail "Offline bundle is missing xray-core for ${arch}"
            return 1
        fi
    fi
    local want=""
    [[ -f "${vendored}.sha256" ]] && want=$(cut -d' ' -f1 < "${vendored}.sha256")

    # Don't reinstall an unchanged core under a running panel.
    if [[ -x "$XRAY_BINARY" && -n "$want" ]]; then
        local have
        have=$(sudo sha256sum "$XRAY_BINARY" 2>/dev/null | cut -d' ' -f1)
        if [[ "$have" == "$want" ]]; then
            step_ok "xray-core ${XRAY_VERSION} already installed"
            _install_geofiles
            return 0
        fi
    fi

    if [[ -f "$vendored" ]]; then
        if [[ -n "$want" ]]; then
            local got
            got=$(sha256sum "$vendored" | cut -d' ' -f1)
            if [[ "$got" != "$want" ]]; then
                step_fail "Vendored xray-core failed its checksum — refusing to install it"
                return 1
            fi
        fi
        sudo install -m 755 "$vendored" "$XRAY_BINARY" || return 1
        step_ok "xray-core ${XRAY_VERSION} installed (${arch}, from the bundle)"
        _install_geofiles
        return 0
    fi

    _download_xray_core "$arch"
}

wizard_prepare_xray_dirs() {
    local dir
    for dir in "$XRAY_CONFIG_DIR" "$XRAY_LOG_DIR" "$XRAY_STATE_DIR"; do
        sudo mkdir -p "$dir" || return 1
        sudo chown -R "$PANEL_USER:$PANEL_USER" "$dir" || return 1
        sudo chmod 750 "$dir" || return 1
    done
}

# This lands as root and then runs, so verify it first: the release's .dgst,
# or XRAY_SHA256 to pin. Neither available means no install.
_verify_xray_zip() {
    local zip="$1" url="$2" want="${XRAY_SHA256:-}" have dgst

    # the pinned release is checked against its pinned hash, not a digest fetched alongside it
    if [[ -z "$want" && "$XRAY_VERSION" == "$XRAY_PINNED_VERSION" ]]; then
        case "$url" in
            *arm64-v8a.zip) want="$XRAY_PINNED_ZIP_SHA256_arm64" ;;
            *64.zip)        want="$XRAY_PINNED_ZIP_SHA256_amd64" ;;
        esac
    fi

    if [[ -z "$want" ]]; then
        dgst=$(curl -fsSL "${url}.dgst" 2>/dev/null || true)
        want=$(printf '%s\n' "$dgst" | grep -iE 'sha2?-?256' | grep -oE '[0-9a-f]{64}' | head -1)
    fi
    if [[ -z "$want" ]]; then
        step_fail "No checksum published for $(basename "$url") — set XRAY_SHA256 to install it anyway"
        return 1
    fi

    have=$(sha256sum "$zip" | cut -d' ' -f1)
    if [[ "$have" != "$want" ]]; then
        step_fail "Downloaded xray-core failed its checksum — refusing to install it"
        return 1
    fi
    step_ok "xray-core checksum verified"
}

# Only reached when the repo copy is absent: an auto-update run, or a tarball
# without bin/xray.
_download_xray_core() {
    local arch="$1" suffix
    case "$arch" in
        arm64) suffix="arm64-v8a" ;;
        *)     suffix="64" ;;
    esac

    if ! command -v unzip &>/dev/null; then
        if ! run_logged "Installing unzip" apt_get install -y unzip; then
            step_fail "unzip is needed to unpack xray-core"
            return 1
        fi
    fi

    local url="https://github.com/XTLS/Xray-core/releases/download/v${XRAY_VERSION}/Xray-linux-${suffix}.zip"
    local tmp
    tmp=$(mktemp -d)

    local dl_args=(-fL)
    [[ "$PROGRESS" != true ]] || dl_args=("${APP_CURL_ARGS[@]}")
    if ! run_logged "Downloading xray-core ${XRAY_VERSION}" curl "${dl_args[@]}" -o "${tmp}/xray.zip" "$url"; then
        step_fail "Could not download xray-core from ${url}"
        rm -rf "$tmp"
        return 1
    fi
    if ! _verify_xray_zip "${tmp}/xray.zip" "$url"; then
        rm -rf "$tmp"
        return 1
    fi
    if ! run_logged "Unpacking xray-core" unzip -o "${tmp}/xray.zip" xray -d "$tmp"; then
        step_fail "Could not unpack xray-core"
        rm -rf "$tmp"
        return 1
    fi

    sudo install -m 755 "${tmp}/xray" "$XRAY_BINARY" || return 1
    rm -rf "$tmp"
    step_ok "xray-core ${XRAY_VERSION} installed (${arch}, downloaded)"
    _install_geofiles
}

# Seeds geoip.dat/geosite.dat where xray looks. A geosite rule with no file
# stops xray from starting at all.
_install_geofiles() {
    local src="${PROJECT_DIR:-}/pkg/geofiles/embedded"
    local seeded=false
    local f
    for f in geoip.dat geosite.dat; do
        if [[ -s "${src}/${f}" && ! -s "${XRAY_CONFIG_DIR}/${f}" ]]; then
            sudo cp "${src}/${f}" "${XRAY_CONFIG_DIR}/${f}"
            sudo chmod 644 "${XRAY_CONFIG_DIR}/${f}"
            seeded=true
        fi
    done
    $seeded && step_ok "Geofiles seeded in ${XRAY_CONFIG_DIR}"
    return 0
}

# Download the latest GitHub release binaries into a temp dir and verify
# them against the release's checksums.txt.
# Sets RELEASE_TMP_DIR and RELEASE_VERSION on success.
wizard_fetch_release() {
    draw_header "Downloading Release Binaries"

    local arch
    if ! arch=$(detect_arch); then
        step_fail "Unsupported architecture: $(uname -m)"
        return 1
    fi

    local api_url="https://api.github.com/repos/${GITHUB_REPO}/releases/latest"
    local curl_args=(-s -f)
    [[ -n "$GITHUB_TOKEN" ]] && curl_args+=(-H "Authorization: Bearer ${GITHUB_TOKEN}")

    local release_json
    if ! release_json=$(curl "${curl_args[@]}" "$api_url" 2>/dev/null); then
        step_fail "Failed to fetch latest release from GitHub"
        step_info "If this is a private repo, set GITHUB_TOKEN environment variable"
        return 1
    fi

    RELEASE_VERSION=$(echo "$release_json" | grep -m1 '"tag_name"' | sed 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/')
    if [[ -z "$RELEASE_VERSION" ]]; then
        step_fail "Could not parse release tag from GitHub API response"
        return 1
    fi
    step_info "Latest release: ${BOLD}${RELEASE_VERSION}${RESET} (linux/${arch})"

    local all_urls
    all_urls=$(echo "$release_json" | grep '"browser_download_url"' | sed 's/.*"browser_download_url"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/')

    RELEASE_TMP_DIR=$(mktemp -d)
    local dl_args=(-fL)
    [[ "$PROGRESS" != true ]] || dl_args=("${APP_CURL_ARGS[@]}")
    [[ -n "$GITHUB_TOKEN" ]] && dl_args+=(-H "Authorization: Bearer ${GITHUB_TOKEN}" -H "Accept: application/octet-stream")

    local asset url
    for asset in "nasnet-panel-linux-${arch}" "checksums.txt"; do
        url=$(echo "$all_urls" | grep "$asset" | head -1)
        if [[ -z "$url" ]]; then
            step_fail "Release ${RELEASE_VERSION} has no asset ${asset}"
            rm -rf "$RELEASE_TMP_DIR"
            return 1
        fi
        if ! run_logged "Downloading ${asset}" curl "${dl_args[@]}" -o "${RELEASE_TMP_DIR}/${asset}" "$url"; then
            step_fail "Failed to download ${asset}"
            rm -rf "$RELEASE_TMP_DIR"
            return 1
        fi
    done

    # Remote node agents, both arches: the panel deploys either. Older
    # releases have none; the panel then can't deploy remote nodes yet.
    for asset in nasnet-agent-linux-amd64 nasnet-agent-linux-arm64; do
        url=$(echo "$all_urls" | grep "/${asset}$" | head -1)
        if [[ -z "$url" ]]; then
            step_warn "Release ${RELEASE_VERSION} has no ${asset}"
            continue
        fi
        if ! run_logged "Downloading ${asset}" curl "${dl_args[@]}" -o "${RELEASE_TMP_DIR}/${asset}" "$url"; then
            step_fail "Failed to download ${asset}"
            rm -rf "$RELEASE_TMP_DIR"
            return 1
        fi
    done

    local line expected_hash expected_file actual_hash
    while IFS= read -r line; do
        expected_hash=$(echo "$line" | awk '{print $1}')
        expected_file=$(echo "$line" | awk '{print $2}')
        [[ -f "${RELEASE_TMP_DIR}/${expected_file}" ]] || continue
        actual_hash=$(sha256sum "${RELEASE_TMP_DIR}/${expected_file}" | awk '{print $1}')
        if [[ "$actual_hash" != "$expected_hash" ]]; then
            step_fail "${expected_file} checksum MISMATCH"
            rm -rf "$RELEASE_TMP_DIR"
            return 1
        fi
        step_ok "${expected_file} checksum OK"
    done < "${RELEASE_TMP_DIR}/checksums.txt"

    return 0
}

# deploy_agent_binaries <dir> <version> — install downloaded remote node
# agents into bin/agent with the VERSION the panel reports them against.
deploy_agent_binaries() {
    local src="$1" version="$2" found=false f
    for f in "$src"/nasnet-agent-linux-*; do
        [[ -f "$f" ]] || continue
        found=true
        sudo mkdir -p "$INSTALL_DIR/bin/agent" || return 1
        sudo install -m 755 "$f" "$INSTALL_DIR/bin/agent/$(basename "$f")" || return 1
    done
    if $found; then
        echo "$version" | sudo tee "$INSTALL_DIR/bin/agent/VERSION" >/dev/null || return 1
        step_ok "Node agent binaries deployed"
    fi
    return 0
}

# Deploy the binaries fetched by wizard_fetch_release to INSTALL_DIR.
wizard_deploy_release() {
    local arch
    arch=$(detect_arch)

    step_info "Deploying ${RELEASE_VERSION} to ${INSTALL_DIR}..."
    sudo mkdir -p "$INSTALL_DIR"/{bin/xray,data/{backups,acme}} || return 1

    put_program "${RELEASE_TMP_DIR}/nasnet-panel-linux-${arch}" "$INSTALL_DIR/bin/nasnet-panel" || return 1
    deploy_agent_binaries "$RELEASE_TMP_DIR" "$RELEASE_VERSION" || return 1

    # Has to be here before the service starts, or every config push fails.
    install_xray_core || return 1

    if [[ "$ENV_FILE" != "$INSTALL_DIR/.env" ]]; then
        sudo cp "$ENV_FILE" "$INSTALL_DIR/.env" || return 1
    fi
    sudo chmod 600 "$INSTALL_DIR/.env" || return 1
    echo "$RELEASE_VERSION" | sudo tee "$INSTALL_DIR/.version" >/dev/null || return 1

    # Keep the tool next to the install so later runs manage it from there.
    save_self "$INSTALL_DIR/nasnet-tool.sh" 2>/dev/null || true

    sudo chown -R "$PANEL_USER:$PANEL_USER" "$INSTALL_DIR" || return 1
    ensure_root_service || return 1
    rm -rf "$RELEASE_TMP_DIR"

    step_ok "Deployed ${RELEASE_VERSION} to ${INSTALL_DIR}"
    install_cli_command
}

wizard_deploy_artifacts() {

    # Offline mode: artifacts already deployed by install.sh — only sync .env
    if [[ "$OFFLINE_MODE" == "true" ]]; then
        step_info "Offline mode — syncing configuration..."

        # Copy .env to install dir (unless it already lives there)
        if [[ -f "$ENV_FILE" ]]; then
            if [[ "$ENV_FILE" != "$INSTALL_DIR/.env" ]]; then
                sudo cp "$ENV_FILE" "$INSTALL_DIR/.env" || return 1
            fi
            sudo chmod 600 "$INSTALL_DIR/.env" || return 1
        fi

        sudo chown -R "$PANEL_USER:$PANEL_USER" "$INSTALL_DIR" || return 1
        ensure_root_service || return 1
        [[ ! -s "$INSTALL_DIR/nasnet-tool.sh" ]] || install_cli_command

        step_ok "Configuration synced to ${INSTALL_DIR}"
        return 0
    fi

    step_info "Deploying to ${INSTALL_DIR}..."

    # Create directory structure
    sudo mkdir -p "$INSTALL_DIR"/{bin/xray,data/{backups,acme}} || return 1

    # Copy backend binary
    put_program "$PROJECT_DIR/nasnet-panel" "$INSTALL_DIR/bin/nasnet-panel" || return 1
    if [[ -f "$PROJECT_DIR/bin/agent/VERSION" ]]; then
        deploy_agent_binaries "$PROJECT_DIR/bin/agent" "$(cat "$PROJECT_DIR/bin/agent/VERSION")" || return 1
    fi

    # Has to be here before the service starts, or every config push fails.
    install_xray_core || return 1

    # Copy .env (unless it already lives there)
    if [[ "$ENV_FILE" != "$INSTALL_DIR/.env" ]]; then
        sudo cp "$ENV_FILE" "$INSTALL_DIR/.env" || return 1
    fi
    sudo chmod 600 "$INSTALL_DIR/.env" || return 1

    # Write version marker
    local _deploy_version
    _deploy_version=$(cd "$PROJECT_DIR" && git describe --tags --always 2>/dev/null || echo "unknown")
    echo "$_deploy_version" | sudo tee "$INSTALL_DIR/.version" >/dev/null || return 1

    sudo chown -R "$PANEL_USER:$PANEL_USER" "$INSTALL_DIR" || return 1
    ensure_root_service || return 1

    # A repo checkout drives itself; only standalone installs need the
    # tool copied out of the source tree and onto PATH.
    if [[ "$STANDALONE_MODE" == "true" ]]; then
        save_self "$INSTALL_DIR/nasnet-tool.sh" 2>/dev/null || true
        install_cli_command
    fi

    step_ok "Deployed to ${INSTALL_DIR}"
}

wizard_build_start_docker() {
    draw_header "Downloading & Starting Services (Docker)"

    _prepare_docker_bind_mounts

    if ! _pull_panel_image; then
        step_fail "Could not download the panel"
        step_info "Check the connection to ghcr.io and retry"
        return 1
    fi

    if [[ -n "${WIZ_SAVED_COPY:-}" ]]; then
        _compose_cmd_with_files up --no-start &>/dev/null && wizard_place_saved_files \
            || { step_fail "Couldn't put the saved files back"; return 1; }
    fi

    if run_logged "Starting containers" _compose_cmd_with_files up -d; then
        true
    else
        step_fail "Failed to start services"
        step_info "Check with: docker compose ps"
        return 1
    fi

    WIZ_PROVISIONED=true
    action_view_status_inline
    wizard_verify_install

}


# === Network apply dead-man === #
install_netrollback_units() {
    step_info "Installing network apply dead-man..."

    local roll_env_db=""
    # EnvironmentFile is the authoritative database configuration.

    sudo tee /etc/systemd/system/nasnet-netrollback.service > /dev/null << 'ROLLSVC'
[Unit]
Description=nasnet network apply dead-man
Documentation=https://github.com/nasnet-community/nasnet-panel-linux

[Service]
Type=oneshot
User=root
WorkingDirectory=INSTALL_DIR_PLACEHOLDER
EnvironmentFile=INSTALL_DIR_PLACEHOLDER/.env
ROLL_ENV_DB_PLACEHOLDER
ExecStart=INSTALL_DIR_PLACEHOLDER/bin/nasnet-panel net rollback --if-expired
ROLLSVC
    sudo sed -i "s|INSTALL_DIR_PLACEHOLDER|${INSTALL_DIR}|g" \
        /etc/systemd/system/nasnet-netrollback.service
    sudo sed -i "s|^ROLL_ENV_DB_PLACEHOLDER\$|${roll_env_db}|" \
        /etc/systemd/system/nasnet-netrollback.service

    sudo tee /etc/systemd/system/nasnet-netrollback.timer > /dev/null << 'ROLLTMR'
[Unit]
Description=nasnet network apply dead-man

[Timer]
OnBootSec=10s
OnUnitActiveSec=10s
AccuracySec=1s

[Install]
WantedBy=timers.target
ROLLTMR

    sudo systemctl daemon-reload
    sudo systemctl enable --now nasnet-netrollback.timer
    step_ok "nasnet-netrollback.timer enabled (10s tick, no-ops without a marker)"
}


# The kernel forwards from early boot, the panel's rules come much later. Until
# then this drops what the home sends. The panel's first write replaces it.
install_guard_unit() {
    sudo tee "$GUARD_UNIT_FILE" > /dev/null << GUARDSVC || return 1
[Unit]
Description=Keeps the home network shut until the panel's rules are in
Documentation=https://github.com/nasnet-community/nasnet-panel-linux
DefaultDependencies=no
Wants=network-pre.target
After=nftables.service systemd-sysctl.service
Before=network-pre.target shutdown.target
Conflicts=shutdown.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/bin/sh -c 'grep -qs "NASNET_ROUTER_MODE=1" ${BACKEND_UNIT_FILE} || exit 0; grep -qsx "net.ipv4.ip_forward = 1" /etc/sysctl.d/99-nasnet-router.conf || exit 0; nft list table inet nasnet >/dev/null 2>&1 && exit 0; echo "table inet nasnet { chain filter_fwd { type filter hook forward priority filter; policy drop; }; }" | nft -f -'

[Install]
WantedBy=sysinit.target
GUARDSVC
    sudo systemctl daemon-reload
    # Not started now: a running router has its rules
    sudo systemctl enable nasnet-guard.service || return 1
    step_ok "nasnet-guard.service enabled (from the next start on)"
}

# Writes the panel unit from the wizard answers, or from .env on updates.
write_backend_unit() {
    step_info "Creating ${BACKEND_SERVICE}.service..."

    local svc_after="network-online.target"
    local svc_wants="Wants=network-online.target"
    local svc_requires=""
    if is_router_mode; then
        # A line that is out would hold up the whole home for two minutes
        svc_after="network.target systemd-networkd.service"
        svc_wants=""
    fi
    if ! is_sqlite; then
        local pg_svc_name="${WIZ_PGSQL_SERVICE_NAME:-${PGSQL_SERVICE_NAME:-postgresql}}"
        if [[ "$pg_svc_name" != "external" ]]; then
            pg_svc_name="${pg_svc_name%.service}.service"
            svc_after="${svc_after} ${pg_svc_name}"
            svc_requires="Requires=${pg_svc_name}"
        fi
    fi

    # ACME (:80) and privileged proxy inbounds need CAP_NET_BIND_SERVICE.
    # Router mode adds netlink, nft and SO_MARK; xray inherits these.
    # A VPN server opens its ports in ufw or nft (NET_ADMIN; older iptables also needs NET_RAW)
    local svc_caps="CAP_NET_ADMIN CAP_NET_RAW CAP_NET_BIND_SERVICE"
    local svc_router_env=""
    if is_router_mode; then
        svc_router_env="Environment=NASNET_ROUTER_MODE=1"
    fi

    sudo tee "$BACKEND_UNIT_FILE" > /dev/null << SVCEOF || return 1
[Unit]
Description=nasnet-panel-linux Backend API
Documentation=https://github.com/nasnet-community/nasnet-panel-linux
After=${svc_after}
${svc_requires}
${svc_wants}

[Service]
Type=simple
User=${PANEL_USER}
Group=${PANEL_USER}
WorkingDirectory=${INSTALL_DIR}
EnvironmentFile=${INSTALL_DIR}/.env
ExecStart=${INSTALL_DIR}/bin/nasnet-panel serve
Restart=always
RestartSec=5
LimitNOFILE=65536

AmbientCapabilities=${svc_caps}
CapabilityBoundingSet=${svc_caps}
NoNewPrivileges=yes
${svc_router_env}

# Logging
StandardOutput=journal
StandardError=journal
SyslogIdentifier=${BACKEND_SERVICE}

[Install]
WantedBy=multi-user.target
SVCEOF
    step_ok "${BACKEND_SERVICE}.service created (runs as ${PANEL_USER})"
}

# Units from v1.0.0 and before ran the panel as the login user: router
# applies failed with "permission denied" and the panel couldn't update itself.
root_service_stale() {
    local unit="$BACKEND_UNIT_FILE"
    [[ "$(_deploy_mode)" == "systemd" && -f "$unit" ]] || return 1
    ! grep -qx 'User=root' "$unit" && return 0
    # Before v1.5.0 a VPN server's panel couldn't reach the firewall
    ! grep -q '^CapabilityBoundingSet=.*CAP_NET_ADMIN' "$unit" && return 0
    is_router_mode || return 1
    # install.sh --update leaves the units of v1.4.0 and before, without a guard
    ! grep -qx 'Environment=NASNET_ROUTER_MODE=1' "$unit" || [[ ! -f "$GUARD_UNIT_FILE" ]]
}

# Writes this release's units and nasnet command. The panel's updater saved
# the old files first and restarts the panel itself.
update_system_files() {
    local tmp="/usr/local/bin/.nasnet-new.$$"
    write_backend_unit || return 1
    if is_router_mode; then
        install_netrollback_units && install_guard_unit || return 1
    fi
    sudo install -m 755 "${BASH_SOURCE[0]}" "$tmp" && sudo mv -f "$tmp" /usr/local/bin/nasnet || return 1
    sudo systemctl daemon-reload
}

# Rewrites a stale unit and hands the install to root. The caller restarts the panel.
ensure_root_service() {
    root_service_stale || return 0
    if write_backend_unit && sudo chown -R root:root "$INSTALL_DIR" \
        && sudo chmod 600 "$INSTALL_DIR/.env" && wizard_prepare_xray_dirs \
        && { ! is_router_mode || { install_netrollback_units && install_guard_unit; }; } && sudo systemctl daemon-reload; then
        step_ok "${BACKEND_SERVICE} now runs as root"
        return 0
    fi
    step_warn "Could not switch ${BACKEND_SERVICE}.service to root; updates from the panel stay off"
    return 1
}


wizard_build_start_systemd() {
    local app_port="${1:-9761}"

    draw_header "Building & Starting Services (Systemd)"

    if [[ "$OFFLINE_MODE" == "true" ]]; then
        # ── Offline: skip all builds, artifacts already deployed by install.sh ──
        step_ok "Offline mode — using pre-built artifacts from bundle"
        app_event download skipped
        app_step files
        wizard_deploy_artifacts || return 1
        install_xray_core || return 1
        echo ""
    elif [[ "${WIZ_INSTALL_METHOD:-source}" == "release" ]]; then
        # ── Release binaries: download, verify, deploy ────────────────────
        app_step download
        if ! wizard_fetch_release; then
            step_fail "Release download failed"
            step_info "Re-run and choose 'Build from source', or set GITHUB_TOKEN for private repos"
            return 1
        fi
        APP_DETAIL="$RELEASE_VERSION"
        app_step_ok
        app_step files
        echo ""
        draw_header "Deploying to ${INSTALL_DIR}"
        wizard_deploy_release || return 1
    else
    app_step files
    # ── Build frontend (embedded in Go binary via go:embed) ─────────────
    if run_logged "Building frontend" bash -c "cd '$PROJECT_DIR/web-panel' && pnpm install && pnpm build"; then
        step_ok "Frontend built"
    else
        step_fail "Frontend build failed"
        return 1
    fi

    # ── Build Go backend ──────────────────────────────────────────────────
    if run_logged "Downloading Go modules" bash -c "cd '$PROJECT_DIR' && go mod download"; then
        true
    else
        step_fail "Failed to download Go modules"
        return 1
    fi

    # ── Download Iran geofiles for embedding ─────────────────────────────
    if run_logged "Downloading Iran geofiles" bash -c "cd '$PROJECT_DIR' && make geofiles"; then
        step_ok "Iran geofiles ready"
    else
        step_fail "Failed to download Iran geofiles"
        return 1
    fi

    local cgo_enabled=0
    is_sqlite && cgo_enabled=1
    if run_logged "Building nasnet-panel-linux binary" bash -c "cd '$PROJECT_DIR' && CGO_ENABLED=$cgo_enabled go build -ldflags='-w -s' -o nasnet-panel ."; then
        step_ok "Binary built: ${PROJECT_DIR}/nasnet-panel"
    else
        step_fail "Backend build failed"
        return 1
    fi

    # Remote node agents are optional: only needed to add remote nodes.
    if confirm_action "Also build the remote node agent (needed to add remote nodes)?"; then
        if run_logged "Building nasnet-agent (amd64 + arm64)" bash -c "cd '$PROJECT_DIR' && make build-agent"; then
            step_ok "Agents built: ${PROJECT_DIR}/bin/agent"
        else
            step_warn "Agent build failed — remote nodes can't be deployed until it succeeds"
        fi
    fi

    # ── Deploy artifacts to install directory ─────────────────────────────
    echo ""
    draw_header "Deploying to ${INSTALL_DIR}"
    wizard_deploy_artifacts || return 1
    fi  # end online/offline branch
    app_step_ok
    # the app lists the database here; wizard_apply_install did it otherwise
    [[ "$PROGRESS" != true ]] || wizard_setup_database || return 1
    app_step start

    echo ""

    # ── Create systemd services ───────────────────────────────────────────
    draw_header "Installing Systemd Services"

    write_backend_unit || return 1

    if is_router_mode; then
        install_netrollback_units && install_guard_unit || return 1
    else
        step_info "Server mode — network apply dead-man not installed"
    fi

    # Reload systemd
    sudo systemctl daemon-reload || return 1
    step_ok "Systemd daemon reloaded"

    # ── Enable and start services ─────────────────────────────────────────
    echo ""
    step_info "Starting services..."

    if ! sudo systemctl enable "$BACKEND_SERVICE" 2>/dev/null \
        || ! sudo systemctl restart "$BACKEND_SERVICE"; then
        step_fail "${BACKEND_SERVICE} failed to start"
        show_service_logs "$BACKEND_SERVICE" 20
        return 1
    fi
    WIZ_PROVISIONED=true
    app_step_ok
    app_step verify
    wizard_verify_install

}

# ──────────────────────────────────────────────────────────────────────────────
# Section 6.8: Setup Wizard — Write .env Helper
# ──────────────────────────────────────────────────────────────────────────────

# wizard_write_env <deploy_mode> <header_comment>
# All WIZ_* variables must be set before calling this.
wizard_env_quote() {
    local value="$1"
    value="${value//\\/\\\\}"
    value="${value//\"/\\\"}"
    value="${value//\$/\\\$}"
    value="${value//\`/\\\`}"
    printf '"%s"' "$value"
}

wizard_write_env() {
    local deploy_mode="$1"
    local header_comment="$2"

    local db_driver="${WIZ_DB_DRIVER:-postgres}"

    # Standalone runs write into INSTALL_DIR before it exists.
    if [[ ! -w "$PROJECT_DIR" ]]; then
        sudo mkdir -p "$PROJECT_DIR" || return 1
        sudo chown "$(whoami):" "$PROJECT_DIR" || return 1
    fi

    local env_dest="$ENV_FILE" env_tmp
    env_tmp=$(mktemp "${ENV_FILE}.tmp.XXXXXX") || return 1
    local ENV_FILE="$env_tmp"
    cat > "$ENV_FILE" << ENVEOF || { rm -f "$env_tmp"; return 1; }
# ── nasnet-panel-linux Configuration ──────────────────────────────────────────────────
# ${header_comment}
# Mode: ${WIZ_MODE}  |  Deploy: ${deploy_mode}  |  DB: ${db_driver}

# Deployment
DEPLOY_MODE=${deploy_mode}
INSTALL_METHOD=${WIZ_INSTALL_METHOD:-${INSTALL_METHOD:-release}}
INSTALL_SOURCE_DIR=$(wizard_env_quote "$PROJECT_DIR")
INSTALL_STATUS=${WIZ_INSTALL_STATUS:-${INSTALL_STATUS:-complete}}
INSTALL_SAVED_COPY=$(wizard_env_quote "${WIZ_SAVED_COPY:-}")
INSTALL_NEW_DB=${WIZ_NEW_DB:-false}
ROUTER_MODE=${WIZ_ROUTER_MODE:-${ROUTER_MODE:-false}}
PGSQL_SERVICE_NAME=${WIZ_PGSQL_SERVICE_NAME:-${PGSQL_SERVICE_NAME:-postgresql}}

# Application
APP_ENV=production
APP_PORT=${WIZ_APP_PORT}
APP_BASE_URL=${WIZ_APP_BASE_URL}
SUB_PANEL_URL=${WIZ_SUB_PANEL_URL}
APP_PANEL_BASE_PATH=${WIZ_BASE_PATH}
AGENT_HUB_URL=${WIZ_AGENT_HUB_URL-${AGENT_HUB_URL:-}}

# Database
DB_DRIVER=${db_driver}
ENVEOF
    if [[ "$deploy_mode" == "docker" ]]; then
        echo "PANEL_VERSION=${PANEL_VERSION:-}" >> "$ENV_FILE" || { rm -f "$env_tmp"; return 1; }
    fi

    if [[ "$db_driver" == "sqlite" ]]; then
        local db_path
        if [[ "$deploy_mode" == "systemd" ]]; then
            db_path="$INSTALL_DIR/data/nasnet_panel.db"
        else
            db_path="/app/data/nasnet_panel.db"
        fi
        cat >> "$ENV_FILE" << ENVEOF || { rm -f "$env_tmp"; return 1; }
DB_PATH=$(wizard_env_quote "${WIZ_DB_PATH:-${DB_PATH:-$db_path}}")
ENVEOF
    else
        cat >> "$ENV_FILE" << ENVEOF || { rm -f "$env_tmp"; return 1; }
DB_HOST=${WIZ_DB_HOST:-${DB_HOST:-localhost}}
DB_PORT=${WIZ_DB_PORT:-${DB_PORT:-5432}}
DB_USER=${WIZ_DB_USER:-${DB_USER:-postgres}}
DB_PASSWORD=$(wizard_env_quote "$WIZ_DB_PASSWORD")
DB_NAME=${WIZ_DB_NAME:-${DB_NAME:-nasnet_panel}}
DB_SSL_MODE=${WIZ_DB_SSL_MODE:-${DB_SSL_MODE:-disable}}
ENVEOF
    fi

    cat >> "$ENV_FILE" << ENVEOF || { rm -f "$env_tmp"; return 1; }

# Telegram Bot
TELEGRAM_ENABLED=${WIZ_TELEGRAM_ENABLED}
TELEGRAM_BOT_TOKEN=$(wizard_env_quote "$WIZ_BOT_TOKEN")
BOT_MODE=polling
WEBHOOK_URL=

# Telegram Proxy (optional)
TELEGRAM_PROXY_ENABLED=false
TELEGRAM_PROXY_TYPE=socks5
TELEGRAM_PROXY_HOST=
TELEGRAM_PROXY_PORT=1080
TELEGRAM_PROXY_USERNAME=
TELEGRAM_PROXY_PASSWORD=

# Logging
LOG_LEVEL=info
LOG_FORMAT=text

# Admin
ADMIN_IDS='${WIZ_ADMIN_IDS}'
ADMIN_USERNAME=admin
ADMIN_PASSWORD_HASH='${WIZ_ADMIN_HASH}'
ADMIN_PASSWORD_PENDING=${WIZ_ADMIN_PENDING:-${ADMIN_PASSWORD_PENDING:-false}}

# TLS (optional — leave empty for auto ACME, or set paths for custom certs)
TLS_CERT_FILE=$(wizard_env_quote "${WIZ_TLS_CERT_FILE-${TLS_CERT_FILE:-}}")
TLS_KEY_FILE=$(wizard_env_quote "${WIZ_TLS_KEY_FILE-${TLS_KEY_FILE:-}}")
# HTTPS on a certificate the panel makes itself, when the two above are empty
TLS_SELF_SIGNED=${WIZ_SELF_SIGNED:-${TLS_SELF_SIGNED:-false}}

# ACME / Let's Encrypt
ACME_ENABLED=${WIZ_ACME_ENABLED:-false}
ACME_EMAIL=${WIZ_ACME_EMAIL}
ACME_CACHE_DIR=${WIZ_ACME_CACHE_DIR:-/app/data/acme}
ACME_STAGING=${WIZ_ACME_STAGING}
ACME_AUTO_RENEW=true

# JWT Authentication
JWT_SECRET_KEY=${WIZ_JWT_SECRET}
JWT_ACCESS_EXPIRY=60
JWT_REFRESH_EXPIRY=168
JWT_COOKIE_DOMAIN=${WIZ_COOKIE_DOMAIN}
JWT_COOKIE_SECURE=${WIZ_COOKIE_SECURE}

# Metrics
METRICS_ENABLED=false
METRICS_PATH=/metrics
METRICS_USERNAME=
METRICS_PASSWORD=

# Prometheus
PROMETHEUS_PORT=9090
PROMETHEUS_TARGET=${WIZ_PROM_TARGET:-app:${WIZ_APP_PORT}}
PROMETHEUS_SCRAPE_INTERVAL=5s
PROMETHEUS_RETENTION=15d
ENVEOF

    chmod 600 "$ENV_FILE" || { rm -f "$env_tmp"; return 1; }
    mv -f "$env_tmp" "$env_dest" || { rm -f "$env_tmp"; return 1; }
    step_ok ".env written (permissions: 600)"
}

# ──────────────────────────────────────────────────────────────────────────────
# Section 6.9: Setup Wizard — Access Mode Prompts (shared)
# ──────────────────────────────────────────────────────────────────────────────

# Wizard navigation status: 0 = selected/read, 2 = previous step, 3 = cancel.
# Keep navigation separate from validation failures (1).
wizard_navigation_menu() {
    local nav_title="$1" nav_result="$2" nav_selected=-1
    shift 2
    local nav_count=$#
    arrow_menu "$nav_title" nav_selected "$@" "← Back" || return 3
    case "$nav_selected" in
        -1|"$nav_count") return 2 ;;
        -2) return 3 ;;
    esac
    printf -v "$nav_result" '%s' "$nav_selected"
}

# Read a secret with one mask character per typed character. Keep terminal echo
# disabled so the actual input never appears, including when pasting a password.
wizard_read_masked() {
    local mask_status=0
    # Keep echo disabled between reads too, so fast typing cannot slip through
    # while Bash restores terminal settings after an individual character.
    if [[ -t 0 ]]; then
        MASKED_TTY_STATE=$(stty -g) || return 3
        stty -echo || { MASKED_TTY_STATE=""; return 3; }
    fi
    wizard_read_masked_chars "$1" || mask_status=$?
    if [[ -n "${MASKED_TTY_STATE:-}" ]]; then
        stty "$MASKED_TTY_STATE" 2>/dev/null || true
        MASKED_TTY_STATE=""
    fi
    return "$mask_status"
}

wizard_read_masked_chars() {
    # Read UTF-8 byte sequences explicitly: Bash 3.2 can lose bytes with -n1
    # in a multibyte locale. Track character lengths for correct backspacing.
    local LC_ALL=C
    local mask_target="$1" mask_value="" mask_key="" mask_byte=""
    local mask_count=0 mask_code=0 mask_remaining=0
    local mask_lengths=()
    while IFS= read -rsn1 mask_key; do
        case "$mask_key" in
            ''|$'\r')
                printf '\n'
                printf -v "$mask_target" '%s' "$mask_value"
                return 0
                ;;
            $'\x7f'|$'\b')
                if [[ $mask_count -gt 0 ]]; then
                    mask_count=$((mask_count - 1))
                    mask_value="${mask_value:0:${#mask_value}-${mask_lengths[$mask_count]}}"
                    unset 'mask_lengths[mask_count]'
                    printf '\b \b'
                fi
                ;;
            $'\x15') # Ctrl+U clears the input.
                while [[ $mask_count -gt 0 ]]; do
                    mask_count=$((mask_count - 1))
                    printf '\b \b'
                done
                mask_value=""; mask_lengths=()
                ;;
            $'\x03'|$'\x04') break ;;
            $'\x1b') # Discard arrow-key and other terminal escape sequences.
                while IFS= read -rsn1 -t 1 mask_key; do
                    [[ "$mask_key" == [[:alpha:]~] ]] && break
                done
                ;;
            [[:cntrl:]]) ;;
            *)
                printf -v mask_code '%d' "'$mask_key"
                [[ $mask_code -ge 0 ]] || mask_code=$((mask_code + 256))
                mask_remaining=0
                if [[ $mask_code -ge 194 && $mask_code -le 223 ]]; then mask_remaining=1;
                elif [[ $mask_code -ge 224 && $mask_code -le 239 ]]; then mask_remaining=2;
                elif [[ $mask_code -ge 240 && $mask_code -le 244 ]]; then mask_remaining=3; fi
                while [[ $mask_remaining -gt 0 ]]; do
                    IFS= read -rsn1 mask_byte || { printf '\n'; return 3; }
                    mask_key+="$mask_byte"
                    mask_remaining=$((mask_remaining - 1))
                done
                mask_lengths[$mask_count]=${#mask_key}
                mask_count=$((mask_count + 1))
                mask_value+="$mask_key"
                printf '*'
                ;;
        esac
    done
    printf '\n'
    return 3
}

# Empty input keeps the current answer; secrets are never printed as defaults.
# Reserved commands work at text/password prompts as well as menu steps.
wizard_read_answer() {
    local nav_target="$1" nav_secret="${2:-false}" nav_input=""
    if [[ "$nav_secret" == true ]]; then
        wizard_read_masked nav_input || return 3
    else
        read -r nav_input || return 3
    fi
    if [[ "${WIZ_NAVIGATION:-false}" == true ]]; then
        case "$nav_input" in :back) return 2 ;; :cancel) return 3 ;; esac
    fi
    [[ -z "$nav_input" ]] || printf -v "$nav_target" '%s' "$nav_input"
    return 0
}

# Access configuration has its own history so Back from protocol, domain, TLS,
# or a text prompt revisits the previous question before leaving this section.
# Returns 0 on success, 1 on invalid configuration, 2 on Back, 3 on Cancel.
wizard_prompt_access_mode() {
    local WIZ_NAVIGATION=true
    local access_step=mode access_status=0 access_choice=-1 access_next=""
    local access_history=() ARROW_MENU_DEFAULT=0
    local access_input="" access_error="" access_proto="${WIZ_ACCESS_PROTO:-https}"
    local access_api="" access_panel=""
    while true; do
        access_status=0; access_next=""; access_input=""; ARROW_MENU_DEFAULT=0
        case "$access_step" in
            mode)
                [[ "${WIZ_MODE:-}" == ip ]] && ARROW_MENU_DEFAULT=1
                wizard_navigation_menu "How will users access this server?" access_choice \
                    "Domain mode (recommended)" "IP-only mode" || access_status=$?
                if [[ $access_status -eq 0 ]]; then
                    if [[ $access_choice -eq 0 ]]; then
                        WIZ_MODE=domain; WIZ_SELF_SIGNED=false; access_next=protocol
                    else
                        WIZ_MODE=ip; access_next=ip
                    fi
                fi
                ;;
            protocol)
                [[ "$access_proto" == http ]] && ARROW_MENU_DEFAULT=1
                wizard_navigation_menu "Select protocol" access_choice "HTTPS (recommended)" "HTTP" || access_status=$?
                if [[ $access_status -eq 0 ]]; then
                    if [[ $access_choice -eq 0 ]]; then access_proto=https; else access_proto=http; fi
                    WIZ_ACCESS_PROTO="$access_proto"
                fi
                access_next=api_domain
                ;;
            api_domain)
                echo ""
                echo -ne "  ${CYAN}API domain${RESET} [${WIZ_API_DOMAIN:-}]: "
                wizard_read_answer WIZ_API_DOMAIN || access_status=$?
                if [[ $access_status -eq 0 ]]; then
                    access_error=$(wizard_valid_domain "${WIZ_API_DOMAIN:-}") || { step_fail "$access_error"; access_status=1; }
                fi
                access_next=port
                ;;
            port)
                echo ""
                echo -ne "  ${CYAN}API port${RESET} [${WIZ_APP_PORT}]: "
                wizard_read_answer access_input || access_status=$?
                if [[ $access_status -eq 0 && -n "$access_input" ]]; then
                    if wizard_valid_port "$access_input"; then WIZ_APP_PORT="$access_input";
                    else step_fail "Invalid port: ${access_input} (1-65535)"; access_status=1; fi
                fi
                access_next=panel_domain
                ;;
            panel_domain)
                echo ""
                echo -ne "  ${CYAN}Panel domain${RESET} [${WIZ_PANEL_DOMAIN:-$WIZ_API_DOMAIN}]: "
                wizard_read_answer WIZ_PANEL_DOMAIN || access_status=$?
                if [[ $access_status -eq 0 ]]; then
                    WIZ_PANEL_DOMAIN="${WIZ_PANEL_DOMAIN:-$WIZ_API_DOMAIN}"
                    access_error=$(wizard_valid_domain "$WIZ_PANEL_DOMAIN") || { step_fail "$access_error"; access_status=1; }
                fi
                access_next=path
                ;;
            ip)
                [[ -n "${WIZ_IP:-}" ]] || WIZ_IP=$(wizard_detect_ip)
                echo ""
                echo -ne "  ${CYAN}Server IP${RESET} [${WIZ_IP}]: "
                wizard_read_answer WIZ_IP || access_status=$?
                if [[ $access_status -eq 0 ]] && ! wizard_valid_ip "$WIZ_IP"; then
                    step_fail "Invalid IP address: ${WIZ_IP}"; access_status=1
                fi
                access_proto=http; access_next=self_signed
                ;;
            self_signed)
                local ARROW_MENU_DETAILS=wizard_self_signed_details
                [[ "${WIZ_SELF_SIGNED:-}" == false ]] && ARROW_MENU_DEFAULT=1
                wizard_navigation_menu "Panel HTTPS" access_choice \
                    "HTTPS with a self-signed certificate (recommended)" "Plain HTTP" || access_status=$?
                ARROW_MENU_DETAILS=""
                if [[ $access_status -eq 0 ]]; then
                    if [[ $access_choice -eq 0 ]]; then WIZ_SELF_SIGNED=true; else WIZ_SELF_SIGNED=false; fi
                fi
                access_next=path
                ;;
            path)
                if [[ "${WIZ_PATH_GENERATED:-false}" != true && -z "$WIZ_BASE_PATH" ]]; then
                    WIZ_BASE_PATH="/$(head -c 64 /dev/urandom | base64 | tr -dc 'a-z0-9' | head -c 6)"
                fi
                WIZ_PATH_GENERATED=true
                echo ""
                echo -ne "  ${CYAN}Panel base path (type none for no path)${RESET} [${WIZ_BASE_PATH}]: "
                wizard_read_answer access_input || access_status=$?
                if [[ $access_status -eq 0 ]]; then
                    if [[ "$access_input" == none ]]; then WIZ_BASE_PATH="";
                    elif [[ -n "$access_input" ]]; then
                        WIZ_BASE_PATH="${access_input%/}"
                        [[ -z "$WIZ_BASE_PATH" || "$WIZ_BASE_PATH" == /* ]] || WIZ_BASE_PATH="/$WIZ_BASE_PATH"
                    fi
                    if [[ "$WIZ_MODE" == domain ]]; then
                        WIZ_DOMAIN="$WIZ_API_DOMAIN"
                        access_api="${access_proto}://${WIZ_API_DOMAIN}:${WIZ_APP_PORT}"
                        access_panel="${access_proto}://${WIZ_PANEL_DOMAIN}:${WIZ_APP_PORT}${WIZ_BASE_PATH}"
                    else
                        access_api="http://${WIZ_IP}:${WIZ_APP_PORT}"
                        access_panel="${access_api}${WIZ_BASE_PATH}"
                    fi
                    # Remote nodes install with one command from an https
                    # address; a self-signed panel pins its own key for them.
                    WIZ_AGENT_HUB_URL=""
                    if [[ "$WIZ_MODE" == ip && "${WIZ_SELF_SIGNED:-false}" == true ]]; then
                        WIZ_AGENT_HUB_URL="https://${WIZ_IP}:${WIZ_APP_PORT}"
                    fi
                    # Retain custom public URLs unless their underlying inputs changed.
                    if [[ "${WIZ_DERIVED_API:-}" != "$access_api" ]]; then WIZ_APP_BASE_URL="$access_api"; fi
                    if [[ "${WIZ_DERIVED_PANEL:-}" != "$access_panel" ]]; then WIZ_SUB_PANEL_URL="$access_panel"; fi
                    WIZ_DERIVED_API="$access_api"; WIZ_DERIVED_PANEL="$access_panel"
                    WIZ_COOKIE_DOMAIN=""; WIZ_COOKIE_SECURE=false
                    [[ "$access_proto" != https ]] || WIZ_COOKIE_SECURE=true
                    if [[ "$access_proto" == http ]]; then
                        WIZ_ACME_ENABLED=false; WIZ_TLS_CERT_FILE=""; WIZ_TLS_KEY_FILE=""
                    fi
                    WIZ_ACME_STAGING=false
                fi
                access_next=urls
                ;;
            urls)
                local ARROW_MENU_DETAILS=wizard_access_urls_review
                wizard_navigation_menu "Public URLs" access_choice "Use these URLs" "Customize URLs" || access_status=$?
                ARROW_MENU_DETAILS=""
                if [[ $access_choice -eq 1 ]]; then access_next=custom_api;
                elif [[ "$access_proto" == https ]]; then access_next=tls;
                else access_next=done; fi
                ;;
            custom_api)
                echo ""
                echo -ne "  ${CYAN}Public API URL${RESET} [${WIZ_APP_BASE_URL}]: "
                wizard_read_answer WIZ_APP_BASE_URL || access_status=$?
                access_next=custom_panel
                ;;
            custom_panel)
                echo ""
                echo -ne "  ${CYAN}Public panel URL${RESET} [${WIZ_SUB_PANEL_URL}]: "
                wizard_read_answer WIZ_SUB_PANEL_URL || access_status=$?
                if [[ "$access_proto" == https ]]; then access_next=tls; else access_next=done; fi
                ;;
            tls)
                if [[ "${WIZ_ACME_ENABLED:-false}" == true ]]; then ARROW_MENU_DEFAULT=0;
                elif [[ -n "${WIZ_TLS_CERT_FILE:-}" ]]; then ARROW_MENU_DEFAULT=2;
                else ARROW_MENU_DEFAULT=1; fi
                wizard_navigation_menu "HTTPS termination" access_choice \
                    "Let's Encrypt (ACME)" "Existing reverse proxy" "Existing certificate files" || access_status=$?
                if [[ $access_status -eq 0 ]]; then
                    case "$access_choice" in
                        0) access_next=acme_email ;;
                        1) access_next=proxy_api ;;
                        2) access_next=certificate ;;
                    esac
                fi
                ;;
            acme_email)
                echo ""
                echo -ne "  ${CYAN}Email for Let's Encrypt${RESET} [${WIZ_ACME_EMAIL:-}]: "
                wizard_read_answer WIZ_ACME_EMAIL || access_status=$?
                if [[ $access_status -eq 0 ]]; then
                    if [[ ! "$WIZ_ACME_EMAIL" =~ @ ]]; then
                        step_fail "A valid email is required for Let's Encrypt"; access_status=1
                    else
                        WIZ_ACME_ENABLED=true; WIZ_TLS_CERT_FILE=""; WIZ_TLS_KEY_FILE=""
                    fi
                fi
                access_next=done
                ;;
            proxy_api)
                step_info "The reverse proxy must forward the public URLs to this panel's HTTP port ${WIZ_APP_PORT}"
                echo ""
                access_api="$WIZ_APP_BASE_URL"
                [[ "$access_api" != "$WIZ_DERIVED_API" ]] || access_api="https://${WIZ_API_DOMAIN}"
                echo -ne "  ${CYAN}Public API URL${RESET} [${access_api}]: "
                wizard_read_answer access_api || access_status=$?
                [[ $access_status -ne 0 ]] || WIZ_APP_BASE_URL="$access_api"
                access_next=proxy_panel
                ;;
            proxy_panel)
                echo ""
                access_panel="$WIZ_SUB_PANEL_URL"
                [[ "$access_panel" != "$WIZ_DERIVED_PANEL" ]] || access_panel="https://${WIZ_PANEL_DOMAIN}${WIZ_BASE_PATH}"
                echo -ne "  ${CYAN}Public panel URL${RESET} [${access_panel}]: "
                wizard_read_answer access_panel || access_status=$?
                if [[ $access_status -eq 0 ]]; then
                    WIZ_SUB_PANEL_URL="$access_panel"; WIZ_ACME_ENABLED=false
                    WIZ_TLS_CERT_FILE=""; WIZ_TLS_KEY_FILE=""
                fi
                access_next=done
                ;;
            certificate|key)
                echo ""
                if [[ "${WIZ_DEPLOY_MODE:-systemd}" == docker ]]; then
                    step_info "Use container paths and bind-mount the certificate and key in Docker Compose before installing"
                fi
                if [[ "$access_step" == certificate ]]; then
                    echo -ne "  ${CYAN}TLS certificate file (absolute path)${RESET} [${WIZ_TLS_CERT_FILE:-}]: "
                    wizard_read_answer WIZ_TLS_CERT_FILE || access_status=$?
                    access_input="${WIZ_TLS_CERT_FILE:-}"; access_next=key
                else
                    echo -ne "  ${CYAN}TLS key file (absolute path)${RESET} [${WIZ_TLS_KEY_FILE:-}]: "
                    wizard_read_answer WIZ_TLS_KEY_FILE || access_status=$?
                    access_input="${WIZ_TLS_KEY_FILE:-}"; access_next=done
                fi
                if [[ $access_status -eq 0 ]]; then
                    if [[ "$access_input" != /* ]]; then step_fail "An absolute path is required"; access_status=1;
                    else WIZ_ACME_ENABLED=false; fi
                fi
                ;;
        esac
        case "$access_status" in
            1) continue ;;
            2)
                [[ ${#access_history[@]} -gt 0 ]] || return 2
                access_step="${access_history[${#access_history[@]}-1]}"
                unset 'access_history[${#access_history[@]}-1]'
                continue
                ;;
            3) return 3 ;;
        esac
        if [[ "$access_next" == done ]]; then
            if wizard_validate_access; then return 0; fi
            continue
        fi
        access_history+=("$access_step")
        access_step="$access_next"
    done
}

wizard_access_urls_review() {
    step_info "Backend API: ${WIZ_APP_BASE_URL}"
    step_info "Web panel: ${WIZ_SUB_PANEL_URL}"
    if [[ "${WIZ_SELF_SIGNED:-false}" == true ]]; then
        step_info "Panel login: $(panel_login_url "$WIZ_SUB_PANEL_URL" true)"
    fi
    echo ""
}

wizard_self_signed_details() {
    step_info "Without a domain the panel can make its own certificate."
    step_info "Browsers warn on the first visit from each device: compare the fingerprint shown after install, then continue."
    step_info "Subscription links stay on plain HTTP, where VPN apps can fetch them."
    echo ""
}

wizard_validate_access() {
    local proto="http" authority panel_path
    [[ "$WIZ_COOKIE_SECURE" == "true" ]] && proto="https"
    local url
    for url in "$WIZ_APP_BASE_URL" "$WIZ_SUB_PANEL_URL"; do
        if [[ ! "$url" =~ ^${proto}://[a-zA-Z0-9.-]+(:[0-9]+)?(/[^[:space:]\?\#]*)?$ ]]; then
            step_fail "Use valid ${proto} URLs without credentials, query strings or fragments"
            return 1
        fi
    done
    authority="${WIZ_SUB_PANEL_URL#*://}"
    panel_path=""
    [[ "$authority" == */* ]] && panel_path="/${authority#*/}"
    if [[ "${panel_path%/}" != "${WIZ_BASE_PATH%/}" ]]; then
        step_fail "The public panel URL must include the configured panel path ${WIZ_BASE_PATH}"
        return 1
    fi
    authority="${WIZ_APP_BASE_URL#*://}"
    if [[ "$authority" == */* && "${authority#*/}" != "" ]]; then
        step_fail "The public API URL must not contain a path"
        return 1
    fi
    return 0
}

# ──────────────────────────────────────────────────────────────────────────────
# Section 6.10: Setup Wizard — Main Flows
# ──────────────────────────────────────────────────────────────────────────────

# Restore the saved answers for retries. These assignments target the caller's
# dynamically scoped WIZ_* locals; credentials are never regenerated on retry.
wizard_restore_saved_config() {
    WIZ_DEPLOY_MODE="${DEPLOY_MODE:-systemd}"
    WIZ_DB_DRIVER="${DB_DRIVER:-postgres}"
    WIZ_INSTALL_METHOD="${INSTALL_METHOD:-release}"
    WIZ_ROUTER_MODE="${ROUTER_MODE:-false}"
    WIZ_APP_PORT="${APP_PORT:-9761}"
    WIZ_APP_BASE_URL="${APP_BASE_URL:-}"
    WIZ_SUB_PANEL_URL="${SUB_PANEL_URL:-}"
    WIZ_BASE_PATH="${APP_PANEL_BASE_PATH:-}"
    WIZ_COOKIE_DOMAIN="${JWT_COOKIE_DOMAIN:-}"
    WIZ_COOKIE_SECURE="${JWT_COOKIE_SECURE:-false}"
    WIZ_ACME_ENABLED="${ACME_ENABLED:-false}"
    WIZ_ACME_STAGING="${ACME_STAGING:-false}"
    WIZ_ACME_EMAIL="${ACME_EMAIL:-}"
    WIZ_TLS_CERT_FILE="${TLS_CERT_FILE:-}"
    WIZ_TLS_KEY_FILE="${TLS_KEY_FILE:-}"
    WIZ_SELF_SIGNED="${TLS_SELF_SIGNED:-false}"
    WIZ_AGENT_HUB_URL="${AGENT_HUB_URL:-}"
    WIZ_TELEGRAM_ENABLED="${TELEGRAM_ENABLED:-false}"
    WIZ_BOT_TOKEN="${TELEGRAM_BOT_TOKEN:-}"
    WIZ_ADMIN_IDS="${ADMIN_IDS:-}"
    WIZ_ADMIN_HASH="${ADMIN_PASSWORD_HASH:-}"
    WIZ_ADMIN_PENDING="${ADMIN_PASSWORD_PENDING:-false}"
    WIZ_JWT_SECRET="${JWT_SECRET_KEY:-}"
    WIZ_DB_PASSWORD="${DB_PASSWORD:-}"
    WIZ_DB_USER="${DB_USER:-nasnet_panel}"
    WIZ_DB_HOST="${DB_HOST:-localhost}"
    WIZ_DB_PORT="${DB_PORT:-5432}"
    WIZ_DB_NAME="${DB_NAME:-nasnet_panel}"
    WIZ_DB_SSL_MODE="${DB_SSL_MODE:-disable}"
    WIZ_DB_PATH="${DB_PATH:-}"
    WIZ_PGSQL_SERVICE_NAME="${PGSQL_SERVICE_NAME:-postgresql}"
    WIZ_API_DOMAIN="${WIZ_APP_BASE_URL#*://}"
    WIZ_API_DOMAIN="${WIZ_API_DOMAIN%%/*}"; WIZ_API_DOMAIN="${WIZ_API_DOMAIN%%:*}"
    WIZ_PANEL_DOMAIN="${WIZ_SUB_PANEL_URL#*://}"
    WIZ_PANEL_DOMAIN="${WIZ_PANEL_DOMAIN%%/*}"; WIZ_PANEL_DOMAIN="${WIZ_PANEL_DOMAIN%%:*}"
    WIZ_MODE=domain
    if wizard_valid_ip "$WIZ_API_DOMAIN"; then WIZ_MODE=ip; WIZ_IP="$WIZ_API_DOMAIN"; fi
    WIZ_ACCESS_PROTO="${WIZ_APP_BASE_URL%%://*}"
    WIZ_DERIVED_API="${WIZ_ACCESS_PROTO}://${WIZ_API_DOMAIN}:${WIZ_APP_PORT}"
    WIZ_DERIVED_PANEL="${WIZ_ACCESS_PROTO}://${WIZ_PANEL_DOMAIN}:${WIZ_APP_PORT}${WIZ_BASE_PATH}"
    if [[ -n "${INSTALL_SOURCE_DIR:-}" && -f "${INSTALL_SOURCE_DIR}/go.mod" ]]; then
        PROJECT_DIR="$INSTALL_SOURCE_DIR"
        COMPOSE_FILE="$PROJECT_DIR/docker-compose.yml"
        SQLITE_COMPOSE_FILE="$PROJECT_DIR/docker-compose.sqlite.yml"
        ACME_COMPOSE_FILE="$PROJECT_DIR/docker-compose.acme.yml"
    fi
}

# The database of a systemd install on PostgreSQL. SQLite needs nothing here.
wizard_setup_database() {
    [[ "$WIZ_DEPLOY_MODE" == "systemd" && "$WIZ_DB_DRIVER" != "sqlite" ]] || return 0
    app_step database
    if [[ "$WIZ_DB_HOST" != "localhost" && "$WIZ_DB_HOST" != "127.0.0.1" ]]; then
        WIZ_PGSQL_SERVICE_NAME="external"
    elif [[ "$OFFLINE_MODE" == "true" ]]; then
        wizard_setup_postgres_offline "$WIZ_DB_USER" "$WIZ_DB_PASSWORD" "$WIZ_DB_NAME" || return 1
    else
        wizard_setup_postgres "$WIZ_DB_USER" "$WIZ_DB_PASSWORD" "$WIZ_DB_NAME" || return 1
    fi
    # Offline setup may select an existing distro service.
    wizard_write_env "$WIZ_DEPLOY_MODE" "Reviewed installation; settings retained for retry" || return 1
    load_env
    [[ "$PROGRESS" != true ]] || _sync_env_to_install_dir || return 1
    app_step_ok
}

wizard_apply_install() {
    WIZ_PROVISIONED=false
    if [[ "$OFFLINE_MODE" != "true" && ( "$WIZ_DEPLOY_MODE" == "docker" || "$WIZ_INSTALL_METHOD" == "source" ) && ! -f "$PROJECT_DIR/go.mod" ]]; then
        wizard_clone_repo || return 1
    fi
    draw_header "Installing prerequisites"
    app_step packages
    if [[ "$WIZ_DEPLOY_MODE" == "docker" ]]; then
        wizard_prereqs_docker || return 1
    else
        wizard_prereqs_systemd "$WIZ_DB_DRIVER" || return 1
    fi
    app_step_ok

    # Generate only missing secrets. A failed attempt reuses these values and
    # the .env saved below, including any existing PostgreSQL volume password.
    if [[ -z "$WIZ_JWT_SECRET" ]]; then
        WIZ_JWT_SECRET=$(wizard_gen_secret) || return 1
    fi
    if [[ "$WIZ_DB_DRIVER" != "sqlite" && -z "$WIZ_DB_PASSWORD" ]]; then
        if [[ "$WIZ_DEPLOY_MODE" == "docker" ]] && _docker_pg_volume_exists; then
            step_warn "An existing PostgreSQL volume needs its original database password"
            echo -ne "  ${CYAN}Existing database password${RESET}: "
            read -rs WIZ_DB_PASSWORD; echo ""
            if [[ -z "$WIZ_DB_PASSWORD" ]]; then
                step_fail "Password is required; existing database data was kept"
                return 1
            fi
        else
            # A password nobody had before: the panel gets a role and a database of its own
            [[ -f "$ENV_FILE" ]] || WIZ_NEW_DB=true
            WIZ_DB_PASSWORD=$(wizard_gen_password) || return 1
        fi
    fi
    if [[ -z "$WIZ_ADMIN_HASH" ]]; then
        if [[ -z "$WIZ_ADMIN_PASS" ]]; then
            WIZ_ADMIN_PASS=$(wizard_gen_password) || return 1
            [[ ${#WIZ_ADMIN_PASS} -ge 16 ]] || { step_fail "Could not generate an admin password"; return 1; }
            WIZ_ADMIN_GENERATED=true
        fi
        WIZ_ADMIN_HASH=$(wizard_gen_bcrypt "$WIZ_ADMIN_PASS") || return 1
        [[ -n "$WIZ_ADMIN_HASH" ]] || { step_fail "Could not hash the admin password"; return 1; }
        WIZ_ADMIN_PENDING=true
        # A typed password makes an earlier generated one wrong; don't point users at it.
        if [[ "${WIZ_ADMIN_GENERATED:-false}" != true && -f "$INSTALL_DIR/admin-credentials.env" ]]; then
            sudo rm -f "$INSTALL_DIR/admin-credentials.env" || true
        fi
    fi
    if [[ "${WIZ_ADMIN_GENERATED:-false}" == true ]]; then
        wizard_save_admin_credentials || return 1
    fi
    local WIZ_ACME_CACHE_DIR="$INSTALL_DIR/data/acme"
    local WIZ_PROM_TARGET="localhost:${WIZ_APP_PORT}"
    if [[ "$WIZ_DEPLOY_MODE" == "docker" ]]; then
        WIZ_ACME_CACHE_DIR="/app/data/acme"
        WIZ_PROM_TARGET="app:${WIZ_APP_PORT}"
    fi
    WIZ_INSTALL_STATUS="pending"
    wizard_write_env "$WIZ_DEPLOY_MODE" "Reviewed installation; settings retained for retry" || return 1
    load_env

    [[ "$PROGRESS" == true ]] || wizard_setup_database || return 1
    wizard_open_firewall "$WIZ_APP_PORT" "$WIZ_ACME_ENABLED"
    if [[ "$WIZ_DEPLOY_MODE" == "docker" ]]; then
        wizard_build_start_docker || return 1
    else
        wizard_place_saved_files || { step_fail "Couldn't put the saved files back"; return 1; }
        wizard_build_start_systemd "$WIZ_APP_PORT" || return 1
    fi
    wizard_restore_saved_database || return 1
}

# Use an address actually assigned to the router, without a public-IP lookup.
wizard_detect_router_ip() {
    local router_addresses="" router_candidate="" router_ssh_ip=""
    if command -v ip &>/dev/null; then
        router_addresses=$(ip -o -4 addr show scope global 2>/dev/null | awk '
            $2 !~ /^(lo$|docker|veth|virbr|tun|wg|tailscale)/ && $2 !~ /^br-[0-9a-f]+(@|$)/ { split($4, a, "/"); print a[1] }')
    else
        router_addresses=$(hostname -I 2>/dev/null) || router_addresses=""
    fi
    # Prefer the panel's management address if that interface is configured.
    for router_candidate in $router_addresses; do
        [[ "$router_candidate" != 192.168.99.1 ]] || { echo "$router_candidate"; return 0; }
    done
    router_ssh_ip=$(printf '%s' "${SSH_CONNECTION:-}" | awk '{print $3}')
    for router_candidate in $router_addresses; do
        if [[ "$router_candidate" == "$router_ssh_ip" ]] && wizard_valid_ip "$router_candidate"; then
            echo "$router_candidate"; return 0
        fi
    done
    for router_candidate in $router_addresses; do
        case "$router_candidate" in
            10.*|192.168.*|172.1[6-9].*|172.2[0-9].*|172.3[01].*)
                if wizard_valid_ip "$router_candidate"; then echo "$router_candidate"; return 0; fi ;;
        esac
    done
    for router_candidate in $router_addresses; do
        case "$router_candidate" in 127.*|169.254.*|0.*) continue ;; esac
        if wizard_valid_ip "$router_candidate"; then echo "$router_candidate"; return 0; fi
    done
    return 1
}

wizard_prepare_router_access() {
    if [[ -z "${WIZ_ROUTER_IP:-}" ]]; then
        WIZ_ROUTER_IP=$(wizard_detect_router_ip) || {
            step_fail "No router IPv4 address found; connect a network interface and retry"
            return 1
        }
    fi
    WIZ_MODE=ip; WIZ_IP="$WIZ_ROUTER_IP"
    WIZ_APP_PORT="${WIZ_APP_PORT:-9761}"
    WIZ_APP_BASE_URL="http://${WIZ_ROUTER_IP}:${WIZ_APP_PORT}"
    WIZ_SUB_PANEL_URL="${WIZ_APP_BASE_URL}${WIZ_BASE_PATH}"
    WIZ_COOKIE_DOMAIN=""; WIZ_COOKIE_SECURE=false
    WIZ_ACME_ENABLED=false; WIZ_ACME_STAGING=false; WIZ_ACME_EMAIL=""
    WIZ_TLS_CERT_FILE=""; WIZ_TLS_KEY_FILE=""
    # a LAN address is no use to a remote node
    WIZ_AGENT_HUB_URL=""
    wizard_validate_access
}

# Keep generated login details recoverable across interrupted installs. This
# file is separate from .env so the plaintext password is not an app setting.
wizard_save_admin_credentials() {
    local credentials_tmp
    credentials_tmp=$(mktemp) || return 1
    chmod 600 "$credentials_tmp" || { rm -f "$credentials_tmp"; return 1; }
    printf 'ADMIN_USERNAME=admin\nADMIN_PASSWORD=%s\n' "$(wizard_env_quote "$WIZ_ADMIN_PASS")" > "$credentials_tmp" || { rm -f "$credentials_tmp"; return 1; }
    if ! sudo mkdir -p "$INSTALL_DIR" || ! sudo install -m 600 "$credentials_tmp" "$INSTALL_DIR/admin-credentials.env"; then
        rm -f "$credentials_tmp"
        step_fail "Could not save generated admin credentials"
        return 1
    fi
    rm -f "$credentials_tmp"
}

# A password changed in the panel lives in its database and beats .env, so a
# password chosen here must replace it. Runs once the panel is up.
wizard_store_admin_password() {
    [[ "${WIZ_ADMIN_PENDING:-false}" == true ]] || return 0
    local store_status=0
    WIZ_ADMIN_STORE_ERROR=$(admin_password_store_db "$WIZ_ADMIN_HASH") || store_status=$?
    # 3: no database yet, so the panel reads the new hash from .env.
    if [[ $store_status -ne 0 && $store_status -ne 3 ]]; then
        WIZ_ADMIN_STORE_ERROR="${WIZ_ADMIN_STORE_ERROR:-unknown error}"
        return 1
    fi
    WIZ_ADMIN_STORE_ERROR=""; WIZ_ADMIN_PENDING=false
    # Left true, a later retry with saved settings would undo a password changed in the panel.
    { _env_set_line ADMIN_PASSWORD_PENDING false && _sync_env_to_install_dir; } ||
        step_warn "Could not clear ADMIN_PASSWORD_PENDING in ${ENV_FILE}"
    [[ $store_status -ne 0 ]] || step_ok "Admin password saved in the panel database"
}

# Collect answers without changing the host. The history contains only steps
# actually shown, so Back skips systemd-only steps in Docker/offline installs.
# ── Install choices ──────────────────────────────────────────────────────────
# The install asks nothing. These flags opt into what isn't the default:
# systemd, router, SQLite, release binaries, self-signed HTTPS.
INSTALL_ROLE=""
INSTALL_FORCE_ROUTER=false
INSTALL_DB=""
INSTALL_DOCKER=false
INSTALL_SOURCE=false
INSTALL_DOMAIN=""
INSTALL_EMAIL=""
INSTALL_YES=false
INSTALL_USE_COPY=false
INSTALL_ARGS=()

# How to run this tool again, for hints.
tool_command() {
    if [[ -x /usr/local/bin/nasnet ]]; then echo "nasnet"
    elif [[ -f "${BASH_SOURCE[0]}" ]]; then echo "bash ${BASH_SOURCE[0]}"
    else echo "bash <(curl -fsSL ${TOOL_URL})"
    fi
}
install_command() { echo "$(tool_command) install"; }

parse_install_flags() {
    INSTALL_ARGS=("$@")
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --vpn-server) INSTALL_ROLE=vpn-server ;;
            --router) INSTALL_ROLE=router; INSTALL_FORCE_ROUTER=true ;;
            --postgres) INSTALL_DB=postgres ;;
            --docker) INSTALL_DOCKER=true ;;
            --source) INSTALL_SOURCE=true ;;
            --offline) OFFLINE_MODE=true ;;
            --yes|-y) INSTALL_YES=true ;;
            --use-copy) INSTALL_USE_COPY=true ;;
            --progress) INSTALL_YES=true ;;   # main switched it on
            --domain|--email)
                if [[ -z "${2:-}" || "$2" == -* ]]; then step_fail "$1 needs a value"; return 1; fi
                if [[ "$1" == --domain ]]; then INSTALL_DOMAIN="$2"; else INSTALL_EMAIL="$2"; fi
                shift ;;
            --domain=*) INSTALL_DOMAIN="${1#*=}" ;;
            --email=*) INSTALL_EMAIL="${1#*=}" ;;
            -h|--help) print_usage; exit 0 ;;
            *) step_fail "Unknown option: $1"; step_info "See the options with: bash nasnet-tool.sh --help"; return 1 ;;
        esac
        shift
    done
    # Docker and a domain only make sense on a VPN server.
    if [[ "$INSTALL_DOCKER" == true || -n "$INSTALL_DOMAIN" ]]; then
        if [[ "$INSTALL_ROLE" == router ]]; then
            step_fail "--docker and --domain install a VPN server; drop --router"; return 1
        fi
        INSTALL_ROLE=vpn-server
    fi
    if [[ -n "$INSTALL_DOMAIN" ]]; then
        local why=""
        if wizard_valid_ip "$INSTALL_DOMAIN"; then
            step_fail "--domain takes a name; leave it out to use the server's IP"; return 1
        fi
        why=$(wizard_valid_domain "$INSTALL_DOMAIN") || { step_fail "--domain: ${why}"; return 1; }
        if [[ "$INSTALL_EMAIL" != *@* ]]; then
            step_fail "Let's Encrypt needs an email: add --email you@example.com"; return 1
        fi
    elif [[ -n "$INSTALL_EMAIL" ]]; then
        step_fail "--email is for Let's Encrypt; add --domain too"; return 1
    fi
    if [[ "$OFFLINE_MODE" == true && ( "$INSTALL_DOCKER" == true || "$INSTALL_SOURCE" == true ) ]]; then
        step_fail "An offline install uses the bundle's binaries; drop --docker and --source"; return 1
    fi
    return 0
}

# Private, loopback, link-local, CGNAT and benchmark ranges aren't public.
is_public_ipv4() {
    case "$1" in
        0.*|10.*|127.*|169.254.*|192.168.*|172.1[6-9].*|172.2[0-9].*|172.3[01].*) return 1 ;;
        100.6[4-9].*|100.[7-9][0-9].*|100.1[01][0-9].*|100.12[0-7].*|198.1[89].*) return 1 ;;
    esac
    wizard_valid_ip "$1"
}

# Why this box looks like a cloud server, or nothing. Counting network ports
# can't tell: a home router can have one port, a VPS can have two.
cloud_server_signal() {
    local dmi="${NASNET_DMI_DIR:-/sys/class/dmi/id}" f v dev addr
    for f in sys_vendor product_name bios_vendor chassis_asset_tag; do
        v=$(cat "$dmi/$f" 2>/dev/null) || continue
        case "$(printf '%s' "$v" | tr '[:upper:]' '[:lower:]')" in
            *hetzner*|*digitalocean*|*amazon*|*google*|*vultr*|*linode*|*akamai*|*ovh*|*scaleway*|*alibaba*|*tencent*|*oraclecloud*|*upcloud*|*contabo*|*openstack*|*arvan*)
                echo "its hardware reports \"${v}\""; return 0 ;;
        esac
    done
    v=$(bounded 5 cloud-id 2>/dev/null) || v=""
    case "$v" in
        ""|none|nocloud*|lxd|unknown|disabled) ;;
        *) echo "cloud-init says it runs on ${v}"; return 0 ;;
    esac
    # Home routers sit behind a modem or dial PPPoE; a public address right on
    # the wired uplink is how a VPS looks.
    dev=$(ip -4 route show default 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "dev") { print $(i + 1); exit }}') || dev=""
    case "$dev" in ""|ppp*|wwan*|wg*|tun*) return 1 ;; esac
    for addr in $(ip -o -4 addr show dev "$dev" scope global 2>/dev/null | awk '{split($4, a, "/"); print a[1]}'); do
        if is_public_ipv4 "$addr"; then echo "${dev} holds the public address ${addr}"; return 0; fi
    done
    return 1
}

os_field() {
    sed -n "s/^$1=//p" "${NASNET_OS_RELEASE:-/etc/os-release}" 2>/dev/null | head -1 | tr -d "\"'"
}

# bounded SECONDS COMMAND: for probes that could hang.
bounded() {
    if command -v timeout &>/dev/null; then timeout "$@"; else shift; "$@"; fi
}

in_container() {
    local ours init
    [[ ! -e /.dockerenv && ! -e /run/.containerenv ]] || return 0
    ! bounded 5 systemd-detect-virt --container --quiet 2>/dev/null || return 0
    # the panel's own test: a network namespace apart from PID 1's
    ours=$(readlink /proc/self/ns/net 2>/dev/null) && init=$(readlink /proc/1/ns/net 2>/dev/null) || return 1
    [[ "$ours" != "$init" ]]
}

has_systemd() { [[ -d /run/systemd/system ]]; }
somebody_to_ask() { [[ "$INSTALL_YES" != true && -t 0 ]]; }

# Why this machine can't be a router: a code and the reason, one per line. The
# install and the app's check both ask here, so they can't disagree.
_router_problems() {
    local os_name right_system=true
    os_name=$(os_field PRETTY_NAME)
    if [[ "$(os_field ID) $(os_field VERSION_ID)" != "ubuntu 24.04" ]]; then
        right_system=false
        printf 'os\t%s\n' "A router needs Ubuntu 24.04. This machine runs ${os_name:-something else}."
    fi
    ! in_container || printf 'container\t%s\n' "A router needs the machine's own network, so it can't run in a container."
    if ! has_systemd; then
        printf 'systemd\t%s\n' "The panel runs as a systemd service, and this machine doesn't use systemd."
    # on another system, starting it would only risk the network it has
    elif [[ "$right_system" == true ]] && ! bounded 5 systemctl is-active --quiet systemd-networkd; then
        printf 'networkd\t%s\n' "A router needs systemd-networkd, and it isn't running. Start it with: sudo systemctl enable --now systemd-networkd"
    fi
}

router_problems() {
    _router_problems | cut -f2-
}

vpn_server_command() {
    local cmd="${NASNET_INSTALL_COMMAND:-}"
    if [[ -z "$cmd" ]]; then
        cmd="$(install_command)"
        [[ "$OFFLINE_MODE" != true ]] || cmd+=" --offline"
    fi
    [[ "$INSTALL_DB" != postgres ]] || cmd+=" --postgres"
    [[ "$INSTALL_SOURCE" != true ]] || cmd+=" --source"
    [[ "$INSTALL_USE_COPY" != true ]] || cmd+=" --use-copy"
    echo "$cmd --vpn-server --yes"
}

# Before anything is touched: a machine that can't be a router can still be a
# VPN server.
wizard_router_check() {
    [[ "$WIZ_ROUTER_MODE" == true ]] || return 0
    local problems line
    problems=$(router_problems)
    [[ -n "$problems" ]] || return 0
    while IFS= read -r line; do step_fail "$line"; done <<< "$problems"
    if ! has_systemd; then
        step_info "Nothing was changed"
        return 1
    fi
    if somebody_to_ask; then
        if confirm_action "Install a VPN server here instead?" yes; then
            INSTALL_ROLE=vpn-server; INSTALL_FORCE_ROUTER=false; WIZ_ROUTER_MODE=false
            return 0
        fi
        step_info "Nothing was changed"
        return 1
    fi
    step_info "Nothing was changed. To install a VPN server here, run:"
    step_info "  $(vpn_server_command)"
    return 1
}

# A router install takes over the network of the box it runs on. Stop before
# doing that to what looks like a VPS, unless --router says it's meant.
wizard_router_guard() {
    [[ "$WIZ_ROUTER_MODE" == true && "$INSTALL_FORCE_ROUTER" != true ]] || return 0
    local why
    why=$(cloud_server_signal) || return 0
    step_fail "This looks like a cloud server: ${why}."
    step_info "A router install takes over this box's network, which can cut a server off."
    step_info "Install a VPN server:  $(install_command) --vpn-server"
    step_info "If this really is your router:  $(install_command) --router"
    return 1
}

# Where the panel answers. Router: its LAN address on 9761. VPN server: the
# public IP on a random port, or the --domain with Let's Encrypt. Every panel
# gets a random path. Assignments target the caller's WIZ_* locals.
wizard_default_access() {
    WIZ_BASE_PATH="/$(head -c 64 /dev/urandom | base64 | tr -dc 'a-z0-9' | head -c 6)"
    WIZ_PATH_GENERATED=true
    WIZ_COOKIE_DOMAIN=""; WIZ_ACME_STAGING=false; WIZ_TLS_CERT_FILE=""; WIZ_TLS_KEY_FILE=""
    if [[ "$WIZ_ROUTER_MODE" == true ]]; then
        WIZ_SELF_SIGNED=true
        WIZ_ROUTER_IP=""
        wizard_prepare_router_access
        return
    fi
    WIZ_APP_PORT=$(wizard_random_port)
    if [[ -n "$INSTALL_DOMAIN" ]]; then
        WIZ_MODE=domain; WIZ_ACCESS_PROTO=https; WIZ_SELF_SIGNED=false
        WIZ_DOMAIN="$INSTALL_DOMAIN"; WIZ_API_DOMAIN="$INSTALL_DOMAIN"; WIZ_PANEL_DOMAIN="$INSTALL_DOMAIN"
        WIZ_APP_BASE_URL="https://${INSTALL_DOMAIN}:${WIZ_APP_PORT}"
        WIZ_COOKIE_SECURE=true; WIZ_ACME_ENABLED=true; WIZ_ACME_EMAIL="$INSTALL_EMAIL"
        WIZ_AGENT_HUB_URL=""
    else
        [[ -n "${WIZ_IP:-}" ]] || WIZ_IP=$(wizard_detect_ip)
        if ! wizard_valid_ip "$WIZ_IP"; then
            step_fail "Couldn't find this server's IPv4 address"; return 1
        fi
        WIZ_MODE=ip; WIZ_ACCESS_PROTO=http; WIZ_SELF_SIGNED=true
        WIZ_APP_BASE_URL="http://${WIZ_IP}:${WIZ_APP_PORT}"
        WIZ_COOKIE_SECURE=false; WIZ_ACME_ENABLED=false; WIZ_ACME_EMAIL=""
        # Remote nodes install with one command from an https address; a
        # self-signed panel pins its own key for them.
        WIZ_AGENT_HUB_URL="https://${WIZ_IP}:${WIZ_APP_PORT}"
    fi
    WIZ_SUB_PANEL_URL="${WIZ_APP_BASE_URL}${WIZ_BASE_PATH}"
    WIZ_DERIVED_API="$WIZ_APP_BASE_URL"; WIZ_DERIVED_PANEL="$WIZ_SUB_PANEL_URL"
    wizard_validate_access
}

wizard_new_admin_password() {
    WIZ_ADMIN_PASS=$(wizard_gen_password) || WIZ_ADMIN_PASS=""
    if [[ ${#WIZ_ADMIN_PASS} -lt 16 ]]; then
        step_fail "Could not generate an admin password"; return 1
    fi
    WIZ_ADMIN_HASH=""; WIZ_ADMIN_GENERATED=true
}

# A fresh install, from the flags alone.
wizard_default_settings() {
    WIZ_DEPLOY_MODE=systemd; WIZ_INSTALL_METHOD=release; WIZ_DB_DRIVER=sqlite; WIZ_ROUTER_MODE=true
    [[ "$INSTALL_ROLE" != vpn-server ]] || WIZ_ROUTER_MODE=false
    [[ "$INSTALL_DB" != postgres ]] || WIZ_DB_DRIVER=postgres
    if [[ "$INSTALL_DOCKER" == true ]]; then
        WIZ_DEPLOY_MODE=docker; WIZ_INSTALL_METHOD=source; WIZ_DB_USER=postgres
    elif [[ "$INSTALL_SOURCE" == true ]]; then
        WIZ_INSTALL_METHOD=source
    fi
    [[ "$OFFLINE_MODE" != true ]] || WIZ_INSTALL_METHOD=offline
    wizard_router_check || return 1
    wizard_router_guard || return 1
    wizard_default_access || return 1
    wizard_new_admin_password
}

# A rerun keeps the saved settings and password. Flags still apply, except a
# change of deployment or database engine, which needs a data migration.
wizard_saved_settings() {
    if [[ ( "$INSTALL_DOCKER" == true && "$WIZ_DEPLOY_MODE" != docker ) \
        || ( "$INSTALL_DB" == postgres && "$WIZ_DB_DRIVER" != postgres ) ]]; then
        step_fail "Changing deployment or database engine requires a separate data migration; existing settings kept"
        return 1
    fi
    [[ "$INSTALL_SOURCE" != true || "$WIZ_DEPLOY_MODE" == docker ]] || WIZ_INSTALL_METHOD=source
    [[ "$OFFLINE_MODE" != true ]] || WIZ_INSTALL_METHOD=offline
    local role_changed=false
    if [[ "$INSTALL_ROLE" == vpn-server && "$WIZ_ROUTER_MODE" == true ]]; then
        WIZ_ROUTER_MODE=false; role_changed=true
    elif [[ "$INSTALL_ROLE" == router && "$WIZ_ROUTER_MODE" != true ]]; then
        WIZ_ROUTER_MODE=true; role_changed=true
    fi
    if [[ "$WIZ_ROUTER_MODE" == true ]]; then
        wizard_router_check || return 1
        [[ "$WIZ_ROUTER_MODE" == true ]] || role_changed=true
    fi
    if $role_changed || [[ -n "$INSTALL_DOMAIN" ]]; then
        wizard_router_guard || return 1
        wizard_default_access || return 1
    fi
    # a .env written by hand can leave it out
    [[ -n "$WIZ_SUB_PANEL_URL" ]] || WIZ_SUB_PANEL_URL="${WIZ_APP_BASE_URL}${WIZ_BASE_PATH}"
    [[ -n "$WIZ_ADMIN_HASH" ]] || wizard_new_admin_password
}

# The newest finished copy an uninstall left, or nothing.
latest_saved_copy() {
    local dir last=""
    for dir in "$SAVED_COPIES_DIR"/[0-9]*_[0-9]*; do
        [[ ! -f "$dir/copy.info" || ! -f "$dir/.env" ]] || last="$dir"
    done
    echo "$last"
}

_copy_database() {
    local file
    for file in "$1/database.db" "$1/database.sql"; do [[ ! -f "$file" ]] || echo "$file"; done
}

# A new install can carry on with the data an uninstall saved.
wizard_offer_saved_copy() {
    local copy="" choice=-1 when problem file
    if [[ -d "$SAVED_COPIES_DIR" ]]; then
        run_as_root install ${INSTALL_ARGS[@]+"${INSTALL_ARGS[@]}"} || return 1
        copy=$(latest_saved_copy)
    fi
    if [[ -z "$copy" ]]; then
        [[ "$INSTALL_USE_COPY" != true ]] || { step_fail "There is no saved data in ${SAVED_COPIES_DIR}"; return 1; }
        return 0
    fi
    when=$(sed -n 's/^saved=//p' "$copy/copy.info")
    if [[ "$INSTALL_USE_COPY" != true ]]; then
        if ! somebody_to_ask; then
            step_info "An earlier panel's data is in ${copy}. To install with it, add --use-copy"
            return 0
        fi
        arrow_menu "An earlier panel left its data here (${when})" choice "Install with this data" "Start with an empty panel" "Cancel"
        case $choice in
            0) ;;
            1) return 0 ;;
            *) step_info "Cancelled; nothing was installed"; return 1 ;;
        esac
    fi
    ENV_FILE="$copy/.env" load_env
    file=$(_copy_database "$copy")
    if [[ -n "$file" ]]; then
        problem=$(backup_problem "$file")
        [[ -z "$problem" ]] || { step_fail "The data in ${copy} can't be used: ${problem}"; return 1; }
    fi
    WIZ_SAVED_COPY="$copy"
    step_info "Using the data saved on ${when}"
}

# .env is there: an install that was begun, or a whole one. Saved data that was to go
# into it is never passed over in silence.
wizard_resume_saved_copy() {
    load_env
    if [[ "${INSTALL_STATUS:-complete}" != pending ]]; then
        [[ "$INSTALL_USE_COPY" != true ]] || {
            step_fail "A panel is installed here already, so --use-copy would replace its data. Restore a backup from the Database menu instead"
            return 1
        }
        return 0
    fi
    if [[ -n "${INSTALL_SAVED_COPY:-}" ]]; then
        run_as_root install ${INSTALL_ARGS[@]+"${INSTALL_ARGS[@]}"} || return 1
        if [[ -f "$INSTALL_SAVED_COPY/copy.info" ]]; then
            WIZ_SAVED_COPY="$INSTALL_SAVED_COPY"
            step_info "Going on with the data from ${WIZ_SAVED_COPY}"
            return 0
        fi
        step_warn "This install was to use the data in ${INSTALL_SAVED_COPY}, but it isn't there any more"
    elif [[ "$INSTALL_USE_COPY" != true ]]; then
        return 0
    fi
    wizard_offer_saved_copy
}

# Certificates and backups go in before the panel first starts, so it doesn't make new ones.
wizard_place_saved_files() {
    [[ -n "${WIZ_SAVED_COPY:-}" ]] || return 0
    local root=/app/data
    if [[ "$WIZ_DEPLOY_MODE" == systemd ]]; then
        root="$INSTALL_DIR/data"
        sudo mkdir -p "$root" || return 1
        [[ ! -d "$WIZ_SAVED_COPY/files" ]] || sudo cp -Rp "$WIZ_SAVED_COPY/files/." "$INSTALL_DIR/" || return 1
    fi
    if [[ -f "$WIZ_SAVED_COPY/admin-credentials.env" ]]; then
        sudo mkdir -p "$INSTALL_DIR" && sudo install -m 600 "$WIZ_SAVED_COPY/admin-credentials.env" "$INSTALL_DIR/" || return 1
    fi
    tar -C "$WIZ_SAVED_COPY/data" -cf - . | _panel_files_sh 'tar -xpf - -C "$1"' "$root"
}

# The database goes in once the new panel runs, through the same restore as any backup.
wizard_restore_saved_database() {
    [[ -n "${WIZ_SAVED_COPY:-}" ]] || return 0
    local file
    file=$(_copy_database "$WIZ_SAVED_COPY")
    if [[ -n "$file" ]]; then
        step_info "Putting the saved database back..."
        restore_database "$file" same-machine || return 1
    fi
    # An install picked up again must not put it over what is newer
    [[ ! -f "$ENV_FILE" ]] || sudo sed -i 's/^INSTALL_SAVED_COPY=.*/INSTALL_SAVED_COPY=/' "$ENV_FILE" || return 1
    WIZ_SAVED_COPY=""
}

# The one screen before installing: where the panel will be, and the login.
wizard_install_review() {
    local password="${WIZ_ADMIN_PASS:-}"
    if [[ -z "$password" ]]; then
        password="unchanged"
        [[ ! -f "$INSTALL_DIR/admin-credentials.env" ]] || password="unchanged (in ${INSTALL_DIR}/admin-credentials.env)"
    elif [[ "$PROGRESS" == true ]]; then
        password="new, shown at the end"   # this output is a log
    fi
    echo -e "  ${DIM}Panel${RESET}      ${CYAN}$(panel_login_url "$WIZ_SUB_PANEL_URL" "${WIZ_SELF_SIGNED:-false}")${RESET}"
    echo -e "  ${DIM}Password${RESET}   ${BOLD}${password}${RESET}   ${DIM}(username admin)${RESET}"
    echo ""
    if [[ "$WIZ_ROUTER_MODE" == true ]]; then
        step_warn "Router setup stops dnsmasq, hostapd and iwd so nasnet can manage them"
        echo ""
    fi
}

wizard_confirm_install() {
    if [[ "$INSTALL_YES" == true ]]; then
        draw_header "Installing"
        wizard_install_review
        return 0
    fi
    local choice=-1 ARROW_MENU_DETAILS=wizard_install_review
    arrow_menu "Ready to install" choice "Install" "Cancel"
    [[ "$choice" != 0 ]] || return 0
    step_info "Cancelled; nothing was installed"
    return 1
}

wizard_install() {
    clear
    draw_box "nasnet-panel-linux Installation"
    local WIZ_DEPLOY_MODE="systemd" WIZ_ROUTER_MODE="true" WIZ_DB_DRIVER="sqlite"
    local WIZ_INSTALL_METHOD="release" WIZ_MODE="" WIZ_DOMAIN="" WIZ_BASE_PATH=""
    local WIZ_APP_BASE_URL="" WIZ_SUB_PANEL_URL="" WIZ_APP_PORT=""
    local WIZ_COOKIE_DOMAIN="" WIZ_COOKIE_SECURE="false" WIZ_ACME_STAGING="false"
    local WIZ_ACME_ENABLED="false" WIZ_ACME_EMAIL="" WIZ_TLS_CERT_FILE="" WIZ_TLS_KEY_FILE=""
    local WIZ_SELF_SIGNED="" WIZ_AGENT_HUB_URL=""
    local WIZ_TELEGRAM_ENABLED="false" WIZ_BOT_TOKEN="" WIZ_ADMIN_IDS=""
    local WIZ_ADMIN_PASS="" WIZ_ADMIN_HASH="" WIZ_JWT_SECRET="" WIZ_DB_PASSWORD=""
    local WIZ_DB_USER="nasnet_panel" WIZ_DB_NAME="nasnet_panel" WIZ_DB_HOST="localhost" WIZ_DB_PORT="5432"
    local WIZ_DB_SSL_MODE="disable" WIZ_DB_PATH="" WIZ_PGSQL_SERVICE_NAME="postgresql" WIZ_INSTALL_STATUS="pending"
    local choice=-1 WIZ_PROVISIONED=false WIZ_NAVIGATION=true
    local WIZ_ROUTER_IP="" WIZ_ADMIN_GENERATED=false WIZ_ADMIN_PENDING=false WIZ_ADMIN_STORE_ERROR=""
    local WIZ_API_DOMAIN="" WIZ_PANEL_DOMAIN="" WIZ_IP="" WIZ_PATH_GENERATED=false
    local WIZ_DERIVED_API="" WIZ_DERIVED_PANEL="" WIZ_ACCESS_PROTO=https WIZ_SAVED_COPY="" WIZ_NEW_DB=false resumed=false

    if [[ -f "$ENV_FILE" ]]; then wizard_resume_saved_copy || return 1; else wizard_offer_saved_copy || return 1; fi
    WIZ_NEW_DB="${INSTALL_NEW_DB:-false}"
    if [[ -f "$ENV_FILE" || -n "$WIZ_SAVED_COPY" ]]; then
        if [[ -z "$WIZ_SAVED_COPY" ]]; then
            load_env
            [[ "${INSTALL_STATUS:-}" != pending ]] || resumed=true
        fi
        wizard_restore_saved_config
        wizard_saved_settings || return 1
    else
        wizard_default_settings || return 1
    fi
    wizard_validate_access || return 1
    wizard_confirm_install || return 1

    if [[ $EUID -ne 0 ]] && ! sudo -v; then
        step_fail "sudo is required to install nasnet-panel-linux"; return 1
    fi

    local complete=false
    while true; do
        WIZ_ADMIN_STORE_ERROR=""
        if wizard_apply_install && wizard_store_admin_password; then complete=true; break; fi
        step_fail "Installation is incomplete; your saved settings will be reused"
        if [[ -n "$WIZ_ADMIN_STORE_ERROR" ]]; then
            step_fail "New admin password not saved in the panel database: ${WIZ_ADMIN_STORE_ERROR}"
        fi
        if [[ "${WIZ_ADMIN_GENERATED:-false}" == true ]]; then
            step_info "Generated login details: ${INSTALL_DIR}/admin-credentials.env"
        fi
        arrow_menu "Retry installation" choice "Retry install/start with the same settings" "Retry access checks only" "Finish later"
        case "$choice" in
            0) ;;
            1)
                if [[ "$WIZ_PROVISIONED" == "true" && -z "$WIZ_SAVED_COPY" ]] && wizard_verify_install && wizard_store_admin_password; then
                    complete=true; break
                fi
                step_info "Complete installation and service startup before retrying access checks"
                ;;
            *) step_info "Resume with: nasnet install (or bash nasnet-tool.sh install)"; return 1 ;;
        esac
    done
    if $complete; then
        WIZ_INSTALL_STATUS="complete"
        local WIZ_ACME_CACHE_DIR="${ACME_CACHE_DIR:-$INSTALL_DIR/data/acme}"
        local WIZ_PROM_TARGET="${PROMETHEUS_TARGET:-localhost:$WIZ_APP_PORT}"
        wizard_write_env "$WIZ_DEPLOY_MODE" "Installation verified" || return 1
        _sync_env_to_install_dir || return 1
        wizard_apply_https_choice
        app_step_ok
        draw_header "Installation complete"
        step_ok "Web panel: $(panel_login_url "$WIZ_SUB_PANEL_URL" "${WIZ_SELF_SIGNED:-false}")"
        local fingerprint=""
        if [[ "${WIZ_SELF_SIGNED:-false}" == true ]]; then
            fingerprint=$(panel_tls_fingerprint "$WIZ_APP_PORT")
            if [[ "$PROGRESS" == true ]]; then
                : # the app checks it and says what to expect
            elif [[ -n "$fingerprint" ]]; then
                step_info "Your browser warns on the first visit. Continue only if the certificate's SHA-256 fingerprint is:"
                step_info "  ${fingerprint}"
            else
                step_info "Your browser warns on the first visit. The certificate's fingerprint is in the panel's HTTPS settings and in nasnet config."
            fi
        fi
        if [[ "${WIZ_ADMIN_GENERATED:-false}" == true ]]; then
            step_info "Username: admin"
            [[ "$PROGRESS" == true ]] || step_info "Password: ${WIZ_ADMIN_PASS}"
        else
            step_info "Log in as admin with your password"
        fi
        if [[ -f "$INSTALL_DIR/admin-credentials.env" ]]; then
            step_info "Saved login details: ${INSTALL_DIR}/admin-credentials.env"
        fi
        step_info "Configuration: ${ENV_FILE}"
        step_info "Manage: $(tool_command)"
        if [[ "$WIZ_DEPLOY_MODE" == "systemd" ]]; then
            step_info "Service logs: journalctl -u ${BACKEND_SERVICE} -f"
        else
            step_info "Service logs: docker compose --project-directory ${PROJECT_DIR} logs -f app"
        fi
        [[ "$PROGRESS" != true ]] || app_install_result "$fingerprint" "$resumed"
        press_any_key
    fi
    return 0
}

# app_install_result FINGERPRINT RESUMED: the login goes to the app here and
# nowhere else in the output.
app_install_result() {
    local password="" saved="$INSTALL_DIR/admin-credentials.env" fields
    if [[ "${WIZ_ADMIN_GENERATED:-false}" == true ]]; then
        password="$WIZ_ADMIN_PASS"
    elif [[ "$2" == true && -f "$saved" ]]; then
        # the run that made this password stopped before anyone saw it
        password=$(ADMIN_PASSWORD=""; source "$saved" && printf '%s' "$ADMIN_PASSWORD")
    fi
    [[ -f "$saved" ]] || saved=""
    fields="\"action\":\"install\",\"url\":$(json_str "$(panel_login_url "$WIZ_SUB_PANEL_URL" "${WIZ_SELF_SIGNED:-false}")")"
    fields+=",\"username\":\"admin\",\"password\":$(json_str "$password"),\"credentials_file\":$(json_str "$saved")"
    fields+=",\"fingerprint\":$(json_str "$1"),\"version\":$(json_str "$(installed_version)")"
    app_result "$fields"
}

installed_version() { cat "$INSTALL_DIR/.version" 2>/dev/null || true; }

wizard_reconfigure() {
    clear
    draw_box "nasnet-panel-linux Reconfigure"

    if [[ ! -f "$ENV_FILE" ]]; then
        step_fail "No .env file found — run Fresh Install first"
        press_any_key
        return
    fi

    # Load existing values
    load_env

    local EXISTING_JWT="${JWT_SECRET_KEY:-}"
    local EXISTING_DB_PASS="${DB_PASSWORD:-}"
    local EXISTING_ADMIN_HASH="${ADMIN_PASSWORD_HASH:-}"
    local EXISTING_BOT_TOKEN="${TELEGRAM_BOT_TOKEN:-}"
    local EXISTING_ADMIN_IDS="${ADMIN_IDS:-}"
    local WIZ_TELEGRAM_ENABLED="${TELEGRAM_ENABLED:-false}"
    local WIZ_DEPLOY_MODE
    WIZ_DEPLOY_MODE=$(wizard_get_deploy_mode)
    [[ -z "$WIZ_DEPLOY_MODE" ]] && WIZ_DEPLOY_MODE="docker"
    local WIZ_DB_DRIVER="${DB_DRIVER:-postgres}"

    draw_header "Reconfigure — Secrets Preserved"
    step_ok "JWT secret, DB password, and admin hash will be kept"
    step_info "Deployment mode: ${BOLD}${WIZ_DEPLOY_MODE}${RESET}"
    step_info "Database engine: ${BOLD}${WIZ_DB_DRIVER}${RESET}"
    echo ""

    # ── Access Mode ───────────────────────────────────────────────────────
    draw_header "Access Mode"

    local WIZ_MODE="" WIZ_DOMAIN="" WIZ_BASE_PATH=""
    local WIZ_API_DOMAIN="" WIZ_PANEL_DOMAIN="" WIZ_IP="" WIZ_PATH_GENERATED=false
    local WIZ_DERIVED_API="" WIZ_DERIVED_PANEL="" WIZ_ACCESS_PROTO=https
    local WIZ_APP_BASE_URL="" WIZ_SUB_PANEL_URL=""
    local WIZ_COOKIE_DOMAIN="" WIZ_COOKIE_SECURE="" WIZ_ACME_STAGING="" WIZ_ACME_ENABLED="" WIZ_ACME_EMAIL=""
    local WIZ_SELF_SIGNED WIZ_AGENT_HUB_URL="${AGENT_HUB_URL:-}"
    WIZ_SELF_SIGNED=$(stored_self_signed)
    local WIZ_APP_PORT
    if [[ -n "${APP_PORT:-}" ]]; then
        WIZ_APP_PORT="$APP_PORT"
    else
        WIZ_APP_PORT=$(wizard_random_port)
    fi

    if ! wizard_prompt_access_mode; then
        press_any_key
        return
    fi

    # ── Optionally change Telegram settings ──────────────────────────────
    echo ""
    echo -e "  Telegram bot: ${BOLD}${WIZ_TELEGRAM_ENABLED}${RESET}"
    if [[ "$WIZ_TELEGRAM_ENABLED" == "true" ]]; then
        local masked_token
        masked_token=$(wizard_mask_secret "$EXISTING_BOT_TOKEN" 8)
        echo -e "  Current bot token: ${DIM}${masked_token}${RESET}"
        if confirm_action "Change Telegram bot token?"; then
            echo -ne "  ${CYAN}New bot token${RESET}: "
            read -r new_token
            [[ -n "$new_token" ]] && EXISTING_BOT_TOKEN="$new_token"
        fi
    fi
    if confirm_action "Toggle Telegram bot (currently: ${WIZ_TELEGRAM_ENABLED})?"; then
        if [[ "$WIZ_TELEGRAM_ENABLED" == "true" ]]; then
            WIZ_TELEGRAM_ENABLED="false"
            step_ok "Telegram bot will be disabled"
        else
            WIZ_TELEGRAM_ENABLED="true"
            if [[ -z "$EXISTING_BOT_TOKEN" ]]; then
                echo -ne "  ${CYAN}Telegram bot token${RESET} (from @BotFather): "
                read -r EXISTING_BOT_TOKEN
                if [[ -z "$EXISTING_BOT_TOKEN" ]]; then
                    step_fail "Bot token is required when enabling Telegram"
                    press_any_key
                    return
                fi
            fi
            if [[ -z "$EXISTING_ADMIN_IDS" ]]; then
                echo -ne "  ${CYAN}Admin Telegram ID${RESET} (your numeric ID): "
                read -r EXISTING_ADMIN_IDS
                if [[ -z "$EXISTING_ADMIN_IDS" ]] || ! [[ "$EXISTING_ADMIN_IDS" =~ ^[0-9,\ ]+$ ]]; then
                    step_fail "A valid numeric Telegram ID is required"
                    press_any_key
                    return
                fi
            fi
            step_ok "Telegram bot will be enabled"
        fi
    fi

    # ── Review ────────────────────────────────────────────────────────────
    draw_header "Review Changes"

    local review_bot_token
    if [[ "$WIZ_TELEGRAM_ENABLED" == "true" && -n "$EXISTING_BOT_TOKEN" ]]; then
        review_bot_token=$(wizard_mask_secret "$EXISTING_BOT_TOKEN" 8)
    else
        review_bot_token="(disabled)"
    fi

    draw_table "Setting|Value" \
        "Deploy|${WIZ_DEPLOY_MODE}" \
        "DB Engine|${WIZ_DB_DRIVER}" \
        "Mode|${WIZ_MODE}" \
        "APP_BASE_URL|${WIZ_APP_BASE_URL}" \
        "SUB_PANEL_URL|${WIZ_SUB_PANEL_URL}" \
        "JWT_COOKIE_DOMAIN|${WIZ_COOKIE_DOMAIN:-(empty)}" \
        "JWT_COOKIE_SECURE|${WIZ_COOKIE_SECURE}" \
        "ACME_ENABLED|${WIZ_ACME_ENABLED}" \
        "ACME_STAGING|${WIZ_ACME_STAGING}" \
        "TLS_SELF_SIGNED|${WIZ_SELF_SIGNED}" \
        "TELEGRAM_ENABLED|${WIZ_TELEGRAM_ENABLED}" \
        "BOT_TOKEN|${review_bot_token}" \
        "ADMIN_IDS|${EXISTING_ADMIN_IDS:-(none)}" \
        "Secrets|${DIM}(preserved from existing .env)${RESET}"

    echo ""

    if ! confirm_action "Apply these changes?"; then
        step_info "Cancelled"
        press_any_key
        return
    fi

    # ── Write .env ────────────────────────────────────────────────────────
    # Re-use existing secrets
    local WIZ_BOT_TOKEN="$EXISTING_BOT_TOKEN"
    local WIZ_ADMIN_IDS="$EXISTING_ADMIN_IDS"
    local WIZ_JWT_SECRET="$EXISTING_JWT"
    local WIZ_DB_PASSWORD="$EXISTING_DB_PASS"
    local WIZ_ADMIN_HASH="$EXISTING_ADMIN_HASH"

    local WIZ_ACME_CACHE_DIR="/app/data/acme"
    local WIZ_PROM_TARGET="app:${WIZ_APP_PORT}"
    if [[ "$WIZ_DEPLOY_MODE" == "systemd" ]]; then
        WIZ_ACME_CACHE_DIR="$INSTALL_DIR/data/acme"
        WIZ_PROM_TARGET="localhost:${WIZ_APP_PORT}"
    fi

    wizard_write_env "$WIZ_DEPLOY_MODE" "Reconfigured by nasnet-tool.sh wizard on $(date '+%Y-%m-%d %H:%M:%S')"

    # Reload env
    load_env
    sync_https_settings "$WIZ_SELF_SIGNED" "$WIZ_AGENT_HUB_URL"

    # ── Rebuild & Restart ─────────────────────────────────────────────────
    draw_header "Rebuilding & Restarting"

    if [[ "$WIZ_DEPLOY_MODE" == "docker" ]]; then
        if run_logged "Recreating containers" _compose_cmd_with_files up -d --force-recreate; then
            true
        else
            step_fail "Failed to restart services"
        fi

        echo ""
        action_view_status_inline
    else
        # Systemd: rebuild binary, deploy, restart services
        if run_logged "Rebuilding nasnet-panel-linux" bash -c "cd '$PROJECT_DIR' && make build"; then
            step_ok "Binary rebuilt"
        else
            step_fail "Build failed"
        fi

        # Stop services before deploying (binary can't be overwritten while running)
        step_info "Stopping services..."
        sudo systemctl stop "$BACKEND_SERVICE" 2>/dev/null && step_ok "Backend stopped" || true

        # Deploy updated artifacts to install directory
        wizard_deploy_artifacts

        step_info "Starting services..."
        sudo systemctl start "$BACKEND_SERVICE" 2>/dev/null && step_ok "Backend started" || step_fail "Backend start failed"
    fi

    echo ""
    step_ok "Reconfiguration complete"
    press_any_key
}

# release_url TAG NAME: a release asset; an empty TAG is the latest release.
release_url() {
    if [[ -z "$1" ]]; then
        echo "https://github.com/${GITHUB_REPO}/releases/latest/download/$2"
    else
        echo "https://github.com/${GITHUB_REPO}/releases/download/$1/$2"
    fi
}

# verify_release_sig FILE SIG: 0 when a release key signed FILE, 1 when none
# did, 2 when it can't be checked here (no keys yet, or no OpenSSL 3).
verify_release_sig() {
    local file="$1" sig="$2" key raw pem rc=1
    [[ ${#RELEASE_KEYS[@]} -gt 0 ]] || return 2
    openssl version 2>/dev/null | grep -q '^OpenSSL 3' || return 2
    raw=$(mktemp) && pem=$(mktemp) || return 2
    if base64 -d < "$sig" > "$raw" 2>/dev/null; then
        for key in "${RELEASE_KEYS[@]}"; do
            printf -- '-----BEGIN PUBLIC KEY-----\n%s\n-----END PUBLIC KEY-----\n' "$key" > "$pem"
            if openssl pkeyutl -verify -pubin -inkey "$pem" -rawin -in "$file" -sigfile "$raw" >/dev/null 2>&1; then
                rc=0
                break
            fi
        done
    fi
    rm -f "$raw" "$pem"
    return $rc
}

# release_manifest DIR [TAG]: fetches release.json into DIR and checks its
# signature. 1: the release has none (it predates them). 3: it doesn't
# verify. Where it can't be checked it goes on with a warning; the hashes
# inside still have to match.
release_manifest() {
    local dir="$1" tag="${2:-}"
    curl -fsSL --max-time 30 -o "$dir/release.json" "$(release_url "$tag" release.json)" 2>/dev/null || return 1
    curl -fsSL --max-time 30 -o "$dir/release.json.sig" "$(release_url "$tag" release.json.sig)" 2>/dev/null || return 1
    verify_release_sig "$dir/release.json" "$dir/release.json.sig"
    case $? in
        0) step_ok "Release signature verified" ;;
        2) step_warn "Release signature not checked here (needs OpenSSL 3); checking hashes only" ;;
        *) step_fail "release.json isn't signed by a key this tool trusts"; return 3 ;;
    esac
}

# manifest_field FILE KEY: a top-level string in release.json.
manifest_field() {
    tr -d '\n' < "$1" | grep -o "\"$2\"[[:space:]]*:[[:space:]]*\"[^\"]*\"" | head -1 | sed 's/.*:[[:space:]]*"\(.*\)"/\1/'
}

# manifest_sha FILE ASSET: an asset's sha256 in release.json.
manifest_sha() {
    tr -d '\n' < "$1" | grep -o "\"${2//./\\.}\"[[:space:]]*:[[:space:]]*{[^}]*}" | grep -o '[0-9a-f]\{64\}' | head -1
}

release_arch() {
    case "$(uname -m)" in
        x86_64) echo amd64 ;;
        aarch64|arm64) echo arm64 ;;
        *) return 1 ;;
    esac
}

# panel_has_updater: the installed panel updates itself (v1.1.0 and later).
panel_has_updater() {
    [[ -x "$BACKEND_BINARY" ]] && bounded 10 "$BACKEND_BINARY" update apply --help >/dev/null 2>&1
}

# panel_offered_update: the version the panel's last check offered, if any.
# It reads the stored result, so the menu never waits on the network.
panel_offered_update() {
    panel_has_updater || return 0
    "$BACKEND_BINARY" update status --json 2>/dev/null | tr -d '\n' \
        | grep -o '"available":[[:space:]]*{[[:space:]]*"version":[[:space:]]*"[^"]*"' | sed 's/.*"\([^"]*\)"$/\1/'
}

# The options of auto-update and backup.
ACTION_FILE=""

parse_action_flags() {
    local action="$1"
    shift
    while [[ $# -gt 0 ]]; do
        case "$action $1" in
            *" --progress") ;;   # main switched it on
            *" --yes"|*" -y") INSTALL_YES=true ;;
            "auto-update --file"|"backup --output")
                if [[ -z "${2:-}" ]]; then step_fail "$1 needs a file name"; return 1; fi
                ACTION_FILE="$2"; shift ;;
            "auto-update --file="*|"backup --output="*) ACTION_FILE="${1#*=}" ;;
            *) step_fail "Unknown option: $1"; return 1 ;;
        esac
        shift
    done
    [[ -z "$ACTION_FILE" || "$ACTION_FILE" == /* ]] || ACTION_FILE="$PWD/$ACTION_FILE"
}

# How this machine runs the panel: systemd, docker, or nothing without one.
installed_deploy() {
    local mode names
    mode=$(wizard_read_env_value DEPLOY_MODE) || mode=""
    if [[ -n "$mode" ]]; then echo "$mode"; return 0; fi
    names=$(bounded 5 docker ps -a --format '{{.Names}}' 2>/dev/null) || names=""
    if grep -qx "$CONTAINER_BACKEND" <<< "$names"; then
        echo docker
    elif [[ -e "$BACKEND_BINARY" || -f "$BACKEND_UNIT_FILE" || -f "$ENV_FILE" ]]; then
        echo systemd
    fi
}

# auto-update --progress: the panel's own updater, or the reason it can't.
app_update() {
    local from to i args=(--yes) url why
    app_step update
    case "$(installed_deploy)" in
        systemd) ;;
        docker) step_fail "This panel runs in Docker. Update it on the machine with: git pull && docker compose up -d --build"; return 1 ;;
        *) step_fail "The panel isn't installed on this machine"; return 1 ;;
    esac
    if [[ "${INSTALL_METHOD:-}" == source ]]; then
        step_fail "This panel was built from source. Update it on the machine with: nasnet update"; return 1
    elif [[ ! -f "$ENV_FILE" || "${INSTALL_STATUS:-}" == pending ]]; then
        step_fail "The installation was never finished. Install again to finish it"; return 1
    elif ! panel_has_updater; then
        step_fail "This panel is too old to update from here. Update it on the machine with: sudo nasnet auto-update"; return 1
    fi
    if [[ -n "$ACTION_FILE" ]]; then
        [[ -f "$ACTION_FILE" ]] || { step_fail "There's no file at ${ACTION_FILE}"; return 1; }
        args+=(--file "$ACTION_FILE")
    fi
    from=$(installed_version)
    if ! run_logged "Updating the panel" sudo "$BACKEND_BINARY" update apply "${args[@]}"; then
        step_fail "The update didn't finish"
        return 1
    fi
    to=$(installed_version)
    APP_DETAIL="$to"
    app_step_ok

    app_step verify
    load_env
    for (( i=0; i<30; i++ )); do
        ! _health_ok "$(get_app_port)" || break
        sleep 2
    done
    if (( i == 30 )); then
        show_service_logs
        why=$(panel_start_error)
        step_fail "The panel is at ${to}, but it doesn't answer${why:+: $why}"
        return 1
    fi
    url=$(panel_login_url "${SUB_PANEL_URL:-}" "$(stored_self_signed)")
    app_step_ok
    app_result "\"action\":\"update\",\"from\":$(json_str "$from"),\"version\":$(json_str "$to"),\"url\":$(json_str "$url")"
}

action_auto_update() {
    local args=()
    [[ "$INSTALL_YES" != true ]] || args+=(--yes)
    [[ -z "$ACTION_FILE" ]] || args+=(--file "$ACTION_FILE")
    if ! panel_has_updater; then
        if [[ -n "$ACTION_FILE" ]]; then
            step_fail "This panel is too old to update from a file; leave out --file"
            return 1
        fi
        _auto_update_legacy
        return
    fi
    clear
    draw_box "nasnet-panel-linux Auto-Update"
    # the panel's own updater: checks, a backup, the swap, and a trial boot
    # that puts this version back if the new one doesn't come up
    local before after
    before=$(cat "$INSTALL_DIR/.version" 2>/dev/null)
    if sudo "$BACKEND_BINARY" update apply ${args[@]+"${args[@]}"}; then
        after=$(cat "$INSTALL_DIR/.version" 2>/dev/null)
        if [[ "$after" != "$before" ]]; then
            _UPDATE_RELEASE=""
            step_info "The nasnet command was updated too; restart it to pick up changes"
        fi
    else
        step_fail "The update didn't finish; the reason is above"
    fi
    press_any_key
}

# _auto_update_legacy updates a panel from before in-panel updates from the
# release's offline bundle, then hands the install to root so the next
# update can come from the panel itself.
_auto_update_legacy() {
    clear
    draw_box "nasnet-panel-linux Auto-Update (GitHub Release)"
    local current="unknown"
    [[ -f "$INSTALL_DIR/.version" ]] && current=$(cat "$INSTALL_DIR/.version")
    step_info "Current version: ${BOLD}${current}${RESET}"
    local arch
    if ! arch=$(release_arch); then
        step_fail "Unsupported architecture: $(uname -m)"
        press_any_key
        return
    fi

    draw_header "Checking GitHub Releases"
    local tmp_dir rc=0
    tmp_dir=$(mktemp -d)
    trap "rm -rf '$tmp_dir'" RETURN
    release_manifest "$tmp_dir" || rc=$?
    if [[ $rc -eq 1 ]]; then
        _auto_update_binaries   # the latest release predates release.json
        return
    elif [[ $rc -ne 0 ]]; then
        press_any_key
        return
    fi

    local latest asset sha
    latest=$(manifest_field "$tmp_dir/release.json" version)
    asset="nasnet-panel-offline-linux-${arch}.tar.gz"
    sha=$(manifest_sha "$tmp_dir/release.json" "$asset")
    if [[ -z "$latest" || -z "$sha" ]]; then
        step_fail "The release lists no ${asset}"
        press_any_key
        return
    fi
    step_info "Latest release: ${BOLD}${latest}${RESET}"
    if [[ "$current" == "$latest" ]]; then
        step_ok "Already up to date!"
        press_any_key
        return
    fi
    echo ""
    echo -e "  ${BOLD}${current}${RESET} → ${GREEN}${BOLD}${latest}${RESET}"
    echo ""
    if ! confirm_action "Download and install ${latest}?"; then
        step_info "Cancelled"
        press_any_key
        return
    fi

    draw_header "Downloading ${asset}"
    local dl_args=(-fL --retry 3)
    [[ -n "$GITHUB_TOKEN" ]] && dl_args+=(-H "Authorization: Bearer ${GITHUB_TOKEN}")
    if ! run_logged "Downloading ${asset}" curl "${dl_args[@]}" -o "$tmp_dir/$asset" "$(release_url "$latest" "$asset")"; then
        step_fail "Download failed"
        press_any_key
        return
    fi
    if [[ "$(sha256sum "$tmp_dir/$asset" | awk '{print $1}')" != "$sha" ]]; then
        step_fail "${asset} doesn't match the release"
        press_any_key
        return
    fi
    step_ok "${asset} matches the release"

    draw_header "Installing ${latest}"
    if ! tar -xzf "$tmp_dir/$asset" -C "$tmp_dir"; then
        step_fail "The bundle is damaged"
        press_any_key
        return
    fi
    # install.sh checks every file, backs up the database and the old
    # binaries, swaps them and waits for the panel to answer
    if ! sudo bash "$tmp_dir/nasnet-panel-offline-linux-${arch}/install.sh" --update; then
        step_fail "The update failed; install.sh --rollback in the bundle puts the old files back"
        press_any_key
        return
    fi
    if root_service_stale && ensure_root_service; then
        sudo systemctl restart "$BACKEND_SERVICE" 2>/dev/null || step_warn "Restart ${BACKEND_SERVICE} to finish switching to root"
    fi
    install_cli_command
    _UPDATE_RELEASE=""
    step_ok "Updated to ${latest}; the next update can run from Settings → Updates"
    press_any_key
}

# _auto_update_binaries is the update for releases without release.json:
# the bare binaries, checked against checksums.txt.
_auto_update_binaries() {
    clear
    draw_box "nasnet-panel-linux Auto-Update (GitHub Release)"

    # ── Detect current version ────────────────────────────────────────────
    local current_version="unknown"
    if [[ -f "$INSTALL_DIR/.version" ]]; then
        current_version=$(cat "$INSTALL_DIR/.version")
    elif [[ -x "$BACKEND_BINARY" ]]; then
        current_version=$("$BACKEND_BINARY" --version 2>/dev/null | grep -oE 'v[0-9]+\.[0-9]+\.[0-9]+[^ ]*' || echo "unknown")
    fi

    step_info "Current version: ${BOLD}${current_version}${RESET}"

    # ── Fetch latest release from GitHub ──────────────────────────────────
    draw_header "Checking GitHub Releases"

    local api_url="https://api.github.com/repos/${GITHUB_REPO}/releases/latest"
    local curl_args=(-s -f)
    if [[ -n "$GITHUB_TOKEN" ]]; then
        curl_args+=(-H "Authorization: Bearer ${GITHUB_TOKEN}")
    fi

    local release_json
    if ! release_json=$(curl "${curl_args[@]}" "$api_url" 2>/dev/null); then
        step_fail "Failed to fetch latest release from GitHub"
        step_info "If this is a private repo, set GITHUB_TOKEN environment variable"
        press_any_key
        return
    fi

    # Parse tag_name without jq
    local latest_version
    latest_version=$(echo "$release_json" | grep -m1 '"tag_name"' | sed 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/')

    if [[ -z "$latest_version" ]]; then
        step_fail "Could not parse release tag from GitHub API response"
        press_any_key
        return
    fi

    step_info "Latest release: ${BOLD}${latest_version}${RESET}"

    # ── Compare versions ──────────────────────────────────────────────────
    if [[ "$current_version" == "$latest_version" ]]; then
        step_ok "Already up to date!"
        press_any_key
        return
    fi

    echo ""
    echo -e "  ${BOLD}${current_version}${RESET} → ${GREEN}${BOLD}${latest_version}${RESET}"
    echo ""

    if ! confirm_action "Download and install ${latest_version}?"; then
        step_info "Cancelled"
        press_any_key
        return
    fi

    # ── Detect architecture ───────────────────────────────────────────────
    local arch
    case "$(uname -m)" in
        x86_64)  arch="amd64" ;;
        aarch64|arm64) arch="arm64" ;;
        *)
            step_fail "Unsupported architecture: $(uname -m)"
            press_any_key
            return
            ;;
    esac
    step_info "Architecture: linux/${arch}"

    # ── Parse download URLs ───────────────────────────────────────────────
    # Extract browser_download_url entries
    local all_urls
    all_urls=$(echo "$release_json" | grep '"browser_download_url"' | sed 's/.*"browser_download_url"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/')

    _get_asset_url() {
        echo "$all_urls" | grep "/${1}\$" | head -1
    }

    local hub_url checksums_url
    hub_url=$(_get_asset_url "nasnet-panel-linux-${arch}")
    checksums_url=$(_get_asset_url "checksums.txt")

    if [[ -z "$hub_url" || -z "$checksums_url" ]]; then
        step_fail "Could not find all required assets for linux/${arch} in release ${latest_version}"
        press_any_key
        return
    fi

    # ── Download assets ───────────────────────────────────────────────────
    draw_header "Downloading Assets"

    local tmp_dir
    tmp_dir=$(mktemp -d)
    trap "rm -rf '$tmp_dir'" RETURN

    local dl_args=(-fL)
    if [[ -n "$GITHUB_TOKEN" ]]; then
        dl_args+=(-H "Authorization: Bearer ${GITHUB_TOKEN}" -H "Accept: application/octet-stream")
    fi

    local dl_ok=true
    for asset_name in "nasnet-panel-linux-${arch}" "checksums.txt"; do
        local url
        url=$(_get_asset_url "$asset_name")
        if run_logged "Downloading ${asset_name}" curl "${dl_args[@]}" -o "${tmp_dir}/${asset_name}" "$url"; then
            step_ok "${asset_name}"
        else
            step_fail "Failed to download ${asset_name}"
            dl_ok=false
        fi
    done

    for asset_name in nasnet-agent-linux-amd64 nasnet-agent-linux-arm64; do
        local agent_url
        agent_url=$(echo "$all_urls" | grep "/${asset_name}$" | head -1)
        if [[ -z "$agent_url" ]]; then
            step_warn "Release ${latest_version} has no ${asset_name}"
            continue
        fi
        if run_logged "Downloading ${asset_name}" curl "${dl_args[@]}" -o "${tmp_dir}/${asset_name}" "$agent_url"; then
            step_ok "${asset_name}"
        else
            step_fail "Failed to download ${asset_name}"
            dl_ok=false
        fi
    done

    if ! $dl_ok; then
        step_fail "Some downloads failed — aborting"
        press_any_key
        return
    fi

    # ── Verify checksums ──────────────────────────────────────────────────
    draw_header "Verifying Checksums"

    local checksum_ok=true
    while IFS= read -r line; do
        local expected_hash expected_file
        expected_hash=$(echo "$line" | awk '{print $1}')
        expected_file=$(echo "$line" | awk '{print $2}')
        # Only verify files we downloaded
        if [[ -f "${tmp_dir}/${expected_file}" ]]; then
            local actual_hash
            actual_hash=$(sha256sum "${tmp_dir}/${expected_file}" | awk '{print $1}')
            if [[ "$actual_hash" == "$expected_hash" ]]; then
                step_ok "${expected_file} checksum OK"
            else
                step_fail "${expected_file} checksum MISMATCH"
                checksum_ok=false
            fi
        fi
    done < "${tmp_dir}/checksums.txt"

    if ! $checksum_ok; then
        step_fail "Checksum verification failed — aborting"
        press_any_key
        return
    fi

    # ── Pre-update backup ─────────────────────────────────────────────────
    draw_header "Pre-Update Backup"

    local db_running=false
    if is_sqlite; then
        [[ -f "$(get_db_path)" ]] && db_running=true
    else
        systemctl is-active postgresql &>/dev/null && db_running=true
    fi

    if $db_running; then
        local bk_dir="${INSTALL_DIR}/data/backups"
        sudo mkdir -p "$bk_dir"
        local backup_ext="sql"
        is_sqlite && backup_ext="db"
        local backup_file="pre_autoupdate_$(date +%Y%m%d_%H%M%S).${backup_ext}"
        if run_logged "Creating database backup" pg_dump_to_file "${bk_dir}/${backup_file}"; then
            step_ok "Backup: ${backup_file}"
        else
            step_warn "Backup failed — continuing anyway"
        fi
    else
        step_warn "Database not running — skipping backup"
    fi

    # ── Stop services ─────────────────────────────────────────────────────
    draw_header "Stopping Services"

    sudo systemctl stop "$BACKEND_SERVICE" 2>/dev/null && step_ok "Backend stopped" || true

    # ── Deploy artifacts ──────────────────────────────────────────────────
    draw_header "Deploying ${latest_version}"

    sudo mkdir -p "$INSTALL_DIR"/{bin/xray,data/{backups,acme}}

    # Hub binary
    if ! put_program "${tmp_dir}/nasnet-panel-linux-${arch}" "$INSTALL_DIR/bin/nasnet-panel"; then
        step_fail "The new version couldn't be put in place. The old one stays"
        sudo systemctl start "$BACKEND_SERVICE" 2>/dev/null || true
        press_any_key
        return 1
    fi
    step_ok "nasnet-panel-linux binary deployed"
    deploy_agent_binaries "$tmp_dir" "$latest_version" || step_warn "Node agent binaries were not updated"

    # Ensure the current Xray core is installed before restarting the panel.
    install_xray_core || step_warn "xray-core was not installed — the panel will start but xray will not"

    # Write version marker
    echo "$latest_version" | sudo tee "$INSTALL_DIR/.version" >/dev/null

    # Refresh the tool itself — binaries move forward, the CLI should too.
    if [[ "$STANDALONE_MODE" == "true" ]]; then
        install_cli_command --fetch
        if [[ -f /usr/local/bin/nasnet ]]; then
            sudo cp /usr/local/bin/nasnet "$INSTALL_DIR/nasnet-tool.sh" 2>/dev/null || true
            step_info "The nasnet command was refreshed — restart it to pick up changes"
        fi
    fi

    sudo chown -R "$PANEL_USER:$PANEL_USER" "$INSTALL_DIR"
    ensure_root_service || true

    # ── Restart services ──────────────────────────────────────────────────
    draw_header "Starting Services"

    sudo systemctl start "$BACKEND_SERVICE" 2>/dev/null && step_ok "Backend started" || step_fail "Backend start failed"

    # ── Verify health ─────────────────────────────────────────────────────
    load_env
    local app_port="${APP_PORT:-9761}"

    echo ""
    step_info "Waiting for health check..."
    local retries=0
    local max_retries=15
    local healthy=false
    while (( retries < max_retries )); do
        if _health_ok "$app_port"; then
            healthy=true
            break
        fi
        sleep 2
        retries=$(( retries + 1 ))
    done

    if $healthy; then
        step_ok "Health check passed"
    else
        step_warn "Health check did not pass within $(( max_retries * 2 ))s — service may still be starting"
    fi

    # ── Summary ───────────────────────────────────────────────────────────
    echo ""
    draw_header "Update Complete"
    echo -e "  ${BOLD}${current_version}${RESET} → ${GREEN}${BOLD}${latest_version}${RESET}"
    echo ""

    local be_status
    be_status=$(systemctl is-active "$BACKEND_SERVICE" 2>/dev/null || echo "inactive")
    local be_colored
    [[ "$be_status" == "active" ]] && be_colored="${GREEN}● active${RESET}" || be_colored="${RED}● ${be_status}${RESET}"
    draw_table "Service|Status" "${BACKEND_SERVICE}|${be_colored}"

    # Update cached version
    _CURRENT_VERSION="$latest_version"
    _UPDATE_BEHIND=0

    press_any_key
}

wizard_update() {
    clear
    draw_box "nasnet-panel-linux Update"

    # Check prerequisites
    if ! command -v git &>/dev/null; then
        step_fail "git is not installed"
        press_any_key
        return
    fi

    # Release-binary and standalone installs have no checkout to pull.
    if ! git -C "$PROJECT_DIR" rev-parse --is-inside-work-tree &>/dev/null; then
        step_warn "No repository checkout at ${PROJECT_DIR} — this install came from release binaries"
        step_info "Use 'Auto-Update (Release)' from the main menu instead"
        press_any_key
        return
    fi

    load_env
    local deploy_mode
    deploy_mode=$(wizard_get_deploy_mode)
    [[ -z "$deploy_mode" ]] && deploy_mode="docker"

    # Validate deployment tool is available
    if [[ "$deploy_mode" == "docker" ]]; then
        local compose_cmd
        compose_cmd=$(get_compose_cmd)
        if [[ -z "$compose_cmd" ]]; then
            step_fail "docker compose not found"
            press_any_key
            return
        fi
    elif [[ "$deploy_mode" == "systemd" ]] && ! command -v go &>/dev/null; then
        # Release-binary installs have no toolchain to build with.
        step_warn "No Go toolchain found — this looks like a release-binary install"
        step_info "Use 'Auto-Update (Release)' from the main menu instead"
        press_any_key
        return
    fi

    # Show current version
    draw_header "Current Version"

    local current_version
    current_version=$(cd "$PROJECT_DIR" && git describe --tags --always --dirty 2>/dev/null || echo "unknown")
    local current_branch
    current_branch=$(cd "$PROJECT_DIR" && git branch --show-current 2>/dev/null || echo "unknown")
    local current_commit
    current_commit=$(cd "$PROJECT_DIR" && git rev-parse --short HEAD 2>/dev/null || echo "unknown")

    # In Docker the panel comes with the releases, not with the commits here.
    if [[ "$deploy_mode" == "docker" ]]; then
        local image_version
        image_version=$(_docker_panel_version)
        [[ -z "$image_version" ]] || current_version="$image_version"
    fi

    step_info "Version:  ${BOLD}${current_version}${RESET}"
    step_info "Branch:   ${current_branch}"
    step_info "Commit:   ${current_commit}"
    step_info "Deploy:   ${deploy_mode}"

    # Fetch updates
    draw_header "Checking for Updates"

    step_info "Fetching from remote..."
    if ! (cd "$PROJECT_DIR" && git fetch origin "$current_branch" 2>/dev/null); then
        step_fail "Failed to fetch updates"
        press_any_key
        return
    fi

    local local_hash
    local_hash=$(cd "$PROJECT_DIR" && git rev-parse HEAD 2>/dev/null)
    local remote_hash
    remote_hash=$(cd "$PROJECT_DIR" && git rev-parse "origin/${current_branch}" 2>/dev/null)

    local needs_pull=false
    local rebuild_only=false

    if [[ "$local_hash" == "$remote_hash" ]]; then
        # Git is up to date — check if a rebuild is needed
        # This handles the case where the user manually ran 'git pull'
        local needs_rebuild=false
        if [[ "$deploy_mode" == "systemd" ]]; then
            if [[ ! -f "$BACKEND_BINARY" ]]; then
                needs_rebuild=true
            elif [[ "$PROJECT_DIR/go.sum" -nt "$BACKEND_BINARY" ]] || \
                 [[ "$PROJECT_DIR/go.mod" -nt "$BACKEND_BINARY" ]] || \
                 [[ -n "$(find "$PROJECT_DIR" -name '*.go' -newer "$BACKEND_BINARY" -print -quit 2>/dev/null)" ]]; then
                needs_rebuild=true
            fi
        else
            if ! _pull_panel_image; then
                step_fail "Could not download the panel; nothing was changed"
                press_any_key
                return
            fi
            if _docker_panel_outdated; then
                needs_rebuild=true
            fi
        fi

        if $needs_rebuild; then
            local question="Rebuild and redeploy?"
            if [[ "$deploy_mode" == "docker" ]]; then
                step_info "Another version of the panel was downloaded"
                question="Switch to it now?"
            else
                step_info "Code is up to date but artifacts need rebuilding"
            fi
            echo ""
            if ! confirm_action "$question"; then
                step_info "Cancelled"
                press_any_key
                return
            fi
            rebuild_only=true
        else
            step_ok "Already up to date!"
            press_any_key
            return
        fi
    else
        needs_pull=true

        # Show what will change
        local behind_count
        behind_count=$(cd "$PROJECT_DIR" && git rev-list HEAD.."origin/${current_branch}" --count 2>/dev/null || echo "?")
        step_info "${behind_count} commit(s) behind origin/${current_branch}"

        echo ""
        step_info "New commits:"
        (cd "$PROJECT_DIR" && git log --oneline HEAD.."origin/${current_branch}" 2>/dev/null | head -10) | while IFS= read -r line; do
            echo -e "    ${DIM}${line}${RESET}"
        done

        local latest_version
        latest_version=$(cd "$PROJECT_DIR" && git describe --tags --always "origin/${current_branch}" 2>/dev/null || echo "$remote_hash")

        echo ""
        if [[ "$deploy_mode" != "docker" ]]; then
            echo -e "  ${BOLD}${current_version}${RESET} → ${GREEN}${BOLD}${latest_version}${RESET}"
            echo ""
        fi

        if ! confirm_action "Apply update?"; then
            step_info "Cancelled"
            press_any_key
            return
        fi
    fi

    # ── Pre-update backup ─────────────────────────────────────────────────
    draw_header "Pre-Update Backup"

    local db_running=false
    if is_sqlite; then
        if [[ "$deploy_mode" == "docker" ]]; then
            docker ps --format '{{.Names}}' 2>/dev/null | grep -q "^${CONTAINER_BACKEND}$" && db_running=true
        else
            [[ -f "$(get_db_path)" ]] && db_running=true
        fi
    else
        if [[ "$deploy_mode" == "docker" ]]; then
            docker ps --format '{{.Names}}' 2>/dev/null | grep -q "^${CONTAINER_DB}$" && db_running=true
        else
            systemctl is-active postgresql &>/dev/null && db_running=true
        fi
    fi

    if $db_running; then
        mkdir -p "$BACKUP_DIR"
        local backup_ext="sql"
        is_sqlite && backup_ext="db"
        local backup_file="pre_update_$(date +%Y%m%d_%H%M%S).${backup_ext}"
        if [[ "$deploy_mode" == "docker" ]] || is_sqlite; then
            if run_logged "Creating database backup" pg_dump_to_file "${BACKUP_DIR}/${backup_file}"; then
                step_ok "Backup: ${backup_file}"
            else
                step_warn "Backup failed — continuing anyway"
            fi
        else
            if run_logged "Creating database backup" bash -c "sudo -u postgres pg_dump '${DB_NAME:-nasnet_panel}' > '${BACKUP_DIR}/${backup_file}'"; then
                step_ok "Backup: ${backup_file}"
            else
                step_warn "Backup failed — continuing anyway"
            fi
        fi
    else
        step_warn "Database not running — skipping backup"
    fi

    # ── Pull updates (skip if rebuild-only) ───────────────────────────────
    if $needs_pull; then
        draw_header "Pulling Updates"

        if run_logged "Pulling changes" bash -c "cd '$PROJECT_DIR' && git pull --rebase origin '$current_branch'"; then
            true
        else
            step_fail "git pull failed — you may have local changes"
            step_info "Try: git stash && git pull --rebase origin ${current_branch} && git stash pop"
            press_any_key
            return
        fi
    fi

    # ── Rebuild & Restart ─────────────────────────────────────────────────
    draw_header "Updating the panel"

    if [[ "$deploy_mode" == "docker" ]]; then
        _prepare_docker_bind_mounts
        if ! _pull_panel_image; then
            step_fail "Could not download the panel; the one you have keeps running"
            press_any_key
            return
        fi

        if run_logged "Recreating containers" _compose_cmd_with_files up -d --force-recreate; then
            true
        else
            step_fail "Failed to restart services"
        fi
    else
        # Systemd: rebuild binary, deploy, and restart
        if run_logged "Building nasnet-panel-linux" bash -c "cd '$PROJECT_DIR' && make build"; then
            true
        else
            step_fail "Build failed"
        fi

        # Stop services before deploying (binary can't be overwritten while running)
        echo ""
        step_info "Stopping services..."
        sudo systemctl stop "$BACKEND_SERVICE" 2>/dev/null && step_ok "Backend stopped" || true

        # Deploy updated artifacts to install directory
        wizard_deploy_artifacts

        echo ""
        step_info "Starting services..."
        sudo systemctl start "$BACKEND_SERVICE" 2>/dev/null && step_ok "Backend started" || step_fail "Backend start failed"
    fi

    # ── Post-update Summary ───────────────────────────────────────────────
    echo ""
    draw_header "Update Complete"

    local new_version
    new_version=$(cd "$PROJECT_DIR" && git describe --tags --always 2>/dev/null || echo "unknown")
    if [[ "$deploy_mode" == "docker" ]]; then
        image_version=$(_docker_panel_version)
        [[ -z "$image_version" ]] || new_version="$image_version"
    fi

    echo -e "  ${BOLD}${current_version}${RESET} → ${GREEN}${BOLD}${new_version}${RESET}"
    echo ""
    if [[ "$deploy_mode" == "docker" ]]; then
        action_view_status_inline
    else
        local be_status
        be_status=$(systemctl is-active "$BACKEND_SERVICE" 2>/dev/null || echo "inactive")
        local be_colored
        [[ "$be_status" == "active" ]] && be_colored="${GREEN}● active${RESET}" || be_colored="${RED}● ${be_status}${RESET}"
        draw_table "Service|Status" "${BACKEND_SERVICE}|${be_colored}"
    fi

    # Reset update indicator after successful update
    _CURRENT_VERSION=$(cd "$PROJECT_DIR" && git describe --tags --always 2>/dev/null || echo "")
    _UPDATE_BEHIND=0

    press_any_key
}

wizard_change_ports() {
    clear
    draw_box "Change Ports"

    if [[ ! -f "$ENV_FILE" ]]; then
        step_fail "No .env file found — run Fresh Install first"
        press_any_key
        return
    fi

    load_env

    local deploy_mode
    deploy_mode=$(wizard_get_deploy_mode)
    [[ -z "$deploy_mode" ]] && deploy_mode="docker"

    local old_app_port="${APP_PORT:-9761}"

    draw_header "Current Port"
    draw_table "Service|Port" \
        "APP_PORT|${old_app_port}"

    echo ""
    echo -ne "  ${CYAN}New APP_PORT${RESET} [${old_app_port}]: "
    read -r input_port
    local new_app_port="$old_app_port"
    if [[ -n "$input_port" ]]; then
        if ! [[ "$input_port" =~ ^[0-9]+$ ]] || (( input_port < 1 || input_port > 65535 )); then
            step_fail "Invalid port number: ${input_port}"
            press_any_key
            return
        fi
        new_app_port="$input_port"
    fi

    # Check if anything changed
    if [[ "$new_app_port" == "$old_app_port" ]]; then
        step_info "No changes — port remains the same"
        press_any_key
        return
    fi

    # ── Derive new URLs ──────────────────────────────────────────────────
    local old_base_url="${APP_BASE_URL:-}"
    local old_sub_url="${SUB_PANEL_URL:-}"
    local old_prom_target="${PROMETHEUS_TARGET:-}"

    # Replace old ports in URLs with new ports
    local new_base_url="${old_base_url//:${old_app_port}/:${new_app_port}}"
    local new_sub_url="${old_sub_url//:${old_app_port}/:${new_app_port}}"
    local new_prom_target="${old_prom_target//:${old_app_port}/:${new_app_port}}"

    # ── Review ───────────────────────────────────────────────────────────
    draw_header "Review Changes"

    local rows=()
    rows+=("APP_PORT|${old_app_port} → ${GREEN}${new_app_port}${RESET}")
    [[ "$new_base_url" != "$old_base_url" ]] && rows+=("APP_BASE_URL|${new_base_url}")
    [[ "$new_sub_url" != "$old_sub_url" ]] && rows+=("SUB_PANEL_URL|${new_sub_url}")
    [[ "$new_prom_target" != "$old_prom_target" ]] && rows+=("PROMETHEUS_TARGET|${new_prom_target}")

    draw_table "Variable|New Value" "${rows[@]}"

    echo ""

    if ! confirm_action "Apply port changes?"; then
        step_info "Cancelled"
        press_any_key
        return
    fi

    # ── Update .env ──────────────────────────────────────────────────────
    draw_header "Updating Configuration"

    sed -i.bak "s|^APP_PORT=.*|APP_PORT=${new_app_port}|" "$ENV_FILE"

    [[ "$new_base_url" != "$old_base_url" ]] && \
        sed -i.bak "s|^APP_BASE_URL=.*|APP_BASE_URL=${new_base_url}|" "$ENV_FILE"
    [[ "$new_sub_url" != "$old_sub_url" ]] && \
        sed -i.bak "s|^SUB_PANEL_URL=.*|SUB_PANEL_URL=${new_sub_url}|" "$ENV_FILE"
    [[ "$new_prom_target" != "$old_prom_target" ]] && \
        sed -i.bak "s|^PROMETHEUS_TARGET=.*|PROMETHEUS_TARGET=${new_prom_target}|" "$ENV_FILE"

    rm -f "${ENV_FILE}.bak"
    step_ok ".env updated"

    # Sync to install dir for systemd
    _sync_env_to_install_dir

    # Reload env
    load_env

    # ── Restart ──────────────────────────────────────────────────────────
    draw_header "Restarting"

    if [[ "$deploy_mode" == "docker" ]]; then
        if run_logged "Recreating containers" _compose_cmd_with_files up -d --force-recreate; then
            true
        else
            step_fail "Failed to restart services"
        fi

        echo ""
        action_view_status_inline
    else
        # Stop, deploy, start
        step_info "Stopping services..."
        sudo systemctl stop "$BACKEND_SERVICE" 2>/dev/null && step_ok "Backend stopped" || true

        wizard_deploy_artifacts

        echo ""
        step_info "Starting services..."
        sudo systemctl start "$BACKEND_SERVICE" 2>/dev/null && step_ok "Backend started" || step_fail "Backend start failed"

        # Health check
        echo ""
        step_info "Waiting for backend to become healthy..."
        local retries=0
        local max_retries=15
        while (( retries < max_retries )); do
            if _health_ok "$new_app_port"; then
                break
            fi
            sleep 2
            retries=$(( retries + 1 ))
            printf "\r  ${CYAN}⠋${RESET} Waiting... (%d/%ds)" $(( retries * 2 )) $(( max_retries * 2 ))
        done
        printf "\r%60s\r" ""

        echo ""
        if _health_ok "$new_app_port"; then
            step_ok "Backend health check passed"
        else
            step_warn "Backend health check failed"
            show_service_logs "$BACKEND_SERVICE" 15
        fi
    fi

    echo ""
    draw_header "Port Change Complete"
    draw_table "Service|Port" \
        "APP_PORT|${new_app_port}"

    press_any_key
}

wizard_change_urls() {
    clear
    draw_box "Change URLs"

    if [[ ! -f "$ENV_FILE" ]]; then
        step_fail "No .env file found — run Fresh Install first"
        press_any_key
        return
    fi

    load_env

    local deploy_mode
    deploy_mode=$(_deploy_mode)

    # ── Read current values ───────────────────────────────────────────────
    local old_base_url="${APP_BASE_URL:-}"
    local old_sub_url="${SUB_PANEL_URL:-}"
    local old_base_path="${APP_PANEL_BASE_PATH:-}"
    local old_cookie_secure="${JWT_COOKIE_SECURE:-false}"
    local old_cookie_domain="${JWT_COOKIE_DOMAIN:-}"
    local old_acme_enabled="${ACME_ENABLED:-false}"
    local old_self_signed
    old_self_signed=$(stored_self_signed)

    local app_port
    app_port=$(get_app_port)

    # ── Detect current mode ───────────────────────────────────────────────
    local current_mode="domain"
    local current_proto="https"
    local current_host=""

    if [[ "$old_base_url" =~ ^https?://([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+) ]]; then
        current_mode="ip"
        current_proto="http"
        current_host="${BASH_REMATCH[1]}"
    elif [[ "$old_base_url" =~ ^(https?)://([^:/]+) ]]; then
        current_mode="domain"
        current_proto="${BASH_REMATCH[1]}"
        current_host="${BASH_REMATCH[2]}"
    fi

    local mode_label="IP (HTTP)"
    [[ "$old_self_signed" == true ]] && mode_label="IP (self-signed HTTPS)"
    if [[ "$current_mode" == "domain" ]]; then
        if [[ "$current_proto" == "https" ]]; then
            mode_label="Domain (HTTPS)"
        else
            mode_label="Domain (HTTP)"
        fi
    fi

    # ── Show current configuration ────────────────────────────────────────
    draw_header "Current Configuration"
    draw_table "Setting|Value" \
        "Server URL|${old_base_url:-(empty)}" \
        "Panel URL|${old_sub_url:-(empty)}" \
        "Mode|${mode_label}"

    # ── Ask: IP or Domain? ────────────────────────────────────────────────
    draw_header "Server Address"
    echo ""
    echo -e "  How is this server accessed?"
    echo -e "  ${CYAN}1)${RESET} IP address (e.g. 192.168.7.6)"
    echo -e "  ${CYAN}2)${RESET} Domain name (e.g. example.com)"
    echo ""

    local default_choice=1
    [[ "$current_mode" == "domain" ]] && default_choice=2

    echo -ne "  Choice [${default_choice}]: "
    read -r mode_input
    local chosen_mode_num="${mode_input:-$default_choice}"

    local new_mode="ip"
    [[ "$chosen_mode_num" == "2" ]] && new_mode="domain"

    # ── Collect server address ────────────────────────────────────────────
    local new_host=""
    local new_proto="http"
    local new_self_signed=false

    if [[ "$new_mode" == "ip" ]]; then
        local default_ip="$current_host"
        echo ""
        echo -ne "  ${CYAN}Server IP${RESET} [${default_ip:-(none)}]: "
        read -r ip_input
        new_host="${ip_input:-$default_ip}"

        # Validate IPv4
        if [[ -z "$new_host" ]]; then
            step_fail "Server IP is required"
            press_any_key
            return
        fi
        if ! [[ "$new_host" =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$ ]]; then
            step_fail "Invalid IP address: ${new_host}"
            press_any_key
            return
        fi
        # Check octet ranges
        local i
        for i in 1 2 3 4; do
            if (( BASH_REMATCH[i] > 255 )); then
                step_fail "Invalid IP address: ${new_host} (octet ${BASH_REMATCH[i]} > 255)"
                press_any_key
                return
            fi
        done

        # Pages over HTTPS on a certificate the panel makes; links stay http
        local ss_default=no
        [[ "$old_self_signed" == true ]] && ss_default=yes
        if confirm_action "Serve the panel over HTTPS with a self-signed certificate? Browsers warn on the first visit from each device" "$ss_default"; then
            new_self_signed=true
        else
            new_self_signed=false
        fi

        new_proto="http"
    else
        local default_domain="$current_host"
        echo ""
        echo -ne "  ${CYAN}Domain${RESET} [${default_domain:-(none)}]: "
        read -r domain_input
        new_host="${domain_input:-$default_domain}"

        # Validate domain
        if [[ -z "$new_host" ]]; then
            step_fail "Domain is required"
            press_any_key
            return
        fi
        if [[ "$new_host" == *"://"* ]] || [[ "$new_host" == *":"* ]] || [[ "$new_host" == *"/"* ]]; then
            step_fail "Enter the domain only (no http://, port, or path). Example: example.com"
            press_any_key
            return
        fi
        if ! [[ "$new_host" == *.* ]]; then
            step_fail "Invalid domain: ${new_host} (must contain at least one dot)"
            press_any_key
            return
        fi
        if [[ "$new_host" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
            step_fail "That looks like an IP address — choose option 1 for IP mode"
            press_any_key
            return
        fi

        # Ask protocol
        local https_default="Y/n"
        [[ "$current_proto" == "http" && "$current_mode" == "domain" ]] && https_default="y/N"
        echo -ne "  ${CYAN}Use HTTPS?${RESET} [${https_default}]: "
        read -r https_input

        if [[ "$https_default" == "Y/n" ]]; then
            # Default is Yes
            if [[ "$https_input" =~ ^[nN] ]]; then
                new_proto="http"
            else
                new_proto="https"
            fi
        else
            # Default is No
            if [[ "$https_input" =~ ^[yY] ]]; then
                new_proto="https"
            else
                new_proto="http"
            fi
        fi
    fi

    # ── Base path prompt ──────────────────────────────────────────────────
    echo ""
    draw_header "Panel Path (optional)"
    echo -e "  ${DIM}Secret path prefix to hide the panel (e.g. /myp4nel).${RESET}"
    echo -e "  ${DIM}Leave empty to keep current. Type 'none' to clear.${RESET}"
    echo -ne "  ${CYAN}Panel path${RESET} [${old_base_path:-(none)}]: "
    read -r path_input

    local new_base_path
    if [[ "$path_input" == "none" || "$path_input" == "''" || "$path_input" == '""' ]]; then
        new_base_path=""
    elif [[ -z "$path_input" ]]; then
        new_base_path="$old_base_path"
    else
        new_base_path="$path_input"
    fi
    # Validate path
    if [[ -n "$new_base_path" ]]; then
        if [[ "$new_base_path" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9] ]] || [[ "$new_base_path" =~ ^[a-zA-Z0-9]+\.[a-zA-Z] ]]; then
            step_fail "Panel path must be a URL path (e.g. /mypath), not a hostname or IP"
            press_any_key
            return
        fi
        new_base_path="${new_base_path%/}"
        [[ "$new_base_path" != /* ]] && new_base_path="/${new_base_path}"
    fi

    # ── Auto-derive all URLs ──────────────────────────────────────────────
    local new_base_url new_sub_url

    if [[ "$new_mode" == "ip" ]]; then
        new_base_url="http://${new_host}:${app_port}"
        new_sub_url="http://${new_host}:${app_port}${new_base_path}"
    else
        # Domain mode: include ports only if non-standard
        if [[ "$new_proto" == "https" ]]; then
            new_base_url="https://${new_host}"
            new_sub_url="https://${new_host}${new_base_path}"
        else
            # HTTP domain: include ports
            new_base_url="http://${new_host}:${app_port}"
            new_sub_url="http://${new_host}:${app_port}${new_base_path}"
        fi
    fi

    # ── Mode-switch side effects ──────────────────────────────────────────
    local new_cookie_secure="$old_cookie_secure"
    local new_cookie_domain="$old_cookie_domain"
    local new_acme_enabled="$old_acme_enabled"
    local mode_switched=false

    if [[ "$new_mode" == "ip" && "$current_mode" == "domain" ]]; then
        mode_switched=true
        new_cookie_secure="false"
        new_cookie_domain=""
        new_acme_enabled="false"
    elif [[ "$new_mode" == "domain" && "$current_mode" == "ip" ]]; then
        mode_switched=true
        new_cookie_domain="$new_host"
        if [[ "$new_proto" == "https" ]]; then
            new_cookie_secure="true"
            new_acme_enabled="true"
        else
            new_cookie_secure="false"
            new_acme_enabled="false"
        fi
    elif [[ "$new_mode" == "domain" && "$current_mode" == "domain" ]]; then
        # Same mode but possibly different protocol or domain
        new_cookie_domain="$new_host"
        if [[ "$new_proto" == "https" ]]; then
            new_cookie_secure="true"
        else
            new_cookie_secure="false"
        fi
    fi

    # ── Build review table ────────────────────────────────────────────────
    _show_url_review() {
        local rows=()
        if [[ "$new_base_url" != "$old_base_url" ]]; then
            rows+=("APP_BASE_URL|${old_base_url:-(empty)} → ${GREEN}${new_base_url}${RESET}")
        else
            rows+=("APP_BASE_URL|${new_base_url} ${DIM}(unchanged)${RESET}")
        fi
        if [[ "$new_sub_url" != "$old_sub_url" ]]; then
            rows+=("SUB_PANEL_URL|${old_sub_url:-(empty)} → ${GREEN}${new_sub_url}${RESET}")
        else
            rows+=("SUB_PANEL_URL|${new_sub_url} ${DIM}(unchanged)${RESET}")
        fi

        if [[ "$new_self_signed" != "$old_self_signed" ]]; then
            rows+=("TLS_SELF_SIGNED|${old_self_signed} → ${GREEN}${new_self_signed}${RESET}")
        fi
        if $mode_switched; then
            rows+=("JWT_COOKIE_SECURE|${old_cookie_secure} → ${GREEN}${new_cookie_secure}${RESET}")
            rows+=("JWT_COOKIE_DOMAIN|${old_cookie_domain:-(empty)} → ${GREEN}${new_cookie_domain:-(empty)}${RESET}")
            rows+=("ACME_ENABLED|${old_acme_enabled} → ${GREEN}${new_acme_enabled}${RESET}")
        fi

        draw_table "Variable|Value" "${rows[@]}"
    }

    # ── Check if anything changed ─────────────────────────────────────────
    if [[ "$new_base_url" == "$old_base_url" && \
          "$new_sub_url" == "$old_sub_url" && "$new_base_path" == "$old_base_path" && \
          "$mode_switched" == "false" && "$new_self_signed" == "$old_self_signed" ]]; then
        step_info "No changes — URLs remain the same"
        press_any_key
        return
    fi

    # ── Review ────────────────────────────────────────────────────────────
    echo ""
    draw_header "Review Changes"
    _show_url_review

    echo ""
    step_info "This will update both .env and the database settings"

    if $mode_switched; then
        local old_mode_label="$mode_label"
        local new_mode_label="IP (HTTP)"
        if [[ "$new_mode" == "domain" ]]; then
            [[ "$new_proto" == "https" ]] && new_mode_label="Domain (HTTPS)" || new_mode_label="Domain (HTTP)"
        fi
        step_warn "Switching from ${old_mode_label} to ${new_mode_label}"
    fi

    echo ""
    echo -e "  ${DIM}Type 'advanced' to set each URL individually.${RESET}"
    echo -ne "  Apply changes? [y/N]: "
    read -r confirm_input

    # ── Advanced mode ─────────────────────────────────────────────────────
    if [[ "$confirm_input" == "advanced" ]]; then
        echo ""
        draw_header "Advanced: Set URLs Individually"
        echo -e "  ${DIM}Press Enter to keep the derived value.${RESET}"
        echo ""

        echo -e "  ${DIM}Base URL for subscription config links${RESET}"
        echo -ne "  ${CYAN}APP_BASE_URL${RESET} [${new_base_url}]: "
        read -r adv_input; [[ -n "$adv_input" ]] && new_base_url="$adv_input"

        echo -e "  ${DIM}Web panel URL for browser redirects from /sub/ links${RESET}"
        echo -ne "  ${CYAN}SUB_PANEL_URL${RESET} [${new_sub_url}]: "
        read -r adv_input; [[ -n "$adv_input" ]] && new_sub_url="$adv_input"

        echo ""
        draw_header "Review Changes (Advanced)"
        _show_url_review

        echo ""

        if ! confirm_action "Apply URL changes?"; then
            step_info "Cancelled"
            press_any_key
            return
        fi
    elif [[ ! "$confirm_input" =~ ^[yY] ]]; then
        step_info "Cancelled"
        press_any_key
        return
    fi

    # ── Update .env ───────────────────────────────────────────────────────
    draw_header "Updating Configuration"

    # Helper: update or insert a .env variable
    _env_set() {
        local key="$1" val="$2"
        if grep -q "^${key}=" "$ENV_FILE"; then
            sed -i.bak "s|^${key}=.*|${key}=${val}|" "$ENV_FILE"
        else
            echo "${key}=${val}" >> "$ENV_FILE"
        fi
    }

    [[ "$new_base_url" != "$old_base_url" ]]         && _env_set APP_BASE_URL "$new_base_url"
    [[ "$new_sub_url" != "$old_sub_url" ]]           && _env_set SUB_PANEL_URL "$new_sub_url"
    [[ "$new_base_path" != "$old_base_path" ]]       && _env_set APP_PANEL_BASE_PATH "$new_base_path"
    [[ "$new_self_signed" != "$old_self_signed" ]]   && _env_set TLS_SELF_SIGNED "$new_self_signed"
    local new_hub_url=""
    if [[ "$new_self_signed" == true && -z "${AGENT_HUB_URL:-}" ]]; then
        new_hub_url="https://${new_host}:${app_port}"
        _env_set AGENT_HUB_URL "$new_hub_url"
    fi

    # Mode-switch side effects
    if $mode_switched; then
        _env_set JWT_COOKIE_SECURE "$new_cookie_secure"
        _env_set JWT_COOKIE_DOMAIN "$new_cookie_domain"
        _env_set ACME_ENABLED "$new_acme_enabled"
    fi

    rm -f "${ENV_FILE}.bak"
    step_ok ".env updated"

    # Sync to install dir for systemd
    _sync_env_to_install_dir

    # ── Update database settings ──────────────────────────────────────────
    if require_db; then
        local db_ok=true
        local sql=""
        [[ "$new_base_url" != "$old_base_url" ]] && \
            sql+="UPDATE settings SET value='${new_base_url}' WHERE key='app_base_url';"
        [[ "$new_sub_url" != "$old_sub_url" ]] && \
            sql+="UPDATE settings SET value='${new_sub_url}' WHERE key='sub_panel_url';"

        if [[ -n "$sql" ]]; then
            if is_sqlite; then
                psql_exec "$sql" 2>/dev/null || db_ok=false
            else
                echo "$sql" | psql_exec -q 2>/dev/null || db_ok=false
            fi
        fi

        if [[ "$new_self_signed" != "$old_self_signed" || -n "$new_hub_url" ]]; then
            sync_https_settings "$new_self_signed" "$new_hub_url"
        fi

        if $db_ok; then
            step_ok "Database settings updated"
        else
            step_warn "Failed to update database settings — they will sync on next restart"
        fi
    else
        step_warn "Database not reachable — settings will sync from .env on next restart"
    fi

    # Reload env
    load_env

    # ── Restart backend ───────────────────────────────────────────────────
    draw_header "Restarting Backend"

    if [[ "$deploy_mode" == "docker" ]]; then
        if run_logged "Restarting backend" _compose_cmd_with_files restart app; then
            true
        else
            step_fail "Failed to restart backend"
        fi

        echo ""
        action_view_status_inline
    else
        step_info "Restarting backend service..."
        sudo systemctl restart "$BACKEND_SERVICE" 2>/dev/null && step_ok "Backend restarted" || step_fail "Backend restart failed"

        # Health check
        echo ""
        step_info "Waiting for backend to become healthy..."
        local retries=0
        local max_retries=15
        while (( retries < max_retries )); do
            if _health_ok "$app_port"; then
                break
            fi
            sleep 2
            retries=$(( retries + 1 ))
            printf "\r  ${CYAN}⠋${RESET} Waiting... (%d/%ds)" $(( retries * 2 )) $(( max_retries * 2 ))
        done
        printf "\r%60s\r" ""

        if _health_ok "$app_port"; then
            step_ok "Backend health check passed"
        else
            step_warn "Backend health check failed"
            show_service_logs "$BACKEND_SERVICE" 15
        fi
    fi

    echo ""
    draw_header "URL Change Complete"
    draw_table "Variable|Value" \
        "APP_BASE_URL|${new_base_url}" \
        "SUB_PANEL_URL|${new_sub_url}" \
        "Panel login|$(panel_login_url "$new_sub_url" "$new_self_signed")"

    press_any_key
}

wizard_view_config() {
    clear
    draw_header "Current Configuration"

    if [[ ! -f "$ENV_FILE" ]]; then
        step_fail "No .env file found"
        press_any_key
        return
    fi

    load_env

    # The panel path is randomly generated at install and shown once —
    # this is where people come back to find it.
    local login_url self_signed
    self_signed=$(stored_self_signed)
    login_url=$(panel_login_url "${SUB_PANEL_URL:-}" "$self_signed")
    echo -e "  ${BOLD}Panel login:${RESET} ${GREEN}${login_url:-(not set)}${RESET}"
    echo -e "  ${BOLD}Username:${RESET}    ${ADMIN_USERNAME:-admin}"
    if [[ "$self_signed" == true ]]; then
        local fingerprint
        fingerprint=$(panel_tls_fingerprint)
        echo -e "  ${BOLD}Certificate:${RESET} ${fingerprint:-${DIM}(panel not running)${RESET}} ${DIM}SHA-256, compare with your browser${RESET}"
    fi
    echo ""

    local rows=()
    local _val

    _val=$(wizard_get_deploy_mode);               rows+=("DEPLOY_MODE|${_val:-${DIM}(unset — docker assumed)${RESET}}")

    rows+=(" | ")

    _val="${APP_ENV:-}";                      rows+=("APP_ENV|${_val}")
    _val="${APP_PORT:-9761}";                  rows+=("APP_PORT|${_val}")
    _val="${APP_BASE_URL:-}";                  rows+=("APP_BASE_URL|${_val}")
    _val="${SUB_PANEL_URL:-}";                 rows+=("SUB_PANEL_URL|${_val}")

    rows+=(" | ")

    _val="${DB_DRIVER:-postgres}";              rows+=("DB_DRIVER|${_val}")
    if [[ "${DB_DRIVER:-postgres}" == "sqlite" ]]; then
        _val="${DB_PATH:-}";                   rows+=("DB_PATH|${_val}")
    else
        _val="${DB_HOST:-}";                   rows+=("DB_HOST|${_val}")
        _val="${DB_PORT:-5432}";               rows+=("DB_PORT|${_val}")
        _val="${DB_USER:-}";                   rows+=("DB_USER|${_val}")
        _val=$(wizard_mask_secret "${DB_PASSWORD:-}" 4); rows+=("DB_PASSWORD|${_val}")
        _val="${DB_NAME:-}";                   rows+=("DB_NAME|${_val}")
    fi

    rows+=(" | ")

    _val="${TELEGRAM_ENABLED:-false}";           rows+=("TELEGRAM_ENABLED|${_val}")
    _val=$(wizard_mask_secret "${TELEGRAM_BOT_TOKEN:-}" 8); rows+=("BOT_TOKEN|${_val}")
    _val="${BOT_MODE:-}";                      rows+=("BOT_MODE|${_val}")
    _val="${ADMIN_IDS:-}";                     rows+=("ADMIN_IDS|${_val}")
    _val="${ADMIN_USERNAME:-}";                rows+=("ADMIN_USERNAME|${_val}")
    _val=$(wizard_mask_secret "${ADMIN_PASSWORD_HASH:-}" 6); rows+=("ADMIN_PASS_HASH|${_val}")

    rows+=(" | ")

    _val=$(wizard_mask_secret "${JWT_SECRET_KEY:-}" 8); rows+=("JWT_SECRET|${_val}")
    _val="${JWT_COOKIE_DOMAIN:-${DIM}(empty)${RESET}}"; rows+=("JWT_COOKIE_DOMAIN|${_val}")
    _val="${JWT_COOKIE_SECURE:-}";             rows+=("JWT_COOKIE_SECURE|${_val}")

    rows+=(" | ")

    _val="${ACME_ENABLED:-false}";               rows+=("ACME_ENABLED|${_val}")
    rows+=("TLS_SELF_SIGNED|${self_signed}")
    _val="${ACME_EMAIL:-${DIM}(none)${RESET}}"; rows+=("ACME_EMAIL|${_val}")
    _val="${ACME_STAGING:-}";                  rows+=("ACME_STAGING|${_val}")
    _val="${METRICS_ENABLED:-}";               rows+=("METRICS_ENABLED|${_val}")

    draw_table "Variable|Value" "${rows[@]}"

    echo ""
    step_info "File: ${ENV_FILE}"
    press_any_key
}

# ──────────────────────────────────────────────────────────────────────────────
# Section 6.11: Setup Wizard — Menu
# ──────────────────────────────────────────────────────────────────────────────

menu_setup_wizard() {
    while true; do
        local choice
        arrow_menu "Setup Wizard" choice \
            "Fresh Install" \
            "Reconfigure" \
            "Update" \
            "Change Ports" \
            "Change URLs" \
            "View Config" \
            "← Back"

        case $choice in
            0) wizard_install ;;
            1) wizard_reconfigure ;;
            2) wizard_update ;;
            3) wizard_change_ports ;;
            4) wizard_change_urls ;;
            5) wizard_view_config ;;
            *) return ;;
        esac
    done
}

# ──────────────────────────────────────────────────────────────────────────────
# Section 7: Service Actions
# ──────────────────────────────────────────────────────────────────────────────

action_start_services() {
    clear
    draw_header "Start Services"
    require_docker || return 0

    step_info "Starting all services..."
    if spinner "Starting containers" _compose_cmd_with_files up -d; then
        step_ok "All services started"
    else
        step_fail "Failed to start services"
    fi

    echo ""
    action_view_status_inline
    press_any_key
}

action_stop_services() {
    clear
    draw_header "Stop Services"
    require_docker || return 0

    if ! confirm_action "Stop all services?"; then
        step_info "Cancelled"
        press_any_key
        return
    fi

    if spinner "Stopping containers" _compose_cmd_with_files down; then
        step_ok "All services stopped"
    else
        step_fail "Failed to stop services"
    fi
    press_any_key
}

action_restart_service() {
    local choice
    if is_sqlite; then
        arrow_menu "Restart Service" choice \
            "All Services" \
            "Backend" \
            "← Back"

        [[ $choice -eq -1 || $choice -eq 2 ]] && return
    else
        arrow_menu "Restart Service" choice \
            "All Services" \
            "Backend" \
            "Database" \
            "← Back"

        [[ $choice -eq -1 || $choice -eq 3 ]] && return
    fi

    clear
    draw_header "Restart Service"
    require_docker || return 0

    local target=""
    if is_sqlite; then
        case $choice in
            0) target="" ;;
            1) target="app" ;;
        esac
    else
        case $choice in
            0) target="" ;;
            1) target="app" ;;
            2) target="postgres" ;;
        esac
    fi

    local label
    [[ -z "$target" ]] && label="all services" || label="$target"

    if spinner "Restarting ${label}" _compose_cmd_with_files restart $target; then
        step_ok "Restarted ${label}"
    else
        step_fail "Failed to restart ${label}"
    fi
    press_any_key
}

action_view_status_inline() {
    require_docker || return 0

    local rows=()
    local format='{{.Names}}|{{.Status}}|{{.Ports}}'

    while IFS='|' read -r name status ports; do
        [[ -z "$name" ]] && continue
        # Color the status
        local colored_status
        if echo "$status" | grep -q "Up"; then
            if echo "$status" | grep -q "(healthy)"; then
                colored_status="${GREEN}● Healthy${RESET}"
            else
                colored_status="${YELLOW}● Up${RESET}"
            fi
        else
            colored_status="${RED}● Down${RESET}"
        fi
        # Shorten ports
        local short_ports
        short_ports=$(echo "$ports" | sed 's/0\.0\.0\.0://g' | sed 's/:::/ /g' | cut -c1-30)
        rows+=("${name}|${colored_status}|${short_ports}")
    done < <(docker ps -a --filter "name=nasnet_panel" --format "$format" 2>/dev/null)

    if [[ ${#rows[@]} -eq 0 ]]; then
        step_warn "No nasnet-panel-linux containers found"
        return
    fi

    draw_table "Container|Status|Ports" "${rows[@]}"
}

action_view_status() {
    clear
    draw_header "Service Status"
    action_view_status_inline
    press_any_key
}

action_view_logs() {
    local choice
    if is_sqlite; then
        arrow_menu "View Logs" choice \
            "Backend  (app)" \
            "All Services" \
            "← Back"

        [[ $choice -eq -1 || $choice -eq 2 ]] && return

        require_docker || return 0

        local target=""
        case $choice in
            0) target="app" ;;
            1) target="" ;;
        esac
    else
        arrow_menu "View Logs" choice \
            "Backend  (app)" \
            "Database (postgres)" \
            "All Services" \
            "← Back"

        [[ $choice -eq -1 || $choice -eq 3 ]] && return

        require_docker || return 0

        local target=""
        case $choice in
            0) target="app" ;;
            1) target="postgres" ;;
            2) target="" ;;
        esac
    fi

    clear
    echo -e "  ${DIM}Streaming logs... Press Ctrl+C to stop${RESET}"
    echo ""
    _compose_cmd_with_files logs --tail=100 -f $target || true
    press_any_key
}

# ──────────────────────────────────────────────────────────────────────────────
# Section 8: Database Actions
# ──────────────────────────────────────────────────────────────────────────────

action_db_backup() {
    clear
    draw_header "Create Database Backup"
    require_db || return 0

    mkdir -p "$BACKUP_DIR"
    local ext="sql"
    local spinner_msg="Running pg_dump"
    if is_sqlite; then
        ext="db"
        spinner_msg="Copying SQLite database"
    fi
    local filename
    filename="backup_$(date +%Y%m%d_%H%M%S).${ext}"
    local filepath="${BACKUP_DIR}/${filename}"

    step_info "Creating backup: ${filename}"

    if spinner "$spinner_msg" pg_dump_to_file "${filepath}"; then
        local size
        size=$(du -h "$filepath" | cut -f1)
        step_ok "Backup created: ${BOLD}${filename}${RESET} (${size})"
    else
        rm -f "$filepath"
        step_fail "Backup failed"
    fi
    press_any_key
}

# A copy of a live SQLite file is torn. sqlite3 makes a whole one; without it
# the panel has to stop for a moment.
copy_sqlite_db() {
    local dir="$1" name="$2"
    if command -v sqlite3 &>/dev/null; then
        # from inside the folder: .backup can't take every path
        (cd "$dir" && pg_dump_to_file "$name") || return 1
        [[ "$(sqlite3 "$dir/$name" 'PRAGMA quick_check;')" == ok ]]
        return
    fi
    _copy_stopped_db "$dir/$name"
}

# backup --output FILE: the database and .env in one private archive.
action_backup_file() {
    local out="$ACTION_FILE" name ext=sql dir pending=false have_db=true size sha steps wal_hint=""
    app_step backup
    if [[ -z "$out" ]]; then step_fail "backup needs --output FILE.tar.gz"; return 1; fi
    if [[ -z "$(installed_deploy)" ]]; then step_fail "The panel isn't installed on this machine"; return 1; fi
    if [[ -s "$out" ]]; then step_fail "${out} already exists"; return 1; fi
    if [[ ! -d "${out%/*}/" ]]; then step_fail "There's no folder ${out%/*}"; return 1; fi

    # beside the result, which may be the one place with room for it
    WORK_DIR=$(umask 077; mktemp -d "${out%/*}/.nasnet-backup.XXXXXX") || { step_fail "Can't write to ${out%/*}"; return 1; }
    dir="$WORK_DIR/nasnet-panel-backup"
    mkdir -m 700 "$dir" || return 1
    if [[ -f "$ENV_FILE" ]]; then
        cp "$ENV_FILE" "$dir/.env" || { step_fail "Couldn't copy the settings"; return 1; }
    fi

    # an install that never finished may have no database yet
    [[ -f "$ENV_FILE" && "${INSTALL_STATUS:-}" != pending ]] || pending=true
    ! is_sqlite || ext=db
    name="backup_$(date +%Y%m%d_%H%M%S).${ext}"
    if is_sqlite && [[ "$(_deploy_mode)" == systemd ]]; then
        if [[ ! -f "$(get_db_path)" ]]; then
            have_db=false
        elif ! run_logged "Copying the database" copy_sqlite_db "$dir" "$name"; then
            step_fail "Couldn't copy the database"
            return 1
        fi
    elif [[ "$pending" == true ]] && ! (require_db) &>/dev/null; then
        have_db=false
    elif ! run_logged "Copying the database" pg_dump_to_file "$dir/$name"; then
        step_fail "Couldn't copy the database"
        return 1
    fi
    [[ ! -s "$dir/$name-wal" ]] || wal_hint=", and $name-wal with it"
    steps="1. Install the panel again.
2. Copy $name to ${BACKUP_DIR}$wal_hint
3. Run \"nasnet\", then Database, Restore Backup."
    if [[ "$have_db" == false ]]; then
        steps="The install never finished, so there's no database in here."
        if [[ "$pending" == false ]]; then step_fail "The panel's database is missing: $(get_db_path)"; return 1; fi
        step_info "This install never finished and has no database; saving its settings only"
        APP_DETAIL="settings only"
    fi
    cat > "$dir/RESTORE.txt" <<RESTORE
nasnet-panel $(installed_version), $(date -u '+%Y-%m-%d %H:%M') UTC

$steps

.env has the old settings and passwords. Keep this archive private.
RESTORE

    chmod -R go= "$dir" || return 1
    if ! run_logged "Writing ${out}" tar -czf "$WORK_DIR/backup.tar.gz" -C "$WORK_DIR" nasnet-panel-backup \
        || ! chmod 600 "$WORK_DIR/backup.tar.gz" || ! mv -f "$WORK_DIR/backup.tar.gz" "$out"; then
        step_fail "Couldn't write ${out}"
        return 1
    fi
    rm -rf "$WORK_DIR"; WORK_DIR=""
    size=$(wc -c < "$out" | tr -d ' ')
    sha=$(sha256sum "$out" | awk '{print $1}')
    step_ok "Backup saved to ${out}"
    app_step_ok
    app_result "\"action\":\"backup\",\"path\":$(json_str "$out"),\"size\":${size},\"sha256\":\"${sha}\""
}

action_db_restore() {
    clear
    draw_header "Restore Database"
    require_db || return 0

    # List available backups
    local backups=()
    if [[ -d "$BACKUP_DIR" ]]; then
        while IFS= read -r -d '' f; do
            backups+=("$(basename "$f")")
        done < <(find "$BACKUP_DIR" \( -name '*.sql' -o -name '*.db' \) -type f -print0 | sort -rz)
    fi

    if [[ ${#backups[@]} -eq 0 ]]; then
        step_warn "No backups found in ${BACKUP_DIR}"
        press_any_key
        return
    fi

    # Add back option
    backups+=("← Back")

    local choice
    arrow_menu "Select backup to restore" choice "${backups[@]}"

    [[ $choice -eq -1 || $choice -eq $(( ${#backups[@]} - 1 )) ]] && return

    local selected="${backups[$choice]}"

    clear
    draw_header "Restore: ${selected}"

    if ! confirm_dangerous "This replaces the current database with the backup." "RESTORE"; then
        step_info "Cancelled"
        press_any_key
        return
    fi

    restore_database "${BACKUP_DIR}/${selected}" || true
    press_any_key
}

# restore FILE [--yes]
action_restore_file() {
    local file="" yes=false arg
    for arg in "$@"; do
        case "$arg" in
            --yes|-y) yes=true ;;
            -*) step_fail "Unknown option: $arg"; return 1 ;;
            *) file="$arg" ;;
        esac
    done
    [[ -n "$file" ]] || { step_fail "Which backup? Run: $(tool_command) restore FILE"; return 1; }
    [[ -f "$ENV_FILE" ]] || { step_fail "No panel is installed here"; return 1; }
    require_db || return 1
    if ! $yes && ! confirm_dangerous "This replaces the current database with the backup." "RESTORE"; then
        step_info "Cancelled"
        return 1
    fi
    restore_database "$file"
}

action_db_wipe() {
    clear
    draw_header "Wipe Database"
    require_db || return 0

    echo -e "  ${RED}${BOLD}This will permanently destroy ALL data!${RESET}"
    if is_sqlite; then
        echo -e "  ${DIM}This deletes the SQLite database file.${RESET}"
    else
        echo -e "  ${DIM}This drops and recreates the public schema.${RESET}"
    fi
    echo -e "  ${DIM}The application will recreate tables on restart.${RESET}"
    echo ""

    if ! confirm_dangerous "Permanently wipe all database data?" "WIPE-ALL-DATA"; then
        step_info "Cancelled"
        press_any_key
        return
    fi

    # Safety backup
    mkdir -p "$BACKUP_DIR"
    local safety_ext="sql"
    is_sqlite && safety_ext="db"
    local safety
    safety="pre_wipe_$(date +%Y%m%d_%H%M%S).${safety_ext}"

    step_info "Creating safety backup before wipe..."
    if spinner "Safety backup" pg_dump_to_file "${BACKUP_DIR}/${safety}"; then
        step_ok "Safety backup: ${safety}"
    else
        step_fail "Safety backup failed - aborting"
        press_any_key
        return
    fi

    step_info "Wiping database..."
    if is_sqlite; then
        if [[ "$(_deploy_mode)" == "systemd" ]]; then
            rm -f "$(get_db_path)"
        else
            docker exec "$CONTAINER_BACKEND" rm -f "$(get_db_path)"
        fi
        step_ok "Database wiped"
        step_info "Safety backup: ${safety}"
        echo ""
        step_warn "Restart the backend to recreate tables"
    else
        if psql_exec -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;" &>/dev/null; then
            step_ok "Database wiped"
            step_info "Safety backup: ${safety}"
            echo ""
            step_warn "Restart the backend to recreate tables"
        else
            step_fail "Wipe failed"
        fi
    fi
    press_any_key
}

action_db_shell() {
    clear
    draw_header "Database Shell"
    require_db || return 0

    if is_sqlite; then
        echo -e "  ${DIM}Entering sqlite3 session... Type .quit to exit${RESET}"
        echo ""
        if [[ "$(_deploy_mode)" == "systemd" ]]; then
            sqlite3 "$(get_db_path)" || true
        else
            docker exec -it "$CONTAINER_BACKEND" sqlite3 "$(get_db_path)" || true
        fi
    else
        echo -e "  ${DIM}Entering psql session... Type \\q to exit${RESET}"
        echo ""
        if [[ "$(_deploy_mode)" == "systemd" ]]; then
            PGPASSWORD="$(get_db_password)" psql \
                -h "$(get_db_host)" \
                -U "$(get_db_user)" \
                -d "$(get_db_name)" || true
        else
            docker exec -it "$CONTAINER_DB" psql \
                -U "$(get_db_user)" \
                -d "$(get_db_name)" || true
        fi
    fi
    press_any_key
}

action_db_list_backups() {
    clear
    draw_header "Database Backups"

    if [[ ! -d "$BACKUP_DIR" ]]; then
        step_warn "Backup directory does not exist: ${BACKUP_DIR}"
        press_any_key
        return
    fi

    local rows=()
    local total_size=0

    while IFS= read -r f; do
        [[ -z "$f" ]] && continue
        local name
        name=$(basename "$f")
        local size_bytes
        size_bytes=$(stat -f%z "$f" 2>/dev/null || stat -c%s "$f" 2>/dev/null || echo "0")
        local size_human
        size_human=$(du -h "$f" | cut -f1)
        local mtime
        mtime=$(stat -f "%Sm" -t "%Y-%m-%d %H:%M" "$f" 2>/dev/null || date -r "$f" "+%Y-%m-%d %H:%M" 2>/dev/null || echo "unknown")
        rows+=("${name}|${size_human}|${mtime}")
        total_size=$(( total_size + size_bytes ))
    done < <(find "$BACKUP_DIR" \( -name '*.sql' -o -name '*.db' \) -type f | sort -r)

    if [[ ${#rows[@]} -eq 0 ]]; then
        step_warn "No backups found"
    else
        draw_table "Filename|Size|Date" "${rows[@]}"
        echo ""
        local total_human
        total_human=$(echo "$total_size" | awk '{
            if ($1 >= 1073741824) printf "%.1f GB", $1/1073741824
            else if ($1 >= 1048576) printf "%.1f MB", $1/1048576
            else if ($1 >= 1024) printf "%.1f KB", $1/1024
            else printf "%d B", $1
        }')
        step_info "${#rows[@]} backup(s), total: ${total_human}"
    fi
    press_any_key
}

# ──────────────────────────────────────────────────────────────────────────────
# Section 9: Monitoring Actions
# ──────────────────────────────────────────────────────────────────────────────

action_health_check() {
    clear
    draw_header "Health Check"

    local rows=()
    local deploy_mode
    deploy_mode=$(_deploy_mode)
    local app_port
    app_port=$(get_app_port)

    # Check Backend API
    local api_status
    if _health_ok "$app_port"; then
        api_status="${GREEN}● Healthy${RESET}"
    else
        api_status="${RED}● Unreachable${RESET}"
    fi
    local api_scheme=http
    [[ -n "$(panel_tls_fingerprint "$app_port")" ]] && api_scheme=https
    rows+=("Backend API|${api_scheme}://localhost:${app_port}|${api_status}")

    # Check Database (mode-aware, driver-aware)
    local db_status
    if is_sqlite; then
        if [[ "$deploy_mode" == "systemd" ]]; then
            if [[ -f "$(get_db_path)" ]]; then
                db_status="${GREEN}● Ready${RESET}"
            else
                db_status="${YELLOW}● No DB file${RESET}"
            fi
            rows+=("Database|SQLite ($(get_db_path))|${db_status}")
        else
            if docker ps --format '{{.Names}}' 2>/dev/null | grep -q "^${CONTAINER_BACKEND}$"; then
                db_status="${GREEN}● Ready${RESET}"
            else
                db_status="${RED}● Container down${RESET}"
            fi
            rows+=("Database|SQLite (embedded)|${db_status}")
        fi
    else
        if [[ "$deploy_mode" == "systemd" ]]; then
            if PGPASSWORD="$(get_db_password)" pg_isready -h "$(get_db_host)" -U "$(get_db_user)" &>/dev/null; then
                db_status="${GREEN}● Ready${RESET}"
            else
                db_status="${RED}● Unreachable${RESET}"
            fi
            rows+=("Database|PostgreSQL (local)|${db_status}")
        else
            if docker exec "$CONTAINER_DB" pg_isready -U "$(get_db_user)" &>/dev/null; then
                db_status="${GREEN}● Ready${RESET}"
            else
                db_status="${RED}● Unreachable${RESET}"
            fi
            rows+=("Database|${CONTAINER_DB}|${db_status}")
        fi
    fi

    # Infrastructure status (mode-aware)
    if [[ "$deploy_mode" == "systemd" ]]; then
        local be_status be_colored
        be_status=$(systemctl is-active "$BACKEND_SERVICE" 2>/dev/null || echo "inactive")
        [[ "$be_status" == "active" ]] && be_colored="${GREEN}● Running${RESET}" || be_colored="${RED}● ${be_status}${RESET}"
        rows+=("${BACKEND_SERVICE}|systemd|${be_colored}")
    else
        local docker_status
        if is_docker_running; then
            docker_status="${GREEN}● Running${RESET}"
        else
            docker_status="${RED}● Not running${RESET}"
        fi
        rows+=("Docker|daemon|${docker_status}")
    fi

    draw_table "Service|Endpoint|Status" "${rows[@]}"
    press_any_key
}

action_system_info() {
    clear
    draw_header "System Info"

    local rows=()
    local deploy_mode
    deploy_mode=$(_deploy_mode)

    # Runtime info (mode-aware)
    if [[ "$deploy_mode" == "docker" ]]; then
        local docker_ver compose_ver
        docker_ver=$(docker version --format '{{.Server.Version}}' 2>/dev/null || echo "N/A")
        compose_ver=$(docker compose version --short 2>/dev/null || docker-compose version --short 2>/dev/null || echo "N/A")
        rows+=("Deploy Mode|Docker")
        rows+=("Docker|${docker_ver}")
        rows+=("Docker Compose|${compose_ver}")
    else
        local go_ver node_ver
        go_ver=$(go version 2>/dev/null | awk '{print $3}' || echo "N/A")
        node_ver=$(node --version 2>/dev/null || echo "N/A")
        rows+=("Deploy Mode|Systemd (bare-metal)")
        rows+=("Go|${go_ver}")
        rows+=("Node.js|${node_ver}")
        rows+=("Install Dir|${INSTALL_DIR}")
    fi

    # Database info (driver-aware)
    if is_sqlite; then
        rows+=("Database|SQLite")
        local db_path
        db_path="$(get_db_path)"
        if [[ "$deploy_mode" == "systemd" && -f "$db_path" ]]; then
            local db_size
            db_size=$(du -h "$db_path" 2>/dev/null | cut -f1 || echo "N/A")
            rows+=("Database Size|${db_size}")
        elif [[ "$deploy_mode" == "docker" ]]; then
            local db_size
            db_size=$(docker exec "$CONTAINER_BACKEND" du -h "$db_path" 2>/dev/null | cut -f1 || echo "N/A")
            rows+=("Database Size|${db_size}")
        fi
    else
        local pg_ver db_size
        pg_ver=$(psql_exec -tAc "SELECT version();" 2>/dev/null | head -1 | cut -d' ' -f1-2 || echo "N/A")
        rows+=("PostgreSQL|${pg_ver}")

        db_size=$(psql_exec -tAc "SELECT pg_size_pretty(pg_database_size(current_database()));" 2>/dev/null || echo "N/A")
        rows+=("Database Size|${db_size}")

        # Table row counts (mode-aware via psql_exec)
        local table_counts
        table_counts=$(psql_exec -tAc "
            SELECT string_agg(tablename || ': ' || cnt::text, ', ')
            FROM (
                SELECT tablename, (xpath('/row/cnt/text()', xml_count))[1]::text::int AS cnt
                FROM (
                    SELECT tablename, query_to_xml('SELECT count(*) AS cnt FROM ' || quote_ident(tablename), false, false, '') AS xml_count
                    FROM pg_tables
                    WHERE schemaname = 'public'
                    ORDER BY tablename
                ) t
            ) s;" 2>/dev/null || echo "N/A")
        if [[ "$table_counts" != "N/A" && -n "$table_counts" ]]; then
            rows+=("Table Rows|${table_counts:0:60}...")
        fi
    fi

    # Git info
    local git_ver git_branch
    git_ver=$(cd "$PROJECT_DIR" && git describe --tags --always --dirty 2>/dev/null || echo "N/A")
    git_branch=$(cd "$PROJECT_DIR" && git branch --show-current 2>/dev/null || echo "N/A")
    rows+=("Git Version|${git_ver} (${git_branch})")

    # System uptime
    local sys_uptime
    sys_uptime=$(uptime | sed 's/.*up //' | sed 's/,.*load.*//' | xargs)
    rows+=("System Uptime|${sys_uptime}")

    draw_table "Component|Value" "${rows[@]}"
    press_any_key
}

action_disk_usage() {
    clear
    draw_header "Disk Usage"

    local rows=()
    local deploy_mode
    deploy_mode=$(_deploy_mode)

    if [[ "$deploy_mode" == "systemd" ]]; then
        # Install directory
        if [[ -d "$INSTALL_DIR" ]]; then
            local install_size
            install_size=$(du -sh "$INSTALL_DIR" 2>/dev/null | cut -f1)
            rows+=("${INSTALL_DIR}/|${install_size}")
        fi

        # Binary size
        if [[ -f "$INSTALL_DIR/bin/nasnet-panel" ]]; then
            local bin_size
            bin_size=$(du -h "$INSTALL_DIR/bin/nasnet-panel" 2>/dev/null | cut -f1)
            rows+=("Backend binary|${bin_size}")
        fi

        # Database data
        if is_sqlite; then
            if [[ -f "$(get_db_path)" ]]; then
                local sqlite_size
                sqlite_size=$(du -h "$(get_db_path)" 2>/dev/null | cut -f1)
                rows+=("SQLite database|${sqlite_size}")
            fi
        else
            local pg_data
            pg_data=$(sudo du -sh /var/lib/postgresql 2>/dev/null | cut -f1 || echo "")
            [[ -n "$pg_data" ]] && rows+=("PostgreSQL data|${pg_data}")
        fi
    else
        # Data directory
        if [[ -d "$PROJECT_DIR/data" ]]; then
            local data_size
            data_size=$(du -sh "$PROJECT_DIR/data" 2>/dev/null | cut -f1)
            rows+=("data/|${data_size}")
        fi
    fi

    # Backups (works for both)
    if [[ -d "$BACKUP_DIR" ]]; then
        local backup_size backup_count
        backup_size=$(du -sh "$BACKUP_DIR" 2>/dev/null | cut -f1)
        backup_count=$(find "$BACKUP_DIR" \( -name '*.sql' -o -name '*.db' \) -type f 2>/dev/null | wc -l | xargs)
        rows+=("Backups|${backup_size} (${backup_count} files)")
    fi

    if [[ "$deploy_mode" == "docker" ]]; then
        # Docker volumes
        local vol_pg
        vol_pg=$(docker system df -v 2>/dev/null | grep "nasnet.*postgres_data" | awk '{print $4}' | head -1)
        [[ -n "$vol_pg" ]] && rows+=("Docker: postgres_data|${vol_pg}")

        local vol_acme
        vol_acme=$(docker system df -v 2>/dev/null | grep "nasnet.*acme_data" | awk '{print $4}' | head -1)
        [[ -n "$vol_acme" ]] && rows+=("Docker: acme_data|${vol_acme}")

        # Docker images
        local img_total
        img_total=$(docker images --filter "reference=*nasnet*" --filter "reference=${PANEL_IMAGE}" --format '{{.Repository}}:{{.Tag}} {{.Size}}' 2>/dev/null | head -5)
        if [[ -n "$img_total" ]]; then
            while IFS= read -r line; do
                [[ -n "$line" ]] && rows+=("Image: $(echo "$line" | awk '{print $1}')|$(echo "$line" | awk '{print $2}')")
            done <<< "$img_total"
        fi

        # Docker total disk usage
        local docker_total
        docker_total=$(docker system df --format '{{.Type}}\t{{.Size}}' 2>/dev/null)
        if [[ -n "$docker_total" ]]; then
            while IFS=$'\t' read -r dtype dsize; do
                rows+=("Docker ${dtype}|${dsize}")
            done <<< "$docker_total"
        fi
    fi

    if [[ ${#rows[@]} -gt 0 ]]; then
        draw_table "Path / Resource|Size" "${rows[@]}"
    else
        step_warn "Could not determine disk usage"
    fi
    press_any_key
}

# ──────────────────────────────────────────────────────────────────────────────
# Section 11: Security Actions
# ──────────────────────────────────────────────────────────────────────────────

# Login checks the admin_password_hash setting on every request and only falls
# back to ADMIN_PASSWORD_HASH (read once at startup), so a reset writes the
# setting. The panel binary owns that schema; raw SQL covers older binaries.
# Prints the error and returns 1 on failure, 3 if the database was never created.
admin_password_store_db() {
    local hash="$1" output="" status=0 db_path=""
    if [[ "$(_deploy_mode)" == "docker" ]]; then
        if ! docker ps --format '{{.Names}}' 2>/dev/null | grep -qx "$CONTAINER_BACKEND"; then
            echo "The panel container (${CONTAINER_BACKEND}) is not running; start it and retry"
            return 1
        fi
        output=$(docker exec -i "$CONTAINER_BACKEND" ./main set-admin-password-hash <<< "$hash" 2>&1) || status=$?
    elif [[ ! -x "$BACKEND_BINARY" ]]; then
        admin_password_store_sql "$hash"
        return
    elif is_sqlite; then
        db_path=$(get_db_path)
        [[ -f "$db_path" ]] || return 3
        if [[ -w "$db_path" && -w "$(dirname "$db_path")" ]]; then
            output=$(cd "$INSTALL_DIR" && DB_DRIVER=sqlite DB_PATH="$db_path" \
                "$BACKEND_BINARY" set-admin-password-hash <<< "$hash" 2>&1) || status=$?
        else
            output=$(cd "$INSTALL_DIR" && sudo env DB_DRIVER=sqlite DB_PATH="$db_path" \
                "$BACKEND_BINARY" set-admin-password-hash <<< "$hash" 2>&1) || status=$?
        fi
    else
        # Env assignments, not arguments, so the DB password stays out of ps.
        output=$(cd "$INSTALL_DIR" && DB_DRIVER=postgres DB_HOST="$(get_db_host)" DB_PORT="$(get_db_port)" \
            DB_USER="$(get_db_user)" DB_PASSWORD="$(get_db_password)" DB_NAME="$(get_db_name)" \
            DB_SSL_MODE="${DB_SSL_MODE:-disable}" "$BACKEND_BINARY" set-admin-password-hash <<< "$hash" 2>&1) || status=$?
    fi
    if [[ $status -ne 0 && "$output" == *'unknown command'* ]]; then
        admin_password_store_sql "$hash"
        return
    fi
    [[ $status -eq 0 || $status -eq 3 ]] || echo "${output##*$'\n'}"
    return "$status"
}

# Same row as the panel's change-password. Both Postgres and SQLite 3.24+ take
# this upsert; sqlite3 wants the SQL as an argument (it has no -c option).
admin_password_store_sql() {
    local hash="$1" output="" status=0 db_path="" sql
    sql="INSERT INTO settings (\"key\", \"value\", \"type\", category, description, label)"
    sql+=" VALUES ('admin_password_hash', '${hash}', 'string', 'admin', 'Hashed admin password (managed by change-password)', 'Admin Password Hash')"
    sql+=" ON CONFLICT (\"key\") DO UPDATE SET \"value\" = excluded.\"value\";"
    if is_sqlite && [[ "$(_deploy_mode)" == "systemd" ]]; then
        db_path=$(get_db_path)
        [[ -f "$db_path" ]] || return 3
        if ! command -v sqlite3 &>/dev/null; then
            echo "sqlite3 is not installed (apt install sqlite3), and this panel binary is too old to do it itself"
            return 1
        fi
        if [[ -w "$db_path" && -w "$(dirname "$db_path")" ]]; then
            output=$(sqlite3 -bail "$db_path" "$sql" 2>&1) || status=$?
        else
            output=$(sudo sqlite3 -bail "$db_path" "$sql" 2>&1) || status=$?
        fi
    elif is_sqlite; then
        output=$(psql_exec -bail "$sql" 2>&1) || status=$?
    else
        output=$(psql_exec -v ON_ERROR_STOP=1 -q -c "$sql" 2>&1) || status=$?
    fi
    if [[ $status -ne 0 && ( "$output" == *'no such table: settings'* || "$output" == *'relation "settings" does not exist'* ) ]]; then
        return 3
    fi
    [[ $status -eq 0 ]] || echo "${output##*$'\n'}"
    return "$status"
}

# Keep .env in step with the database so a restart or a fresh database agrees.
# Single quotes stop `source` and Compose from expanding the hash's $ signs.
_env_set_admin_password_hash() { _env_set_line ADMIN_PASSWORD_HASH "'$1'"; }

# Replaces KEY's line in .env, or appends it.
_env_set_line() {
    local key="$1" value="$2" env_tmp
    [[ -f "$ENV_FILE" ]] || return 0
    env_tmp=$(mktemp) || return 1
    awk -v key="$key" -v line="${key}=${value}" '
        index($0, key "=") == 1 { if (!done) print line; done = 1; next }
        { print }
        END { if (!done) print line }' "$ENV_FILE" > "$env_tmp" || { rm -f "$env_tmp"; return 1; }
    # cp onto an existing file keeps its owner and 600 mode.
    if [[ -w "$ENV_FILE" ]]; then
        cp "$env_tmp" "$ENV_FILE" || { rm -f "$env_tmp"; return 1; }
    else
        sudo cp "$env_tmp" "$ENV_FILE" || { rm -f "$env_tmp"; return 1; }
    fi
    rm -f "$env_tmp"
}

action_reset_admin_password() {
    clear
    draw_header "Reset Admin Password"

    local password="" password2="" hash="" store_error="" store_status=0
    local bcrypt_pattern='^\$2[abxy]?\$[0-9]{2}\$[./A-Za-z0-9]{53}$'
    local credentials_file="$INSTALL_DIR/admin-credentials.env"
    while true; do
        echo -ne "  ${CYAN}New password (at least 6 characters): ${RESET}"
        if ! wizard_read_masked password; then
            step_info "Cancelled; the password was not changed"; press_any_key; return 0
        fi
        if [[ ${#password} -lt 6 ]]; then
            step_fail "Password must be at least 6 characters — try again"
            continue
        fi
        echo -ne "  ${CYAN}Confirm password: ${RESET}"
        if ! wizard_read_masked password2; then
            step_info "Cancelled; the password was not changed"; press_any_key; return 0
        fi
        if [[ "$password" != "$password2" ]]; then
            step_fail "Passwords do not match — try again"
            continue
        fi
        break
    done

    hash=$(wizard_gen_bcrypt "$password") || hash=""
    if [[ ! "$hash" =~ $bcrypt_pattern ]]; then
        step_fail "Could not hash the password; install apache2-utils (htpasswd) and retry"
        press_any_key
        return 0
    fi

    store_error=$(admin_password_store_db "$hash") || store_status=$?
    if [[ $store_status -ne 0 && $store_status -ne 3 ]]; then
        step_fail "Could not save the new password in the panel database: ${store_error:-unknown error}"
        step_info "The password was not changed"
        press_any_key
        return 0
    fi
    if ! _env_set_admin_password_hash "$hash" || ! _sync_env_to_install_dir; then
        if [[ $store_status -eq 3 ]]; then
            step_fail "Could not write ADMIN_PASSWORD_HASH to ${ENV_FILE}; the password was not changed"
            press_any_key
            return 0
        fi
        step_warn "Could not update ADMIN_PASSWORD_HASH in ${ENV_FILE}; the panel uses the new password anyway"
    fi
    # A generated password saved at install time no longer works.
    if [[ -f "$credentials_file" ]] && { rm -f "$credentials_file" 2>/dev/null || sudo rm -f "$credentials_file"; }; then
        step_info "Removed the outdated generated login details (${credentials_file})"
    fi

    echo ""
    if [[ $store_status -eq 3 ]]; then
        step_ok "Password saved. The panel database is not created yet; the panel uses it when it starts"
    else
        step_ok "Password changed. It works now, no restart needed"
    fi
    step_info "Username: ${ADMIN_USERNAME:-admin}"
    press_any_key
}

# ──────────────────────────────────────────────────────────────────────────────
# Section 12: Maintenance Actions
# ──────────────────────────────────────────────────────────────────────────────

action_clean_docker_logs() {
    clear
    draw_header "Clean Docker Logs"
    require_docker || return 0

    step_info "Current Docker log sizes:"
    echo ""

    local total_before=0
    local rows=()

    for container in "$CONTAINER_BACKEND" "$CONTAINER_DB"; do
        local log_path
        log_path=$(docker inspect --format='{{.LogPath}}' "$container" 2>/dev/null || echo "")
        if [[ -n "$log_path" && -f "$log_path" ]]; then
            local size
            size=$(du -h "$log_path" 2>/dev/null | cut -f1)
            local size_bytes
            size_bytes=$(stat -f%z "$log_path" 2>/dev/null || stat -c%s "$log_path" 2>/dev/null || echo "0")
            total_before=$(( total_before + size_bytes ))
            rows+=("${container}|${size}")
        else
            rows+=("${container}|${DIM}No log file${RESET}")
        fi
    done

    draw_table "Container|Log Size" "${rows[@]}"

    if [[ $total_before -eq 0 ]]; then
        step_info "No logs to clean"
        press_any_key
        return
    fi

    if ! confirm_action "Truncate all container logs?"; then
        step_info "Cancelled"
        press_any_key
        return
    fi

    for container in "$CONTAINER_BACKEND" "$CONTAINER_DB"; do
        local log_path
        log_path=$(docker inspect --format='{{.LogPath}}' "$container" 2>/dev/null || echo "")
        if [[ -n "$log_path" && -f "$log_path" ]]; then
            if sudo truncate -s 0 "$log_path" 2>/dev/null || truncate -s 0 "$log_path" 2>/dev/null; then
                step_ok "Truncated logs for ${container}"
            else
                step_fail "Failed to truncate ${container} (may need sudo)"
            fi
        fi
    done

    local total_human
    total_human=$(echo "$total_before" | awk '{
        if ($1 >= 1073741824) printf "%.1f GB", $1/1073741824
        else if ($1 >= 1048576) printf "%.1f MB", $1/1048576
        else if ($1 >= 1024) printf "%.1f KB", $1/1024
        else printf "%d B", $1
    }')
    echo ""
    step_ok "Space reclaimed: ~${total_human}"
    press_any_key
}

action_clean_old_backups() {
    clear
    draw_header "Clean Old Backups"

    if [[ ! -d "$BACKUP_DIR" ]]; then
        step_warn "No backup directory found"
        press_any_key
        return
    fi

    local backups=()
    while IFS= read -r f; do
        [[ -n "$f" ]] && backups+=("$f")
    done < <(find "$BACKUP_DIR" \( -name '*.sql' -o -name '*.db' \) -type f | sort -r)

    local count=${#backups[@]}
    if [[ $count -eq 0 ]]; then
        step_info "No backups found"
        press_any_key
        return
    fi

    step_info "Found ${count} backup(s)"
    echo -ne "  ${CYAN}How many to keep? ${RESET}[10]: "
    read -r keep
    keep="${keep:-10}"

    if ! [[ "$keep" =~ ^[0-9]+$ ]]; then
        step_fail "Invalid number"
        press_any_key
        return
    fi

    if (( count <= keep )); then
        step_info "Only ${count} backups exist, keeping all"
        press_any_key
        return
    fi

    local to_delete=$(( count - keep ))
    echo ""
    step_info "Will delete ${to_delete} oldest backup(s):"

    # Show what will be deleted (oldest first = end of sorted list)
    for (( i=keep; i<count; i++ )); do
        local name
        name=$(basename "${backups[$i]}")
        local size
        size=$(du -h "${backups[$i]}" | cut -f1)
        echo -e "    ${RED}✘${RESET} ${name} (${size})"
    done

    if ! confirm_action "Delete these ${to_delete} backup(s)?"; then
        step_info "Cancelled"
        press_any_key
        return
    fi

    local deleted=0
    for (( i=keep; i<count; i++ )); do
        if rm -f "${backups[$i]}"; then
            deleted=$(( deleted + 1 ))
        fi
    done

    step_ok "Deleted ${deleted} backup(s)"
    press_any_key
}

action_docker_prune() {
    clear
    draw_header "Docker Prune"
    require_docker || return 0

    step_info "Reclaimable space estimate:"
    echo ""

    docker system df 2>/dev/null || true

    echo ""
    if ! confirm_action "Run docker system prune (removes unused images, networks, build cache)?"; then
        step_info "Cancelled"
        press_any_key
        return
    fi

    echo ""
    if spinner "Pruning Docker" docker system prune -f; then
        step_ok "Docker prune complete"
    else
        step_fail "Prune failed"
    fi

    echo ""
    step_info "Updated disk usage:"
    docker system df 2>/dev/null || true
    press_any_key
}

action_clean_journal_logs() {
    clear
    draw_header "Clean Journal Logs"

    if ! command -v journalctl &>/dev/null; then
        step_fail "journalctl not found"
        press_any_key
        return
    fi

    local total_size
    total_size=$(journalctl --disk-usage 2>/dev/null | awk '{print $NF}' || echo "unknown")
    step_info "Total journal usage: ${BOLD}${total_size}${RESET}"

    local rows=()
    local be_size
    be_size=$(journalctl -u "$BACKEND_SERVICE" --disk-usage 2>/dev/null | awk '{print $NF}' || echo "N/A")
    rows+=("${BACKEND_SERVICE}|${be_size}")
    draw_table "Service|Log Size" "${rows[@]}"

    echo ""
    if ! confirm_action "Vacuum journal logs (keep last 7 days)?"; then
        step_info "Cancelled"
        press_any_key
        return
    fi

    if sudo journalctl --vacuum-time=7d 2>/dev/null; then
        step_ok "Journal logs vacuumed (kept last 7 days)"
    else
        step_fail "Failed to vacuum journal logs"
    fi

    local new_size
    new_size=$(journalctl --disk-usage 2>/dev/null | awk '{print $NF}' || echo "unknown")
    step_info "Journal usage now: ${BOLD}${new_size}${RESET}"
    press_any_key
}

# ──────────────────────────────────────────────────────────────────────────────
# Section 12.5: Uninstall Actions
# ──────────────────────────────────────────────────────────────────────────────

# Starts this script again as root: only root reads the saved copies.
run_as_root() {
    [[ $EUID -ne 0 ]] || return 0
    command -v sudo &>/dev/null || { step_fail "Run this as root"; return 1; }
    local self="$SCRIPT_DIR/${BASH_SOURCE[0]##*/}"
    if [[ ! -f "$self" ]]; then
        self="$(mktemp -d)/nasnet-tool.sh"
        fetch_self "$self" || return 1
    fi
    exec sudo bash "$self" "$@"
}

_container_exists() { docker inspect "$CONTAINER_BACKEND" &>/dev/null; }

# Only a folder save_copy made.
remove_saved_copy() {
    [[ "$1" == "$SAVED_COPIES_DIR"/[0-9]*_[0-9]* && "$1" != *..* && "$1" != "$SAVED_COPIES_DIR"/*/* && -d "$1" && ! -L "$1" ]] || return 1
    rm -rf -- "$1"
}

remove_install_dir() {
    [[ "$INSTALL_DIR" == /*/*/* && "$INSTALL_DIR" != *..* && ! -L "$INSTALL_DIR" ]] || { step_fail "Not removing ${INSTALL_DIR}"; return 1; }
    sudo rm -rf -- "$INSTALL_DIR" && step_ok "Removed ${INSTALL_DIR}"
}

# Saves what a new install needs to carry on from here: database, .env,
# certificates and backups. The panel must be stopped. Sets SAVED_COPY.
SAVED_COPY=""
save_copy() {
    local dir
    SAVED_COPY=""
    mkdir -p "$SAVED_COPIES_DIR" && chmod 700 "$SAVED_COPIES_DIR" || return 1
    dir="$SAVED_COPIES_DIR/$(date +%Y%m%d_%H%M%S)"
    mkdir -m 700 "$dir" || return 1
    step_info "Saving your data to ${dir}..."
    if _save_into "$dir"; then
        SAVED_COPY="$dir"
        step_ok "Your data is saved"
        return 0
    fi
    remove_saved_copy "$dir" || true
    return 1
}

_save_into() {
    local dir="$1" root="$INSTALL_DIR/data" db file status=0 have=true problem
    mkdir -m 700 "$dir/data" || return 1
    [[ ! -f "$ENV_FILE" ]] || install -m 600 "$ENV_FILE" "$dir/.env" || return 1
    [[ ! -f "$INSTALL_DIR/admin-credentials.env" ]] || install -m 600 "$INSTALL_DIR/admin-credentials.env" "$dir/" || return 1

    if [[ "$(_deploy_mode)" == "systemd" ]]; then
        [[ -d "$root" ]] || have=false
        for file in "${TLS_CERT_FILE:-}" "${TLS_KEY_FILE:-}" "$(_stored_setting tls_cert_file || true)" "$(_stored_setting tls_key_file || true)"; do
            # files elsewhere aren't removed; the ones in data/ are saved below
            [[ -f "$file" && "$file" == "$INSTALL_DIR"/* && "$file" != "$INSTALL_DIR"/data/* && "$file" != *..* ]] || continue
            file="${file#"$INSTALL_DIR"/}"
            mkdir -p "$dir/files/$(dirname "$file")" && cp -p "$INSTALL_DIR/$file" "$dir/files/$file" || return 1
        done
    else
        root=/app/data
        if ! _container_exists; then
            have=false
            if docker volume ls -q | grep -qxE "$(_docker_project_name)_(sqlite|postgres|acme|backups)_data"; then
                step_fail "The panel's container is gone, but its data isn't. Start it again with: docker compose up -d"
                return 1
            fi
        fi
    fi
    db=$(get_db_path)
    if $have; then
        _panel_files_sh 'cd "$1" && exec tar -cf - --exclude="./$2" --exclude="./$2-*" .' "$root" "$(basename "$db")" \
            | tar -xpf - -C "$dir/data" || return 1
    fi
    if [[ "$(_deploy_mode)" != "systemd" && -d "$BACKUP_DIR" ]]; then
        mkdir -p "$dir/data/backups" && cp -Rp "$BACKUP_DIR/." "$dir/data/backups/" || return 1
    fi

    if is_sqlite; then
        file="$dir/database.db"
        if [[ "$(_deploy_mode)" == "systemd" || "$have" == true ]]; then
            _panel_files_sh '[ -e "$1" ] || exit 3
                command -v sqlite3 >/dev/null || exit 4
                t=$(mktemp -d) || exit 1
                sqlite3 "$1" ".backup $t/copy" && cat "$t/copy"; s=$?
                rm -rf "$t"; exit $s' "$db" > "$file" || status=$?
        else
            status=3
        fi
        if [[ $status -eq 4 ]]; then
            status=0
            cp -p "$db" "$file" || return 1
            for problem in -wal -shm; do [[ ! -e "$db$problem" ]] || cp -p "$db$problem" "$file$problem" || return 1; done
        fi
    else
        file="$dir/database.sql"
        if [[ "$(_deploy_mode)" == "systemd" || "$have" == true ]]; then
            _database_up || { step_fail "PostgreSQL doesn't answer"; return 1; }
            pg_dump_exec > "$file" || return 1
        else
            status=3
        fi
    fi
    if [[ $status -eq 3 ]]; then
        # an install that never got as far as a database
        rm -f "$file"
        step_warn "There is no database to save"
    elif [[ $status -ne 0 ]]; then
        return 1
    else
        chmod 600 "$dir"/database.*
        problem=$(backup_problem "$file")
        [[ -z "$problem" ]] || { step_fail "The saved database can't be used: ${problem}"; return 1; }
    fi
    # written last: a folder without it is unfinished
    printf 'saved=%s\nversion=%s\ndeploy=%s\ndatabase=%s\n' "$(date '+%Y-%m-%d %H:%M')" \
        "$(cat "$INSTALL_DIR/.version" 2>/dev/null || true)" "$(_deploy_mode)" "$(get_db_driver)" > "$dir/copy.info" || return 1
    sync
}

_database_up() {
    local i
    if [[ "$(_deploy_mode)" == "systemd" ]]; then
        PGPASSWORD="$(get_db_password)" _pg_tool pg_isready -q -h "$(get_db_host)" -p "$(get_db_port)"
        return
    fi
    _compose_cmd_with_files up -d postgres &>/dev/null || return 1
    for i in $(seq 1 30); do
        ! docker exec "$CONTAINER_DB" pg_isready -q -U "$(get_db_user)" 2>/dev/null || return 0
        sleep 1
    done
    return 1
}

# The database an uninstall leaves behind: on this machine's own PostgreSQL, or
# a SQLite file outside the install directory.
_local_postgres() {
    [[ "$(_deploy_mode)" == "systemd" ]] && ! is_sqlite && [[ "$(get_db_host)" == localhost || "$(get_db_host)" == 127.0.0.1 ]]
}
_drop_database() {
    local name user db
    if is_sqlite; then
        db=$(get_db_path)
        [[ "$(_deploy_mode)" != "systemd" || ! -f "$db" ]] || rm -f -- "$db" "$db-wal" "$db-shm"
        return 0
    fi
    _local_postgres || return 0
    name=$(get_db_name); user=$(get_db_user)
    [[ "$name" =~ ^[a-zA-Z_][a-zA-Z0-9_]*$ && "$user" =~ ^[a-zA-Z_][a-zA-Z0-9_]*$ ]] || { step_fail "Couldn't drop the PostgreSQL database"; return 1; }
    if (cd / && sudo -u postgres "$(command -v psql || echo "$PGSQL_INSTALL_DIR/bin/psql")" -p "$(get_db_port)" -c "DROP DATABASE IF EXISTS ${name};") &>/dev/null; then
        step_ok "PostgreSQL database dropped"
    else
        step_fail "Couldn't drop the PostgreSQL database ${name}"
        return 1
    fi
    [[ "$user" == postgres ]] || (cd / && sudo -u postgres "$(command -v psql || echo "$PGSQL_INSTALL_DIR/bin/psql")" -p "$(get_db_port)" -c "DROP USER IF EXISTS ${user};") &>/dev/null \
        || step_warn "PostgreSQL user ${user} is still there; something else may use it"
}

_remove_docker_install() {
    if [[ -n "$(get_compose_cmd)" ]]; then
        _compose_cmd_with_files down -v || { step_fail "Couldn't remove the containers"; return 1; }
        step_ok "Containers and volumes removed"
    fi
    if [[ -f "$SYSTEMD_UNIT_FILE" ]]; then
        sudo systemctl disable --now "$SYSTEMD_SERVICE" 2>/dev/null || true
        sudo rm -f "$SYSTEMD_UNIT_FILE"
        sudo systemctl daemon-reload 2>/dev/null || true
        step_ok "Systemd wrapper removed"
    fi
}

_network_change_waits() { [[ "$(_deploy_mode)" == "systemd" ]] && sudo test -e "$ROUTER_STATE_DIR/net-pending.json"; }

# Nobody can keep a change once the panel is gone, and nothing would undo it. Runs
# before the data is saved, so the copy has the network that stays.
_undo_waiting_change() {
    _network_change_waits || return 0
    if (cd "$INSTALL_DIR" && ./bin/nasnet-panel net rollback) &> /dev/null; then
        step_ok "Undid the network change nobody had kept"
    else
        step_warn "Couldn't undo the network change that was waiting; the network stays as it is now"
    fi
}

# .env knows it too, for when the panel's unit is gone already.
_runs_a_router() {
    grep -qs 'NASNET_ROUTER_MODE=1' "$BACKEND_UNIT_FILE" \
        || [[ "$(_deploy_mode)" == systemd && "${ROUTER_MODE:-false}" == true ]]
}

# The home goes on with the rules, tunnels and Wi-Fi it has now. After a restart
# nobody writes those rules again, so from then on this machine forwards nothing:
# no neighbour gets in, and no "VPN only" or guest network gets out past the VPN.
_leave_router() {
    _runs_a_router || return 0
    local unit
    [[ ! -f "$ROUTER_SYSCTL_FILE" ]] || sudo sed -i 's/^net\.ipv4\.ip_forward = 1$/net.ipv4.ip_forward = 0/' "$ROUTER_SYSCTL_FILE"
    for unit in nasnet-netrollback.timer nasnet-netrollback.service; do
        sudo systemctl disable --now "$unit" 2>/dev/null || true
        sudo rm -f "$ROLLBACK_UNIT_DIR/$unit"
    done
    sudo systemctl disable nasnet-guard.service 2>/dev/null || true
    sudo rm -f "$GUARD_UNIT_FILE"
    # The snapshots have the keys of the VPNs and the passwords of the Wi-Fis
    sudo sh -c 'rm -f "$1"/net-pending.json "$1"/snap-*.json*' _ "$ROUTER_STATE_DIR"
    step_ok "The router's helpers are removed"
}

# The resolvers ask nasnet-dns, which leaves with the panel. Beside each config the
# panel keeps one that does without.
dns_without_forwarder() {
    local live unit direct
    for live in "$DNSMASQ_CONF" "$NAMES_DIR"/*.conf; do
        unit="nasnet-names@$(basename "$live" .conf)" direct="${live%.conf}.direct"
        [[ "$live" != "$DNSMASQ_CONF" ]] || { unit=dnsmasq; direct="$DNS_DIR/direct.conf"; }
        [[ -f "$direct" && -f "$live" ]] || continue
        { sudo cp "$direct" "$live" && sudo systemctl try-restart "$unit" 2>/dev/null; } \
            || step_warn "The home's DNS could not be moved off nasnet-dns"
    done
}

_leave_home_dns() {
    [[ -f "$DNS_UNIT_FILE" || -d "$DNS_DIR" ]] || return 0
    dns_without_forwarder
    sudo systemctl disable --now nasnet-dns 2>/dev/null || true
    sudo rm -f "$DNS_UNIT_FILE"
    sudo find "$DNS_DIR" -depth -delete 2>/dev/null || true
}

_remove_systemd_install() {
    _leave_router
    _leave_home_dns
    if [[ -f "$BACKEND_UNIT_FILE" ]]; then
        sudo systemctl disable --now "$BACKEND_SERVICE" 2>/dev/null || true
        # The panel's list of Wi-Fi cards for iwd means nothing without the panel
        sudo rm -f "$BACKEND_UNIT_FILE" /etc/systemd/system/iwd.service.d/10-nasnet.conf
        sudo systemctl daemon-reload 2>/dev/null || true
        step_ok "${BACKEND_SERVICE} service removed"
    fi
    # The bundle unpacks PostgreSQL even when nothing uses it
    if [[ -d "$PGSQL_INSTALL_DIR" && ! -e "$PGSQL_INSTALL_DIR/data" && "$PGSQL_INSTALL_DIR" == /*/*/* ]]; then
        sudo rm -rf -- "$PGSQL_INSTALL_DIR"
    fi
    [[ ! -d "$INSTALL_DIR" ]] || remove_install_dir
}

menu_uninstall() {
    action_uninstall || true
    press_any_key
    # nothing left to manage
    [[ -f "$ENV_FILE" ]] || exit 0
}

# uninstall [--yes] [--delete-data] [--progress]
action_uninstall() {
    local yes=false delete=false arg mode running=false router=false
    for arg in "$@"; do
        case "$arg" in
            --yes|-y) yes=true ;;
            --delete-data) delete=true ;;
            --progress) ;;   # main switched it on
            *) step_fail "Unknown option: $arg"; return 1 ;;
        esac
    done
    app_step stop
    if [[ ! -f "$ENV_FILE" && ! -d "$INSTALL_DIR" ]]; then
        if [[ "$PROGRESS" == true ]]; then step_fail "The panel isn't installed on this machine"; return 1; fi
        step_info "No panel is installed here"
        return 0
    fi
    run_as_root uninstall "$@" || return 1
    if [[ ! -f "$ENV_FILE" && -f "$BACKEND_UNIT_FILE" ]]; then
        # .env is gone; go by what is there
        DEPLOY_MODE=systemd
        [[ ! -f "$INSTALL_DIR/data/nasnet_panel.db" ]] || { DB_DRIVER=sqlite; DB_PATH="$INSTALL_DIR/data/nasnet_panel.db"; }
    fi
    mode=$(_deploy_mode)
    clear
    draw_header "Uninstall"
    if [[ "$mode" == docker ]]; then
        if [[ "$PROGRESS" == true ]]; then step_fail "This panel runs in Docker. Remove it on the machine with: nasnet uninstall"; return 1; fi
        require_docker || return 1
        echo -e "  This removes the panel's containers and volumes. The source code stays."
    else
        echo -e "  This removes the panel's service and ${INSTALL_DIR}."
    fi
    if $delete; then
        echo -e "  ${RED}${BOLD}The database, settings, certificates and backups are deleted too, with no copy.${RESET}"
    else
        echo -e "  The database, settings, certificates and backups are saved to ${SAVED_COPIES_DIR} first."
    fi
    if ! $yes; then
        if [[ "$PROGRESS" == true ]]; then step_fail "Removing the panel needs --yes"; return 1; fi
        if ! confirm_dangerous "Uninstall nasnet-panel-linux?" "UNINSTALL" \
            || { $delete && ! confirm_dangerous "Delete the panel's data for good?" "DELETE"; }; then
            step_info "Cancelled; nothing was removed"
            return 1
        fi
    fi

    if [[ "$mode" == docker ]]; then _container_exists && running=true; else [[ ! -f "$BACKEND_UNIT_FILE" ]] || running=true; fi
    [[ "$mode" == docker ]] || ! _runs_a_router || router=true
    if $running && ! spinner "Stopping the panel" _panel_service stop; then
        step_fail "Couldn't stop the panel; nothing was removed"
        return 1
    fi
    app_step_ok
    $delete || app_step data
    _undo_waiting_change
    if ! $delete && ! save_copy; then
        ! $running || _panel_service start &>/dev/null || true
        [[ -z "$APP_REASON" ]] || APP_REASON+=". So nothing was removed"
        step_fail "Couldn't save your data, so nothing was removed"
        step_info "To uninstall without a copy and lose the data:  $(tool_command) uninstall --delete-data"
        return 1
    fi

    APP_DETAIL="$SAVED_COPY"
    $delete || app_step_ok

    app_step remove
    if ! "_remove_${mode}_install"; then
        [[ -z "$SAVED_COPY" ]] || step_info "Your data is saved in ${SAVED_COPY}"
        return 1
    fi
    rm -f "$ENV_FILE" "$ENV_FILE.bak"
    remove_cli_command
    if [[ "$mode" == docker ]] && ! $yes && confirm_action "Also remove the panel's Docker images?"; then
        docker images --filter "reference=*nasnet*" --filter "reference=${PANEL_IMAGE}" -q 2>/dev/null | xargs -r docker rmi -f &>/dev/null || true
        step_ok "Images removed"
    fi
    ! $delete || _drop_database || true
    ! $delete || ! $router || sudo find "$ROUTER_STATE_DIR" -maxdepth 1 -type f -delete 2>/dev/null || true

    app_step_ok
    step_ok "The panel is uninstalled"
    ! $router || step_warn "This router's network runs on until the next restart. After that it needs the panel again"
    if [[ -n "$SAVED_COPY" ]]; then
        step_info "Your data is in ${BOLD}${SAVED_COPY}${RESET}; only root can read it"
        step_info "The next install here offers to use it"
        ! _local_postgres || step_info "The PostgreSQL database $(get_db_name) is still there too"
        if ! $yes && confirm_dangerous "Delete this data for good? Press Enter to keep it." "DELETE"; then
            if remove_saved_copy "$SAVED_COPY"; then step_ok "The saved data is deleted"; else step_fail "Couldn't delete ${SAVED_COPY}"; fi
            _drop_database || true
        fi
    fi
    [[ "$mode" != docker ]] || step_info "The source code is still at ${PROJECT_DIR}"
    app_result "\"action\":\"uninstall\",\"path\":$(json_str "$SAVED_COPY")"
    return 0
}

# ──────────────────────────────────────────────────────────────────────────────
# Section 13: Systemd Service Actions
# ──────────────────────────────────────────────────────────────────────────────

require_systemd() {
    if ! command -v systemctl &>/dev/null; then
        step_fail "systemctl not found — systemd is not available on this system"
        press_any_key
        return 1
    fi
    return 0
}

# Detect which systemd services are installed.
# Sets SYSTEMD_SERVICES array and SYSTEMD_DEPLOY_TYPE ("wizard" | "compose" | "").
detect_systemd_services() {
    SYSTEMD_SERVICES=()
    SYSTEMD_DEPLOY_TYPE=""

    # Wizard-created services (bare-metal deploy)
    local be_unit="/etc/systemd/system/${BACKEND_SERVICE}.service"
    if [[ -f "$be_unit" ]]; then
        SYSTEMD_SERVICES+=("$BACKEND_SERVICE")
        SYSTEMD_DEPLOY_TYPE="wizard"
        return 0
    fi

    # Legacy Docker Compose wrapper service
    if [[ -f "$SYSTEMD_UNIT_FILE" ]]; then
        SYSTEMD_SERVICES+=("$SYSTEMD_SERVICE")
        SYSTEMD_DEPLOY_TYPE="compose"
        return 0
    fi

    return 1
}

# Color a systemd active state
_color_active() {
    local state="$1"
    case "$state" in
        active)   echo -e "${GREEN}● active${RESET}" ;;
        inactive) echo -e "${DIM}● inactive${RESET}" ;;
        failed)   echo -e "${RED}● failed${RESET}" ;;
        *)        echo -e "${YELLOW}● ${state}${RESET}" ;;
    esac
}

_color_enabled() {
    local state="$1"
    case "$state" in
        enabled)  echo -e "${GREEN}enabled${RESET}" ;;
        disabled) echo -e "${DIM}disabled${RESET}" ;;
        *)        echo -e "${YELLOW}${state}${RESET}" ;;
    esac
}

# Show current systemd unit status in a table (supports multiple services)
systemd_status_inline() {
    if ! detect_systemd_services; then
        step_warn "No nasnet-panel-linux systemd services found"
        return
    fi

    local rows=()
    for svc in "${SYSTEMD_SERVICES[@]}"; do
        local active enabled
        active=$(systemctl is-active "$svc" 2>/dev/null || echo "unknown")
        enabled=$(systemctl is-enabled "$svc" 2>/dev/null || echo "unknown")
        rows+=("${svc}|$(_color_active "$active")|$(_color_enabled "$enabled")")
    done

    draw_table "Service|Active|Boot" "${rows[@]}"
}

action_systemd_install() {
    clear
    draw_header "Install Systemd Service"
    require_systemd || return 0

    # If wizard services already exist, tell the user
    if detect_systemd_services && [[ "$SYSTEMD_DEPLOY_TYPE" == "wizard" ]]; then
        step_ok "Wizard-managed services are already installed:"
        for svc in "${SYSTEMD_SERVICES[@]}"; do
            step_info "  /etc/systemd/system/${svc}.service"
        done
        echo ""
        step_info "Use 'View Status' to check them, or 'Delete Service' to remove"
        press_any_key
        return
    fi

    # Docker Compose wrapper install (legacy / docker deploy mode)
    if [[ -f "$SYSTEMD_UNIT_FILE" ]]; then
        step_warn "Unit file already exists at ${SYSTEMD_UNIT_FILE}"
        if ! confirm_action "Overwrite existing unit file?"; then
            step_info "Cancelled"
            press_any_key
            return
        fi
    fi

    local compose_cmd
    compose_cmd=$(get_compose_cmd)
    if [[ -z "$compose_cmd" ]]; then
        step_fail "docker compose not found — cannot create service"
        press_any_key
        return
    fi

    # Resolve full paths for the unit file
    local compose_bin
    compose_bin=$(command -v docker)
    local compose_args="compose -f ${COMPOSE_FILE}"
    if is_sqlite; then
        compose_args="${compose_args} -f ${SQLITE_COMPOSE_FILE}"
    fi
    if [[ "${ACME_ENABLED:-false}" == "true" && -f "$ACME_COMPOSE_FILE" ]]; then
        compose_args="${compose_args} -f ${ACME_COMPOSE_FILE}"
    fi
    compose_args="${compose_args} --project-directory ${PROJECT_DIR}"

    step_info "Creating unit file: ${SYSTEMD_UNIT_FILE}"

    sudo tee "$SYSTEMD_UNIT_FILE" > /dev/null << EOF
[Unit]
Description=nasnet-panel-linux (Docker Compose)
Documentation=https://github.com/nasnet-community/nasnet-panel-linux
After=network-online.target docker.service
Requires=docker.service
Wants=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
WorkingDirectory=${PROJECT_DIR}
ExecStart=${compose_bin} ${compose_args} up -d
ExecStop=${compose_bin} ${compose_args} down
ExecReload=${compose_bin} ${compose_args} restart
TimeoutStartSec=120
TimeoutStopSec=60

[Install]
WantedBy=multi-user.target
EOF

    if [[ $? -eq 0 ]]; then
        step_ok "Unit file written"
    else
        step_fail "Failed to write unit file (need sudo?)"
        press_any_key
        return
    fi

    step_info "Reloading systemd daemon..."
    if sudo systemctl daemon-reload; then
        step_ok "Daemon reloaded"
    else
        step_fail "daemon-reload failed"
        press_any_key
        return
    fi

    echo ""
    systemd_status_inline
    echo ""
    step_info "Use 'Enable Service' to start on boot, then 'Start Service' to run now"
    press_any_key
}

action_systemd_start() {
    clear
    draw_header "Start Systemd Service"
    require_systemd || return 0

    if ! detect_systemd_services; then
        step_fail "No services installed — run 'Install Service' or the setup wizard first"
        press_any_key
        return
    fi

    for svc in "${SYSTEMD_SERVICES[@]}"; do
        step_info "Starting ${svc}..."
        if sudo systemctl start "$svc"; then
            step_ok "${svc} started"
        else
            step_fail "Failed to start ${svc}"
        fi
    done

    echo ""
    systemd_status_inline
    press_any_key
}

action_systemd_stop() {
    clear
    draw_header "Stop Systemd Service"
    require_systemd || return 0

    if ! detect_systemd_services; then
        step_fail "No services installed"
        press_any_key
        return
    fi

    local svc_names
    svc_names=$(printf '%s, ' "${SYSTEMD_SERVICES[@]}")
    svc_names="${svc_names%, }"

    if ! confirm_action "Stop ${svc_names}?"; then
        step_info "Cancelled"
        press_any_key
        return
    fi

    for svc in "${SYSTEMD_SERVICES[@]}"; do
        step_info "Stopping ${svc}..."
        if sudo systemctl stop "$svc"; then
            step_ok "${svc} stopped"
        else
            step_fail "Failed to stop ${svc}"
        fi
    done

    echo ""
    systemd_status_inline
    press_any_key
}

action_systemd_enable() {
    clear
    draw_header "Enable Systemd Service"
    require_systemd || return 0

    if ! detect_systemd_services; then
        step_fail "No services installed — run 'Install Service' or the setup wizard first"
        press_any_key
        return
    fi

    for svc in "${SYSTEMD_SERVICES[@]}"; do
        step_info "Enabling ${svc} to start on boot..."
        if sudo systemctl enable "$svc"; then
            step_ok "${svc} enabled"
        else
            step_fail "Failed to enable ${svc}"
        fi
    done

    echo ""
    systemd_status_inline
    press_any_key
}

action_systemd_disable() {
    clear
    draw_header "Disable Systemd Service"
    require_systemd || return 0

    if ! detect_systemd_services; then
        step_fail "No services installed"
        press_any_key
        return
    fi

    local svc_names
    svc_names=$(printf '%s, ' "${SYSTEMD_SERVICES[@]}")
    svc_names="${svc_names%, }"

    if ! confirm_action "Disable ${svc_names} from starting on boot?"; then
        step_info "Cancelled"
        press_any_key
        return
    fi

    for svc in "${SYSTEMD_SERVICES[@]}"; do
        step_info "Disabling ${svc}..."
        if sudo systemctl disable "$svc"; then
            step_ok "${svc} disabled"
        else
            step_fail "Failed to disable ${svc}"
        fi
    done

    echo ""
    systemd_status_inline
    press_any_key
}

action_systemd_status() {
    clear
    draw_header "Systemd Service Status"
    require_systemd || return 0

    if ! detect_systemd_services; then
        step_warn "No nasnet-panel-linux systemd services found"
        step_info "Use the setup wizard to install with systemd, or 'Install Service' for Docker Compose wrapper"
        press_any_key
        return
    fi

    systemd_status_inline
    echo ""

    draw_separator
    echo ""
    step_info "Full status output:"
    echo ""
    for svc in "${SYSTEMD_SERVICES[@]}"; do
        echo -e "  ${BOLD}── ${svc} ──${RESET}"
        systemctl status "$svc" --no-pager 2>&1 || true
        echo ""
    done
    press_any_key
}

action_systemd_delete() {
    clear
    draw_header "Delete Systemd Service"
    require_systemd || return 0

    if ! detect_systemd_services; then
        step_info "No services installed — nothing to delete"
        press_any_key
        return
    fi

    echo ""
    systemd_status_inline
    echo ""

    local svc_names
    svc_names=$(printf '%s, ' "${SYSTEMD_SERVICES[@]}")
    svc_names="${svc_names%, }"

    if ! confirm_dangerous "This will stop, disable, and remove: ${svc_names}" "DELETE"; then
        step_info "Cancelled"
        press_any_key
        return
    fi

    # The service itself says how this is installed, also without .env
    [[ "$SYSTEMD_DEPLOY_TYPE" != "wizard" ]] || DEPLOY_MODE=systemd
    # First of all: an uninstall takes the service along, and knows a router by it
    if [[ "$SYSTEMD_DEPLOY_TYPE" == "wizard" ]] && [[ -d "$INSTALL_DIR" ]]; then
        if confirm_action "Also uninstall the panel? Its data is saved to ${SAVED_COPIES_DIR} first."; then
            action_uninstall --yes || true
            press_any_key
            return
        fi
    fi

    local router=false
    for svc in "${SYSTEMD_SERVICES[@]}"; do
        local unit_file="$ROLLBACK_UNIT_DIR/${svc}.service"

        # Stop if running
        local active_state
        active_state=$(systemctl is-active "$svc" 2>/dev/null || echo "unknown")
        if [[ "$active_state" == "active" ]]; then
            step_info "Stopping ${svc}..."
            sudo systemctl stop "$svc" || true
            step_ok "${svc} stopped"
        fi

        # While the unit still says what this machine is
        if [[ "$svc" == "$BACKEND_SERVICE" && "$SYSTEMD_DEPLOY_TYPE" == "wizard" ]]; then
            ! _runs_a_router || router=true
            _undo_waiting_change
            _leave_router
            _leave_home_dns
            sudo rm -f "$ROLLBACK_UNIT_DIR/iwd.service.d/10-nasnet.conf"
        fi

        # Disable if enabled
        local enabled_state
        enabled_state=$(systemctl is-enabled "$svc" 2>/dev/null || echo "unknown")
        if [[ "$enabled_state" == "enabled" ]]; then
            step_info "Disabling ${svc}..."
            sudo systemctl disable "$svc" || true
            step_ok "${svc} disabled"
        fi

        # Remove unit file
        if [[ -f "$unit_file" ]]; then
            step_info "Removing ${unit_file}..."
            if sudo rm -f "$unit_file"; then
                step_ok "Unit file removed"
            else
                step_fail "Failed to remove ${unit_file}"
            fi
        fi
    done

    step_info "Reloading systemd daemon..."
    sudo systemctl daemon-reload || true
    step_ok "Daemon reloaded"

    echo ""
    step_ok "Systemd service(s) completely removed"
    if [[ "$SYSTEMD_DEPLOY_TYPE" == "compose" ]]; then
        step_info "Containers are still present — use 'Docker Services > Stop' to remove them"
    fi

    if [[ "$SYSTEMD_DEPLOY_TYPE" == "wizard" ]] && [[ -d "$INSTALL_DIR" ]]; then
        step_info "Keeping ${INSTALL_DIR}. To bring the service back:  $(tool_command) install"
        ! $router || step_warn "This router's network runs on until the next restart. After that it needs the panel again"
    fi
    press_any_key
}

action_systemd_rebuild() {
    clear
    draw_box "Rebuild & Redeploy"
    require_systemd || return 0

    if ! detect_systemd_services; then
        step_info "No systemd services installed — nothing to rebuild"
        step_info "Use the setup wizard or 'Install Service' first"
        press_any_key
        return
    fi

    if [[ "$SYSTEMD_DEPLOY_TYPE" != "wizard" ]]; then
        step_warn "Rebuild is only available for bare-metal (wizard) deployments"
        step_info "For Docker Compose wrapper services, use the Update option instead"
        press_any_key
        return
    fi

    load_env

    # Show current state
    draw_header "Current Status"
    systemd_status_inline

    if [[ -f "$BACKEND_BINARY" ]]; then
        local bin_date
        bin_date=$(date -r "$BACKEND_BINARY" '+%Y-%m-%d %H:%M:%S' 2>/dev/null || stat -c '%y' "$BACKEND_BINARY" 2>/dev/null | cut -d. -f1 || echo "unknown")
        step_info "Binary last built: ${bin_date}"
    else
        step_warn "No existing binary found at ${BACKEND_BINARY}"
    fi

    # Let user choose what to rebuild
    echo ""
    local rebuild_choice
    arrow_menu "What to rebuild?" rebuild_choice \
        "Everything (backend + frontend)" \
        "Backend only" \
        "Frontend (rebuild binary with embedded SPA)" \
        "← Cancel"

    [[ $rebuild_choice -eq -1 || $rebuild_choice -eq 3 ]] && return

    local do_backend=false
    local do_webpanel=false

    case $rebuild_choice in
        0) do_backend=true; do_webpanel=true ;;
        1) do_backend=true ;;
        2) do_webpanel=true ;;
    esac

    echo ""
    if ! confirm_action "Rebuild and redeploy? Services will be restarted."; then
        step_info "Cancelled"
        press_any_key
        return
    fi

    # ── Build phase ──────────────────────────────────────────────────────
    draw_header "Building"

    local build_failed=false

    # Always build frontend before backend (Go binary embeds web-panel/dist via go:embed)
    if ($do_backend || $do_webpanel) && ! $build_failed; then
        if run_logged "Building frontend" bash -c "cd '$PROJECT_DIR/web-panel' && pnpm install && pnpm build"; then
            step_ok "Frontend built"
        else
            step_fail "Frontend build failed"
            build_failed=true
        fi
    fi

    if $do_backend && ! $build_failed; then
        local cgo_enabled=0
        is_sqlite && cgo_enabled=1

        if run_logged "Downloading Go modules" bash -c "cd '$PROJECT_DIR' && go mod download"; then
            true
        else
            step_fail "Failed to download Go modules"
            build_failed=true
        fi

        if ! $build_failed; then
            if run_logged "Building backend binary" bash -c "cd '$PROJECT_DIR' && CGO_ENABLED=$cgo_enabled go build -ldflags='-w -s' -o nasnet-panel ."; then
                step_ok "Backend binary built"
            else
                step_fail "Backend build failed"
                build_failed=true
            fi
        fi
    fi

    # If only webpanel was selected (not backend), still need to rebuild Go binary to embed new frontend
    if $do_webpanel && ! $do_backend && ! $build_failed; then
        local cgo_enabled=0
        is_sqlite && cgo_enabled=1
        if run_logged "Rebuilding backend binary with new frontend" bash -c "cd '$PROJECT_DIR' && CGO_ENABLED=$cgo_enabled go build -ldflags='-w -s' -o nasnet-panel ."; then
            step_ok "Binary rebuilt with embedded frontend"
        else
            step_fail "Build failed"
            build_failed=true
        fi
    fi

    if $build_failed; then
        echo ""
        step_fail "Build failed — aborting deploy"
        press_any_key
        return
    fi

    # ── Stop services ────────────────────────────────────────────────────
    echo ""
    draw_header "Deploying"

    step_info "Stopping services..."
    for svc in "${SYSTEMD_SERVICES[@]}"; do
        sudo systemctl stop "$svc" 2>/dev/null && step_ok "${svc} stopped" || true
    done

    # ── Deploy artifacts ─────────────────────────────────────────────────
    wizard_deploy_artifacts

    # ── Restart services ─────────────────────────────────────────────────
    echo ""
    step_info "Starting services..."
    for svc in "${SYSTEMD_SERVICES[@]}"; do
        sudo systemctl start "$svc" 2>/dev/null && step_ok "${svc} started" || step_fail "${svc} start failed"
    done

    # ── Health check ─────────────────────────────────────────────────────
    echo ""
    local app_port
    app_port=$(get_app_port)
    step_info "Waiting for backend to become healthy..."
    local retries=0
    local max_retries=15
    while (( retries < max_retries )); do
        if _health_ok "$app_port"; then
            break
        fi
        sleep 2
        retries=$(( retries + 1 ))
        printf "\r  ${CYAN}⠋${RESET} Waiting... (%d/%ds)" $(( retries * 2 )) $(( max_retries * 2 ))
    done
    printf "\r%60s\r" ""

    # ── Final status ─────────────────────────────────────────────────────
    echo ""
    draw_header "Rebuild Complete"
    systemd_status_inline

    if _health_ok "$app_port"; then
        step_ok "Backend health check passed"
    else
        step_warn "Backend health check failed"
            show_service_logs "$BACKEND_SERVICE" 15
    fi

    press_any_key
}

# ──────────────────────────────────────────────────────────────────────────────
# Section 14: Category Menus & Main Menu
# ──────────────────────────────────────────────────────────────────────────────

menu_services() {
    while true; do
        local choice
        arrow_menu "Docker Services" choice \
            "Start Services" \
            "Stop Services" \
            "Restart Service" \
            "View Status" \
            "View Logs" \
            "← Back"

        case $choice in
            0) action_start_services ;;
            1) action_stop_services ;;
            2) action_restart_service ;;
            3) action_view_status ;;
            4) action_view_logs ;;
            *) return ;;
        esac
    done
}

menu_database() {
    while true; do
        local choice
        arrow_menu "Database" choice \
            "Create Backup" \
            "Restore Backup" \
            "Wipe Database" \
            "Open DB Shell" \
            "List Backups" \
            "← Back"

        case $choice in
            0) action_db_backup ;;
            1) action_db_restore ;;
            2) action_db_wipe ;;
            3) action_db_shell ;;
            4) action_db_list_backups ;;
            *) return ;;
        esac
    done
}

menu_monitoring() {
    while true; do
        local choice
        arrow_menu "Monitoring" choice \
            "Health Check" \
            "System Info" \
            "Disk Usage" \
            "← Back"

        case $choice in
            0) action_health_check ;;
            1) action_system_info ;;
            2) action_disk_usage ;;
            *) return ;;
        esac
    done
}

# Panel login is one admin, so there are no admin users to create here;
# Telegram bot admins come from ADMIN_IDS or the panel's Users page.
menu_security() {
    while true; do
        local choice
        arrow_menu "Security" choice \
            "Reset Admin Password" \
            "← Back"

        case $choice in
            0) action_reset_admin_password ;;
            *) return ;;
        esac
    done
}

menu_maintenance() {
    local deploy_mode
    deploy_mode=$(_deploy_mode)

    while true; do
        local choice
        if [[ "$deploy_mode" == "docker" ]]; then
            arrow_menu "Maintenance" choice \
                "Clean Docker Logs" \
                "Clean Old Backups" \
                "Docker Prune" \
                "← Back"
            case $choice in
                0) action_clean_docker_logs ;;
                1) action_clean_old_backups ;;
                2) action_docker_prune ;;
                *) return ;;
            esac
        else
            arrow_menu "Maintenance" choice \
                "Clean Journal Logs" \
                "Clean Old Backups" \
                "← Back"
            case $choice in
                0) action_clean_journal_logs ;;
                1) action_clean_old_backups ;;
                *) return ;;
            esac
        fi
    done
}

action_systemd_logs() {
    clear
    draw_header "Service Logs"
    require_systemd || return 0

    if ! detect_systemd_services; then
        step_fail "No services installed"
        press_any_key
        return
    fi

    local choice
    arrow_menu "View Logs" choice \
        "Follow live (Ctrl+C to stop)" \
        "Last 100 lines" \
        "Errors only (last 50)" \
        "← Back"

    [[ $choice -eq -1 || $choice -eq 3 ]] && return

    clear
    case $choice in
        0)
            echo -e "  ${DIM}Streaming ${BACKEND_SERVICE}... Press Ctrl+C to stop${RESET}"
            echo ""
            sudo journalctl -u "$BACKEND_SERVICE" -f --no-pager || true
            ;;
        1)
            sudo journalctl -u "$BACKEND_SERVICE" -n 100 --no-pager 2>&1 || true
            ;;
        2)
            sudo journalctl -u "$BACKEND_SERVICE" -n 50 -p err --no-pager 2>&1 || true
            ;;
    esac
    press_any_key
}

menu_systemd() {
    while true; do
        local choice
        arrow_menu "Systemd Services" choice \
            "View Status" \
            "View Logs" \
            "Install Service" \
            "Rebuild & Redeploy" \
            "Start Service" \
            "Stop Service" \
            "Enable (boot)" \
            "Disable (boot)" \
            "Delete Service" \
            "← Back"

        case $choice in
            0) action_systemd_status ;;
            1) action_systemd_logs ;;
            2) action_systemd_install ;;
            3) action_systemd_rebuild ;;
            4) action_systemd_start ;;
            5) action_systemd_stop ;;
            6) action_systemd_enable ;;
            7) action_systemd_disable ;;
            8) action_systemd_delete ;;
            *) return ;;
        esac
    done
}

# ──────────────────────────────────────────────────────────────────────────────
# Main Menu & Entry Point
# ──────────────────────────────────────────────────────────────────────────────

cleanup() {
    local status=$?
    [[ -z "$WORK_DIR" ]] || rm -rf "$WORK_DIR"
    if [[ "$PROGRESS" == true ]]; then
        # the app reads its last event and nothing after it
        [[ "$APP_ENDED" == true || $status -ne 0 ]] || status=1
        app_error
        close_output
        exit "$status"
    fi
    if [[ -n "${MASKED_TTY_STATE:-}" ]]; then
        stty "$MASKED_TTY_STATE" 2>/dev/null || true
    fi
    tput cnorm 2>/dev/null || true
    echo ""
}

# ── check ─────────────────────────────────────────────────────────────────────
# What the installer app shows before it does anything. Changes nothing, needs
# no root for most of it, and every probe that could hang has a limit.

# The API names the release and another host serves its files; it takes both.
github_answers() {
    local api
    if ! command -v curl &>/dev/null; then
        # curl comes with the packages, so an open connection has to do
        bounded 5 bash -c ': < /dev/tcp/api.github.com/443' \
            && bounded 5 bash -c ': < /dev/tcp/release-assets.githubusercontent.com/443'
        return
    fi
    curl -fsS -o /dev/null --connect-timeout 5 --max-time 10 \
        "https://api.github.com/repos/${GITHUB_REPO}/releases/latest" &
    api=$!
    if curl -fsSL -o /dev/null --connect-timeout 5 --max-time 10 "$(release_url "" checksums.txt)"; then
        wait "$api"
    else
        wait "$api"
        return 1
    fi
}

# apt's own downloader, which knows about a configured proxy.
mirror_answers() {
    local dir="$1" url name f files=()
    name=$(os_field VERSION_CODENAME)
    for f in /etc/apt/sources.list /etc/apt/sources.list.d/*.sources /etc/apt/sources.list.d/*.list; do
        [[ ! -r "$f" ]] || files+=("$f")
    done
    [[ ${#files[@]} -gt 0 && -n "$name" ]] || return 1
    # Ubuntu's mirror rather than somebody's extra repository
    url=$(sed 's/#.*//' "${files[@]}" | grep -oE 'https?://[^ ]+' | awk '/ubuntu/ && !/launchpad/ { print; found = 1; exit } { if (!first) first = $0 } END { if (!found) print first }')
    [[ -n "$url" ]] || return 1
    url="${url%/}/dists/${name}/InRelease"
    if [[ -x /usr/lib/apt/apt-helper ]]; then
        bounded 10 /usr/lib/apt/apt-helper -o Acquire::Retries=0 -o Acquire::http::Timeout=8 -o Acquire::https::Timeout=8 \
            -o APT::Sandbox::User=root download-file "$url" "$dir/InRelease"
    else
        curl -fsS -o /dev/null --connect-timeout 5 --max-time 10 "$url"
    fi
}

action_check() {
    local dir arch="" container=false cloud="" github=false reachable=true free=0 where problems="" sep="" json
    local missing missing_json="" pkg gh_pid mirror_pid="" os_name code why
    local state=none version="" role="" deploy="" database="" self_update=false status method
    dir=$(mktemp -d) || dir=/dev
    os_name=$(os_field PRETTY_NAME)

    github_answers >/dev/null 2>&1 &
    gh_pid=$!
    missing=($(missing_packages $(wizard_system_packages sqlite true release)))
    for pkg in ${missing[@]+"${missing[@]}"}; do
        missing_json+="${missing_json:+,}$(json_str "$pkg")"
    done
    if [[ -n "$missing_json" ]]; then
        mirror_answers "$dir" >/dev/null 2>&1 &
        mirror_pid=$!
    fi

    problem() { problems+="${problems:+,}{\"code\":\"$1\",\"message\":$(json_str "$2")}"; }

    while IFS=$'\t' read -r code why; do problem "$code" "$why"; done < <(_router_problems)
    ! in_container || container=true
    arch=$(detect_arch) || { arch=""; problem arch "The panel needs a 64-bit Intel, AMD or ARM processor. This one is $(uname -m)."; }
    command -v apt-get &>/dev/null || problem apt "This machine has no apt-get to install packages with."
    where="$INSTALL_DIR"
    while [[ ! -d "$where" && "$where" == /*/* ]]; do where="${where%/*}"; done
    free=$(bounded 5 df -Pm "$where" 2>/dev/null | awk 'NR == 2 { print $4 }') || free=""
    [[ "$free" =~ ^[0-9]+$ ]] || free=0
    (( free >= 1000 )) || problem disk "The panel needs 1 GB of free disk space, and there's only ${free} MB."
    wizard_detect_router_ip >/dev/null || problem address "This machine has no IPv4 address. Connect it to a network first."
    cloud=$(cloud_server_signal) || cloud=""

    deploy=$(installed_deploy) || deploy=""
    if [[ -n "$deploy" ]]; then
        version=$(installed_version)
        status=$(wizard_read_env_value INSTALL_STATUS) || status=""
        method=$(wizard_read_env_value INSTALL_METHOD) || method=""
        database=$(wizard_read_env_value DB_DRIVER) || database=""
        role=$(wizard_read_env_value ROUTER_MODE) || role=""
        case "$role" in true) role=router ;; false) role=vpn-server ;; esac
        state=complete
        if [[ "$status" == pending ]] || [[ "$deploy" == systemd && ( ! -f "$ENV_FILE" || ! -f "$BACKEND_UNIT_FILE" ) ]]; then
            state=incomplete
        elif [[ "$deploy" == systemd && "$method" != source ]] && panel_has_updater; then
            self_update=true
        fi
    fi

    ! wait "$gh_pid" || github=true
    [[ -z "$mirror_pid" ]] || wait "$mirror_pid" || reachable=false
    [[ "$dir" == /dev ]] || rm -rf "$dir"

    json="{\"api\":${NASNET_APP_API},\"os\":{\"id\":$(json_str "$(os_field ID)"),\"version\":$(json_str "$(os_field VERSION_ID)"),\"name\":$(json_str "$os_name")}"
    json+=",\"arch\":\"${arch}\",\"container\":${container},\"cloud\":$(json_str "$cloud"),\"github\":${github}"
    json+=",\"packages\":{\"missing\":[${missing_json}],\"reachable\":${reachable}},\"free_mb\":${free}"
    json+=",\"installed\":{\"state\":\"${state}\",\"version\":$(json_str "$version"),\"role\":$(json_str "$role"),\"deploy\":$(json_str "$deploy")"
    json+=",\"database\":$(json_str "$database"),\"self_update\":${self_update}},\"problems\":[${problems}]}"
    printf '%s\n' "$json"
}

print_usage() {
    local name=nasnet-tool.sh
    [[ -f "${BASH_SOURCE[0]}" ]] && name=$(basename "${BASH_SOURCE[0]}")
    cat <<USAGE

  nasnet-tool — installer and operations tool for nasnet-panel-linux

  Usage: ${name} [command] [options]

  Commands:
    (none)         Open the interactive menu
    install        Install the panel. It asks nothing: a router with SQLite,
                   HTTPS and a generated admin password, unless options say otherwise
    reconfigure    Change settings, keeping existing secrets
    update         Pull and rebuild from a git checkout
    auto-update    Update from the latest GitHub release, or from an offline
                   bundle with --file FILE
    backup         Save the database and settings: --output FILE.tar.gz
    restore FILE   Put a backup back. If that fails, the old data returns.
                   --yes skips the question
    uninstall      Remove the panel. Its data is saved to
                   ${SAVED_COPIES_DIR} first
    check          Print what an install would find here, as JSON
    config         Show the current configuration
    --offline      Install from an offline bundle (takes the install options)
    --help         Show this message

  Install options:
    --vpn-server       A VPN server instead of a router
    --router           A router even where the box looks like a cloud server
    --domain NAME      Serve the panel on NAME with Let's Encrypt (VPN server)
    --email ADDRESS    Your address for Let's Encrypt, with --domain
    --postgres         PostgreSQL instead of SQLite
    --docker           Run in Docker, with the finished image (VPN server)
    --source           Build from source instead of release binaries
    --yes              Skip the review screen
    --use-copy         Install with the data the last uninstall saved

  Uninstall options:
    --yes              Ask nothing
    --delete-data      Delete the data too, without saving a copy

  For programs:
    --progress         Ask nothing and print "@nasnet {json}" lines about each
                       step (install, auto-update, backup, uninstall)

  Paths:
    Install dir    ${INSTALL_DIR}
    Config         ${ENV_FILE}
    Backups        ${BACKUP_DIR}
    Service logs   journalctl -u ${BACKEND_SERVICE} -f

USAGE
}

main() {
    local arg
    if [[ "${1:-}" == check ]]; then
        action_check || exit 1
        exit 0
    fi
    case "${1:-}" in
        install|auto-update|backup|uninstall|--offline)
            for arg in "$@"; do
                [[ "$arg" == --progress && "$PROGRESS" != true ]] || continue
                start_progress
                detach_output
            done ;;
    esac
    if [[ "$PROGRESS" == true && $EUID -ne 0 ]]; then
        trap cleanup EXIT
        step_fail "This has to run as root"
        exit 1
    fi
    # a run goes on after its connection drops, so the next one may come too early
    if [[ "$PROGRESS" == true ]] && command -v flock &>/dev/null && [[ -d /run/lock ]]; then
        exec 9>/run/lock/nasnet-tool.lock
        if ! flock -n 9; then
            trap cleanup EXIT
            step_fail "An earlier run is still working on this machine. Try again in a few minutes"
            exit 1
        fi
    fi

    # The install belongs to root, like its panel; manage it as root.
    if [[ $EUID -ne 0 && -d "$INSTALL_DIR/data" && ! -w "$INSTALL_DIR/data" ]] \
        && command -v sudo &>/dev/null; then
        run_as_root "$@" || true
    fi
    trap cleanup EXIT
    [[ "$PROGRESS" != true ]] || trap 'app_reason "The installer was stopped"; exit 143' INT TERM

    # CLI subcommand support
    case "${1:-}" in
        -h|--help|help)
            print_usage
            exit 0
            ;;
        install)
            shift
            parse_install_flags "$@" || exit 1
            load_env
            wizard_install && exit 0
            exit 1
            ;;
        reconfigure)
            load_env
            wizard_reconfigure
            exit 0
            ;;
        update)
            load_env
            wizard_update
            exit 0
            ;;
        auto-update)
            shift
            parse_action_flags auto-update "$@" || exit 1
            load_env
            if [[ "$PROGRESS" == true ]]; then
                app_update || exit 1
            else
                action_auto_update || exit 1
            fi
            exit 0
            ;;
        backup)
            shift
            parse_action_flags backup "$@" || exit 1
            load_env
            action_backup_file || exit 1
            exit 0
            ;;
        repair-service)
            # used by nasnet-tool and the panel's updater; the caller restarts
            load_env
            ensure_root_service || exit 1
            exit 0
            ;;
        update-system)
            # run by the panel's updater from the new release; the caller restarts
            load_env
            update_system_files || exit 1
            exit 0
            ;;
        restore)
            shift
            load_env
            action_restore_file "$@" || exit 1
            exit 0
            ;;
        uninstall)
            shift
            load_env
            action_uninstall "$@" || exit 1
            exit 0
            ;;
        router-check)
            # run by the bundle's install.sh before it unpacks anything; 3: a VPN server instead
            shift
            OFFLINE_MODE=true
            parse_install_flags "$@" || exit 1
            load_env
            WIZ_ROUTER_MODE="${ROUTER_MODE:-true}"
            case "$INSTALL_ROLE" in vpn-server) WIZ_ROUTER_MODE=false ;; router) WIZ_ROUTER_MODE=true ;; esac
            [[ "$WIZ_ROUTER_MODE" == true ]] || exit 0
            wizard_router_check || exit 1
            [[ "$WIZ_ROUTER_MODE" == true ]] || exit 3
            exit 0
            ;;
        config|view-config)
            load_env
            wizard_view_config
            exit 0
            ;;
        --offline)
            shift
            OFFLINE_MODE=true
            parse_install_flags "$@" || exit 1
            load_env 2>/dev/null || true
            wizard_install && exit 0
            exit 1
            ;;
    esac

    # The menu reads single keypresses — piping the script in (curl | bash)
    # leaves it with no terminal to read from.
    if [[ ! -t 0 ]]; then
        echo "" >&2
        echo "  nasnet-tool needs an interactive terminal. Run it like this:" >&2
        echo "" >&2
        echo "    bash <(curl -fsSL ${TOOL_URL})" >&2
        echo "" >&2
        exit 1
    fi

    # Auto-detect offline mode if bundle manifest exists
    if [[ -f "$INSTALL_DIR/.bundle-manifest" ]]; then
        OFFLINE_MODE=true
    fi

    # Load environment
    load_env

    # Installs before v1.1.0 ran the panel as the login user.
    if root_service_stale && confirm_action \
        "The panel's service files are from an older version. Update them now?" yes; then
        if ensure_root_service && sudo systemctl restart "$BACKEND_SERVICE"; then
            step_ok "Service files updated, ${BACKEND_SERVICE} restarted"
        else
            step_fail "The service files couldn't be updated"
        fi
        press_any_key
    fi

    # Check current version and available updates
    if [[ -f "$INSTALL_DIR/.version" ]]; then
        _CURRENT_VERSION=$(cat "$INSTALL_DIR/.version")
    else
        _CURRENT_VERSION=$(cd "$PROJECT_DIR" && git describe --tags --always 2>/dev/null || echo "")
    fi
    _UPDATE_BEHIND=0
    _UPDATE_RELEASE=$(panel_offered_update)
    if [[ -z "$_UPDATE_RELEASE" && "$OFFLINE_MODE" != "true" ]] && ! panel_has_updater; then
        local _ub
        _ub=$(cd "$PROJECT_DIR" && git branch --show-current 2>/dev/null || echo "")
        if [[ -n "$_ub" ]]; then
            (cd "$PROJECT_DIR" && timeout 5 git fetch origin "$_ub" 2>/dev/null) || true
            local _lh _rh
            _lh=$(cd "$PROJECT_DIR" && git rev-parse HEAD 2>/dev/null || echo "")
            _rh=$(cd "$PROJECT_DIR" && git rev-parse "origin/${_ub}" 2>/dev/null || echo "")
            if [[ -n "$_lh" && -n "$_rh" && "$_lh" != "$_rh" ]]; then
                _UPDATE_BEHIND=$(cd "$PROJECT_DIR" && git rev-list HEAD.."origin/${_ub}" --count 2>/dev/null || echo "0")
            fi
        fi
    fi

    # First-run detection: if no .env exists, offer to run wizard
    if [[ ! -f "$ENV_FILE" ]]; then
        clear
        draw_box "nasnet-panel-linux — First Run"
        echo -e "  ${YELLOW}No .env file found.${RESET}"
        echo -e "  ${DIM}It looks like this is a fresh installation.${RESET}"
        echo ""
        if confirm_action "Run the installation wizard now?" yes; then
            wizard_install
        fi
    fi

    while true; do
        local deploy_mode
        deploy_mode=$(_deploy_mode)

        # Version + update indicator for menu title
        local menu_title=""
        if [[ -n "$_CURRENT_VERSION" ]]; then
            menu_title="v${_CURRENT_VERSION}"
            if [[ -n "$_UPDATE_RELEASE" ]]; then
                menu_title="${menu_title}  ·  ${_UPDATE_RELEASE} available"
            elif [[ $_UPDATE_BEHIND -gt 0 ]]; then
                menu_title="${menu_title}  ·  ${_UPDATE_BEHIND} update(s) available"
            fi
        fi

        # Update button label
        local update_label="Update"
        if [[ $_UPDATE_BEHIND -gt 0 ]]; then
            update_label="Update  (${_UPDATE_BEHIND} new)"
        fi

        # Build menu dynamically based on deploy mode
        local items=() actions=()
        items+=("Setup Wizard");      actions+=("menu_setup_wizard")
        items+=("$update_label");     actions+=("wizard_update")
        local auto_label="Auto-Update (Release)"
        [[ -n "$_UPDATE_RELEASE" ]] && auto_label="Auto-Update  (${_UPDATE_RELEASE})"
        items+=("$auto_label"); actions+=("action_auto_update")

        if [[ "$deploy_mode" == "docker" ]]; then
            items+=("Docker Services"); actions+=("menu_services")
        else
            items+=("Systemd Services"); actions+=("menu_systemd")
        fi

        items+=("Database");          actions+=("menu_database")
        items+=("Monitoring");        actions+=("menu_monitoring")
        items+=("Security");          actions+=("menu_security")
        items+=("Maintenance");       actions+=("menu_maintenance")
        items+=("Uninstall");         actions+=("menu_uninstall")
        items+=("Exit");              actions+=("")

        local choice
        arrow_menu "$menu_title" choice "${items[@]}"

        if [[ $choice -ge 0 && $choice -lt $(( ${#items[@]} - 1 )) ]]; then
            "${actions[$choice]}"
        else
            clear; echo -e "  ${DIM}Goodbye!${RESET}"; echo ""; exit 0
        fi
    done
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
    main "$@"
fi
