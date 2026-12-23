package usecase

import (
	"context"
	"errors"
	"testing"

	"github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	sniUC "github.com/nasnet-community/nasnet-panel-linux/internal/sni/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/product"
)

type noCertificates struct{ sniUC.SNIUsecase }

func (noCertificates) UnlinkInbound(context.Context, uint) error { return nil }

type oneInbound struct {
	settingsRepo
	before, saved *domain.Inbound
}

func (r *oneInbound) GetInbound(context.Context, uint) (*domain.Inbound, error) { return r.before, nil }
func (r *oneInbound) UpdateInbound(_ context.Context, in *domain.Inbound) error {
	r.saved = in
	return nil
}
func (r *oneInbound) GetNode(context.Context, uint) (*domain.Node, error) {
	return nil, errors.New("no server in this test")
}

func overXHTTP(v domain.VLESSSettings) *domain.Inbound {
	return &domain.Inbound{ID: 1, Tag: "in", Protocol: "vless", Port: 443, Network: "xhttp", VLESSSettings: &v}
}

// v1.4.0's own template made connections nobody could use. Their owner has to
// be able to edit one; making a new one is refused.
func TestVisionOverXHTTPCanStillBeEdited(t *testing.T) {
	const vision = "xtls-rprx-vision"
	bad := domain.VLESSSettings{Flow: vision, Encryption: "none"}
	encrypted := domain.VLESSSettings{Flow: vision, Encryption: "mlkem768x25519plus.native.0rtt.key", Decryption: "mlkem768x25519plus.native.600s.key"}
	for _, c := range []struct {
		name          string
		before, after domain.VLESSSettings
		flow          string
		refused       bool
	}{
		{"an old one", bad, bad, "", false},
		{"an old one gets encryption", bad, encrypted, vision, false},
		{"turned on now", domain.VLESSSettings{}, bad, "", true},
		{"encryption taken off", encrypted, bad, "", true},
		{"with encryption", encrypted, encrypted, vision, false},
	} {
		repo := &oneInbound{before: overXHTTP(c.before)}
		sent := overXHTTP(c.after)
		sent.Port = 8443
		err := (&nodeUsecase{nodeRepo: repo, sniUsecase: noCertificates{}}).UpdateInbound(context.Background(), sent)
		if c.refused {
			if err == nil || repo.saved != nil {
				t.Errorf("%s: saved, %v", c.name, err)
			}
			continue
		}
		if err != nil || repo.saved == nil || repo.saved.Port != 8443 || repo.saved.VLESSSettings.Flow != c.flow {
			t.Errorf("%s: %v, saved %+v", c.name, err, repo.saved)
		}
	}
}

// Link and server both leave the flow out where it can't work, and only there.
func TestVisionIsLeftOutWhereItCantWork(t *testing.T) {
	const vision = "xtls-rprx-vision"
	node := &domain.Node{Name: "vps", IP: "203.0.113.24"}
	for _, c := range []struct {
		name, network string
		v             domain.VLESSSettings
		want          string
	}{
		{"tcp", "tcp", domain.VLESSSettings{Flow: vision}, vision},
		{"xhttp", "xhttp", domain.VLESSSettings{Flow: vision, Encryption: "none", Decryption: "none"}, ""},
		{"xhttp with encryption", "xhttp", domain.VLESSSettings{Flow: vision, Encryption: "mlkem768x25519plus.x", Decryption: "mlkem768x25519plus.y"}, vision},
	} {
		in := &domain.Inbound{Protocol: "vless", Network: c.network, Security: "reality", VLESSSettings: &c.v}
		if in.UserFlow() != c.want || product.LinkDetail(in, node).VLESSFlow != c.want {
			t.Errorf("%s: the server gets %q, the link %q, want %q", c.name, in.UserFlow(), product.LinkDetail(in, node).VLESSFlow, c.want)
		}
	}
}
