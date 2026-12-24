package usecase

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/nasnet-community/nasnet-panel-linux/internal/setting/domain"
)

// The VPN server's row is written by its owner alone and shown to nobody.
func TestHomeVPNState_IsPrivate(t *testing.T) {
	ctx, uc := context.Background(), newTestUsecase(t)
	mine := domain.SetupSetting(domain.HomeVPNStateKey, `{"way":"vps"}`)
	if err := uc.UpdateMany(domain.AllowProtectedWrite(ctx), []*domain.Setting{mine}); err != nil {
		t.Fatal(err)
	}
	shown, err := uc.GetAll(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if b, _ := json.Marshal(shown); strings.Contains(string(b), domain.HomeVPNStateKey) {
		t.Error("the settings show it")
	}
	forged := []*domain.Setting{{Key: domain.HomeVPNStateKey, Value: "{}", Category: "general"}}
	if err := uc.UpdateMany(ctx, forged); err != nil {
		t.Fatal(err)
	}
	if res, err := uc.Import(ctx, forged); err != nil || !slices.Equal(res.Refused, []string{domain.HomeVPNStateKey}) {
		t.Errorf("import: %+v %v", res, err)
	}
	if now, err := uc.GetByKey(ctx, domain.HomeVPNStateKey); err != nil || now != `{"way":"vps"}` {
		t.Errorf("it became %q %v", now, err)
	}
}
