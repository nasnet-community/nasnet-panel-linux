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

	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	settingDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setting/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
	subDomain "github.com/nasnet-community/nasnet-panel-linux/internal/subscription/domain"
)

// everything is a request that leaves one of each thing behind.
func everything() domain.ServerSetupRequest {
	return withDomain(request(domain.TypeWireGuard, 0), "vpn.example.com")
}

// neighbours were on the server before, and look a lot like what the setup makes.
func neighbours(f *fakePanel) {
	f.inbounds[4] = &nodeDomain.Inbound{ID: 4, NodeID: 1, Tag: "wireguard-51821", Protocol: "wireguard", Port: 51821}
	f.people[9] = &subDomain.Subscription{ID: 9, Label: defaultPersonName, IsManual: true}
	f.open = []string{"22/tcp"}
}

// ended waits for the run, however it ends.
func ended(s *ServerSetup) {
	s.mu.Lock()
	done := s.done
	s.mu.Unlock()
	if done != nil {
		<-done
	}
}

// restart is the panel starting again on the same server.
func restart(t *testing.T, s *ServerSetup) *ServerSetup {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	again := NewServerSetup(s.d)
	again.d.Address.urls = nil
	over := make(chan struct{})
	go func() { // the power may go during this as well
		defer close(over)
		again.Start(ctx)
	}()
	<-over
	return again
}

