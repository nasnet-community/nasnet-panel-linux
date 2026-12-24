package usecase

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"syscall"
	"testing"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/homevpntest"
	nodeUC "github.com/nasnet-community/nasnet-panel-linux/internal/node/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/xray/realitydest"
)

var bothWays = []domain.Way{domain.WayPublicIP, domain.WayVPS}

func states(run domain.Run) string {
	var out []string
	for _, step := range run.Steps {
		out = append(out, fmt.Sprintf("%s %s %s", step.ID, step.State, step.Detail))
	}
	return strings.Join(out, ", ")
}

func TestSetUp(t *testing.T) {
	for way, want := range map[domain.Way]string{
		domain.WayPublicIP: "modem ok 443, site ok www.example.org, start ok 443, person ok Sara, test ok ",
		domain.WayVPS:      "sign_in ok , install ok , site ok www.example.org, start ok 443, connect ok , person ok Sara, test ok ",
	} {
		w, p := setUp(t, way)
		run := p.wait()
		if got := states(run); got != want {
			t.Errorf("%s: %s\nwant %s", way, got, want)
		}
		host := homevpntest.OutsideAddr.String()
		if way == domain.WayVPS {
			host = homevpntest.VPSAddr.String()
		}
		if r := run.Result; r == nil || r.Name != "Sara" || r.Host != host || r.Port != 443 || !strings.HasPrefix(r.Link.Link, "vless://") {
			t.Errorf("%s: result %+v", way, r)
		}
		w.sound(way, "Sara")
		w.quiet()
		if _, held := p.logins.at(homevpntest.VPSAddr.String()); held {
			t.Errorf("%s: the login is still in memory", way)
		}
	}
}

// Whatever breaks once, it says so, leaves the home as it was, and gets through
// at "Try again".
func TestEveryStageCanFailOnce(t *testing.T) {
	boom := errors.New("boom")
	for _, c := range []struct {
		way  domain.Way
		call string
		err  error
		skip int // how many calls of that name go well first
		step domain.StepID
		code domain.Code
	}{
		{way: domain.WayPublicIP, call: "PortHolder", err: boom, step: domain.StepModem, code: domain.CodeInternal},
		{way: domain.WayPublicIP, call: "OpenModemPort", err: boom, step: domain.StepModem, code: domain.CodeInternal},
		{way: domain.WayPublicIP, call: "FindSite", err: domain.Fail(domain.CodeNoSite, nil, nil), step: domain.StepSite, code: domain.CodeNoSite},
		{way: domain.WayPublicIP, call: "AddInbound", err: boom, step: domain.StepStart, code: domain.CodeStartFailed},
		{way: domain.WayPublicIP, call: "AddInbound", err: &nodeUC.RealityDestError{Report: &realitydest.Report{Summary: "timeout"}}, step: domain.StepSite, code: domain.CodeNoSite},
		{way: domain.WayPublicIP, call: "CreateManual", err: boom, step: domain.StepPerson, code: domain.CodeInternal},
		{way: domain.WayPublicIP, call: "CreateManual", err: fmt.Errorf("insert: %w", syscall.ENOSPC), step: domain.StepPerson, code: domain.CodeNoDisk},
		{way: domain.WayPublicIP, call: "account", err: boom, step: domain.StepPerson, code: domain.CodeInternal},
		{way: domain.WayPublicIP, call: "TryLink", err: boom, step: domain.StepTest, code: domain.CodeStartFailed},
		{way: domain.WayPublicIP, call: "CallFromOutside", err: boom, step: domain.StepTest, code: domain.CodeInternal},

		{way: domain.WayVPS, call: "OverHomeLine", err: boom, step: domain.StepSignIn, code: domain.CodeInternal},
		{way: domain.WayVPS, call: "LookAtVPS", err: domain.Fail(domain.CodeVPSUnreachable, nil, nil), step: domain.StepSignIn, code: domain.CodeVPSUnreachable},
		{way: domain.WayVPS, call: "CreateNode", err: boom, step: domain.StepInstall, code: domain.CodeInternal},
		{way: domain.WayVPS, call: "InstallOnVPS", err: domain.Fail(domain.CodeInstallFailed, domain.Params{"what": "the upload"}, nil), step: domain.StepInstall, code: domain.CodeInstallFailed},
		{way: domain.WayVPS, call: "InstallOnVPS", err: domain.Fail(domain.CodeVPSUnreachable, nil, nil), step: domain.StepInstall, code: domain.CodeVPSUnreachable},
		{way: domain.WayVPS, call: "FindSite", err: domain.Fail(domain.CodeNoSite, nil, nil), step: domain.StepSite, code: domain.CodeNoSite},
		{way: domain.WayVPS, call: "AddInbound", err: boom, step: domain.StepStart, code: domain.CodeStartFailed},
		{way: domain.WayVPS, call: "CreateReverseTunnel", err: boom, step: domain.StepConnect, code: domain.CodeInternal},
		{way: domain.WayVPS, call: "PushConfigViaAgent", err: boom, step: domain.StepConnect, code: domain.CodeInternal},
		{way: domain.WayVPS, call: "CreateManual", err: boom, step: domain.StepPerson, code: domain.CodeInternal},
		{way: domain.WayVPS, call: "TryLink", err: boom, step: domain.StepTest, code: domain.CodeStartFailed},
	} {
		t.Run(fmt.Sprintf("%s %s %s", c.way, c.call, c.code), func(t *testing.T) {
			w := newWorld(t)
			p := w.boot().start()
			w.fail(c.call, c.err)
			if _, err := p.SetUp(t.Context(), p.request(c.way)); err != nil {
				t.Fatal(err)
			}
			run := p.wait()
			if run.Phase != domain.PhaseFailed || run.Error == nil || run.Error.Step != c.step || run.Error.Code != c.code || run.Result != nil {
				t.Fatalf("%s: %+v", run.Phase, run.Error)
			}
			for _, step := range run.Steps {
				if (step.State == domain.StepFailed) != (step.ID == c.step) || step.State == domain.StepWorking {
					t.Errorf("steps: %s", states(run))
				}
			}
			if v, err := p.View(t.Context()); err != nil || v.State != domain.Failed || v.Health != "" {
				t.Errorf("view %s %q %v", v.State, v.Health, err)
			}
			if c.way == domain.WayPublicIP {
				w.sound("")
				if c.step != domain.StepModem && !slices.Contains(w.List(), "CloseModemPort") {
					t.Error("the modem still has the port open")
				}
			} else if len(w.people) != 0 {
				t.Errorf("%d people are left", len(w.people))
			}
			if c.code == domain.CodeInstallFailed && len(w.nodes) != 1 {
				t.Error("the row of the VPS is still there")
			}
			if _, err := p.Retry(t.Context(), "", domain.Login{}); err != nil {
				t.Fatal(err)
			}
			if run = p.wait(); run.Phase != domain.PhaseDone || run.Attempt != 2 {
				t.Fatalf("attempt %d, %s: %+v", run.Attempt, run.Phase, run.Error)
			}
			w.sound(c.way, "Sara")
			w.quiet()
		})
	}
}

