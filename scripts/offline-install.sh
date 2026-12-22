#!/usr/bin/env bash
# offline-install.sh — Bootstrap script for offline nasnet-panel-linux installation
# This script is bundled inside the offline tarball and handles:
#   - Fresh install (default; --yes asks nothing)
#   - Update (--update)
#   - Rollback (--rollback)
set -euo pipefail

# ── Constants ────────────────────────────────────────────────────────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTALL_DIR="/usr/local/nasnet-panel"
PGSQL_INSTALL_DIR="/usr/local/nasnet-pgsql"
ROLLBACK_DIR="$INSTALL_DIR/rollback"

BACKEND_SERVICE="nasnet-panel"
PGSQL_SERVICE="nasnet-postgresql"

# ── Colors ───────────────────────────────────────────────────────────────────
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
BOLD='\033[1m'
DIM='\033[2m'
RESET='\033[0m'

info()  { echo -e "  ${CYAN}ℹ${RESET} $*"; }
ok()    { echo -e "  ${GREEN}✓${RESET} $*"; }
warn()  { echo -e "  ${YELLOW}⚠${RESET} $*"; }
fail()  { LAST_FAIL="$*"; echo -e "  ${RED}✗${RESET} $*"; }
header(){ echo ""; echo -e "  ${BOLD}── $* ──${RESET}"; echo ""; }

# ── Progress for the installer app ───────────────────────────────────────────
# With --progress, "@nasnet {json}" lines tell the app what is going on. This
# script has one step, "bundle"; nasnet-tool.sh sends the rest.
PROGRESS=false
LAST_FAIL=""

json_text() {
    local s="$1"
    s=${s//\\/\\\\}
    s=${s//\"/\\\"}
    printf '%s' "$s" | tr '\n\t' '  ' | tr -d '\000-\037'
}

# bundle_step STATUS [DETAIL]
bundle_step() {
    [[ "$PROGRESS" == true ]] || return 0
    printf '@nasnet {"event":"step","id":"bundle","status":"%s","detail":"%s"}\n' "$1" "$(json_text "${2:-}")"
}

# A failure ends with one error event, whatever stopped the script.
report_failure() {
    local status=$?
    [[ "$PROGRESS" == true && $status -ne 0 ]] || return 0
    local why="${LAST_FAIL:-Unpacking the bundle failed. The last lines of the log say why.}"
    bundle_step failed "$why"
    printf '@nasnet {"event":"error","message":"%s","step":"bundle"}\n' "$(json_text "$why")"
}

# ── CLI Parsing ──────────────────────────────────────────────────────────────
MODE="install"
ASSUME_YES=false
TOOL_ARGS=()

print_usage() {
    echo "Usage: sudo ./install.sh [options]"
    echo ""
    echo "  (default)      Fresh install — deploy all artifacts and run setup wizard"
    echo "  --update       Update existing installation from this bundle"
    echo "  --rollback     Restore previous version from rollback backup"
    echo ""
    echo "  Install options:"
    echo "  --yes          Ask nothing"
    echo "  --router       A router even where the box looks like a cloud server"
    echo "  --vpn-server   A VPN server instead of a router"
    echo "  --postgres     PostgreSQL instead of SQLite"
    echo "  --use-copy     Install with the data the last uninstall saved"
    echo "  --progress     Ask nothing and print progress a program can read"
}

parse_args() {
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --update)   MODE="update" ;;
            --rollback) MODE="rollback" ;;
            --yes|-y)   ASSUME_YES=true; TOOL_ARGS+=(--yes) ;;
            --progress)
                PROGRESS=true; ASSUME_YES=true; TOOL_ARGS+=(--yes --progress)
                RED=""; GREEN=""; YELLOW=""; CYAN=""; BOLD=""; DIM=""; RESET=""
                ;;
            --router|--vpn-server|--postgres|--use-copy) TOOL_ARGS+=("$1") ;;
            --help|-h)  print_usage; exit 0 ;;
            *) fail "Unknown option: $1"; print_usage; exit 1 ;;
        esac
        shift
    done
}

