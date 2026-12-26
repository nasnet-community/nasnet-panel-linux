package system

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func testView() NamesView {
	return NamesView{Name: "guest", BridgeName: "nsguest0", Port: 5401,
		Servers: DNSMasqConfig{DomesticSuffix: "ir/xn--mgba3a4f16a", AskAll: true, HostsFiles: []string{"/x/ads.hosts"},
			Domestic: []DomesticServer{{Server: "192.0.2.1", IfName: "eth0"}}, Foreign: []ForeignServer{{Server: "1.1.1.1", IfName: "wg0"}}},
		Hidden: []LocalName{{Name: "nas.example.com", Address: "10.77.0.20"}, {Name: "box.example.ir", Address: "10.77.0.21"}, {Name: "tv.home", Address: "10.77.0.22", Below: true}}}
}

func TestRenderNames_GuestsSeeNothingOfTheHome(t *testing.T) {
	got := RenderNames(testView())
	for _, want := range []string{"port=5401\n", "interface=nsguest0\n", "except-interface=lo\n", "bind-dynamic\n", "no-hosts\n", "no-resolv\n",
		"no-ident\n", "bogus-priv\n", "local=//\n", "stop-dns-rebind\n", "addn-hosts=/x/ads.hosts\n",
		"address=/nas.example.com/\nserver=/*.nas.example.com/1.1.1.1@wg0\n",
		"address=/box.example.ir/\nserver=/*.box.example.ir/192.0.2.1@eth0\n",
		"address=/tv.home/\n", "server=/ir/xn--mgba3a4f16a/192.0.2.1@eth0\n", "\nserver=1.1.1.1@wg0\n"} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in:\n%s", want, got)
		}
	}
	for _, bad := range []string{"10.77.0.", "*.tv.home", "dhcp", "rev-server", "host-record"} {
		if strings.Contains(got, bad) {
			t.Errorf("%q in:\n%s", bad, got)
		}
	}
}

func TestRenderNames_TheHomeKeepsItsNames(t *testing.T) {
	v := testView()
	v.Servers.Records, v.Hidden, v.Home, v.HomeCIDR = v.Hidden, nil, "10.77.0.1", "10.77.0.1/24"
	got := RenderNames(v)
	for _, want := range []string{"server=//10.77.0.1\n", "rev-server=10.77.0.0/24,10.77.0.1\n", "host-record=nas.example.com,10.77.0.20\n", "address=/tv.home/10.77.0.22\n"} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in:\n%s", want, got)
		}
	}
	if strings.Contains(got, "stop-dns-rebind") || strings.Contains(got, "local=//") {
		t.Errorf("shut like a guest:\n%s", got)
	}
}

func TestNames_OnlyWhatIsNeededRunsAndNothingRestartsForNothing(t *testing.T) {
	dir := t.TempDir()
	log := filepath.Join(dir, "log")
	if err := os.WriteFile(filepath.Join(dir, "systemctl"), []byte("#!/bin/sh\necho \"$@\" >> "+log+"\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+":/bin:/usr/bin")
	did := func() string {
		b, _ := os.ReadFile(log)
		_ = os.Remove(log)
		return string(b)
	}
	n := NewNames(Paths{NamesDir: filepath.Join(dir, "names"), NamesUnit: filepath.Join(dir, "run", "nasnet-names@.service")})
	n.Bin = filepath.Join(dir, "none")
	ctx, v := context.Background(), testView()
	if err := n.Apply(ctx, nil, nil); err != nil || did() != "" {
		t.Fatal("something ran with no guests", err)
	}
	direct := v
	direct.Servers.Foreign = []ForeignServer{{Server: "9.9.9.9", IfName: "wg0"}}
	if err := n.Apply(ctx, []NamesView{v}, []NamesView{direct}); err != nil {
		t.Fatal(err)
	}
	if got := did(); !strings.Contains(got, "daemon-reload\n") || !strings.Contains(got, "restart nasnet-names@guest.service\n") {
		t.Errorf("did %q", got)
	}
	if b, _ := os.ReadFile(NamesDirect(n.Dir, "guest")); !strings.Contains(string(b), "server=9.9.9.9@wg0") {
		t.Errorf("without the forwarder:\n%s", b)
	}
	err := n.Apply(ctx, []NamesView{v}, nil)
	if got := did(); err != nil || strings.Contains(got, "restart") || !strings.Contains(got, "kill --signal=HUP nasnet-names@guest.service") {
		t.Errorf("%v, did %q", err, got)
	}
	if _, err := os.Stat(NamesDirect(n.Dir, "guest")); err == nil {
		t.Error("the config without the forwarder stayed")
	}
	if err := n.Forget(ctx); err != nil || did() != "kill --signal=HUP nasnet-names@guest.service\n" {
		t.Error("the memory stayed", err)
	}
	if err := n.Apply(ctx, nil, nil); err != nil || did() != "stop nasnet-names@guest.service\n" || len(viewsIn(n.Dir)) != 0 {
		t.Error("still there", err)
	}
}

// An undo brings back exactly the resolvers of then, also after a restart emptied /run.
func TestSnapshot_BringsTheResolversBack(t *testing.T) {
	ctx, s := context.Background(), &Snapshotter{}
	dir := t.TempDir()
	s.Paths = Paths{NamesDir: filepath.Join(dir, "names"), NamesUnit: filepath.Join(dir, "run", "nasnet-names@.service")}
	var did []string
	s.Host.Systemctl = func(_ context.Context, verb, unit string) error { did = append(did, verb+" "+unit); return nil }
	then := &HostState{Names: map[string][]byte{"guest.conf": []byte("old"), "guest.direct": []byte("d")}}
	_ = os.MkdirAll(s.Paths.NamesDir, 0o755)
	_ = os.WriteFile(filepath.Join(s.Paths.NamesDir, "home-vpn.conf"), []byte("new"), 0o644)
	for _, err := range s.restoreNames(ctx, then) {
		if err != nil {
			t.Fatal(err)
		}
	}
	if !slices.Equal(did, []string{"stop nasnet-names@home-vpn.service", "restart nasnet-names@guest.service"}) || !slices.Equal(viewsIn(s.Paths.NamesDir), []string{"guest"}) {
		t.Errorf("did %v, left %v", did, viewsIn(s.Paths.NamesDir))
	}
	if _, err := os.Stat(s.Paths.NamesUnit); err != nil {
		t.Error("no unit to run them with")
	}
	did = nil
	if s.restoreNames(ctx, &HostState{}); len(did) != 0 {
		t.Errorf("a snapshot from before them did %v", did)
	}
	if s.restoreNames(ctx, &HostState{Names: map[string][]byte{}}); !slices.Equal(did, []string{"stop nasnet-names@guest.service"}) || len(viewsIn(s.Paths.NamesDir)) != 0 {
		t.Errorf("none then: did %v", did)
	}
}
