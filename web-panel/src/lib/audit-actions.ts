import type { TFunction } from "i18next"

/** Every action the panel writes to its audit log. A test compares this with the Go code. */
export const AUDIT_ACTIONS = [
    "user.ban", "user.unban", "user.toggle_admin", "user.update_notes",
    "subscription.extend", "subscription.revoke", "subscription.pause", "subscription.resume",
    "subscription.set_data", "subscription.add_data", "subscription.reset_data", "subscription.set_expiry",
    "subscription.regen_key", "subscription.rename", "subscription.delete", "subscription.bulk",
    "subscription.set_data_limit", "subscription.set_max_devices", "subscription.view_access_history", "subscription.search_access_history",
    "access_history.global_search",
    "node.create", "node.update", "node.delete", "node.wipe",
    "node.nuke",
    "xray.binary_upload", "xray.binary_delete",
    "settings.update", "settings.https_certificate",
    "auth.password_change", "auth.admin_login",
    "data.export", "data.backup",
    "backup.delete", "backup.download",
    "restore.start", "restore.complete", "restore.failed",
    "database.cleanup",
    "retention.cleanup",
    "server.restart",
    "panel.update", "panel.rollback", "panel.update_schedule", "panel.update_cancel",
    "panel.update_upload",
    "setup.mode", "setup.applied", "setup.skipped", "setup.open_port",
    "network.view_wifi_password", "network.panel_access",
    "home_vpn.set_up", "home_vpn.retry", "home_vpn.turn", "home_vpn.host",
    "home_vpn.site", "home_vpn.remove", "home_vpn.left_on_vps", "home_vpn.address_changed",
    "home_vpn.leave_run", "home_vpn.vps_update",
    "home_vpn.person_add", "home_vpn.person_edit", "home_vpn.person_new_link", "home_vpn.person_link", "home_vpn.person_turn", "home_vpn.person_remove",
    "cert_rotate", "cert_rotate_expiring", "cert_revoke_orphans", "cert_purge",
    "cert_strict_mode", "cert_revoke", "cert_delete", "cert_key_reveal",
    "starlink_reboot", "starlink_stow", "starlink_unstow", "starlink_clear_map",
    "starlink_self_test", "starlink_gps_inhibit", "starlink_gps_restore", "starlink_factory_reset",
]

/** What an action is called on the page, or its own name while it has no words. */
export function auditWords(t: TFunction<"logs">, action: string): string {
    // Dots would read as nested keys
    return t(`audit.actionValue.${action.replace(/\./g, "_")}`, { defaultValue: action })
}
