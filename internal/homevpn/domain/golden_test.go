package domain_test

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	. "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	setupDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setup/domain"
)

// The web tests read these files too: one file per answer, one name per case.
// UPDATE_GOLDEN=1 writes them again after a change that was agreed on.

const (
	home   = "203.0.113.57"
	moved  = "203.0.113.142"
	vpsIP  = "192.0.2.45"
	site   = "www.example.org"
	hostID = "SHA256:sample"
)

func at(s string) *time.Time {
	t, err := time.Parse(time.RFC3339, s)
	if err != nil {
		panic(err)
	}
	return &t
}

func with[T any](v T, change func(*T)) T {
	change(&v)
	return v
}

func forward(to string) Forward {
	return Forward{Proto: "tcp", FromPort: 443, ToAddress: to, ToPort: 443}
}

func publicIP(change func(*PublicIPCheck)) Check {
	c := PublicIPCheck{
		Result: PublicIPForwardNeeded, LineAddress: "192.168.1.34", Gateway: "192.168.1.1",
		OutsideAddress: home, OutsideFrom: FromLookup, Shared: SharedUnknown,
		Modem: ModemCheck{Port: PortUnknown}, Forward: forward("192.168.1.34"),
	}
	change(&c)
	return Check{ID: "c1", Kind: WayPublicIP, State: WorkDone, PublicIP: &c}
}

func answers(c *PublicIPCheck) {
	c.OutsideFrom, c.Shared = FromModem, SharedNo
	c.Modem = ModemCheck{Answered: true, Protocol: "upnp", Name: "Example modem", Port: PortFree}
}

func vpsCheck(result VPSResult, change func(*VPSCheck)) Check {
	c := VPSCheck{Result: result, Address: vpsIP, HostKey: hostID, System: "Ubuntu 24.04", Arch: "amd64", Firewall: "ufw"}
	if change != nil {
		change(&c)
	}
	return Check{ID: "c2", Kind: WayVPS, State: WorkDone, VPS: &c}
}

