package domain

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/netip"
	"os/exec"
	"reflect"
	"strings"
	"testing"
)

const pass = "sample-pass-22"

func TestSecretNeverComesOut(t *testing.T) {
	req := CheckRequest{Kind: WayVPS, User: "root", Login: Login{Password: pass, Key: pass, KeyPassphrase: pass}}
	access := &VPSAccess{User: "root", Login: req.Login}
	var log strings.Builder
	slog.New(slog.NewTextHandler(&log, nil)).Info("x", "password", req.Password, "req", req)
	b, err := json.Marshal(req)
	if err != nil {
		t.Fatal(err)
	}
	for _, out := range []string{
		fmt.Sprint(req), fmt.Sprintf("%+v", req), fmt.Sprintf("%#v", req), fmt.Sprintf("%v %+v", access, *access),
		fmt.Sprintf("%s %q %x %d", req.Password, req.Password, req.Password, req.Password), string(b), log.String(),
	} {
		if strings.Contains(out, pass) || strings.Contains(out, fmt.Sprintf("%x", pass)) {
			t.Errorf("it shows the password: %s", out)
		}
	}
	var back CheckRequest
	if err := json.Unmarshal([]byte(`{"password":"sample-pass-22"}`), &back); err != nil || back.Password.Reveal() != pass {
		t.Errorf("the password didn't go in: %v", err)
	}
}

func TestWithoutSecrets(t *testing.T) {
	r := &Request{On: true, Way: WayVPS, VPS: &VPSRequest{Address: "192.0.2.45", User: "root", LoginID: "login-1"}}
	got := r.WithoutSecrets()
	if got.VPS.LoginID != "" || got.VPS.Address != "192.0.2.45" || !got.On {
		t.Errorf("got %+v %+v", got, got.VPS)
	}
	if r.VPS.LoginID != "login-1" {
		t.Error("the request itself lost its login")
	}
	if (*Request)(nil).WithoutSecrets() != nil {
		t.Error("nil has to stay nil: it means leave it as it is")
	}
}

func TestCheck(t *testing.T) {
	iran := netip.MustParsePrefix("192.0.2.0/24")
	facts := Facts{HomeLine: true, InIran: iran.Contains, NeedsLogin: func(v VPSRequest) bool { return v.LoginID != "login-1" }}
	noLine := facts
	noLine.HomeLine = false
	public := Request{On: true, Way: WayPublicIP, Person: "Sara", Port: 443}
	vps := Request{On: true, Way: WayVPS, Person: "Sara", VPS: &VPSRequest{Address: "192.0.2.45", SSHPort: 22, User: "root", LoginID: "login-1"}}
	set := func(r Request, f func(*Request)) *Request {
		if r.VPS != nil {
			v := *r.VPS
			r.VPS = &v
		}
		f(&r)
		return &r
	}
	same := func(*Request) {}
	now := func(f Facts, r Request) Facts { f.Now = &r; return f }

	for name, c := range map[string]struct {
		req   *Request
		facts Facts
		want  []Finding
	}{
		"public ip":                  {set(public, same), facts, nil},
		"vps":                        {set(vps, same), facts, nil},
		"own domain":                 {set(public, func(r *Request) { r.Host = "vpn.example.org" }), facts, nil},
		"nothing asked":              {nil, facts, nil},
		"nothing asked, no line":     {nil, noLine, nil},
		"off":                        {&Request{}, facts, nil},
		"no line":                    {set(public, same), noLine, []Finding{{LevelReject, FieldServer, SayNoLine}}},
		"line goes, server was on":   {nil, now(noLine, public), []Finding{{LevelWarn, FieldServer, SayTurnsOff}}},
		"line goes, off was asked":   {&Request{}, now(noLine, public), []Finding{{LevelWarn, FieldServer, SayTurnsOff}}},
		"line goes, was off already": {nil, now(noLine, Request{Way: WayPublicIP}), nil},
		"no person":                  {set(public, func(r *Request) { r.Person = " " }), facts, []Finding{{LevelReject, FieldPerson, SayNoPerson}}},
		"no way":                     {set(public, func(r *Request) { r.Way = "" }), facts, []Finding{{LevelReject, FieldWay, SayNoWay}}},
		"address for a domain":       {set(public, func(r *Request) { r.Host = "203.0.113.57" }), facts, []Finding{{LevelReject, FieldHost, SayNotADomain}}},
		"bad port":                   {set(public, func(r *Request) { r.Port = 65536 }), facts, []Finding{{LevelReject, FieldPort, SayBadPort}}},
		"bad site":                   {set(public, func(r *Request) { r.Site = "https://www.example.org" }), facts, []Finding{{LevelReject, FieldSite, SayNotADomain}}},
		"foreign vps":                {set(vps, func(r *Request) { r.VPS.Address = "198.51.100.45" }), facts, []Finding{{LevelReject, FieldVPSAddress, SayForeignVPS}}},
		"no vps":                     {set(vps, func(r *Request) { r.VPS = nil }), facts, []Finding{{LevelReject, FieldVPSAddress, SayForeignVPS}}},
		"login gone":                 {set(vps, func(r *Request) { r.VPS.LoginID = "" }), facts, []Finding{{LevelReject, FieldVPSLogin, SaySignIn}}},
		"same way again":             {set(public, same), now(facts, public), nil},
		"other way":                  {set(vps, same), now(facts, public), []Finding{{LevelWarn, FieldWay, SayNewCodes}}},
	} {
		if got := c.req.Check(c.facts); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: %+v, want %+v", name, got, c.want)
		}
	}
}

func TestIsDomain(t *testing.T) {
	for name, want := range map[string]bool{
		"vpn.example.org": true, "a.b-c.example.org": true, "xn--mgba3a4f16a.xn--mgba3a4f16a": true,
		"": false, "localhost": false, "203.0.113.57": false, "vpn.example.org.": false, "-a.example.org": false,
		"a..example.org": false, "vpn.example.org:443": false, "https://example.org": false, "a b.example.org": false,
		strings.Repeat("a", 64) + ".org": false, strings.Repeat("a.", 130) + "org": false,
	} {
		if got := IsDomain(name); got != want {
			t.Errorf("%q: %v", name, got)
		}
	}
}

func TestProblem(t *testing.T) {
	cause := errors.New("ssh: password " + pass)
	p := Fail(CodePortTaken, Params{"port": 443, "holder": "nginx"}, cause)
	if p.Error() != "Port 443 is used by nginx." || !errors.Is(p, cause) {
		t.Errorf("got %q", p.Error())
	}
	if got := ProblemOf(fmt.Errorf("step: %w", p)); got != p {
		t.Errorf("a wrapped problem became %v", got)
	}
	if got := ProblemOf(cause); got.Code != CodeInternal || strings.Contains(got.Error(), pass) {
		t.Errorf("got %v", got)
	}
	if ProblemOf(nil) != nil {
		t.Error("no failure is no problem")
	}
	if at := p.At(StepStart); at.Step != StepStart || at.Code != CodePortTaken || at.Params["port"] != 443 {
		t.Errorf("got %+v", at)
	}
}

// Everybody imports this package, so it may pull nothing in.
func TestStandardLibraryOnly(t *testing.T) {
	out, err := exec.Command("go", "list", "-deps", "-f", "{{if not .Standard}}{{.ImportPath}}{{end}}", ".").Output()
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Fields(string(out)); len(got) != 1 {
		t.Errorf("it needs %v", got)
	}
}