# ── Preflight ────────────────────────────────────────────────────────────────
preflight() {
    header "Preflight Checks"

    # Must be root
    if [[ $EUID -ne 0 ]]; then
        fail "This script must be run as root (use sudo)"
        exit 1
    fi
    ok "Running as root"

    # Must be Linux
    if [[ "$(uname -s)" != "Linux" ]]; then
        fail "This bundle only supports Linux"
        exit 1
    fi
    ok "Linux detected"

    # Must have systemd
    if ! command -v systemctl &>/dev/null; then
        fail "systemctl not found — systemd is required"
        exit 1
    fi
    ok "systemd available"

    # Read bundle manifest
    if [[ ! -f "$SCRIPT_DIR/.bundle-manifest" ]]; then
        fail "Missing .bundle-manifest — is this an offline bundle directory?"
        exit 1
    fi

    # Parse manifest (simple grep-based, no jq dependency)
    BUNDLE_VERSION=$(grep '"version"' "$SCRIPT_DIR/.bundle-manifest" | sed 's/.*: *"\([^"]*\)".*/\1/')
    BUNDLE_ARCH=$(grep '"arch"' "$SCRIPT_DIR/.bundle-manifest" | sed 's/.*: *"\([^"]*\)".*/\1/')
    BUNDLE_PGSQL_VERSION=$(grep '"pgsql_version"' "$SCRIPT_DIR/.bundle-manifest" | sed 's/.*: *"\([^"]*\)".*/\1/')

    ok "Bundle: ${BUNDLE_VERSION} (${BUNDLE_ARCH})"

    # Architecture check
    local sys_arch
    case "$(uname -m)" in
        x86_64)       sys_arch="amd64" ;;
        aarch64|arm64) sys_arch="arm64" ;;
        *) fail "Unsupported architecture: $(uname -m)"; exit 1 ;;
    esac

    if [[ "$sys_arch" != "$BUNDLE_ARCH" ]]; then
        fail "Architecture mismatch: bundle is ${BUNDLE_ARCH} but this system is ${sys_arch}"
        exit 1
    fi
    ok "Architecture: ${sys_arch}"

    # Check for curl (used for health checks)
    if ! command -v curl &>/dev/null; then
        warn "curl not found — health checks will be skipped"
    fi

    # Disk space check (warn if < 500 MB free in /usr/local)
    local free_kb
    free_kb=$(df -k /usr/local 2>/dev/null | tail -1 | awk '{print $4}')
    if [[ -n "$free_kb" ]] && (( free_kb < 512000 )); then
        warn "Low disk space: $(( free_kb / 1024 )) MB free in /usr/local (recommend >= 500 MB)"
    fi

    # Verify checksums
    header "Verifying Checksums"
    if [[ ! -f "$SCRIPT_DIR/checksums.txt" ]]; then
        fail "Missing checksums.txt"
        exit 1
    fi

    local check_ok=true
    while IFS= read -r line; do
        local expected_hash expected_file
        expected_hash=$(echo "$line" | awk '{print $1}')
        expected_file=$(echo "$line" | awk '{print $2}')
        if [[ -f "$SCRIPT_DIR/$expected_file" ]]; then
            local actual_hash
            actual_hash=$(sha256sum "$SCRIPT_DIR/$expected_file" | awk '{print $1}')
            if [[ "$actual_hash" == "$expected_hash" ]]; then
                ok "${expected_file}"
            else
                fail "${expected_file} — checksum MISMATCH"
                check_ok=false
            fi
        else
            fail "${expected_file} — file not found"
            check_ok=false
        fi
    done < "$SCRIPT_DIR/checksums.txt"

    if ! $check_ok; then
        fail "Checksum verification failed — bundle may be corrupted"
        exit 1
    fi
    ok "All checksums verified"
}