func checks() map[string]Check {
	noLogin := func(c *VPSCheck) { *c = VPSCheck{Result: c.Result, Address: c.Address} }
	ready := func(c *VPSCheck) { c.Port, c.LoginID, c.LoginSeconds = 443, "login-1", 1800 }
	return map[string]Check{
		"idle":    {State: WorkIdle},
		"running": {ID: "c1", Kind: WayPublicIP, State: WorkRunning, SecondsLeft: 12},
		"direct": publicIP(func(c *PublicIPCheck) {
			c.Result, c.LineAddress, c.Gateway, c.OutsideFrom, c.Shared, c.Forward = PublicIPDirect, home, "203.0.113.1", FromLine, SharedNo, forward(home)
		}),
		"modem_opens": publicIP(func(c *PublicIPCheck) { answers(c); c.Result = PublicIPModemOpens }),
		"no_answer":   publicIP(func(c *PublicIPCheck) { c.Reason = ForwardNoAnswer }),
		"refused":     publicIP(func(c *PublicIPCheck) { answers(c); c.Reason = ForwardRefused }),
		"port_taken": publicIP(func(c *PublicIPCheck) {
			answers(c)
			c.Reason, c.Modem.Port, c.Modem.TakenBy = ForwardPortTaken, PortTaken, "192.168.1.50"
		}),
		"port_taken_here": publicIP(func(c *PublicIPCheck) {
			answers(c)
			c.Result, c.PortTakenBy, c.PortFree = PublicIPModemOpens, "nginx", 8443
		}),
		"maybe_shared":    publicIP(func(c *PublicIPCheck) { c.Reason, c.Shared = ForwardNoAnswer, SharedLikely }),
		"reached":         publicIP(func(c *PublicIPCheck) { c.Result, c.Called, c.Call = PublicIPReached, true, CallOK }),
		"not_reached":     publicIP(func(c *PublicIPCheck) { c.Result, c.Called, c.Call = PublicIPNotReached, true, CallFailed }),
		"no_outside_line": publicIP(func(c *PublicIPCheck) { c.Reason, c.Call = ForwardNoAnswer, CallNoOutsideLine }),
		"no_address": publicIP(func(c *PublicIPCheck) {
			c.Reason, c.OutsideAddress, c.OutsideFrom, c.Call = ForwardNoAnswer, "", "", CallNoAddress
		}),
		"no_public_ip": publicIP(func(c *PublicIPCheck) {
			answers(c)
			c.Result, c.OutsideAddress, c.Shared = PublicIPNone, "100.64.12.7", SharedYes
		}),
		"vps_ready":            vpsCheck(VPSReady, ready),
		"vps_ready_other_port": vpsCheck(VPSReady, func(c *VPSCheck) { ready(c); c.Port, c.PortTakenBy = 8443, "nginx" }),
		"vps_foreign":          vpsCheck(VPSForeign, func(c *VPSCheck) { noLogin(c); c.Address = "198.51.100.45" }),
		"vps_unreachable":      vpsCheck(VPSUnreachable, noLogin),
		"vps_login_failed":     vpsCheck(VPSLoginFailed, func(c *VPSCheck) { noLogin(c); c.HostKey = hostID }),
		"vps_needs_root":       vpsCheck(VPSNeedsRoot, nil),
		"vps_host_key_changed": vpsCheck(VPSHostKeyChanged, func(c *VPSCheck) { noLogin(c); c.HostKey = "SHA256:other" }),
		"vps_unsupported":      vpsCheck(VPSUnsupported, func(c *VPSCheck) { c.System = "Alpine Linux 3.20" }),
		"vps_has_agent":        vpsCheck(VPSHasAgent, nil),
		"vps_has_xray":         vpsCheck(VPSHasXray, nil),
		"vps_no_space":         vpsCheck(VPSNoSpace, nil),
		"vps_missing_tool":     vpsCheck(VPSMissingTool, nil),
		"broke":                {ID: "c1", Kind: WayPublicIP, State: WorkDone, Error: Fail(CodeInternal, nil, nil).At("")},
	}
}

