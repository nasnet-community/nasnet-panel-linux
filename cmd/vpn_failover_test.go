package cmd

import (
	"testing"

	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	networkDomain "github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	settingDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setting/domain"
)

func TestMoveToVPNFailover(t *testing.T) {
	const missing = "-"
	type vpn struct {
		on    bool
		place int
	}
	for _, tc := range []struct {
		name, was, want string
		vpns            []vpn
	}{
		{"a new install", missing, missing, nil},
		{"one", "spread", "order", []vpn{{true, 0}}},
		{"one on, one kept", "spread", "order", []vpn{{true, 0}, {false, 0}}},
		{"two that share", "spread", "spread", []vpn{{true, 0}, {true, 1}}},
		{"three that share", "spread", "spread", []vpn{{true, 0}, {true, 0}, {true, 3}}},
		{"two from before there was a choice", missing, "spread", []vpn{{true, 0}, {true, 1}}},
		{"two in order", "order", "order", []vpn{{true, 1}, {true, 0}}},
		{"one, fastest first", "fastest", "fastest", []vpn{{true, 0}}},
		{"none", "spread", "order", nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
			if err != nil {
				t.Fatal(err)
			}
			if err := db.AutoMigrate(&networkDomain.VPNProfile{}, &settingDomain.Setting{}); err != nil {
				t.Fatal(err)
			}
			if tc.was != missing {
				db.Create(&settingDomain.Setting{Key: "router_vpn_pool_strategy", Value: tc.was, Label: "kept"})
			}
			for i, v := range tc.vpns {
				p := networkDomain.VPNProfile{Name: "v", Config: "{}", Priority: v.place, Weight: 5}
				if err := db.Create(&p).Error; err != nil {
					t.Fatal(err)
				}
				if v.on {
					db.Model(&p).Updates(map[string]any{"enabled": true, "wg_slot": i})
				}
			}
			if err := moveToVPNFailover(db); err != nil {
				t.Fatal(err)
			}
			got := missing
			var s settingDomain.Setting
			if db.Limit(1).Find(&s, "key = ?", "router_vpn_pool_strategy").RowsAffected > 0 {
				got = s.Value
			}
			if got != tc.want {
				t.Errorf("used %q, want %q", got, tc.want)
			}
			var on []networkDomain.VPNProfile
			db.Where("enabled").Order("priority").Find(&on)
			for i, p := range on {
				if p.Priority != i || p.Weight != 5 {
					t.Errorf("place %d is %+v", i, p)
				}
			}
		})
	}
}