# ── Install PostgreSQL ───────────────────────────────────────────────────────
install_postgresql() {
    header "Extracting PostgreSQL Standalone"

    # A retry must never erase the cluster created by an earlier wizard run.
    # Runtime upgrades belong to --update, which handles stopping the service.
    if [[ -d "$PGSQL_INSTALL_DIR/data" ]]; then
        if LD_LIBRARY_PATH="$PGSQL_INSTALL_DIR/lib" "$PGSQL_INSTALL_DIR/bin/pg_ctl" --version &>/dev/null; then
            ok "Keeping existing PostgreSQL runtime, data and configuration"
            return 0
        fi
        fail "Existing PostgreSQL data found but the runtime is unusable at ${PGSQL_INSTALL_DIR}"
        fail "Restore the runtime before continuing; the data directory has been preserved"
        return 1
    fi

    local pgsql_tarball
    pgsql_tarball=$(find "$SCRIPT_DIR/runtime" \( -name 'postgresql-*.tar.gz' -o -name 'pgsql-*.tar.gz' \) -print | head -1)

    if [[ -z "$pgsql_tarball" ]]; then
        fail "No PostgreSQL tarball found in runtime/"
        exit 1
    fi

    info "Extracting PostgreSQL to ${PGSQL_INSTALL_DIR}..."
    mkdir -p "$PGSQL_INSTALL_DIR"

    # EnterpriseDB tarballs have a top-level pgsql/ directory
    tar -xzf "$pgsql_tarball" -C "$PGSQL_INSTALL_DIR" --strip-components=1

    # Create postgres system user if needed
    if id postgres &>/dev/null; then
        ok "postgres system user already exists"
    else
        info "Creating postgres system user..."
        useradd --system --shell /usr/sbin/nologin --home-dir "$PGSQL_INSTALL_DIR" postgres
        ok "postgres system user created"
    fi

    # Set ownership (but don't init data dir — deferred to wizard)
    chown -R postgres:postgres "$PGSQL_INSTALL_DIR"

    # Verify
    if LD_LIBRARY_PATH="$PGSQL_INSTALL_DIR/lib" "$PGSQL_INSTALL_DIR/bin/pg_ctl" --version &>/dev/null; then
        ok "PostgreSQL $(LD_LIBRARY_PATH="$PGSQL_INSTALL_DIR/lib" "$PGSQL_INSTALL_DIR/bin/pg_ctl" --version | awk '{print $NF}') extracted"
    else
        fail "PostgreSQL extraction verification failed"
        exit 1
    fi

    # Create log directory
    mkdir -p /var/log
    touch /var/log/nasnet-postgresql.log
    chown postgres:postgres /var/log/nasnet-postgresql.log
}

# nasnet-dns and Xray may run what is replaced here, and a running program can't be
# written over ("Text file busy"). So the new one goes beside it and takes its name.
put_program() {
    cp "$1" "$2.new" && chmod 755 "$2.new" && mv -f "$2.new" "$2" && return 0
    rm -f "$2.new"
    return 1
}

