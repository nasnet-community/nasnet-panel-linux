package usecase

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/url"
	"runtime/debug"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/agent/probe"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/product"
	productXray "github.com/nasnet-community/nasnet-panel-linux/pkg/product/xray"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/wgkey"
	"github.com/xtls/xray-core/features/stats"
)

// The last step is about the link in the QR code: a setup whose link leads
// elsewhere, or is turned away, isn't finished.
func TestTheLinkInTheCodeIsTried(t *testing.T) {
	another, err := wgkey.GeneratePrivateKey()
	if err != nil {
		t.Fatal(err)
	}
	swap := func(old, new string) func(string) string {
		return func(l string) string { return strings.Replace(l, old, new, 1) }
	}
	query := func(key, value string) func(string) string {
		return func(l string) string {
			u, _ := url.Parse(l)
			q := u.Query()
			q.Set(key, value)
			u.RawQuery = q.Encode()
			return u.String()
		}
	}
	for _, c := range []struct {
		name  string
		kind  domain.ConnectionType
		set   func(*fakePanel)
		tries int
		fails bool
	}{
		{name: "it gets through", kind: domain.TypeVLESSReality, tries: 1},
		{name: "after Xray is back up", kind: domain.TypeVLESSReality, set: func(f *fakePanel) { f.refuse = 2 }, tries: 3},
		{name: "turned away", kind: domain.TypeVLESSReality, set: func(f *fakePanel) { f.refuse = 100 }, tries: linkTries, fails: true},
		{name: "another address", kind: domain.TypeVLESSReality, set: func(f *fakePanel) { f.badLink = swap("203.0.113.24", "10.0.0.4") }, fails: true},
		{name: "another port", kind: domain.TypeVLESSReality, set: func(f *fakePanel) { f.badLink = swap(":443", ":8443") }, fails: true},
		{name: "another transport", kind: domain.TypeVLESSReality, set: func(f *fakePanel) { f.badLink = query("type", "grpc") }, fails: true},
		{name: "another security", kind: domain.TypeVLESSReality, set: func(f *fakePanel) { f.badLink = query("security", "tls") }, fails: true},
		{name: "no flow", kind: domain.TypeVLESSReality, set: func(f *fakePanel) { f.badLink = query("flow", "") }, fails: true},
		{name: "another site", kind: domain.TypeVLESSReality, set: func(f *fakePanel) { f.badLink = query("sni", "www.example.org") }, fails: true},
		{name: "another key", kind: domain.TypeVLESSReality, set: func(f *fakePanel) { f.badLink = query("pbk", another) }, fails: true},
		{name: "another short ID", kind: domain.TypeVLESSReality, set: func(f *fakePanel) { f.badLink = query("sid", "ab") }, fails: true},
		{name: "Shadowsocks", kind: domain.TypeShadowsocks, tries: 1},
		{name: "WireGuard", kind: domain.TypeWireGuard},
		{name: "WireGuard, another server key", kind: domain.TypeWireGuard, set: func(f *fakePanel) { f.badLink = query("publickey", another) }, fails: true},
		{name: "WireGuard, another shared key", kind: domain.TypeWireGuard, set: func(f *fakePanel) { f.badLink = query("presharedkey", another) }, fails: true},
		{name: "WireGuard, another address inside", kind: domain.TypeWireGuard, set: func(f *fakePanel) { f.badLink = query("address", "10.66.0.9/32") }, fails: true},
		{name: "WireGuard, another phone's key", kind: domain.TypeWireGuard, set: func(f *fakePanel) {
			f.badLink = func(l string) string {
				return strings.Replace(l, url.User(f.phoneKey).String(), url.User(another).String(), 1)
			}
		}, fails: true},
	} {
		s, f, _ := newServer(t, domain.RoleServer)
		if c.set != nil {
			c.set(f)
		}
		r := apply(t, s, request(c.kind, 0))
		if (r.Phase == domain.PhaseFailed) != c.fails || len(f.tried) != c.tries {
			t.Errorf("%s: %s after %d tries, want %d; %+v", c.name, r.Phase, len(f.tried), c.tries, r.Error)
		}
		if c.fails && (r.Error == nil || r.Error.Step != domain.StepAnswer || len(f.people)+len(f.inbounds) != 0) {
			t.Errorf("%s: %+v, %d people and %d connections left", c.name, r.Error, len(f.people), len(f.inbounds))
		}
	}
}

