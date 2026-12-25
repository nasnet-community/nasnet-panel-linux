package usecase

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/netmark"
)

func (f *overviewFixture) ensures() int { return f.WG.(*system.FakeWGDevice).EnsureCalls() }

// waitRetry waits for the half of a retry that runs after the answer.
func waitRetry(t *testing.T, u *networkUsecase) {
	t.Helper()
	for range 200 {
		if !u.retrying.Load() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("the retry never finished")
}

func TestReconnect_EveryTwoMinutesWhileSilent(t *testing.T) {
	f := newOverviewFixture(t, flowOpts{vpnActive: true, wgFresh: true})
	f.run(8)
	was := f.ensures()
	f.handshake(time.Now().Add(-10 * time.Minute))
	f.prober.setDown(system.WGLinkName, true)
	f.run(3)
	if f.ensures() != was {
		t.Fatal("set up again the moment it went quiet")
	}
	f.reconnectSince[system.WGLinkName] = time.Now().Add(-vpnReconnectEvery)
	f.run(2)
	if got := f.ensures() - was; got != 1 {
		t.Fatalf("set up %d times, want once", got)
	}
	// It has to leave by the line it was on, not by the home line.
	mark := f.WG.(*system.FakeWGDevice).State(system.WGLinkName).Applied.FirewallMark
	if mark != netmark.PinMark(uplinkIndexFor(domain.SlotSecondary)) {
		t.Errorf("mark = %#x", mark)
	}
	f.handshake(time.Now())
	f.run(1)
	if _, ok := f.reconnectSince[system.WGLinkName]; ok {
		t.Error("still counting for a VPN that answers")
	}
}

func TestReconnect_NotOverADeadLine(t *testing.T) {
	f := newOverviewFixture(t, flowOpts{vpnActive: true, wgFresh: true})
	f.run(8)
	f.handshake(time.Now().Add(-10 * time.Minute))
	f.prober.setDown("eth1", true)
	f.run(6)
	was := f.ensures()
	f.reconnectSince[system.WGLinkName] = time.Now().Add(-vpnReconnectEvery)
	f.run(1)
	if f.ensures() != was {
		t.Error("tried over a line that is down")
	}
}

func TestRetryVPN_TriesNowAndStartsTheCountOver(t *testing.T) {
	f := newOverviewFixture(t, flowOpts{vpnActive: true, wgFresh: true})
	f.run(8)
	f.handshake(time.Now().Add(-10 * time.Minute))
	f.prober.setDown(system.WGLinkName, true)
	f.run(6)
	f.reconnectSince[system.WGLinkName] = time.Now().Add(-100 * time.Second)
	was := f.ensures()
	got, err := f.RetryVPN(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	waitRetry(t, f.networkUsecase)
	if f.ensures() != was+1 {
		t.Errorf("set up %d times, want once", f.ensures()-was)
	}
	if got == nil || time.Until(time.Unix(got.NextTryUnix, 0)) < 115*time.Second {
		t.Errorf("next try = %+v, want two minutes from now", got)
	}
	if v := f.see(); v.VPNRetry == nil || time.Until(time.Unix(v.VPNRetry.NextTryUnix, 0)) < 115*time.Second {
		t.Errorf("the overview still says %+v", v.VPNRetry)
	}
}

func TestRetryVPN_LeavesAWorkingOneAlone(t *testing.T) {
	f := newOverviewFixture(t, flowOpts{vpnActive: true, wgFresh: true})
	f.run(8)
	was := f.ensures()
	if _, err := f.RetryVPN(context.Background()); err != nil {
		t.Fatal(err)
	}
	waitRetry(t, f.networkUsecase)
	if f.ensures() != was {
		t.Error("a working VPN was made to connect again")
	}
}

func TestRetryVPN_NothingToTry(t *testing.T) {
	f := newOverviewFixture(t, flowOpts{})
	if _, err := f.RetryVPN(context.Background()); !errors.Is(err, ErrNoVPNOn) {
		t.Errorf("err = %v", err)
	}
}

func TestRetryVPN_ASilentNasNetServerHandsOver(t *testing.T) {
	f, _ := silentFixture(t)
	if got := f.live(); got != "192.0.2.1:51820" {
		t.Fatalf("started on %s", got)
	}
	if _, err := f.uc.RetryVPN(context.Background()); err != nil {
		t.Fatal(err)
	}
	waitRetry(t, f.uc)
	if got := f.live(); got != "192.0.2.2:51820" {
		t.Errorf("on %s, want the next server", got)
	}
}

// New logins right after the last answer: the next question is minutes away, a
// click doesn't wait for it.
func TestRetryVPN_ASilentNasNetAsksForNewLogins(t *testing.T) {
	ctx := context.Background()
	f, _ := silentFixture(t)
	click := func(last time.Duration) bool {
		at := time.Now().Add(-last)
		f.st.st.LastTryAt = &at
		if _, err := f.uc.RetryVPN(ctx); err != nil {
			t.Fatal(err)
		}
		waitRetry(t, f.uc)
		return f.uc.nasnetDue(ctx)
	}
	if click(time.Minute) {
		t.Error("every click asks NasNet")
	}
	if !click(3 * time.Minute) {
		t.Error("a click asked for no new login")
	}
}

func TestRetryVPN_AsksNasNetAgain(t *testing.T) {
	ctx := context.Background()
	f := newNasNetFixture(t)
	f.api.err = errors.New("no answer")
	if _, err := f.uc.ClaimNasNetVPNNow(ctx); err == nil {
		t.Fatal("the claim worked")
	}
	if f.retryIn(t) <= 0 {
		t.Fatal("already due")
	}
	if _, err := f.uc.RetryVPN(ctx); err != nil {
		t.Fatal(err)
	}
	waitRetry(t, f.uc)
	if f.retryIn(t) > 0 {
		t.Errorf("next try in %v, want now", f.retryIn(t))
	}
}