# ── Deploy Artifacts ─────────────────────────────────────────────────────────
deploy_artifacts() {
    header "Deploying Artifacts to ${INSTALL_DIR}"

    # Create directory structure
    mkdir -p "$INSTALL_DIR"/{bin/xray,bin/agent,data/{backups,acme}}

    # Hub binary
    put_program "$SCRIPT_DIR/bin/nasnet-panel" "$INSTALL_DIR/bin/nasnet-panel"
    ok "nasnet-panel-linux binary"

    # Xray binaries — placed into versioned subdirectory so BinaryManager can find them
    local xray_version
    xray_version=$(grep '"xray_version"' "$SCRIPT_DIR/.bundle-manifest" | sed 's/.*: *"\([^"]*\)".*/\1/')
    if [[ -z "$xray_version" ]]; then
        fail "Missing xray_version in .bundle-manifest"
        exit 1
    fi
    mkdir -p "$INSTALL_DIR/bin/xray/v${xray_version}"
    for f in "$SCRIPT_DIR"/bin/xray/xray-*; do
        local dest="$INSTALL_DIR/bin/xray/v${xray_version}/$(basename "$f")"
        put_program "$f" "$dest"
        # Generate SHA256 checksum file expected by BinaryManager
        sha256sum "$dest" | awk '{print $1}' > "${dest}.sha256"
    done
    ok "Xray binaries (v${xray_version}, amd64 + arm64)"

    # Web panel is embedded in the Go binary — no separate deployment needed

    # Remote node agents (both arches) + their version
    if compgen -G "$SCRIPT_DIR/bin/agent/nasnet-agent-*" >/dev/null; then
        mkdir -p "$INSTALL_DIR/bin/agent"
        for f in "$SCRIPT_DIR"/bin/agent/nasnet-agent-*; do put_program "$f" "$INSTALL_DIR/bin/agent/$(basename "$f")"; done
        [[ -f "$SCRIPT_DIR/bin/agent/VERSION" ]] && cp "$SCRIPT_DIR/bin/agent/VERSION" "$INSTALL_DIR/bin/agent/VERSION"
        ok "Node agent binaries"
    fi

    # nasnet-tool (Go TUI binary)
    if [[ -f "$SCRIPT_DIR/bin/nasnet-tool" ]]; then
        put_program "$SCRIPT_DIR/bin/nasnet-tool" "$INSTALL_DIR/bin/nasnet-tool"
        ok "nasnet-tool binary"
    fi

    # nasnet-tool.sh (bash fallback)
    cp "$SCRIPT_DIR/nasnet-tool.sh" "$INSTALL_DIR/nasnet-tool.sh"
    chmod +x "$INSTALL_DIR/nasnet-tool.sh"
    ok "nasnet-tool.sh"

    # System packages for a machine whose apt has nowhere to download from
    if [[ -f "$SCRIPT_DIR/packages.tar" ]]; then
        rm -rf "$INSTALL_DIR/packages"
        mkdir -p "$INSTALL_DIR/packages"
        tar -xf "$SCRIPT_DIR/packages.tar" -C "$INSTALL_DIR/packages" --no-same-owner
        ok "System packages"
    fi

    # Version marker
    echo "$BUNDLE_VERSION" > "$INSTALL_DIR/.version"

    # Bundle manifest (for future reference / offline mode detection)
    cp "$SCRIPT_DIR/.bundle-manifest" "$INSTALL_DIR/.bundle-manifest"

    # The panel runs as root and updates these files itself.
    chown -R root:root "$INSTALL_DIR"

    ok "All artifacts deployed to ${INSTALL_DIR}"
}

# The units and the nasnet command belong to the release too. A panel that
# runs on old ones still works, so a failure here is only said.
update_service_files() {
    local tool="$INSTALL_DIR/nasnet-tool.sh" unit="${UNIT_DIR:-/etc/systemd/system}/${BACKEND_SERVICE}.service"
    # Docker's wrapper unit isn't ours to rewrite
    grep -qs "^ExecStart=${INSTALL_DIR}/bin/nasnet-panel" "$unit" || return 0
    header "Updating Service Files"
    # repair-service first: it also hands over the files of a panel that ran as a login user
    if bash "$tool" repair-service && bash "$tool" update-system; then
        ok "Service files and the nasnet command"
    else
        warn "The service files weren't updated. Try again with: sudo bash ${tool} update-system"
    fi
}