func views() map[string]View {
	off := View{State: NotSetUp, People: []Person{}}
	on := View{
		State: On, Health: Working, Way: WayPublicIP, Host: home, Port: 443,
		Site:  &SiteInUse{Name: site, FoundIn: FoundNearby, OK: true},
		Line:  &LineInUse{Label: "Home internet", IfName: "enp1s0"},
		Modem: &ModemInUse{OpenedBy: OpenedByPanel, Name: "Example modem", Outside: OutsideReached, CheckedAt: at("2026-12-22T21:30:00Z")},
		People: []Person{
			{SubscriptionID: 7, Name: "Sara", On: true, Online: true, LastSeen: at("2026-12-22T21:39:40Z"), UsedToday: 1_800_000_000, BitsPerSecond: 3_200_000, Limit: 50 << 30, Used: 21 << 30, EndsAt: at("2027-01-31T20:29:59Z")},
			{SubscriptionID: 8, Name: "Reza", On: true, Online: true, LastSeen: at("2026-12-22T21:39:12Z"), UsedToday: 600_000_000, BitsPerSecond: 400_000},
			{SubscriptionID: 9, Name: "Mina", On: true},
		},
		Connected: 2, CanSetUp: true,
	}
	vps := with(on, func(v *View) {
		v.Way, v.Host, v.Modem = WayVPS, vpsIP, nil
		v.VPS = &VPSInUse{Address: vpsIP, Port: 443, User: "root", HostKey: hostID, NodeID: 12, Tunnel: TunnelConnected, Since: at("2026-12-20T08:00:00Z")}
	})
	alone := func(v *View) {
		v.Connected, v.People = 0, append([]Person{}, v.People...)
		for i := range v.People {
			v.People[i].Online, v.People[i].BitsPerSecond = false, 0
		}
	}
	fresh := func(v *View) {
		v.Health, v.Site, v.Modem, v.Connected = "", nil, nil, 0
		v.People = []Person{}
	}
	return map[string]View{
		"not_set_up":       with(off, func(v *View) { v.CanSetUp = true }),
		"no_domestic_line": with(off, func(v *View) { v.WhyNot = WhyNoDomesticLine }),
		"not_router_setup": with(off, func(v *View) { v.WhyNot = WhyNotRouterSetup }),
		"left_on_vps": with(off, func(v *View) {
			v.CanSetUp, v.LeftOnVPS = true, &LeftOnVPS{Address: vpsIP, Command: "sudo clean-up"}
		}),
		"on":         on,
		"own_domain": with(on, func(v *View) { v.Host, v.OwnDomain = "vpn.example.org", true }),
		"by_hand":    with(on, func(v *View) { v.Modem = &ModemInUse{OpenedBy: OpenedByHand, Outside: OutsideUnknown} }),
		"no_modem": with(on, func(v *View) {
			v.Modem = &ModemInUse{OpenedBy: NoModem, Outside: OutsideReached, CheckedAt: at("2026-12-22T21:30:00Z")}
		}),
		"vps":       vps,
		"starting":  with(on, func(v *View) { alone(v); v.Health = Starting }),
		"vpn_down":  with(on, func(v *View) { v.Health = VPNDown }),
		"line_down": with(on, func(v *View) { alone(v); v.Health = LineDown }),
		"vps_down": with(vps, func(v *View) {
			alone(v)
			v.Health = VPSDown
			v.VPS = &VPSInUse{Address: vpsIP, Port: 443, User: "root", HostKey: hostID, NodeID: 12, Tunnel: TunnelDown, Since: at("2026-12-22T21:02:00Z")}
		}),
		"port_closed": with(on, func(v *View) {
			alone(v)
			v.Health = PortClosed
			v.Modem = &ModemInUse{OpenedBy: OpenedByPanel, Name: "Example modem", Outside: OutsideNotReached, CheckedAt: at("2026-12-22T21:35:00Z")}
		}),
		"address_changed": with(on, func(v *View) {
			alone(v)
			v.Health, v.Host = AddressChanged, moved
			v.AddressChanged = &AddressChange{From: home, To: moved, At: *at("2026-12-22T20:48:00Z")}
			for i := range v.People {
				v.People[i].NeedsNewCode = true
			}
		}),
		"setting_up": with(on, func(v *View) { fresh(v); v.State = SettingUp }),
		"failed":     with(on, func(v *View) { fresh(v); v.State = Failed }),
		"needs_login": with(vps, func(v *View) {
			fresh(v)
			v.State = NeedsLogin
			v.VPS = &VPSInUse{Address: vpsIP, User: "root", HostKey: hostID, Tunnel: TunnelDown}
		}),
		"stopped":       with(on, func(v *View) { v.Stopped = &Stopped{Way: WayVPS, Needs: NeedsRetry, OnVPS: true} }),
		"stopped_login": with(on, func(v *View) { v.Stopped = &Stopped{Way: WayVPS, Needs: NeedsLoginAgain} }),
		"switched_off":  with(on, func(v *View) { alone(v); v.State, v.Health = SwitchedOff, "" }),
	}
}

var link = Link{Link: "vless://00000000-0000-4000-8000-000000000007@" + home + ":443?type=xhttp&security=reality&sni=" + site + "#Sara", Host: home, Port: 443}

// upTo is a run whose steps before id are done and whose id is in state.
func upTo(r Run, id StepID, state StepState) Run {
	r.Steps = append([]Step{}, r.Steps...)
	for i := range r.Steps {
		if r.Steps[i].ID == id {
			r.Steps[i].State = state
			break
		}
		r.Steps[i].State = StepOK
	}
	return r
}