// The power goes at any change, right before it or right after. The next start
// ends with one VPN server and one person, or asks for the login.
func TestPowerCutAnywhere(t *testing.T) {
	for _, way := range bothWays {
		for _, after := range []bool{false, true} {
			for at := 1; ; at++ {
				w := newWorld(t)
				p := w.boot().start()
				w.cutAt, w.cutAfter = at, after
				req := p.request(way)
				go func() { _, _ = p.SetUp(t.Context(), req) }()
				if !w.cutOr(p) {
					break
				}
				w.cutAt = 0
				p.stop()
				p = w.boot().start()
				run := p.wait()
				if way == domain.WayVPS && run.Phase == domain.PhaseNeedsLogin {
					if run.Error == nil || run.Error.Code != domain.CodeVPSLoginGone || p.now().Job.New.VPS.Ready {
						t.Fatalf("%s, cut at %d (after %v): %+v", way, at, after, run.Error)
					}
					if _, err := p.Retry(t.Context(), "", domain.Login{}); domain.ProblemOf(err).Code != domain.CodeVPSLoginGone {
						t.Fatalf("without a login: %v", err)
					}
					if _, err := p.Retry(t.Context(), "root", domain.Login{Password: password}); err != nil {
						t.Fatal(err)
					}
					run = p.wait()
				}
				if run.Phase == domain.PhaseIdle && at == 1 && !after {
					continue // nobody knows about it: the first write was lost
				}
				if run.Phase != domain.PhaseDone {
					t.Fatalf("%s, cut at %d (after %v): %s %+v", way, at, after, run.Phase, run.Error)
				}
				w.sound(way, "Sara")
				w.quiet()
				if t.Failed() {
					t.Fatalf("%s, cut at %d (after %v)", way, at, after)
				}
				p.stop()
			}
		}
	}
}
