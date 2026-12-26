package usecase

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

// homeOf is a home with these VPNs on, in failover order.
func homeOf(t *testing.T, names ...string) (*setupBox, map[string]uint) {
	t.Helper()
	b := newSetupBox(t)
	for name, slot := range map[string]domain.UplinkSlot{"home0": domain.SlotDomestic, "star0": domain.SlotSecondary} {
		if err := b.db.Model(&domain.NetworkInterface{}).Where("id = ?", b.ids[name]).
			Updates(map[string]any{"role": domain.RoleWAN, "slot": slot}).Error; err != nil {
			t.Fatal(err)
		}
	}
	ids := map[string]uint{}
	for i, name := range names {
		p, err := b.uc.CreateVPNProfile(context.Background(), CreateVPNProfileRequest{Name: name, Config: &domain.WireGuardConfig{
			PrivateKey: tPriv, Address: fmt.Sprintf("10.8.%d.2/32", i),
			Peer: domain.WGPeerConfig{PublicKey: tPub, AllowedIPs: []string{"0.0.0.0/0"}, Endpoint: fmt.Sprintf("192.0.2.%d:51820", 20+i)}}})
		if err != nil {
			t.Fatal(err)
		}
		ids[name] = p.ID
		b.chooseVPN(p.ID)
	}
	return b, ids
}

func (b *setupBox) roles() string {
	b.t.Helper()
	rows, err := b.uc.ListVPNProfiles(context.Background())
	if err != nil {
		b.t.Fatal(err)
	}
	var out []string
	for _, r := range rows {
		if r.Role != "" {
			out = append(out, r.Name+"="+string(r.Role))
		}
	}
	return strings.Join(out, " ")
}

// carries is the interface foreign traffic goes into. The table behind it holds
// tunnels only: anything else in there would be a way around the VPN.
func (b *setupBox) carries() string {
	b.t.Helper()
	routes, err := b.be.RouteList(context.Background(), system.WGTable)
	if err != nil {
		b.t.Fatal(err)
	}
	out := ""
	for _, r := range routes {
		if r.Dest != "default" {
			continue
		}
		for _, n := range append([]system.Nexthop{{OifName: r.OifName}}, r.Nexthops...) {
			if n.OifName != "" && !system.IsWGLink(n.OifName) {
				b.t.Errorf("a way around the VPN: %+v", r)
			}
		}
		if r.Metric == 0 && len(r.Nexthops) == 1 {
			out = r.Nexthops[0].OifName
		}
	}
	return out
}

func TestSetVPNRole_Swaps(t *testing.T) {
	b, ids := homeOf(t, "A", "B", "C", "D", "E")
	ctx := context.Background()
	if got := b.roles(); got != "A=primary B=backup1 C=backup2 D=standby E=standby" {
		t.Fatalf("to begin with: %s", got)
	}
	for _, step := range []struct {
		name    string
		role    domain.VPNRole
		want    string
		carries string
	}{
		{"C", domain.VPNPrimary, "A=backup2 B=backup1 C=primary D=standby E=standby", "nasnet-wg2"},
		{"C", domain.VPNPrimary, "A=backup2 B=backup1 C=primary D=standby E=standby", "nasnet-wg2"},
		{"B", domain.VPNBackup2, "A=backup1 B=backup2 C=primary D=standby E=standby", "nasnet-wg2"},
		{"E", domain.VPNPrimary, "A=backup1 B=backup2 C=standby D=standby E=primary", "nasnet-wg4"},
		{"D", domain.VPNStandby, "A=backup1 B=backup2 C=standby D=standby E=primary", "nasnet-wg4"},
		{"E", domain.VPNStandby, "A=backup1 B=backup2 C=standby D=primary E=standby", "nasnet-wg3"},
	} {
		if err := b.uc.SetVPNRole(ctx, ids[step.name], step.role); err != nil {
			t.Fatalf("%s as %s: %v", step.name, step.role, err)
		}
		if got := b.roles(); got != step.want {
			t.Errorf("%s as %s: %s, want %s", step.name, step.role, got, step.want)
		}
		if got := b.carries(); got != step.carries {
			t.Errorf("%s as %s: %s carries, want %s", step.name, step.role, got, step.carries)
		}
	}
	if m, _ := system.ReadMarker(b.deps.Paths); m != nil {
		t.Errorf("a role change waits to be kept: %+v", m)
	}
}

