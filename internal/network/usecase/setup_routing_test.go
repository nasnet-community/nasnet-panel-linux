package usecase

import (
	"context"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/netmark"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/nft"
)

func homeLine() domain.NetworkInterface {
	return domain.NetworkInterface{ID: 1, IfName: "home0", Key: "k-home", Role: domain.RoleWAN,
		Slot: domain.SlotDomestic, Present: true, LearnedGateway: "192.168.1.1"}
}

func starLine() domain.NetworkInterface {
	return domain.NetworkInterface{ID: 2, IfName: "star0", Key: "k-star", Role: domain.RoleWAN,
		Slot: domain.SlotSecondary, Present: true, LearnedGateway: "100.64.0.1"}
}

func linesFor(kind domain.SetupKind) []domain.NetworkInterface {
	switch kind {
	case domain.SetupStarlinkOnly:
		return []domain.NetworkInterface{starLine()}
	case domain.SetupDomesticOnly:
		return []domain.NetworkInterface{homeLine()}
	}
	return []domain.NetworkInterface{homeLine(), starLine()}
}

// packet is one kind of traffic as the kernel sees it.
type packet struct {
	mark        uint32
	forwarded   bool
	proto       string
	dport       int
	daddr       string
	established bool
}

// killSwitchDrops runs a packet through the rendered chain, line by line.
func killSwitchDrops(t *testing.T, rs nft.Ruleset, p packet, oif string) bool {
	t.Helper()
	chain := "killswitch_out"
	if p.forwarded {
		chain = "killswitch_fwd"
	}
	sets := map[string][]string{}
	if k := rs.KillSwitch; k != nil {
		sets[nft.SetNasNetAPI], sets[nft.SetDoHBootstrap] = k.APIIPs, k.BootstrapIPs
		for _, l := range k.Legs {
			sets[l.ProbeSet] = l.ProbeIPs
		}
	}
	_, body, found := strings.Cut(rs.Render(), "\tchain "+chain+" {\n")
	if !found {
		return false
	}
	body, _, _ = strings.Cut(body, "\t}\n")
	num := func(s string) uint32 {
		v, err := strconv.ParseUint(s, 0, 32)
		if err != nil {
			t.Fatalf("not a mark: %q", s)
		}
		return uint32(v)
	}
	for _, line := range strings.Split(body, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, "type ") {
			continue
		}
		w, match := strings.Fields(line), true
		for i := 0; i < len(w); {
			switch {
			case w[i] == "oifname":
				i++
				not := w[i] == "!="
				if not {
					i++
				}
				var names []string
				if w[i] == "{" {
					for i++; w[i] != "}"; i++ {
						names = append(names, strings.Trim(w[i], "\","))
					}
				} else {
					names = []string{strings.Trim(w[i], "\"")}
				}
				i++
				match = match && slices.Contains(names, oif) != not
			case w[i] == "meta" && w[i+1] == "mark":
				match = match && p.mark&num(w[i+3]) == num(w[i+5])
				i += 6
			case w[i] == "meta" && w[i+1] == "l4proto":
				match = match && p.proto == w[i+2]
				i += 3
			case w[i] == "ct":
				match = match && p.established
				i += 3
			case w[i] == "ip" && w[i+1] == "daddr":
				if name, isSet := strings.CutPrefix(w[i+2], "@"); isSet {
					match = match && slices.Contains(sets[name], p.daddr)
				} else {
					match = match && w[i+2] == p.daddr
				}
				i += 3
			case w[i] == "tcp" || w[i] == "udp":
				match = match && p.proto == w[i] && w[i+1] == "dport" && w[i+2] == strconv.Itoa(p.dport)
				i = len(w) - 1 // ports only come right before the verdict or an address
				if j := slices.Index(w, "ip"); j > 0 {
					i = j
				}
			case w[i] == "counter":
				i += 3
			case w[i] == "accept" || w[i] == "drop":
				if match {
					return w[i] == "drop"
				}
				i++
			default:
				t.Fatalf("the test can't read %q", line)
			}
		}
	}
	return false
}

