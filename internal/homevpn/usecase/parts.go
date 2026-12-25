// Package usecase runs the VPN server on a home router.
package usecase

import (
	"context"
	"net/netip"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	networkDomain "github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
)

// What the job needs from the rest of the panel. A failure a person can do
// something about is a *domain.Problem. Every call may run twice.
// internal/homevpn/homevpntest has a stand-in for each.

// XrayConfig builds and sends the config of a node. The node service is one.
type XrayConfig interface {
	// UseHomeVPN is called once, before the first config is built.
	UseHomeVPN(source domain.XraySource)
	// PushConfigViaAgent asks the source again and sends what comes out.
	PushConfigViaAgent(ctx context.Context, nodeID uint) error
}

// PanelLogin closes the panel's login from outside. The network service is one.
type PanelLogin interface {
	// SetPanelAccess changes nothing while a verdict still needs a yes.
	SetPanelAccess(ctx context.Context, homeOnly, confirmed bool, from networkDomain.Caller) (domain.PanelAccess, []networkDomain.Verdict, error)
}

// HomeSetup tells how the router's own setup went, for a request that was held
// when the panel restarted.
type HomeSetup interface {
	SetupRun(ctx context.Context) (*networkDomain.SetupRun, error)
}

// SiteFinder finds the site REALITY pairs with.
type SiteFinder interface {
	// FindSite tells what it has so far. With its time up it gives the best of
	// that, or CodeNoSite.
	FindSite(ctx context.Context, q domain.SiteQuery, tell func(domain.SiteSearch)) (domain.Site, error)
	// CheckSite looks at one typed by hand. CodeNoSite when it doesn't fit.
	CheckSite(ctx context.Context, q domain.SiteQuery, name string) (domain.Site, error)
}

// VPSInstaller puts our part on a VPS and takes it away again.
type VPSInstaller interface {
	// LookAtVPS signs in and changes nothing. A VPS that doesn't fit is a
	// result, not an error. LoginID stays empty: the caller keeps the login. With
	// VPSHostKeyChanged HostKey is the new one, which was refused. port is the one
	// people should use, 0 for the usual one.
	LookAtVPS(ctx context.Context, a domain.VPSAccess, port int) (domain.VPSCheck, error)
	// InstallOnVPS leaves nothing behind when it fails, except with
	// CodeVPSUnreachable or CodeInternal. domain.ErrUntouched comes along when it
	// failed before it changed anything.
	InstallOnVPS(ctx context.Context, in domain.VPSInstall, tell domain.Progress) (domain.VPSInstalled, error)
	// RemoveFromVPS needs no login. CodeVPSUnreachable when nobody answers.
	RemoveFromVPS(ctx context.Context, was domain.VPSInstalled) error
	// CleanCommand does the same by hand, on the VPS itself.
	CleanCommand(was domain.VPSInstalled) string
	// NewerForVPS is what the VPS is behind with, never an older build. xray is
	// the version it should run, empty for the one this panel ships.
	NewerForVPS(ctx context.Context, on domain.VPSInstalled, xray string) ([]domain.VPSUpdate, error)
	// UpdateVPS sends one of them. If the tunnel isn't back within a minute the
	// VPS takes its old build again, and this is domain.ErrWentBack.
	UpdateVPS(ctx context.Context, on domain.VPSInstalled, u domain.VPSUpdate, tunnelID uint) error
}

// HomeLines is the way out over the home internet line.
type HomeLines interface {
	// HomeLine asks nobody: Outside is empty unless somebody learned it lately.
	HomeLine(ctx context.Context) (domain.LineStatus, error)
	// LookAtHomeLine asks for Outside now, for whoever hands it out or saves it.
	// That can take ten seconds.
	LookAtHomeLine(ctx context.Context) (domain.LineStatus, error)
	// OverHomeLine opens the line for as long as do runs, set up or not, and
	// leaves nothing behind. domain.ErrNetworkBusy while the network changes.
	OverHomeLine(ctx context.Context, line domain.LinePick, do func(context.Context, domain.DialFunc) error) error
}

// PublicIPChecker finds out if phones can come in over a line.
type PublicIPChecker interface {
	CheckPublicIP(ctx context.Context, q domain.PublicIPQuestion) (domain.PublicIPCheck, error)
}

// ModemPorts opens the one port on the modem.
type ModemPorts interface {
	// OpenModemPort keeps it open until it is closed or the panel stops. Another
	// port than before replaces it.
	OpenModemPort(ctx context.Context, port int) (domain.OnModem, error)
	CloseModemPort(ctx context.Context) error
}

// OutsideCaller calls this router, or the VPS, through the VPN.
type OutsideCaller interface {
	// CallFromOutside is unknown, not an error, while the VPN is down.
	CallFromOutside(ctx context.Context, to netip.AddrPort, site string) (domain.Outside, error)
}

// AddressWatcher notices a new public address.
type AddressWatcher interface {
	// WatchHomeAddress runs until ctx ends. known is the address the links
	// carry, zero while it isn't known. changed is told again until it takes one.
	WatchHomeAddress(ctx context.Context, known func() netip.Addr, changed func(ctx context.Context, now netip.Addr) error)
}

// Refused is a request the checks turned down.
type Refused struct{ Verdicts []networkDomain.Verdict }

func (r *Refused) Error() string { return "some answers need to change first" }