func TestSetVPNRole_Refusals(t *testing.T) {
	b, ids := homeOf(t, "A", "B")
	ctx := context.Background()
	off := b.ownVPN("Off", "192.0.2.7:51820")
	for what, err := range map[string]error{
		"a role nobody has":  b.uc.SetVPNRole(ctx, ids["A"], domain.VPNBackup2),
		"standby with two":   b.uc.SetVPNRole(ctx, ids["A"], domain.VPNStandby),
		"one that is off":    b.uc.SetVPNRole(ctx, off, domain.VPNPrimary),
		"an invented role":   b.uc.SetVPNRole(ctx, ids["A"], "boss"),
		"an invented joiner": func() error { _, _, err := b.uc.EnableVPNProfile(ctx, off, "boss"); return err }(),
	} {
		if !errors.Is(err, ErrValidationFailed) {
			t.Errorf("%s: %v", what, err)
		}
	}
	if err := b.uc.SetVPNRole(ctx, 99, domain.VPNPrimary); !errors.Is(err, domain.ErrProfileNotFound) {
		t.Errorf("nobody: %v", err)
	}
	if got := b.roles(); got != "A=primary B=backup1" {
		t.Errorf("a refusal moved something: %s", got)
	}
}

// Sharing has no first one, so nobody is the primary there.
func TestVPNRoles_OnlyWhenTheyFailOver(t *testing.T) {
	b, _ := homeOf(t, "A", "B")
	if err := b.uc.SetPoolStrategy(context.Background(), "spread"); err != nil {
		t.Fatal(err)
	}
	if got := b.roles(); got != "" {
		t.Errorf("roles while sharing: %s", got)
	}
}

func TestVPNRole_ComesBackWithTheVPN(t *testing.T) {
	b, ids := homeOf(t, "A", "B", "C")
	ctx := context.Background()
	off := func(name string) {
		t.Helper()
		_, view, err := b.uc.DisableVPNProfile(ctx, ids[name])
		if err != nil || view == nil {
			t.Fatal(err)
		}
		if err := b.uc.Confirm(ctx, view.PlanID); err != nil {
			t.Fatal(err)
		}
	}
	next := func(name string) domain.VPNRole {
		rows, _ := b.uc.ListVPNProfiles(ctx)
		return rows[slices.IndexFunc(rows, func(r VPNProfileView) bool { return r.Name == name })].NextRole
	}
	off("A")
	if got := b.roles(); got != "B=primary C=backup1" {
		t.Errorf("without A: %s", got)
	}
	if got := next("A"); got != domain.VPNPrimary || next("B") != "" {
		t.Errorf("A would come back as %q", got)
	}
	off("B")
	b.chooseVPN(ids["B"])
	b.chooseVPN(ids["A"])
	if got := b.roles(); got != "A=primary B=backup1 C=backup2" {
		t.Errorf("all back: %s", got)
	}

	// A new one takes the role it is given, and the others keep their order.
	p, err := b.uc.CreateVPNProfile(ctx, CreateVPNProfileRequest{Name: "N", Raw: ownVPN("192.0.2.40:51820")})
	if err != nil {
		t.Fatal(err)
	}
	// 10.8.0.2 is A's address too.
	if vs, view, err := b.uc.EnableVPNProfile(ctx, p.ID, domain.VPNPrimary); err != nil || view != nil || !hasVerdict(vs, "V36") {
		t.Fatalf("%+v %v", vs, err)
	}
	off("A")
	if _, view, err := b.uc.EnableVPNProfile(ctx, p.ID, domain.VPNPrimary); err != nil || view == nil {
		t.Fatal(err)
	}
	if got := b.roles(); got != "B=backup1 C=backup2 N=primary" {
		t.Errorf("with a new primary: %s", got)
	}
	if err := b.uc.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	if got := b.roles(); got != "B=primary C=backup1" {
		t.Errorf("after the undo: %s", got)
	}
}

