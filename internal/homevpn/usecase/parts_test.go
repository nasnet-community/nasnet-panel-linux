package usecase

import (
	"context"
	"errors"
	"net/netip"
	"slices"
	"testing"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/homevpntest"
)

// The stand-ins have to keep up with the interfaces.
var (
	_ XrayConfig      = (*homevpntest.Xray)(nil)
	_ PanelLogin      = (*homevpntest.Home)(nil)
	_ HomeSetup       = (*homevpntest.Home)(nil)
	_ HomeLines       = (*homevpntest.Home)(nil)
	_ PublicIPChecker = (*homevpntest.Home)(nil)
	_ ModemPorts      = (*homevpntest.Home)(nil)
	_ OutsideCaller   = (*homevpntest.Home)(nil)
	_ AddressWatcher  = (*homevpntest.Home)(nil)
	_ SiteFinder      = (*homevpntest.Sites)(nil)
	_ VPSInstaller    = (*homevpntest.VPS)(nil)
)

func TestStandIns_FailOnceAndKeepTheOrder(t *testing.T) {
	ctx, p := context.Background(), homevpntest.New()
	p.Fail("InstallOnVPS", domain.Fail(domain.CodeInstallFailed, domain.Params{"what": "the upload"}, nil))
	in := domain.VPSInstall{Access: domain.VPSAccess{Address: homevpntest.VPSAddr}, NodeID: 12, Port: 443}
	if _, err := p.VPS.InstallOnVPS(ctx, in, nil); domain.ProblemOf(err).Code != domain.CodeInstallFailed {
		t.Errorf("first try: %v", err)
	}
	if got, err := p.VPS.InstallOnVPS(ctx, in, nil); err != nil || got.NodeID != 12 {
		t.Errorf("second try: %+v %v", got, err)
	}
	if _, err := p.Home.OpenModemPort(ctx, 443); err != nil {
		t.Error(err)
	}
	want := []string{"InstallOnVPS 12 443", "InstallOnVPS 12 443", "OpenModemPort 443"}
	if got := p.List(); !slices.Equal(got, want) {
		t.Errorf("calls %q, want %q", got, want)
	}
}

func TestStandIns_ANewAddressIsToldUntilSomebodyTakesIt(t *testing.T) {
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	p := homevpntest.New()
	next := netip.MustParseAddr("203.0.113.142")
	links, told := homevpntest.OutsideAddr, 0
	go p.Home.WatchHomeAddress(ctx, func() netip.Addr { return links }, func(_ context.Context, now netip.Addr) error {
		if told++; told == 1 {
			return errors.New("not now")
		}
		links = now
		return nil
	})
	if err := p.Home.MoveTo(ctx, next); err == nil || told != 1 {
		t.Errorf("told %d times, %v", told, err)
	}
	for range 2 {
		if err := p.Home.MoveTo(ctx, next); err != nil || told != 2 || links != next {
			t.Errorf("told %d times, %v", told, err)
		}
	}
}