func runs() map[string]Run {
	public := with(NewRun("r1", WayPublicIP, PhaseWorking), func(r *Run) { r.Port, r.Attempt = 443, 1 })
	vps := with(NewRun("r2", WayVPS, PhaseWorking), func(r *Run) { r.Port, r.Attempt = 443, 1 })
	failed := func(r Run, id StepID, p *Problem) Run {
		r = upTo(r, id, StepFailed)
		r.Phase, r.Error = PhaseFailed, p.At(id)
		return r
	}
	done := with(upTo(public, "", StepOK), func(r *Run) {
		r.Phase, r.Result = PhaseDone, &RunResult{SubscriptionID: 7, Name: "Sara", Link: link}
	})
	sent := 59
	return map[string]Run{
		"idle":    NewRun("", "", PhaseIdle),
		"held":    with(NewRun("r1", WayPublicIP, PhaseHeld), func(r *Run) { r.Port = 443 }),
		"working": with(upTo(public, StepSite, StepWorking), func(r *Run) { r.Steps[0].Detail = "443" }),
		"working_vps": with(upTo(vps, StepInstall, StepWorking), func(r *Run) {
			r.Steps[1].Detail, r.Steps[1].Percent = "19 of 32 MB", &sent
		}),
		"done": done,
		"done_by_hand": with(done, func(r *Run) {
			r.Steps = append([]Step{}, r.Steps...)
			for i := range r.Steps {
				if id := r.Steps[i].ID; id == StepModem || id == StepTest {
					r.Steps[i].State = StepWarn
				}
			}
		}),
		"no_site":         failed(public, StepSite, Fail(CodeNoSite, nil, nil)),
		"port_taken":      failed(public, StepStart, Fail(CodePortTaken, Params{"port": 443, "holder": "nginx", "free": 8443}, nil)),
		"vps_unreachable": failed(vps, StepInstall, Fail(CodeVPSUnreachable, nil, nil)),
		"tunnel_down":     failed(vps, StepConnect, Fail(CodeTunnelDown, Params{"port": 443}, nil)),
		"install_failed":  failed(vps, StepInstall, Fail(CodeInstallFailed, Params{"what": "the upload"}, nil)),
		"needs_login": with(failed(vps, StepInstall, Fail(CodeVPSLoginGone, nil, nil)), func(r *Run) {
			r.Phase = PhaseNeedsLogin
		}),
	}
}

func messages() map[string]string {
	out := map[string]string{}
	for code, say := range Messages {
		out[string(code)] = say
	}
	return out
}

func finding(level Level, field, say string) map[string]string {
	return map[string]string{"rule": Rule, "level": string(level), "field": field, "message": say}
}