func TestUpdateVPNProfile_WhileItIsOn(t *testing.T) {
	b, ids := homeOf(t, "A", "B")
	ctx := context.Background()
	rows, err := b.uc.ListVPNProfiles(ctx)
	if err != nil {
		t.Fatal(err)
	}
	same := rows[0].Config

	// Only the name, also when the form sends the config along.
	for i, req := range []CreateVPNProfileRequest{{Name: "One"}, {Name: "Two", Config: &same}} {
		v, _, view, err := b.uc.UpdateVPNProfile(ctx, ids["A"], req)
		if err != nil || view != nil || v.Name != req.Name {
			t.Fatalf("%d: %+v %+v %v", i, v, view, err)
		}
	}

	next := same
	next.Peer.Endpoint = "own.example.net:4500"
	v, vs, view, err := b.uc.UpdateVPNProfile(ctx, ids["A"], CreateVPNProfileRequest{Name: "Three", Config: &next})
	if err != nil || view == nil || domain.Rejected(vs) || v.Config.Peer.Endpoint != next.Peer.Endpoint {
		t.Fatalf("%+v %+v %+v %v", v, vs, view, err)
	}
	if got := b.endpointOf("nasnet-wg0"); got != "192.0.2.9:4500" {
		t.Errorf("the tunnel goes to %s", got)
	}
	if got := b.roles(); got != "Three=primary B=backup1" {
		t.Errorf("roles: %s", got)
	}
	if got := b.carries(); got != "nasnet-wg0" {
		t.Errorf("%s carries", got)
	}
	if did, err := b.timer(time.Now().Add(2 * system.ConfirmWindow)); !did || err != nil {
		t.Fatalf("undo: %v %v", did, err)
	}
	if got := b.endpointOf("nasnet-wg0"); got != "192.0.2.20:51820" || b.roles() != "Two=primary B=backup1" {
		t.Errorf("after the undo it goes to %s, roles %s", got, b.roles())
	}
}

func TestUpdateVPNProfile_ABadConfigTouchesNothing(t *testing.T) {
	b, ids := homeOf(t, "A", "B")
	ctx := context.Background()
	rows, _ := b.uc.ListVPNProfiles(ctx)
	for rule, change := range map[string]func(*domain.WireGuardConfig){
		"V32": func(c *domain.WireGuardConfig) { c.Peer.AllowedIPs = []string{"10.0.0.0/8"} },
		"V34": func(c *domain.WireGuardConfig) { c.Peer.Endpoint = "gone.example.net:51820" },
		"V36": func(c *domain.WireGuardConfig) { c.Address = "10.8.1.2/32" },
	} {
		cfg := rows[0].Config
		change(&cfg)
		_, vs, view, err := b.uc.UpdateVPNProfile(ctx, ids["A"], CreateVPNProfileRequest{Name: "New", Config: &cfg})
		if err != nil || view != nil || !hasVerdict(vs, rule) {
			t.Errorf("%s: %+v %+v %v", rule, vs, view, err)
		}
	}
	if got := b.endpointOf("nasnet-wg0"); got != "192.0.2.20:51820" || b.roles() != "A=primary B=backup1" {
		t.Errorf("it goes to %s, roles %s", got, b.roles())
	}
}

func TestDeleteVPNProfile_WhileItIsOn(t *testing.T) {
	b, ids := homeOf(t, "A", "B", "C")
	ctx := context.Background()
	view, err := b.uc.DeleteVPNProfile(ctx, ids["A"])
	if err != nil || view == nil {
		t.Fatalf("%+v %v", view, err)
	}
	if got := b.roles(); got != "B=primary C=backup1" || b.carries() != "nasnet-wg1" || b.wg.State("nasnet-wg0") != nil {
		t.Errorf("roles %s, %s carries, its tunnel: %+v", got, b.carries(), b.wg.State("nasnet-wg0"))
	}
	if did, err := b.timer(time.Now().Add(2 * system.ConfirmWindow)); !did || err != nil {
		t.Fatalf("undo: %v %v", did, err)
	}
	if got := b.roles(); got != "A=primary B=backup1 C=backup2" || b.endpointOf("nasnet-wg0") != "192.0.2.20:51820" {
		t.Errorf("after the undo: %s, to %s", got, b.endpointOf("nasnet-wg0"))
	}

	// Kept this time, and the last one leaves nothing to go out through.
	for _, name := range []string{"A", "B", "C"} {
		if view, err = b.uc.DeleteVPNProfile(ctx, ids[name]); err != nil {
			t.Fatal(err)
		}
		if err := b.uc.Confirm(ctx, view.PlanID); err != nil {
			t.Fatal(err)
		}
	}
	if rows, _ := b.uc.ListVPNProfiles(ctx); len(rows) != 0 || b.carries() != "" {
		t.Errorf("left: %+v, %q carries", rows, b.carries())
	}
}