// Where every kind of traffic goes, in each home, with the VPN on and off.
func TestSetupRouting_WhereEachPacketGoes(t *testing.T) {
	const (
		apiIP, drop = "203.0.113.7", "dropped"
		vpn         = "nasnet-wg0"
	)
	group, pin := netmark.GroupMark, netmark.PinMark
	lanDomestic := packet{mark: group(netmark.GroupDomestic), forwarded: true, proto: "tcp", dport: 443, daddr: "2.144.0.1"}
	lanForeign := packet{mark: group(netmark.GroupForeign), forwarded: true, proto: "tcp", dport: 443, daddr: "198.51.100.9"}
	router := packet{proto: "tcp", dport: 443, daddr: "198.51.100.9"}
	viaStar := packet{mark: group(netmark.GroupForeignVia(2)), proto: "tcp", dport: 443, daddr: "198.51.100.9"}
	transport := func(i uint32) packet {
		return packet{mark: pin(i), proto: "udp", dport: 51820, daddr: "198.51.100.20"}
	}
	api := func(i uint32) packet { return packet{mark: pin(i), proto: "tcp", dport: 443, daddr: apiIP} }
	reply := func(i uint32) packet {
		return packet{mark: pin(i), proto: "tcp", dport: 50000, daddr: "198.51.100.30", established: true}
	}
	// A LAN host answering a port forward: pinned, and classified on top.
	lanReply := func(i uint32) packet {
		return packet{mark: pin(i) | group(netmark.GroupForeign), forwarded: true, proto: "tcp",
			dport: 50000, daddr: "198.51.100.30", established: true}
	}

	for _, c := range []struct {
		kind   domain.SetupKind
		name   string
		p      packet
		on     string
		off    string
		onRaw  string // the line it must not leave by, even when routing sends it there
		rawBad bool
	}{
		{domain.SetupTwoLines, "home to a domestic site", lanDomestic, "home0", "home0", "star0", true},
		{domain.SetupTwoLines, "home to a foreign site", lanForeign, vpn, drop, "star0", true},
		{domain.SetupTwoLines, "the router itself", router, vpn, "home0", "star0", true},
		{domain.SetupTwoLines, "xray by the Starlink part of the VPN", viaStar, vpn, drop, "star0", true},
		{domain.SetupTwoLines, "the VPN's own packets", transport(2), "star0", "star0", "", false},
		{domain.SetupTwoLines, "asking NasNet over Starlink", api(2), "star0", "star0", "", false},
		{domain.SetupTwoLines, "a reply over the domestic line", reply(1), "home0", "home0", "", false},
		{domain.SetupTwoLines, "a reply over Starlink", reply(2), "star0", "star0", "", false},

		{domain.SetupStarlinkOnly, "home to a domestic site", lanDomestic, vpn, drop, "star0", true},
		{domain.SetupStarlinkOnly, "home to a foreign site", lanForeign, vpn, drop, "star0", true},
		{domain.SetupStarlinkOnly, "the router itself", router, vpn, drop, "star0", true},
		{domain.SetupStarlinkOnly, "xray by the Starlink part of the VPN", viaStar, vpn, drop, "star0", true},
		{domain.SetupStarlinkOnly, "the VPN's own packets", transport(2), "star0", "star0", "", false},
		{domain.SetupStarlinkOnly, "asking NasNet over Starlink", api(2), "star0", "star0", "", false},
		{domain.SetupStarlinkOnly, "a reply over Starlink", reply(2), "star0", "star0", "", false},

		{domain.SetupDomesticOnly, "home to a domestic site", lanDomestic, "home0", "home0", "", false},
		{domain.SetupDomesticOnly, "home to a foreign site", lanForeign, vpn, drop, "home0", true},
		{domain.SetupDomesticOnly, "the router itself", router, vpn, "home0", "", false},
		{domain.SetupDomesticOnly, "xray by the Starlink part of the VPN", viaStar, drop, drop, "home0", true},
		{domain.SetupDomesticOnly, "the VPN's own packets", transport(1), "home0", "home0", "", false},
		{domain.SetupDomesticOnly, "asking NasNet over the domestic line", api(1), "home0", "home0", "", false},
		{domain.SetupDomesticOnly, "a reply over the domestic line", reply(1), "home0", "home0", "", false},
		{domain.SetupDomesticOnly, "a home server answering a port forward", lanReply(1), "home0", "home0", "", false},
	} {
		for _, up := range []bool{true, false} {
			t.Run(fmt.Sprintf("%s/%s/vpn=%v", c.kind, c.name, up), func(t *testing.T) {
				rows := linesFor(c.kind)
				lines := uplinksOf(rows)
				routes := map[int][]system.Route{}
				for _, l := range lines {
					routes[l.Table] = []system.Route{{Table: l.Table, Dest: "default", OifName: l.IfName, Gateway: "192.0.2.1"}}
				}
				state, want := VPNRouteState{}, c.off
				if up {
					state, want = VPNRouteState{IfNames: []string{vpn}}, c.on
					for _, table := range []int{system.WGTable, vpnViaTableFor(2)} {
						routes[table] = []system.Route{{Table: table, Dest: "default", OifName: vpn}}
					}
				}
				m := nft.NewManager(&nft.FakeApplier{})
				ctx := context.Background()
				if err := ApplyKillSwitchState(ctx, m, lines, secondaryGateways(lines, rows), nil); err != nil {
					t.Fatal(err)
				}
				if err := m.Update(ctx, func(rs *nft.Ruleset) {
					if len(rs.KillSwitch.Legs) > 0 {
						rs.KillSwitch.APIIPs = []string{apiIP}
					}
				}); err != nil {
					t.Fatal(err)
				}

				got := drop
				_, route, _ := walkPolicy(AllRules(flowGroups(), lines, state), routes, c.p.daddr, c.p.mark)
				if route != nil && !killSwitchDrops(t, m.Snapshot(), c.p, route.OifName) {
					got = route.OifName
				}
				if got != want {
					t.Errorf("went to %s, want %s", got, want)
				}
				// The rules can be gone for a moment; the firewall has to hold alone.
				if c.rawBad && !killSwitchDrops(t, m.Snapshot(), c.p, c.onRaw) {
					t.Errorf("left by %s in the clear", c.onRaw)
				}
			})
		}
	}
}