func others() map[string]any {
	sara := views()["on"].People[0]
	return map[string]any{
		"sites": map[string]SiteSearch{
			"idle":    {State: WorkIdle, Found: []FoundSite{}},
			"running": {State: WorkRunning, Stage: FoundHosting, Found: []FoundSite{{site, FoundNearby, 9, true}}},
			"done":    {State: WorkDone, Stage: FoundKnown, Found: []FoundSite{{site, FoundNearby, 9, true}, {"shop.example.net", FoundHosting, 14, true}, {"news.example.com", FoundKnown, 21, false}}},
			"none":    {State: WorkDone, Stage: FoundKnown, Found: []FoundSite{}},
		},
		"people": map[string]any{
			"person": sara,
			"off":    with(sara, func(p *Person) { p.On, p.Online, p.BitsPerSecond = false, false, 0 }),
			"stopped": with(sara, func(p *Person) {
				p.Online, p.BitsPerSecond, p.Used, p.Stopped, p.Shared = false, 0, 50<<30, StoppedByLimit, true
			}),
			"new":  NewPerson{Person: Person{SubscriptionID: 7, Name: "Sara", On: true}, Link: link},
			"link": link,
		},
		"first": map[string]setupDomain.FirstPhone{
			"waiting":     {SecondsWaiting: 40},
			"waiting_vps": {Packets: -1, SecondsWaiting: 40},
			"connected":   {Connected: true, At: ptr("2026-12-22T12:41:00Z"), Bytes: 5321, PortReached: true, Packets: 12, SecondsWaiting: 48},
		},
		"removed": map[string]Removed{
			"public_ip":   {},
			"cleaned":     {VPS: VPSCleaned},
			"left":        {VPS: VPSLeft, Command: "sudo clean-up"},
			"unreachable": {VPS: VPSSilent, Command: "sudo clean-up"},
		},
		"other": map[string]any{
			"check_started":  CheckStarted{ID: "c1"},
			"panel_access":   PanelAccess{HomeOnly: true},
			"setup_run_none": Hold{State: HoldNone},
			"setup_run_held": Hold{Way: WayPublicIP, State: HoldHeld},
		},
		"verdicts": map[string]map[string]string{
			"no_line":     finding(LevelReject, FieldServer, SayNoLine),
			"no_way":      finding(LevelReject, FieldWay, SayNoWay),
			"no_person":   finding(LevelReject, FieldPerson, SayNoPerson),
			"bad_host":    finding(LevelReject, FieldHost, SayNotADomain),
			"bad_port":    finding(LevelReject, FieldPort, SayBadPort),
			"bad_site":    finding(LevelReject, FieldSite, SayNotADomain),
			"foreign_vps": finding(LevelReject, FieldVPSAddress, SayForeignVPS),
			"sign_in":     finding(LevelReject, FieldVPSLogin, SaySignIn),
			"turns_off":   finding(LevelWarn, FieldServer, SayTurnsOff),
			"new_codes":   finding(LevelWarn, FieldWay, SayNewCodes),
			"elsewhere":   finding(LevelWarn, FieldHost, SayElsewhere),
			"home_only":   finding(LevelConfirm, FieldHome, SayHomeOnly),
			"bad_limit":   finding(LevelReject, FieldLimit, SayBadLimit),
			"day_passed":  finding(LevelReject, FieldEndsAt, SayDayPassed),
			"limit_first": finding(LevelReject, FieldPerson, SayLimitFirst),
			"day_first":   finding(LevelReject, FieldPerson, SayDayFirst),
			"turn_on":     finding(LevelReject, FieldPerson, SayTurnOn),
		},
		"codes": map[string]any{
			"errors":         messages(),
			"steps":          map[Way][]StepID{WayPublicIP: StepsOf(WayPublicIP), WayVPS: StepsOf(WayVPS)},
			"step_states":    []StepState{StepNext, StepWorking, StepOK, StepWarn, StepFailed},
			"phases":         []Phase{PhaseIdle, PhaseHeld, PhaseWorking, PhaseFailed, PhaseNeedsLogin, PhaseDone},
			"states":         []State{NotSetUp, SettingUp, Failed, NeedsLogin, On, SwitchedOff},
			"healths":        Healths,
			"why_not":        []WhyNot{WhyNoDomesticLine, WhyNotRouterSetup},
			"stopped":        []StopReason{StoppedByLimit, StoppedByEnd},
			"needs":          []Needs{NeedsRetry, NeedsLoginAgain},
			"holds":          []HoldState{HoldNone, HoldHeld, HoldStarted, HoldDropped},
			"work_states":    []WorkState{WorkIdle, WorkRunning, WorkDone},
			"found_in":       []SiteFoundIn{FoundNearby, FoundHosting, FoundKnown, FoundByHand},
			"opened_by":      []OpenedBy{OpenedByPanel, OpenedByHand, NoModem},
			"outside":        []Outside{OutsideReached, OutsideNotReached, OutsideUnknown},
			"tunnel":         []Tunnel{TunnelConnected, TunnelDown},
			"public_ip":      []PublicIPResult{PublicIPDirect, PublicIPModemOpens, PublicIPForwardNeeded, PublicIPReached, PublicIPNotReached, PublicIPNone},
			"forward_reason": []ForwardReason{ForwardNoAnswer, ForwardRefused, ForwardPortTaken},
			"outside_from":   []AddressSource{FromLine, FromModem, FromLookup},
			"shared":         []Shared{SharedYes, SharedNo, SharedLikely, SharedUnknown},
			"call":           []CallResult{CallOK, CallFailed, CallNoOutsideLine, CallNoAddress},
			"port_on_modem":  []PortOnModem{PortUnknown, PortFree, PortOurs, PortTaken},
			"vps":            []VPSResult{VPSReady, VPSForeign, VPSUnreachable, VPSLoginFailed, VPSNeedsRoot, VPSHostKeyChanged, VPSUnsupported, VPSHasAgent, VPSHasXray, VPSNoSpace, VPSMissingTool},
		},
	}
}