func TestDeleteVPNProfile_NasNetComesBackWithItsClaim(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	v, err := b.uc.ClaimNasNetVPNNow(ctx)
	if err != nil {
		t.Fatal(err)
	}
	b.chooseVPN(v.ID)
	if _, err := b.uc.DeleteVPNProfile(ctx, v.ID); err != nil {
		t.Fatal(err)
	}
	if st, _ := b.deps.NasNetRepo.Get(ctx); st.Wanted || st.ProfileID != 0 {
		t.Errorf("still asked for: %+v", st)
	}
	if err := b.uc.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	st, err := b.deps.NasNetRepo.Get(ctx)
	if err != nil || !st.Wanted || st.ProfileID != v.ID || st.Status != domain.NasNetReady {
		t.Errorf("the claim: %+v %v", st, err)
	}
	if got := b.enabledVPNs(); !slices.Equal(got, []string{domain.NasNetProfileName}) || b.endpointOf("nasnet-wg0") != "192.0.2.1:51820" {
		t.Errorf("on %v, to %s", got, b.endpointOf("nasnet-wg0"))
	}
}

// The rule for failover: down is 5 checks in a row without an answer through the
// tunnel, whatever server it is on. NasNet moving along its servers is no
// failover, doesn't start the count again, and goes on while a backup carries.
func TestFailover_DownIsDecidedInsideTheTunnel(t *testing.T) {
	ctx := context.Background()
	f := newNasNetFixture(t)
	prober := &poolProber{}
	f.uc.Prober = prober
	v, err := f.uc.ClaimNasNetVPNNow(ctx)
	if err != nil {
		t.Fatal(err)
	}
	f.enable(t)
	f.repo.nextID = 50
	own := domain.VPNProfile{Name: "Own", Type: domain.VPNTypeWireGuard, Enabled: true, Priority: 1, Weight: 1, WGSlot: slotOf(1),
		Config: wgConfigJSON(t, func(c *domain.WireGuardConfig) { c.PinnedEndpointIP = "185.65.135.1" })}
	if err := f.repo.Create(ctx, &own); err != nil {
		t.Fatal(err)
	}
	if err := f.uc.applyVPNDevices(ctx); err != nil {
		t.Fatal(err)
	}
	carrier := func() string {
		nh := f.uc.currentPoolNexthops()
		if len(nh) != 1 {
			t.Fatalf("%d carry at once", len(nh))
		}
		return nh[0].OifName
	}
	tick := func(n int) {
		for range n {
			f.uc.probePool(ctx, DefaultHealthConfig())
		}
	}
	prober.set("nasnet-wg0", true)
	prober.set("nasnet-wg1", true)
	tick(1)
	f.uc.checkVPNHealth(ctx)

	prober.set("nasnet-wg0", false)
	tick(3)
	f.silentFor(v.ID, serverPatience+time.Second)
	if got := f.live(); got != "192.0.2.2:51820" {
		t.Fatalf("NasNet didn't move to its next server: %s", got)
	}
	if carrier() != "nasnet-wg0" {
		t.Fatal("a server move counted as a failure")
	}
	tick(1)
	if carrier() != "nasnet-wg0" {
		t.Fatal("down after 4 checks")
	}
	tick(1)
	if carrier() != "nasnet-wg1" {
		t.Fatal("the server move started the count again")
	}

	// It goes on looking for a server while the backup carries.
	f.silentFor(v.ID, serverPatience+time.Second)
	if got := f.live(); got != "192.0.2.3:51820" || carrier() != "nasnet-wg1" {
		t.Errorf("on %s, %s carries", got, carrier())
	}

	// Another server answers: proven first, then it is the primary again.
	prober.set("nasnet-wg0", true)
	tick(defaultInternetLimits().SuccsToUp + 1)
	if carrier() != "nasnet-wg1" {
		t.Error("back before its 2 minutes were over")
	}
	s := f.uc.inetState("nasnet-wg0")
	s.lastDownAt = time.Now().Add(-defaultInternetLimits().Dwell - time.Second)
	tick(1)
	if carrier() != "nasnet-wg0" {
		t.Error("never came back to the primary")
	}
}