// Only a refusal by this server undoes the setup. What can be the fault of a
// site or of the internet is said on the last page.
func TestTheOutsideWorldUndoesNothing(t *testing.T) {
	const first, second = 1, 2 // of coverSites
	away := func(f *fakePanel) { f.noCover = true; delete(f.sites, coverSites[first]) }
	for _, c := range []struct {
		name  string
		kind  domain.ConnectionType
		set   func(*fakePanel)
		tries int
		warns string // a part of it
		fails bool
	}{
		{name: "the first site hangs up", kind: domain.TypeShadowsocks, set: func(f *fakePanel) { f.closed = coverSites[first] }, tries: 2},
		{name: "the site of REALITY hangs up", kind: domain.TypeVLESSReality, set: func(f *fakePanel) { f.closed = coverSites[first] }, tries: 2},
		{name: "turned away, and the second site hangs up", kind: domain.TypeShadowsocks, set: func(f *fakePanel) { f.closed, f.refuse = coverSites[second], 100 }, tries: linkTries, fails: true},
		{name: "no internet", kind: domain.TypeShadowsocks, set: func(f *fakePanel) { f.offline = true }, tries: linkTries, warns: "the link of Sara couldn't be tested"},
		{name: "no internet, REALITY", kind: domain.TypeVLESSReality, set: func(f *fakePanel) { f.offline = true }, tries: linkTries, warns: "the link of Sara couldn't be tested"},
		{name: "no site passes", kind: domain.TypeShadowsocks, set: func(f *fakePanel) { f.sites = nil }, warns: "the link of Sara couldn't be tested"},
		{name: "REALITY's site is gone since the plan", kind: domain.TypeVLESSReality, set: func(f *fakePanel) { f.onAdd = func() { away(f) } }, warns: coverSites[first] + " doesn't answer this server right now"},
		{name: "REALITY's site is fine, its handshake doesn't come back", kind: domain.TypeVLESSReality, set: func(f *fakePanel) { f.noCover = true }, fails: true},
		{name: "nothing on the port", kind: domain.TypeVLESSReality, set: func(f *fakePanel) {
			f.onAdd = func() { away(f); f.failAnswer = errors.New("connection refused") }
		}, fails: true},
	} {
		s, f, _ := newServer(t, domain.RoleServer)
		f.sites[coverSites[second]] = goodSite(coverSites[second], 4000)
		c.set(f)
		req := request(c.kind, 0)
		req.Person.Name = "Sara"
		r := apply(t, s, req)
		if (r.Phase == domain.PhaseFailed) != c.fails || len(f.tried) != c.tries {
			t.Errorf("%s: %s after %d tries, want %d; %+v", c.name, r.Phase, len(f.tried), c.tries, r.Error)
			continue
		}
		if c.fails {
			if r.Error.Step != domain.StepAnswer || len(f.people)+len(f.inbounds) != 0 {
				t.Errorf("%s: %+v, %d people and %d connections left", c.name, r.Error, len(f.people), len(f.inbounds))
			}
			continue
		}
		if got := r.Result.Warning; (got == "") != (c.warns == "") || !strings.Contains(got, c.warns) {
			t.Errorf("%s: says %q, want %q", c.name, got, c.warns)
		}
		if len(f.people) != 1 || len(f.inbounds) != 1 {
			t.Errorf("%s: %d people and %d connections, want one of each", c.name, len(f.people), len(f.inbounds))
		}
	}
}

