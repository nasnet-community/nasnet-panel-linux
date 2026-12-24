package domain

import (
	"context"

	auditDomain "github.com/nasnet-community/nasnet-panel-linux/internal/audit/domain"
)

type Setting struct {
	Key             string `gorm:"primaryKey" json:"key"`
	Value           string `json:"value"`
	Type            string `json:"type"`     // string, int, bool, json
	Category        string `json:"category"` // general, xray, telegram
	Description     string `json:"description"`
	Label           string `json:"label"`
	Sensitive       bool   `gorm:"default:false" json:"sensitive,omitempty"`
	RequiresRestart bool   `gorm:"default:false" json:"requires_restart,omitempty"`
}

// Login reads this row on every request, so writing it changes the password without a restart.
const AdminPasswordHashKey = "admin_password_hash"

// AdminPasswordHashSetting is the row both the panel and the CLI reset write.
func AdminPasswordHashSetting(hash string) *Setting {
	return &Setting{
		Key:         AdminPasswordHashKey,
		Value:       hash,
		Type:        "string",
		Category:    "admin",
		Description: "Hashed admin password (managed by change-password)",
		Label:       "Admin Password Hash",
		Sensitive:   true,
	}
}

// BuiltinXrayKey is the Xray version picked for the built-in node; empty follows the panel.
const BuiltinXrayKey = "builtin_xray_version"

// BuiltinXraySetting is the row the seed and the node's Xray dialog write.
func BuiltinXraySetting(version string) *Setting {
	return &Setting{
		Key:         BuiltinXrayKey,
		Value:       version,
		Type:        "string",
		Category:    "admin",
		Description: "The Xray version picked for the built-in node. Empty runs the version this panel was tested with.",
		Label:       "Built-in Node Xray",
	}
}

// The panel's mode and setup state. Only internal/setup writes these rows.
const (
	PanelModeKey       = "panel_mode"
	SetupStateKey      = "setup_state"
	SetupStepKey       = "setup_step"
	SetupKindKey       = "setup_kind"
	SetupFinishedAtKey = "setup_finished_at"
	SetupNewInstallKey = "setup_new_install"
	// SetupStartedByKey is who pressed Apply, until the setup is finished.
	SetupStartedByKey = "setup_started_by"
	// SetupPortsKey is what the setup did to this server and has to take back.
	SetupPortsKey = "setup_open_ports"
	// HomeVPNStateKey is the VPN server on a router: what is set up, how far its
	// job is and what it has to take back. Only internal/homevpn writes it.
	HomeVPNStateKey = "home_vpn_state"
	// AddressLookupKey is the last address an outside service saw this server on.
	AddressLookupKey = "public_address_lookup"
)

// PublicAddressKey is the address links carry instead of the built-in node's own.
const PublicAddressKey = "public_address"

var setupLabels = map[string]string{
	PanelModeKey:       "Panel Mode",
	SetupStateKey:      "Setup State",
	SetupStepKey:       "Setup Step",
	SetupKindKey:       "Setup Kind",
	SetupFinishedAtKey: "Setup Finished At",
	SetupNewInstallKey: "New Install",
	SetupStartedByKey:  "Setup Started By",
	SetupPortsKey:      "Opened Ports",
	HomeVPNStateKey:    "VPN Server",
	AddressLookupKey:   "Looked-up Address",
}

// SetupSetting builds one of the rows above, hidden from the settings page.
func SetupSetting(key, value string) *Setting {
	return &Setting{
		Key:         key,
		Value:       value,
		Type:        "string",
		Category:    "admin",
		Description: "Kept by the panel itself",
		Label:       setupLabels[key],
	}
}

// ImportResult says what an import changed and what it left out.
type ImportResult struct {
	Applied []string `json:"applied"`
	Unknown []string `json:"unknown"` // keys this panel doesn't have
	Refused []string `json:"refused"` // admin-only and protected keys
	Masked  int      `json:"masked"`  // secrets, masked in the export
}

type SettingRepository interface {
	GetAll(ctx context.Context) ([]*Setting, error)
	GetByKey(ctx context.Context, key string) (*Setting, error)
	Update(ctx context.Context, setting *Setting) error
	UpdateMany(ctx context.Context, settings []*Setting) error
}

type SettingUsecase interface {
	GetAll(ctx context.Context) (map[string][]*Setting, error) // Grouped by category
	UpdateMany(ctx context.Context, settings []*Setting) error
	// Import applies an export file's settings, skipping unknown, admin-only
	// and masked ones.
	Import(ctx context.Context, settings []*Setting) (*ImportResult, error)
	GetByKey(ctx context.Context, key string) (string, error) // Helper to get value directly
	// RawValues returns every stored value, unmasked; never send it to a client.
	RawValues(ctx context.Context) (map[string]string, error)
	SeedDefaults(ctx context.Context) error // Seed default settings
	SetOnMaintenanceChange(fn func())
	SetOnOutboundProxyChange(fn func(proxyURL string, enabled map[string]bool))
	SetOnRouterHealthChange(fn func())
	SetAuditUsecase(auc auditDomain.AuditLogUsecase)
	ReseedEnvSettings(ctx context.Context) error
}