func ptr[T any](v T) *T { return &v }

func TestGoldenAnswers(t *testing.T) {
	files := others()
	files["check"], files["view"], files["run"] = checks(), views(), runs()
	for name, v := range files {
		var buf bytes.Buffer
		enc := json.NewEncoder(&buf)
		enc.SetEscapeHTML(false)
		enc.SetIndent("", "  ")
		if err := enc.Encode(v); err != nil {
			t.Fatal(err)
		}
		path := filepath.Join("testdata", name+".json")
		if os.Getenv("UPDATE_GOLDEN") != "" {
			if err := os.WriteFile(path, buf.Bytes(), 0o644); err != nil {
				t.Fatal(err)
			}
			continue
		}
		want, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(buf.Bytes(), want) {
			t.Errorf("%s no longer has the agreed shape:\n%s", path, buf.Bytes())
		}
	}
}

// Every result, state and phase has a sample, so the web can show each.
func TestGoldenAnswers_LeaveNothingOut(t *testing.T) {
	codes := others()["codes"].(map[string]any)
	seen := map[string]bool{}
	for _, c := range checks() {
		if c.PublicIP != nil {
			seen["public_ip "+string(c.PublicIP.Result)] = true
		}
		if c.VPS != nil {
			seen["vps "+string(c.VPS.Result)] = true
		}
	}
	for _, v := range views() {
		seen["states "+string(v.State)], seen["healths "+string(v.Health)] = true, true
	}
	for _, r := range runs() {
		seen["phases "+string(r.Phase)] = true
	}
	for _, kind := range []string{"public_ip", "vps", "states", "healths", "phases"} {
		list := reflect.ValueOf(codes[kind])
		for i := range list.Len() {
			if one := kind + " " + list.Index(i).String(); !seen[one] {
				t.Errorf("no sample for %s", one)
			}
		}
	}
}

// Requests are read, never written: a login goes in and doesn't come out.
func TestGoldenRequests(t *testing.T) {
	b, err := os.ReadFile("testdata/requests.json")
	if err != nil {
		t.Fatal(err)
	}
	var got struct {
		PublicIP    Request       `json:"public_ip"`
		VPS         Request       `json:"vps"`
		Off         Request       `json:"off"`
		CheckIP     CheckRequest  `json:"check_public_ip"`
		CheckVPS    CheckRequest  `json:"check_vps"`
		RemoveClean RemoveRequest `json:"remove_clean"`
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&got); err != nil {
		t.Fatal(err)
	}
	want := got
	want.PublicIP = Request{On: true, Way: WayPublicIP, Person: "Sara", Port: 443}
	want.VPS = Request{On: true, Way: WayVPS, Person: "Sara", VPS: &VPSRequest{Address: vpsIP, SSHPort: 22, User: "root", LoginID: "login-1"}}
	want.Off = Request{}
	want.CheckIP = CheckRequest{Kind: WayPublicIP, InterfaceID: 3, OutsideInterfaceID: 4, Port: 443}
	want.CheckVPS = CheckRequest{Kind: WayVPS, InterfaceID: 3, Address: vpsIP, SSHPort: 22, User: "root", Login: Login{Password: "sample-pass-22"}}
	want.RemoveClean = RemoveRequest{VPS: VPSClean}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %+v\nwant %+v", got, want)
	}
	if out, err := json.Marshal(got); err != nil || strings.Contains(string(out), "sample-pass") {
		t.Errorf("the password came out again: %s (%v)", out, err)
	}
}