// The same through Xray itself: only a link it turns away counts as refused.
func TestXrayIsNotBlamedForASite(t *testing.T) {
	const user = "0e4bd1a9-3c0c-4f5a-9d55-0a1c1b3f7f10"
	port := freePort(t, "tcp")
	plan := &domain.ServerPlan{
		Address: domain.AddressChoice{Kind: domain.KindIP, Value: "127.0.0.1"}, Person: domain.Person{Name: "Sara"},
		Connection: domain.PlannedConnection{Type: domain.TypeShadowsocks, Port: port},
	}
	in, err := buildInbound(1, plan, 0)
	if err != nil {
		t.Fatal(err)
	}
	in.Listen = "127.0.0.1"
	startXray(t, in)
	linkOf := func(id string) string {
		d := product.LinkDetail(in, &nodeDomain.Node{Name: "vps", IP: "127.0.0.1"})
		d.ConfigID = id
		link, err := productXray.Link(d, "vps")
		if err != nil {
			t.Fatal(err)
		}
		return link
	}
	silent, rude := silentSite(t), rudeSite(t)
	nobody := net.JoinHostPort("127.0.0.1", strconv.Itoa(freePort(t, "tcp")))
	for _, c := range []struct {
		name          string
		user          string
		first, second string
		want          error // nil: it got through
		refused       bool
	}{
		{name: "both sites are silent", user: user, first: silent, second: silent},
		{name: "the first one hangs up", user: user, first: rude, second: silent},
		{name: "both hang up", user: user, first: rude, second: rude, want: errUntested},
		{name: "nobody is there", user: user, first: nobody, second: nobody, want: errUntested},
		{name: "another person", user: "0e4bd1a8" + user[8:], first: silent, second: rude, refused: true},
		{name: "another person, no internet", user: "0e4bd1a8" + user[8:], first: nobody, second: nobody, want: errUntested},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			s, f, _ := newServer(t, domain.RoleServer)
			f.sites[coverSites[2]], f.inbounds[7] = goodSite(coverSites[2], 4000), in
			at := map[string]string{coverSites[1] + ":443": c.first, coverSites[2] + ":443": c.second}
			s.d.TryLink = func(ctx context.Context, link, site string) error {
				return probe.Holds(ctx, link, at[site], 4*time.Second, false)
			}
			s.d.Waits = func(ctx context.Context, site string) error { return probe.Waits(ctx, at[site], 5*time.Second) }
			j := &job{s: s, plan: plan, inboundID: 7, result: domain.RunResult{Name: "Sara", Link: linkOf(c.user)}}
			err := j.tryLink(t.Context())
			if c.refused != (err != nil && !errors.Is(err, errUntested)) || !errors.Is(err, c.want) && !c.refused {
				t.Fatalf("%v, want %v (refused: %v)", err, c.want, c.refused)
			}
		})
	}
}

// A new person is on the running Xray, then off, then on again.
func TestTheLinkIsTriedAfterTheQueue(t *testing.T) {
	s, f, _ := newServer(t, domain.RoleServer)
	f.queued = 3
	s.d.TryLink = func(context.Context, string, string) error {
		if f.queued >= 0 {
			return errors.New("too early")
		}
		return nil
	}
	if r := apply(t, s, request(domain.TypeVLESSReality, 0)); r.Phase != domain.PhaseDone {
		t.Fatalf("%+v", r.Error)
	}
}

func TestLinkAddressAndSecrets(t *testing.T) {
	for link, want := range map[string]string{
		"vless://u@203.0.113.24:443?type=tcp#a@b":     "203.0.113.24:443",
		"ss://YWVz/zo+a@[2001:db8::1]:8388#a?b":       "[2001:db8::1]:8388",
		"hysteria2://p@vpn.example.com:443/?sni=x@y":  "vpn.example.com:443",
		"vmess://eyJhZGQiOiIyMDMuMC4xMTMuMjQifQ==#ab": "vmess://eyJhZGQiOiIyMDMuMC4xMTMuMjQifQ==",
	} {
		if got := linkAddress(link); got != want {
			t.Errorf("%s: %q, want %q", link, got, want)
		}
	}
	if !sameHost("2001:db8::1", "2001:0db8:0::1") || !sameHost("VPN.example.com", "vpn.example.com") || sameHost("203.0.113.24", "203.0.113.2") {
		t.Error("hosts compared wrong")
	}
	const link = "vless://0e4bd1a9@127.0.0.1:443?type=tcp"
	if got := withoutLink(fmt.Errorf("parse %q: bad user 0e4bd1a9", link), link).Error(); strings.Contains(got, "0e4bd1a9") {
		t.Errorf("the log gets %q", got)
	}
}