# ── Backup Current Installation ──────────────────────────────────────────────
backup_current() {
    header "Backing Up Current Installation"

    if [[ ! -d "$INSTALL_DIR" ]]; then
        warn "No existing installation found at ${INSTALL_DIR}"
        return 1
    fi

    rm -rf "$ROLLBACK_DIR"
    mkdir -p "$ROLLBACK_DIR"/bin/xray "$ROLLBACK_DIR"/bin/agent

    # Back up binaries
    [[ -f "$INSTALL_DIR/bin/nasnet-panel" ]] && cp "$INSTALL_DIR/bin/nasnet-panel" "$ROLLBACK_DIR/bin/"
    cp -r "$INSTALL_DIR"/bin/xray/. "$ROLLBACK_DIR/bin/xray/" 2>/dev/null || true
    cp -r "$INSTALL_DIR"/bin/agent/. "$ROLLBACK_DIR/bin/agent/" 2>/dev/null || true

    # Back up PostgreSQL binaries (not data — data is preserved in place)
    if [[ -d "$PGSQL_INSTALL_DIR/bin" ]]; then
        mkdir -p "$ROLLBACK_DIR/pgsql"
        cp -r "$PGSQL_INSTALL_DIR/bin" "$ROLLBACK_DIR/pgsql/bin" 2>/dev/null || true
        cp -r "$PGSQL_INSTALL_DIR/lib" "$ROLLBACK_DIR/pgsql/lib" 2>/dev/null || true
        cp -r "$PGSQL_INSTALL_DIR/share" "$ROLLBACK_DIR/pgsql/share" 2>/dev/null || true
    fi

    # Back up version marker
    [[ -f "$INSTALL_DIR/.version" ]] && cp "$INSTALL_DIR/.version" "$ROLLBACK_DIR/.version"

    ok "Current installation backed up to ${ROLLBACK_DIR}"
}

# ── Database Backup ──────────────────────────────────────────────────────────
backup_database() {
    header "Creating Database Backup"

    local backup_dir="$INSTALL_DIR/data/backups"
    mkdir -p "$backup_dir"
    local timestamp
    timestamp=$(date +%Y%m%d_%H%M%S)

    # Detect database type from .env
    local db_driver="postgres"
    if [[ -f "$INSTALL_DIR/.env" ]]; then
        db_driver=$(grep '^DB_DRIVER=' "$INSTALL_DIR/.env" 2>/dev/null | cut -d= -f2 | tr -d '"' || echo "postgres")
    fi

    if [[ "$db_driver" == "sqlite" ]]; then
        local db_path
        db_path=$(grep '^DB_PATH=' "$INSTALL_DIR/.env" 2>/dev/null | cut -d= -f2 | tr -d '"' || echo "$INSTALL_DIR/data/nasnet_panel.db")
        if [[ -f "$db_path" ]]; then
            # what is still in the journal belongs to it
            if ! cp "$db_path" "$backup_dir/pre_update_${timestamp}.db" \
                || { [[ -s "$db_path-wal" ]] && ! cp "$db_path-wal" "$backup_dir/pre_update_${timestamp}.db-wal"; }; then
                fail "The database couldn't be saved, so nothing was updated"
                systemctl start "$BACKEND_SERVICE" 2>/dev/null || true
                exit 1
            fi
            ok "SQLite backup: pre_update_${timestamp}.db"
        else
            warn "SQLite database not found at ${db_path} — skipping backup"
        fi
    else
        # Try bundled pg_dump first, then system pg_dump
        local pg_dump_bin=""
        if [[ -x "$PGSQL_INSTALL_DIR/bin/pg_dump" ]]; then
            pg_dump_bin="$PGSQL_INSTALL_DIR/bin/pg_dump"
        elif command -v pg_dump &>/dev/null; then
            pg_dump_bin="pg_dump"
        fi

        if [[ -n "$pg_dump_bin" ]]; then
            local db_name
            db_name=$(grep '^DB_NAME=' "$INSTALL_DIR/.env" 2>/dev/null | cut -d= -f2 | tr -d '"' || echo "nasnet_panel")
            if sudo -u postgres "$pg_dump_bin" "$db_name" > "$backup_dir/pre_update_${timestamp}.sql" 2>/dev/null; then
                ok "PostgreSQL backup: pre_update_${timestamp}.sql"
            else
                warn "PostgreSQL backup failed — continuing anyway"
            fi
        else
            warn "No pg_dump available — skipping database backup"
        fi
    fi
}

