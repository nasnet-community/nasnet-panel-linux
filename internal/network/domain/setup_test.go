package domain

import (
	"encoding/json"
	"os"
	"strings"
	"testing"

	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
)

// A page from before the VPN server must not change it.
func TestSetupRequest_AnOlderPageLeavesTheVPNServerAlone(t *testing.T) {
	for _, body := range []string{`{"setup":"two_lines","confirmed":true}`, `{"setup":"two_lines","confirmed":true,"vpn_server":null}`} {
		var req SetupRequest
		if err := json.Unmarshal([]byte(body), &req); err != nil {
			t.Fatal(err)
		}
		if req.VPNServer != nil || req.Setup != SetupTwoLines || !req.Confirmed {
			t.Errorf("%s became %+v", body, req)
		}
		if got := req.VPNServer.Check(homevpn.Facts{HomeLine: true}); len(got) != 0 {
			t.Errorf("%s: %+v", body, got)
		}
		if req.WithoutSecrets().VPNServer != nil {
			t.Error("nil became an answer")
		}
	}
}

func TestSetupRequest_WithoutSecretsForgetsTheVPSLogin(t *testing.T) {
	b, err := os.ReadFile("../../homevpn/domain/testdata/requests.json")
	if err != nil {
		t.Fatal(err)
	}
	var sample struct {
		VPS json.RawMessage `json:"vps"`
	}
	if err := json.Unmarshal(b, &sample); err != nil {
		t.Fatal(err)
	}
	var req SetupRequest
	if err := json.Unmarshal([]byte(`{"vpn_server":`+string(sample.VPS)+`}`), &req); err != nil {
		t.Fatal(err)
	}
	out, err := json.Marshal(req.WithoutSecrets())
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(out), "login-1") || !strings.Contains(string(out), "192.0.2.45") {
		t.Errorf("stored as %s", out)
	}
	if req.VPNServer.VPS.LoginID != "login-1" {
		t.Error("the request itself lost its login")
	}
}

func TestHomeVPNVerdicts(t *testing.T) {
	got := HomeVPNVerdicts([]homevpn.Finding{{Level: homevpn.LevelReject, Field: homevpn.FieldServer, Message: homevpn.SayNoLine}})
	want := Verdict{Rule: "setup_vpn_server", Level: LevelReject, Field: "vpn_server", Message: "A VPN server needs a home internet line."}
	if len(got) != 1 || got[0] != want || !Rejected(got) {
		t.Errorf("got %+v", got)
	}
}