// silentSite waits for the client to speak first, like every TLS site.
func silentSite(t *testing.T) string {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			t.Cleanup(func() { c.Close() })
		}
	}()
	return l.Addr().String()
}

// rudeSite hangs up on everybody.
func rudeSite(t *testing.T) string {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			c.Close()
		}
	}()
	return l.Addr().String()
}

func underRace() bool {
	info, ok := debug.ReadBuildInfo()
	return ok && slices.ContainsFunc(info.Settings, func(s debug.BuildSetting) bool { return s.Key == "-race" && s.Value == "true" })
}

// Every link the setup hands out is let in by Xray itself, one with any other
// setting isn't, and the try leaves nothing that looks like a phone.
func TestOnlyTheRightLinkIsLetIn(t *testing.T) {
	const hold = 4 * time.Second
	for kind, wrong := range map[domain.ConnectionType][][2]string{
		domain.TypeVLESSReality: {
			{"xtls-rprx-vision", ""}, {"sni=www.example.com", "sni=www.example.org"},
			{"0e4bd1a9", "0e4bd1a8"}, {"sid=", "sid=ab"}, {"pbk=", "pbk=A"}, {"security=reality", "security=none"},
		},
		domain.TypeShadowsocks: {{"ss://", "ss://other"}},
		domain.TypeHysteria2:   {{"0e4bd1a9", "0e4bd1a8"}},
	} {
		t.Run(string(kind), func(t *testing.T) {
			// sing-box and xray-core race with themselves here. CI runs it without
			// the race detector too.
			if kind == domain.TypeHysteria2 && underRace() {
				t.Skip("data races in sing-box and xray-core")
			}
			port := freePort(t, connections[kind].protos[0])
			in, err := buildInbound(1, &domain.ServerPlan{
				Address:    domain.AddressChoice{Kind: "domain", Value: "vpn.example.com"},
				Connection: domain.PlannedConnection{Type: kind, Port: port, Target: "www.example.com"},
			}, 5)
			if err != nil {
				t.Fatal(err)
			}
			in.Listen = "127.0.0.1"
			if in.RealitySettings != nil {
				in.RealitySettings.Dest = coverSite(t, "www.example.com").Addr().String()
			}
			if in.TLSSettings != nil {
				in.TLSSettings.Certificates = []nodeDomain.Certificate{writeCert(t, "vpn.example.com")}
			}
			x := startXray(t, in)
			const user = "0e4bd1a9-3c0c-4f5a-9d55-0a1c1b3f7f10"
			linkOf := func(id string) string {
				d := product.LinkDetail(in, &nodeDomain.Node{Name: "vps", IP: "203.0.113.24"})
				d.ConfigID, d.NodeIP = id, "127.0.0.1"
				link, err := productXray.Link(d, "vps")
				if err != nil {
					t.Fatal(err)
				}
				return link
			}
			link := linkOf(user)
			site := silentSite(t)
			self := kind == domain.TypeHysteria2 // the test's own certificate
			if err := probe.Holds(t.Context(), link, site, hold, self); err != nil {
				t.Fatalf("%s: %v", link, err)
			}
			var tries sync.WaitGroup
			for _, w := range wrong {
				bad := strings.Replace(link, w[0], w[1], 1)
				if w[0] == "ss://" {
					bad = linkOf("0e4bd1a8" + user[8:])
				}
				if bad == link {
					t.Fatalf("%q isn't in %s", w[0], link)
				}
				tries.Go(func() {
					if err := probe.Holds(t.Context(), bad, site, hold, self); err == nil {
						t.Errorf("let in with %q instead of %q", w[1], w[0])
					}
				})
			}
			tries.Wait()
			m := x.GetFeature(stats.ManagerType()).(stats.Manager)
			for _, way := range []string{"uplink", "downlink"} {
				if c := m.GetCounter("user>>>one@test>>>traffic>>>" + way); c != nil && c.Value() != 0 {
					t.Errorf("%d bytes %s counted as the person's", c.Value(), way)
				}
			}
			if o := m.GetOnlineMap("user>>>one@test>>>online"); o != nil && o.Count() != 0 {
				t.Error("the person looks online")
			}
		})
	}
}
