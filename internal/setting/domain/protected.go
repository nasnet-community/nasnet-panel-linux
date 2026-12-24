package domain

import "context"

// protectedKeys may only be written by their owning feature; the generic
// settings API skips them.
var protectedKeys = map[string]bool{
	AdminPasswordHashKey:     true, // changing it takes the old password
	"agent_cert_strict_mode": true,
	SelfSignedCertKey:        true,
	BuiltinXrayKey:           true,
	PanelModeKey:             true,
	SetupStateKey:            true,
	SetupStepKey:             true,
	SetupKindKey:             true,
	SetupFinishedAtKey:       true,
	SetupNewInstallKey:       true,
	SetupStartedByKey:        true,
	SetupPortsKey:            true,
	HomeVPNStateKey:          true,
	AddressLookupKey:         true,
}

// SelfSignedCertKey holds the panel's self-signed certificate and key as
// one PEM blob, in the hidden admin category.
const SelfSignedCertKey = "panel_tls_self_signed"

type protectedWriteKey struct{}

// AllowProtectedWrite marks ctx as coming from the feature that owns a
// protected key.
func AllowProtectedWrite(ctx context.Context) context.Context {
	return context.WithValue(ctx, protectedWriteKey{}, true)
}

func ProtectedWriteAllowed(ctx context.Context) bool {
	v, _ := ctx.Value(protectedWriteKey{}).(bool)
	return v
}

func IsProtectedKey(key string) bool { return protectedKeys[key] }
