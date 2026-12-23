package usecase

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
)

const defaultMTU = 1500

func (u *networkUsecase) linkTuner() system.LinkTuner {
	if u.Links != nil {
		return u.Links
	}
	return system.NewLinkTuner()
}

func (u *networkUsecase) linkAttrsPath() string {
	return filepath.Join(u.Paths.StateDir, "net-link-attrs.json")
}

// applyLinkAttrs gives each line its packet size and MAC. A port that goes back
// to automatic gets the values it had before we first changed it.
func (u *networkUsecase) applyLinkAttrs(ctx context.Context, rows []domain.NetworkInterface) error {
	saved := map[string]system.LinkAttr{}
	if b, err := os.ReadFile(u.linkAttrsPath()); err == nil {
		_ = json.Unmarshal(b, &saved)
	}
	custom := func(r domain.NetworkInterface) system.LinkAttr {
		if r.Role != domain.RoleWAN {
			return system.LinkAttr{}
		}
		return system.LinkAttr{MTU: r.LinkMTU, MAC: r.LinkMAC}
	}
	busy := len(saved) > 0
	for _, r := range rows {
		busy = busy || custom(r) != system.LinkAttr{}
	}
	if !busy {
		return nil
	}

	have, err := u.linkTuner().LinkAttrs(ctx)
	if err != nil {
		return err
	}
	want, changed := map[string]system.LinkAttr{}, false
	for _, r := range rows {
		cur, ok := have[r.IfName]
		if !r.Present || !ok {
			continue
		}
		set := custom(r)
		orig, known := saved[r.Key]
		if set == (system.LinkAttr{}) {
			if known {
				want[r.IfName] = orig
				delete(saved, r.Key)
				changed = true
			}
			continue
		}
		if !known {
			orig = cur
			// networkd may have got there first
			if set.MTU != 0 && orig.MTU == set.MTU {
				orig.MTU = defaultMTU
			}
			if r.PermMAC != "" {
				orig.MAC = r.PermMAC
			}
			saved[r.Key], changed = orig, true
		}
		w := orig
		if set.MTU != 0 {
			w.MTU = set.MTU
		}
		if set.MAC != "" {
			w.MAC = set.MAC
		}
		want[r.IfName] = w
	}
	if changed {
		if err := u.saveLinkAttrs(saved); err != nil {
			return err
		}
	}
	return system.ConvergeLinkAttrs(ctx, u.linkTuner(), want)
}

func (u *networkUsecase) saveLinkAttrs(saved map[string]system.LinkAttr) error {
	if len(saved) == 0 {
		if err := os.Remove(u.linkAttrsPath()); err != nil && !os.IsNotExist(err) {
			return err
		}
		return nil
	}
	b, err := json.Marshal(saved)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(u.Paths.StateDir, 0o750); err != nil {
		return err
	}
	return os.WriteFile(u.linkAttrsPath(), b, 0o600)
}