// Primary, Backup 1, Backup 2 and back, and with all of them gone the traffic
// stays pointed at a tunnel that leads nowhere.
func TestFailover_DownTheRowAndBack(t *testing.T) {
	f := newPoolProbeFixture(t, 3)
	ctx := context.Background()
	repo := f.uc.VPNRepo.(*fakeVPNRepo)
	names := []string{"nasnet-wg0", "nasnet-wg1", "nasnet-wg2"}
	for i, n := range names {
		repo.rows[i].Priority = i
		f.prober.set(n, true)
	}
	f.uc.healthCfg = DefaultHealthConfig()
	tick := func(n int) {
		for range n {
			f.uc.probePool(ctx, DefaultHealthConfig())
		}
	}
	is := func(when, want string) {
		t.Helper()
		if nh := f.poolDefault(t); len(nh) != 1 || nh[0].OifName != want {
			t.Errorf("%s: %+v, want %s", when, nh, want)
		}
	}
	tick(1)
	is("all fine", names[0])
	f.prober.set(names[0], false)
	tick(5)
	is("primary silent", names[1])
	f.prober.set(names[1], false)
	tick(5)
	is("Backup 1 silent too", names[2])
	f.prober.set(names[2], false)
	tick(5)
	is("all silent", names[0])
	f.prober.set(names[1], true)
	tick(looksWhenAlone)
	is("Backup 1 alone answers, so no waiting", names[1])
	f.prober.set(names[0], true)
	tick(12)
	is("the primary answers, but not for long enough", names[1])
	f.pastTheDwell(names[0])
	tick(1)
	is("the primary is back", names[0])
}

// None of the new changes may let a NasNet key out: not in an answer, not in the
// apply record, not in the log.
func TestVPNChanges_KeepNasNetsKeys(t *testing.T) {
	b := newSetupBox(t)
	ctx := context.Background()
	v, err := b.uc.ClaimNasNetVPNNow(ctx)
	if err != nil {
		t.Fatal(err)
	}
	b.chooseVPN(v.ID)
	var said []any
	out := logged(func() {
		mine := b.ownVPN("Mine", "own.example.net:51820")
		vs, view, err := b.uc.EnableVPNProfile(ctx, mine, domain.VPNPrimary)
		said = append(said, vs, view, fmt.Sprint(err), fmt.Sprint(b.uc.Confirm(ctx, view.PlanID)))
		said = append(said, fmt.Sprint(b.uc.SetVPNRole(ctx, v.ID, domain.VPNPrimary)), fmt.Sprint(b.uc.ResetVPNTraffic(ctx, v.ID)))
		got, vs, view, err := b.uc.UpdateVPNProfile(ctx, v.ID, CreateVPNProfileRequest{Name: "Free"})
		said = append(said, got, vs, view, fmt.Sprint(err))
		list, err := b.uc.ListVPNProfiles(ctx)
		said = append(said, list, fmt.Sprint(err))
		over, err := b.uc.Overview(ctx)
		said = append(said, over, fmt.Sprint(err))
		view, err = b.uc.DeleteVPNProfile(ctx, v.ID)
		said = append(said, view, fmt.Sprint(err), fmt.Sprint(b.uc.Rollback(ctx)))
	})
	var records []domain.ApplyRecord
	if err := b.db.Find(&records).Error; err != nil || len(records) < 3 {
		t.Fatalf("%d records, %v", len(records), err)
	}
	blob, err := json.Marshal([]any{said, records})
	if err != nil {
		t.Fatal(err)
	}
	for _, login := range b.api.acc.WireGuard {
		for _, key := range []string{login.PrivateKey, login.PresharedKey} {
			if key != "" && (strings.Contains(string(blob), key) || strings.Contains(out, key)) {
				t.Errorf("a key of server %s got out", login.Server)
			}
		}
	}
}