# ── Update Flow ──────────────────────────────────────────────────────────────
do_update() {
    header "Updating nasnet-panel-linux to ${BUNDLE_VERSION}"

    if [[ ! -d "$INSTALL_DIR" ]]; then
        fail "No existing installation found at ${INSTALL_DIR}"
        fail "Use './install.sh' (without --update) for fresh install"
        exit 1
    fi

    local current_version="unknown"
    [[ -f "$INSTALL_DIR/.version" ]] && current_version=$(cat "$INSTALL_DIR/.version")
    info "Current: ${current_version} → New: ${BUNDLE_VERSION}"

    backup_current

    # Stop services
    header "Stopping Services"
    systemctl stop "$BACKEND_SERVICE" 2>/dev/null && ok "${BACKEND_SERVICE} stopped" || true

    # A copy of the database file is only whole while nobody writes
    backup_database

    # Deploy new artifacts
    deploy_artifacts

    # Update PostgreSQL binaries if installed and version changed (preserve data)
    if [[ -d "$PGSQL_INSTALL_DIR/data" ]]; then
        local current_pgsql_version=""
        if [[ -x "$PGSQL_INSTALL_DIR/bin/pg_ctl" ]]; then
            current_pgsql_version=$(LD_LIBRARY_PATH="$PGSQL_INSTALL_DIR/lib" "$PGSQL_INSTALL_DIR/bin/pg_ctl" --version 2>/dev/null | awk '{print $NF}')
        fi

        if [[ "$current_pgsql_version" == *"$BUNDLE_PGSQL_VERSION"* ]]; then
            ok "PostgreSQL ${current_pgsql_version} — up to date"
        else
            # Stop bundled PostgreSQL before replacing binaries
            systemctl stop "$PGSQL_SERVICE" 2>/dev/null || true

            local pgsql_tarball
            pgsql_tarball=$(find "$SCRIPT_DIR/runtime" \( -name 'postgresql-*.tar.gz' -o -name 'pgsql-*.tar.gz' \) -print | head -1)
            if [[ -n "$pgsql_tarball" ]]; then
                info "Updating PostgreSQL binaries (preserving data)..."
                local tmp_data="/tmp/nasnet-pgsql-data-$$"
                mv "$PGSQL_INSTALL_DIR/data" "$tmp_data"
                rm -rf "$PGSQL_INSTALL_DIR"
                mkdir -p "$PGSQL_INSTALL_DIR"
                tar -xzf "$pgsql_tarball" -C "$PGSQL_INSTALL_DIR" --strip-components=1
                mv "$tmp_data" "$PGSQL_INSTALL_DIR/data"
                chown -R postgres:postgres "$PGSQL_INSTALL_DIR"
                ok "PostgreSQL binaries updated (data preserved)"
            fi

            # Restart bundled PostgreSQL
            systemctl start "$PGSQL_SERVICE" 2>/dev/null || true
        fi
    fi

    update_service_files

    # Start services
    header "Starting Services"
    systemctl start "$BACKEND_SERVICE" 2>/dev/null && ok "${BACKEND_SERVICE} started" || fail "${BACKEND_SERVICE} start failed"

    # Health check
    header "Health Check"
    if ! wait_ready; then
        warn "The panel doesn't answer yet"
        info "Check logs: journalctl -u ${BACKEND_SERVICE} -n 30"
    fi

    # Summary
    header "Update Complete"
    echo -e "  ${BOLD}${current_version}${RESET} → ${GREEN}${BOLD}${BUNDLE_VERSION}${RESET}"
    echo ""
    info "Rollback available: sudo ./install.sh --rollback"
}

panel_pid() {
    local pid
    pid=$(systemctl show -p MainPID --value "$BACKEND_SERVICE" 2>/dev/null) || true
    [[ "$pid" == 0 ]] || echo "$pid"
}

