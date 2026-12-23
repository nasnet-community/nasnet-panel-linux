package usecase

import (
	"context"
	"errors"
	"testing"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

func ruleIn(vs []domain.Verdict, rule string) *domain.Verdict {
	for i := range vs {
		if vs[i].Rule == rule {
			return &vs[i]
		}
	}
	return nil
}

// The panel is open over eth0, so giving eth0 up needs a typed word first.
func TestUnassign_ThePortTheBrowserIsOnAsksFirst(t *testing.T) {
	u, row, be := wanFixture(t)
	be.AddrList = []system.Addr{{IfName: "eth0", CIDR: "192.168.1.34/24"}, {IfName: "eth1", CIDR: "10.9.0.2/24"}}
	ctx := context.Background()
	req := domain.ChangeRequest{InterfaceID: row.ID, Role: domain.RoleUnassigned,
		Caller: domain.Caller{Peer: "192.168.1.20", Local: "192.168.1.34"}}

	plan, err := u.Plan(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	v := ruleIn(plan.Verdicts, "V18")
	if v == nil {
		t.Fatalf("nothing warned about the port the browser is on: %+v", plan.Verdicts)
	}
	// A reject would hide the CONFIRM box, and then the port could never be freed.
	if v.Level != domain.LevelConfirm {
		t.Errorf("level = %q, want confirm", v.Level)
	}
	if _, err := u.Apply(ctx, req); err == nil {
		t.Fatal("the port was given up with no confirmation")
	}
	req.Confirmed = true
	if _, err := u.Apply(ctx, req); err != nil {
		t.Fatalf("a confirmed change was refused: %v", err)
	}
}

func TestUnassign_AnotherPortDoesNotAsk(t *testing.T) {
	u, row, be := wanFixture(t)
	be.AddrList = []system.Addr{{IfName: "eth0", CIDR: "192.168.1.34/24"}, {IfName: "eth1", CIDR: "10.9.0.2/24"}}
	plan, err := u.Plan(context.Background(), domain.ChangeRequest{InterfaceID: row.ID, Role: domain.RoleUnassigned,
		Caller: domain.Caller{Peer: "10.9.0.7", Local: "10.9.0.2"}})
	if err != nil {
		t.Fatal(err)
	}
	if v := ruleIn(plan.Verdicts, "V18"); v != nil {
		t.Fatalf("warned about the wrong port: %+v", v)
	}
}

func TestPeerInterface(t *testing.T) {
	be := system.NewFakeBackend()
	be.AddrList = []system.Addr{
		{IfName: "eth0", CIDR: "192.168.1.34/24"},
		{IfName: "lan0", CIDR: "10.77.0.1/24"},
		{IfName: "eth3", CIDR: "198.51.100.2/24"},
	}
	be.RouteGetFn = func(dst string, _ uint32) (*system.Route, error) {
		if dst == "203.0.113.9" {
			return &system.Route{OifName: "eth3"}, nil
		}
		return nil, errors.New("no route")
	}
	members := []domain.NetworkInterface{
		{ID: 2, IfName: "eth1", Role: domain.RoleLAN, Present: true},
		{ID: 3, IfName: "wlan0", Role: domain.RoleLANMember, Present: true},
	}
	seen := &system.FakeDeviceSource{
		NeighRows: []system.Neighbour{{IP: "10.77.0.120", MAC: "02:00:00:00:00:01"}},
		FDBRows:   []system.FDBEntry{{MAC: "02:00:00:00:00:01", Port: "wlan0"}},
	}
	for _, c := range []struct {
		name   string
		caller domain.Caller
		rows   []domain.NetworkInterface
		dev    *system.FakeDeviceSource
		want   string
	}{
		{"same network as a line", domain.Caller{Peer: "192.168.1.20", Local: "192.168.1.34"}, members, seen, "eth0"},
		{"from the internet, answered on eth3", domain.Caller{Peer: "203.0.113.50", Local: "198.51.100.2"}, members, seen, "eth3"},
		{"no local address, the route says it", domain.Caller{Peer: "203.0.113.9"}, members, seen, "eth3"},
		{"on the home network, over Wi-Fi", domain.Caller{Peer: "10.77.0.120", Local: "10.77.0.1"}, members, seen, "wlan0"},
		{"at home, but calling the line's address", domain.Caller{Peer: "10.77.0.120", Local: "192.168.1.34"}, members, seen, "wlan0"},
		{"home network with one port", domain.Caller{Peer: "10.77.0.121", Local: "10.77.0.1"}, members[:1], &system.FakeDeviceSource{}, "eth1"},
		{"home network, port unknown", domain.Caller{Peer: "10.77.0.121", Local: "10.77.0.1"}, members, &system.FakeDeviceSource{}, ""},
		{"behind a proxy on this box", domain.Caller{Peer: "127.0.0.1", Local: "127.0.0.1"}, members, seen, ""},
		{"mapped address", domain.Caller{Peer: "::ffff:192.168.1.20", Local: "::ffff:192.168.1.34"}, members, seen, "eth0"},
		{"nothing known", domain.Caller{}, members, seen, ""},
	} {
		u := &networkUsecase{Deps: Deps{Backend: be, Devices: c.dev}}
		if got := u.peerIfName(context.Background(), c.caller, c.rows); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}