func TestSetupKind_AnUnpluggedLineStillCounts(t *testing.T) {
	star := starLine()
	star.Present = false
	lines := uplinksOf([]domain.NetworkInterface{homeLine(), star})
	if len(lines) != 1 || lines[0].Setup != domain.SetupTwoLines {
		t.Fatalf("lines = %+v", lines)
	}
	if vpnRidesDomestic(lines) || len(vpnLinesOf(lines)) != 0 {
		t.Fatal("pulling the Starlink cable moved the VPN to the domestic line")
	}
}

func TestDomesticOnly_TheTunnelIsPinnedToTheDomesticLine(t *testing.T) {
	f := newVPNFixture(t)
	f.uc.IfRepo = &stubIfRepo{rows: linesFor(domain.SetupDomesticOnly)}
	seedEnabledTunnels(t, f, 1)
	ctx := context.Background()
	if err := f.uc.applyVPNDevices(ctx); err != nil {
		t.Fatal(err)
	}
	if got := f.wg.State("nasnet-wg0").Applied.FirewallMark; got != netmark.PinMark(1) {
		t.Fatalf("mark %#x, want the domestic line's", got)
	}
	st, err := f.uc.VPNStatus(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(st.Uplinks) != 1 || st.Uplinks[0].IfName != "home0" || st.Tunnels[0].Via == nil || st.Tunnels[0].Via.IfName != "home0" {
		t.Fatalf("status doesn't name the domestic line: %+v", st)
	}
}

// The tunnel rides this line, so a failover into the tunnel would be a loop.
func TestDomesticOnly_ADeadLineNeverFailsOverIntoItsOwnTunnel(t *testing.T) {
	u, prober := twoDomesticFixture(t)
	repo := u.IfRepo.(*flowIfRepo)
	repo.rows = repo.rows[:1]
	be := u.Backend.(*system.FakeBackend)
	tick(u, 7)
	prober.setDown("eth0", true)
	tick(u, 7)
	if u.poolFailoverActive() {
		t.Fatal("the domestic line fails over into the VPN it carries")
	}
	for _, r := range defaultsIn(t, be, 201) {
		if len(r.Nexthops) > 0 || system.IsWGLink(r.OifName) {
			t.Fatalf("table 201 points into the tunnel: %+v", r)
		}
	}
}

// The timer restores the lines first, so the tunnel gets the mark it had.
func TestRestorePool_GivesTheTunnelTheLineItHad(t *testing.T) {
	for kind, want := range map[domain.SetupKind]uint32{
		domain.SetupDomesticOnly: netmark.PinMark(1),
		domain.SetupTwoLines:     netmark.PinMark(2),
	} {
		f := newVPNFixture(t)
		f.uc.IfRepo = &stubIfRepo{rows: linesFor(kind)}
		seedEnabledTunnels(t, f, 1)
		if err := f.uc.restorePool(context.Background(), slices.Clone(f.repo.rows)); err != nil {
			t.Fatal(err)
		}
		if got := f.wg.State("nasnet-wg0").Applied.FirewallMark; got != want {
			t.Errorf("%s: mark %#x, want %#x", kind, got, want)
		}
	}
}

func TestBootstrapResolver_UsesTheLineTheTunnelRides(t *testing.T) {
	r, ok := bootstrapResolver(uplinksOf(linesFor(domain.SetupDomesticOnly))).(lineResolver)
	if !ok || r.mark != netmark.PinMark(1) || len(r.servers) != 1 || r.servers[0] != DefaultDomesticDNS {
		t.Fatalf("resolver = %+v", r)
	}
	if _, ok := bootstrapResolver(uplinksOf(linesFor(domain.SetupTwoLines))).(lineResolver); ok {
		t.Fatal("two lines must keep looking up over Starlink")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if a, err := r.Resolve(ctx, "198.51.100.4"); err != nil || a.String() != "198.51.100.4" {
		t.Fatalf("an address needs no lookup: %v %v", a, err)
	}
}