# Until the panel answers. A slow PC gets up to 5 minutes, as long as the same process keeps running.
wait_ready() {
    local port="" pid begin=$SECONDS tries=0
    [[ ! -f "$INSTALL_DIR/.env" ]] || port=$(sed -n 's/^APP_PORT="*\([0-9]*\).*/\1/p' "$INSTALL_DIR/.env" | tail -1)
    pid=$(panel_pid)
    until curl -sf --max-time 3 "http://localhost:${port:-9761}/health/ready" &>/dev/null \
        || curl -skf --max-time 3 "https://localhost:${port:-9761}/health/ready" &>/dev/null; do
        tries=$(( tries + 1 ))
        if (( tries >= 15 )); then
            [[ -n "$pid" && "$(panel_pid)" == "$pid" ]] && (( SECONDS - begin < ${NASNET_START_TIMEOUT:-300} )) || return 1
            (( tries > 15 )) || info "The panel is still starting. This can take up to 5 minutes on a slow PC"
        fi
        sleep 2
    done
    ok "Backend health check passed"
}

# restore_dir DIR: the copy goes in whole or not at all.
restore_dir() {
    local new="$INSTALL_DIR/$1.new"
    rm -rf "$new"
    if [[ -d "$ROLLBACK_DIR/$1" ]] && cp -r "$ROLLBACK_DIR/$1" "$new"; then
        rm -rf "${INSTALL_DIR:?}/$1" && mv "$new" "$INSTALL_DIR/$1" && return 0
    fi
    rm -rf "$new"
    return 1
}

# ── Rollback Flow ────────────────────────────────────────────────────────────
do_rollback() {
    header "Rolling Back to Previous Version"

    if [[ ! -d "$ROLLBACK_DIR" ]]; then
        fail "No rollback data found at ${ROLLBACK_DIR}"
        fail "Rollback is only available after an update"
        exit 1
    fi

    local rollback_version="unknown"
    [[ -f "$ROLLBACK_DIR/.version" ]] && rollback_version=$(cat "$ROLLBACK_DIR/.version")
    info "Restoring version: ${rollback_version}"

    # Stop services
    header "Stopping Services"
    systemctl stop "$BACKEND_SERVICE" 2>/dev/null && ok "${BACKEND_SERVICE} stopped" || true
    systemctl stop "$PGSQL_SERVICE" 2>/dev/null || true

    # Restore binaries
    header "Restoring Binaries"
    if [[ ! -f "$ROLLBACK_DIR/bin/nasnet-panel" ]] || ! put_program "$ROLLBACK_DIR/bin/nasnet-panel" "$INSTALL_DIR/bin/nasnet-panel"; then
        fail "The old panel couldn't be put back, so nothing was rolled back"
        systemctl start "$PGSQL_SERVICE" 2>/dev/null || true
        systemctl start "$BACKEND_SERVICE" 2>/dev/null || true
        exit 1
    fi
    ok "nasnet-panel-linux binary"
    local whole=true
    if restore_dir bin/xray; then ok "Xray binaries"; else whole=false; fail "The old Xray binaries couldn't be put back; the newer ones stay"; fi
    if [[ -d "$ROLLBACK_DIR/bin/agent" ]]; then
        if restore_dir bin/agent; then ok "Node agent binaries"; else whole=false; fail "The old node agents couldn't be put back; the newer ones stay"; fi
    fi

    # Web panel is embedded in the Go binary — no separate restore needed

    # Restore PostgreSQL binaries (preserve data dir)
    if [[ -d "$ROLLBACK_DIR/pgsql/bin" ]]; then
        # --remove-destination: psql or a dump may still run one of them
        if cp -r --remove-destination "$ROLLBACK_DIR/pgsql/bin" "$ROLLBACK_DIR/pgsql/lib" "$ROLLBACK_DIR/pgsql/share" "$PGSQL_INSTALL_DIR/"; then
            ok "PostgreSQL binaries"
        else
            whole=false; fail "The old PostgreSQL binaries couldn't be put back"
        fi
        chown -R postgres:postgres "$PGSQL_INSTALL_DIR"
    fi

    # Restore version marker
    [[ -f "$ROLLBACK_DIR/.version" ]] && cp "$ROLLBACK_DIR/.version" "$INSTALL_DIR/.version"

    # Start services
    header "Starting Services"
    systemctl start "$PGSQL_SERVICE" 2>/dev/null || true
    systemctl start "$BACKEND_SERVICE" 2>/dev/null && ok "${BACKEND_SERVICE} started" || { whole=false; fail "${BACKEND_SERVICE} start failed"; }

    if ! wait_ready; then
        whole=false; fail "The panel doesn't answer. See: journalctl -u ${BACKEND_SERVICE} -n 30"
    fi

    if [[ $whole != true ]]; then
        header "Rollback Not Complete"
        fail "Version ${rollback_version} is back, but not everything worked; see above"
        exit 1
    fi
    header "Rollback Complete"
    info "Restored version: ${rollback_version}"
}