// remains says what a setup left on the server. All of it is fine, none of it
// is too, anything in between is not.
func remains(t *testing.T, s *ServerSetup, f *fakePanel) (left []string, all bool) {
	t.Helper()
	ctx := context.Background()
	for id, in := range f.inbounds {
		if id != 4 {
			left = append(left, "connection "+in.Tag)
		}
	}
	for id := range f.people {
		if id != 9 {
			left = append(left, fmt.Sprint("person ", id))
		}
	}
	for id := range f.devices {
		left = append(left, fmt.Sprint("device ", id))
	}
	for name := range f.certs {
		left = append(left, "certificate "+name)
	}
	for _, p := range f.open {
		if p != "22/tcp" {
			left = append(left, "open "+p)
		}
	}
	if v, err := s.d.Settings.GetByKey(ctx, settingDomain.PublicAddressKey); err != nil || v != "" {
		left = append(left, fmt.Sprintf("address %s %v", v, err))
	}
	v, err := s.d.State.View(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if v.Wizard == domain.WizardDone {
		left = append(left, "a finished wizard")
	}
	if f.inbounds[4] == nil || f.people[9] == nil || !slices.Contains(f.open, "22/tcp") {
		t.Fatalf("something of somebody else is gone: %v %v %v", f.inbounds, f.people, f.open)
	}
	// Connection, person, device, certificate, two ports, address and wizard.
	return left, len(left) == 8
}

func TestStopWaitsForTheUndo(t *testing.T) {
	s, f, _ := newServer(t, domain.RoleServer)
	neighbours(f)
	f.asked = make(chan struct{})
	if _, _, err := s.Apply(context.Background(), everything(), admin, ""); err != nil {
		t.Fatal(err)
	}
	<-f.asked
	if left, _ := remains(t, s, f); len(left) != 7 {
		t.Fatalf("not much to undo: %v", left)
	}
	s.Stop()
	if left, _ := remains(t, s, f); len(left) > 0 {
		t.Fatalf("Stop left %v", left)
	}
	r := s.Run()
	if r.Phase != domain.PhaseFailed || r.Error == nil || r.Error.Step != "answer" || !strings.Contains(r.Error.Message, "panel stopped") {
		t.Fatalf("%+v %+v", r, r.Error)
	}
	if _, _, err := s.Apply(context.Background(), everything(), admin, ""); err == nil {
		t.Fatal("a setup started while the panel stops")
	}
	if again := restart(t, s); again.Run().Phase != domain.PhaseIdle {
		t.Fatalf("nothing was left, but the next start says %+v", again.Run())
	}
}

// systemd kills a panel that takes too long, so Stop gives up before that.
func TestStopGivesUpInTime(t *testing.T) {
	s, f, _ := newServer(t, domain.RoleServer)
	neighbours(f)
	f.failAnswer, f.hangUndo = errors.New("silence"), true
	f.asked, f.hang = make(chan struct{}), make(chan struct{})
	defer close(f.hang)
	if _, _, err := s.Apply(context.Background(), everything(), admin, ""); err != nil {
		t.Fatal(err)
	}
	<-f.asked
	s.stopWait = 20 * time.Millisecond
	at := time.Now()
	s.Stop()
	if took := time.Since(at); took > 5*time.Second {
		t.Fatalf("Stop took %s", took)
	}
	f.failAnswer, f.asked = nil, nil
	again := restart(t, s)
	if left, _ := remains(t, again, f); len(left) > 0 {
		t.Fatalf("the next start left %v", left)
	}
}

func TestPowerCutAtAnyMoment(t *testing.T) {
	ends := map[bool]int{}
	for _, after := range []bool{false, true} {
		for at := 1; ; at++ {
			s, f, _ := newServer(t, domain.RoleServer)
			neighbours(f)
			f.ops, f.cutAt, f.cutAfter = 0, at, after
			if _, _, err := s.Apply(context.Background(), everything(), admin, ""); err != nil {
				t.Fatal(err)
			}
			ended(s)
			cut := f.ops >= at
			f.cutAt = 0
			again := restart(t, s)
			left, all := remains(t, again, f)
			if len(left) > 0 && !all {
				t.Errorf("cut at %d (after: %v): left %v", at, after, left)
			}
			if l, err := again.readLedger(context.Background()); err != nil || l.Run != nil || (len(l.Ports) > 0) != all {
				t.Errorf("cut at %d (after: %v): on record %+v, %v", at, after, l, err)
			}
			// The page that waited for it gets an answer, and may try again.
			if r := again.Run(); r.Phase == domain.PhaseApplying || (r.Phase == domain.PhaseFailed && !strings.Contains(r.Error.Message, "panel stopped")) {
				t.Errorf("cut at %d (after: %v): %+v %+v", at, after, r, r.Error)
			}
			if !all {
				if r := apply(t, again, everything()); r.Phase != domain.PhaseDone {
					t.Errorf("cut at %d (after: %v): the next try says %+v", at, after, r.Error)
				}
			}
			ends[all]++
			if !cut {
				break
			}
		}
	}
	// Twice nothing was cut, and once the cut came right after the last write.
	if ends[true] != 3 || ends[false] < 20 {
		t.Errorf("%d ended with everything, %d with nothing", ends[true], ends[false])
	}
}

func TestPowerCutDuringTheUndo(t *testing.T) {
	for _, after := range []bool{false, true} {
		for at := 1; ; at++ {
			s, f, _ := newServer(t, domain.RoleServer)
			neighbours(f)
			f.asked, f.hangUndo, f.hang = make(chan struct{}), true, make(chan struct{})
			close(f.hang)
			f.failAnswer = errors.New("silence")
			if _, _, err := s.Apply(context.Background(), everything(), admin, ""); err != nil {
				t.Fatal(err)
			}
			ended(s) // the power goes as the undo reaches the connection
			f.asked, f.failAnswer = nil, nil
			f.ops, f.cutAt, f.cutAfter = 0, at, after
			restart(t, s)
			cut := f.ops >= at
			f.cutAt = 0
			again := restart(t, s)
			if left, _ := remains(t, again, f); len(left) > 0 {
				t.Errorf("cut at %d (after: %v): left %v", at, after, left)
			}
			if !cut {
				if at < 8 {
					t.Errorf("only %d changes to cut", at-1)
				}
				break
			}
		}
	}
}

// What can't be undone now stays on record, and nothing new is built on it.
func TestAnUndoThatFailsIsTriedAgain(t *testing.T) {
	s, f, _ := newServer(t, domain.RoleServer)
	neighbours(f)
	f.failAnswer, f.failUndo = errors.New("silence"), errors.New("busy")
	r := apply(t, s, everything())
	if r.Phase != domain.PhaseFailed || !strings.Contains(r.Error.Message, "still there") || r.Error.Step != "answer" {
		t.Fatalf("%+v %+v", r, r.Error)
	}
	if slices.Contains(f.log, "undo open 51820/udp") {
		t.Fatal("the port was closed under a connection that is still there")
	}
	f.failAnswer = nil
	if r = apply(t, s, everything()); r.Phase != domain.PhaseFailed || !strings.Contains(r.Error.Message, "last try") || len(f.inbounds) != 2 {
		t.Fatalf("%+v %+v, connections %v", r, r.Error, f.inbounds)
	}
	again := restart(t, s)
	if r := again.Run(); r.Phase != domain.PhaseFailed || !strings.Contains(r.Error.Message, "still there") {
		t.Fatalf("%+v %+v", r, r.Error)
	}
	f.failUndo = nil
	if r = apply(t, again, everything()); r.Phase != domain.PhaseDone || len(f.inbounds) != 2 {
		t.Fatalf("%+v %+v, connections %v", r, r.Error, f.inbounds)
	}
}

// An address somebody changed since isn't put back.
func TestUndoLeavesANewerAddress(t *testing.T) {
	ctx := context.Background()
	s, f, _ := newServer(t, domain.RoleServer)
	f.onAdd = func() {
		if err := s.putAddress(ctx, "new.example.com"); err != nil {
			t.Error(err)
		}
	}
	f.failInbound = errors.New("no")
	apply(t, s, everything())
	if v, _ := s.d.Settings.GetByKey(ctx, settingDomain.PublicAddressKey); v != "new.example.com" {
		t.Fatalf("address %q", v)
	}
}

func TestResumeOnARouter(t *testing.T) {
	s, f, _ := newServer(t, domain.RoleRouter)
	f.cutAt, f.cutAfter = 6, true
	if _, _, err := s.Apply(context.Background(), request(domain.TypeWireGuard, 0), admin, ""); err != nil {
		t.Fatal(err)
	}
	ended(s)
	if len(f.inbounds) != 1 {
		t.Fatalf("the cut came at the wrong time: %v", f.log)
	}
	f.cutAt = 0
	if restart(t, s); len(f.inbounds)+len(f.people) > 0 {
		t.Fatalf("left %v %v", f.inbounds, f.people)
	}
}

// The record is a settings row, so it must hold no secret, and nobody may see
// or change it through the settings.
func TestTheRecordIsPrivate(t *testing.T) {
	ctx := context.Background()
	for _, kind := range []domain.ConnectionType{domain.TypeVLESSReality, domain.TypeWireGuard, domain.TypeShadowsocks} {
		s, f, _ := newServer(t, domain.RoleServer)
		f.asked = make(chan struct{})
		req := request(kind, 0)
		req.Person.Name = "Sara Example"
		if _, _, err := s.Apply(ctx, req, admin, ""); err != nil {
			t.Fatal(err)
		}
		<-f.asked
		row, err := s.d.Repo.GetByKey(ctx, settingDomain.SetupPortsKey)
		if err != nil {
			t.Fatal(err)
		}
		in := f.inbounds[7]
		secrets := []string{"Sara", "link-key", "vless://"}
		if in.RealitySettings != nil {
			secrets = append(secrets, in.RealitySettings.PrivateKey, in.RealitySettings.PublicKey, in.RealitySettings.ShortID)
		}
		if in.WireGuardSettings != nil {
			secrets = append(secrets, in.WireGuardSettings.SecretKey)
		}
		if in.ShadowsocksSettings != nil {
			secrets = append(secrets, in.ShadowsocksSettings.Password)
		}
		for _, secret := range secrets {
			if secret == "" || strings.Contains(row.Value, secret) {
				t.Errorf("%s: %q is on record: %s", kind, secret, row.Value)
			}
		}
		if !strings.Contains(row.Value, in.Tag) || !strings.Contains(row.Value, "/") {
			t.Errorf("%s: not much on record: %s", kind, row.Value)
		}

		shown, err := s.d.Settings.GetAll(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if b, _ := json.Marshal(shown); strings.Contains(string(b), settingDomain.SetupPortsKey) || strings.Contains(string(b), in.Tag) {
			t.Error("the settings show the record")
		}
		forged := []*settingDomain.Setting{{Key: settingDomain.SetupPortsKey, Value: "{}", Category: "general"}}
		if err := s.d.Settings.UpdateMany(ctx, forged); err != nil {
			t.Fatal(err)
		}
		if res, err := s.d.Settings.Import(ctx, forged); err != nil || !slices.Equal(res.Refused, []string{settingDomain.SetupPortsKey}) {
			t.Errorf("import: %+v, %v", res, err)
		}
		if now, err := s.d.Repo.GetByKey(ctx, settingDomain.SetupPortsKey); err != nil || now.Value != row.Value {
			t.Errorf("the settings changed the record: %+v, %v", now, err)
		}
		s.Stop()
	}
}
