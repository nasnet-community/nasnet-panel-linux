package usecase

import (
	"errors"
	"strings"
	"testing"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/homevpntest"
)

const ownName = "vpn.example.org"

func (w *world) resolve(name, to string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.resolved[name] = to
}

// The dialog stays open with "Check again" while the name leads elsewhere.
func TestTheSameNameAgainOnlyLooks(t *testing.T) {
	for _, way := range bothWays {
		w, p := setUp(t, way)
		here := homevpntest.OutsideAddr.String()
		if way == domain.WayVPS {
			here = homevpntest.VPSAddr.String()
		}
		for i, to := range []string{"", "198.51.100.9", here, here} {
			w.resolve(ownName, to)
			parts, rows := len(w.List()), len(w.history())
			v, verdicts, err := p.SetHost(t.Context(), "VPN.example.org")
			if err != nil || v.Host != ownName || !v.OwnDomain {
				t.Fatalf("%s: %+v %v", way, v, err)
			}
			if warned := len(verdicts) == 1 && verdicts[0].Message == domain.SayElsewhere && verdicts[0].Level == "warn"; warned != (to != here) || (!warned && len(verdicts) > 0) {
				t.Errorf("%s: leads to %q: %+v", way, to, verdicts)
			}
			if did := strings.Join(append(w.List()[parts:], w.history()[rows:]...), ", "); i > 0 && (strings.Contains(did, "UpdateInbound") || strings.Contains(did, "PushConfig")) {
				t.Errorf("%s: looking again restarts the connection: %s", way, did)
			}
		}
		if in := w.connection(t); in.Address != ownName {
			t.Errorf("%s: the links carry %q", way, in.Address)
		}
		if link, err := p.PersonLink(t.Context(), p.now().Made[0]); err != nil || link.Host != ownName {
			t.Errorf("%s: %+v %v", way, link, err)
		}
		if v, verdicts, err := p.SetHost(t.Context(), ""); err != nil || len(verdicts) != 0 || v.Host != here || v.OwnDomain {
			t.Errorf("%s: back to the address: %+v %+v %v", way, v, verdicts, err)
		}
	}
}

func TestHostRefused(t *testing.T) {
	w, p := setUp(t, domain.WayPublicIP)
	var no *Refused
	if _, _, err := p.SetHost(t.Context(), "http://vpn"); !errors.As(err, &no) || no.Verdicts[0].Message != domain.SayNotADomain {
		t.Errorf("%v", err)
	}
	w.fail("UpdateInbound", errors.New("xray says no"))
	if _, _, err := p.SetHost(t.Context(), ownName); err == nil || p.now().Server.Domain != "" {
		t.Errorf("the row says %q: %v", p.now().Server.Domain, err)
	}
	p = newWorld(t).boot().start()
	if _, _, err := p.SetHost(t.Context(), ownName); !errors.Is(err, domain.ErrNotSetUp) {
		t.Errorf("nothing is set up: %v", err)
	}
}