# ── Fresh Install Flow ───────────────────────────────────────────────────────
do_install() {
    header "Installing nasnet-panel-linux ${BUNDLE_VERSION}"

    # Check for existing installation
    if [[ -d "$INSTALL_DIR" ]] && [[ -f "$INSTALL_DIR/bin/nasnet-panel" ]]; then
        local current_version="unknown"
        [[ -f "$INSTALL_DIR/.version" ]] && current_version=$(cat "$INSTALL_DIR/.version")
        warn "Existing installation detected (${current_version}) at ${INSTALL_DIR}"
        echo ""
        echo -e "  To update: ${BOLD}sudo ./install.sh --update${RESET}"
        echo ""
        warn "Panel binaries will be replaced; existing database data and configuration are preserved"
    fi

    # nasnet-tool.sh knows what a router needs; ask it before unpacking anything
    local role=0
    if [[ "$PROGRESS" == true ]]; then
        # nobody to ask, and the app shows the reasons
        LAST_FAIL=$(NASNET_INSTALL_COMMAND="sudo ./install.sh" bash "$SCRIPT_DIR/nasnet-tool.sh" router-check "${TOOL_ARGS[@]}" 2>&1) || role=$?
        echo "$LAST_FAIL"
        LAST_FAIL=$(sed $'s/\x1b\\[[0-9;]*m//g' <<< "$LAST_FAIL" | sed -n 's/^ *✘ //p' | paste -sd' ' -)
    else
        NASNET_INSTALL_COMMAND="sudo ./install.sh" bash "$SCRIPT_DIR/nasnet-tool.sh" router-check ${TOOL_ARGS[@]+"${TOOL_ARGS[@]}"} || role=$?
    fi
    case $role in
        0) ;;
        3) TOOL_ARGS+=(--vpn-server) ;;
        *) exit 1 ;;
    esac

    header "Review Offline Deployment"
    info "Bundle: ${BUNDLE_VERSION} (${BUNDLE_ARCH})"
    info "Panel binaries and management tools: ${INSTALL_DIR}"
    info "PostgreSQL runtime: ${PGSQL_INSTALL_DIR} (existing data is kept)"
    info "File owner and panel service user: root"
    echo ""
    if [[ "$ASSUME_YES" != true ]]; then
        local confirm=""
        read -rp "  Deploy these bundle files and open the setup wizard? [y/N] " confirm
        if [[ ! "$confirm" =~ ^[Yy]$ ]]; then
            info "Cancelled — no files were deployed"
            return 0
        fi
    fi

    install_postgresql
    deploy_artifacts
    bundle_step ok "$BUNDLE_VERSION"

    # nasnet-tool.sh does the rest
    if [[ "$ASSUME_YES" != true ]]; then
        header "Launching Setup Wizard"
        info "Handing off to nasnet-tool.sh for interactive configuration..."
        echo ""
    fi

    exec "$INSTALL_DIR/nasnet-tool.sh" --offline ${TOOL_ARGS[@]+"${TOOL_ARGS[@]}"}
}

# ── Main ─────────────────────────────────────────────────────────────────────
trap report_failure EXIT
parse_args "$@"
[[ "$MODE" == install ]] || PROGRESS=false
bundle_step running

echo ""
echo -e "  ${BOLD}nasnet-panel-linux Offline Installer${RESET}"
echo -e "  ${DIM}─────────────────────────────${RESET}"
echo ""

preflight

case "$MODE" in
    install)  do_install ;;
    update)   do_update ;;
    rollback) do_rollback ;;
esac
