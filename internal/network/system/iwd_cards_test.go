package system

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// iwdBox is systemd, iw and two radios in a folder. Like the real one, an iwd
// without a limit takes the interfaces along when it stops.
type iwdBox struct {
	t   *testing.T
	dir string
	p   Paths
}

const iwdBoxSystemctl = `#!/bin/sh
case "$1" in
  is-active) [ -f "$BOX/on" ]; exit ;;
  show|reset-failed) exit ;;
esac
echo "$@" >> "$BOX/did"
case "$1" in
  start) : > "$BOX/on"; grep -q -e " -i " "$BOX/drop-in" || : > "$BOX/all" ;;
  stop) rm -f "$BOX/on"; [ ! -f "$BOX/all" ] || rm -rf "$BOX/all" "$BOX"/sys/net/* ;;
esac
`

func newIWDBox(t *testing.T) *iwdBox {
	t.Helper()
	b := &iwdBox{t: t, dir: t.TempDir()}
	b.p.IWDDropIn = filepath.Join(b.dir, "drop-in")
	bin := filepath.Join(b.dir, "bin")
	t.Setenv("PATH", bin+":/usr/bin:/bin")
	t.Setenv("BOX", b.dir)
	put(t, filepath.Join(bin, "systemctl"), iwdBoxSystemctl, 0o755)
	put(t, filepath.Join(bin, "iwd"), "#!/bin/sh\n", 0o755)
	put(t, filepath.Join(bin, "iw"), "#!/bin/sh\necho iw \"$@\" >> \"$BOX/did\"\n", 0o755)
	oldSys, oldPaths := sysClass, iwdPaths
	sysClass, iwdPaths = filepath.Join(b.dir, "sys"), nil
	t.Cleanup(func() { sysClass, iwdPaths = oldSys, oldPaths })
	for phy, card := range map[string]string{"phy0": "wlan0", "phy1": "wlxhome"} {
		put(t, filepath.Join(sysClass, "ieee80211", phy, "index"), "0\n", 0o644)
		put(t, filepath.Join(sysClass, "net", card, "phy80211", "name"), phy+"\n", 0o644)
	}
	return b
}

func (b *iwdBox) limit(cards ...string) string {
	b.t.Helper()
	if _, err := LimitIWD(context.Background(), b.p, cards); err != nil {
		b.t.Fatal(err)
	}
	return b.did()
}

// did is what was run since the last look.
func (b *iwdBox) did() string {
	body, _ := os.ReadFile(filepath.Join(b.dir, "did"))
	_ = os.Remove(filepath.Join(b.dir, "did"))
	return strings.ReplaceAll(strings.TrimSpace(string(body)), "\n", ", ")
}

func (b *iwdBox) runs() string {
	body, _ := os.ReadFile(b.p.IWDDropIn)
	_, after, _ := strings.Cut(string(body), "ExecStart=\nExecStart=")
	return strings.TrimSpace(strings.TrimPrefix(after, filepath.Join(b.dir, "bin")+"/"))
}

func TestLimitIWD_OnlyTheCardsOfTheLines(t *testing.T) {
	b := newIWDBox(t)
	if did := b.limit(); did != "" && !strings.HasPrefix(did, "daemon-reload") || b.runs() != "iwd -i "+iwdNoCard {
		t.Errorf("no line: did %q, iwd would run as %q", did, b.runs())
	}
	if did := b.limit("wlxhome"); did != "daemon-reload, start iwd" || b.runs() != "iwd -i wlxhome" {
		t.Errorf("one line: did %q, runs %q", did, b.runs())
	}
	// Every settle comes by here, and a restart drops the line
	if did := b.limit("wlxhome"); did != "" {
		t.Errorf("nothing changed: did %q", did)
	}
	if did := b.limit("wlxhome", "wlan0", "wlan0"); did != "daemon-reload, stop iwd, start iwd" || b.runs() != "iwd -i wlan0,wlxhome" {
		t.Errorf("two lines: did %q, runs %q", did, b.runs())
	}
	if did := b.limit(); did != "daemon-reload, stop iwd" || b.runs() != "iwd -i "+iwdNoCard {
		t.Errorf("no line any more: did %q, runs %q", did, b.runs())
	}
}

// A panel update finds the iwd of the old panel, which made every interface.
func TestLimitIWD_BringsBackWhatAnUnlimitedIWDTakesAlong(t *testing.T) {
	b := newIWDBox(t)
	put(t, filepath.Join(b.dir, "on"), "", 0o644)
	put(t, filepath.Join(b.dir, "all"), "", 0o644)
	if did, want := b.limit("wlxhome"), "daemon-reload, stop iwd, iw phy phy0 interface add wlan0 type managed, "+
		"iw phy phy1 interface add wlxhome type managed, start iwd"; did != want {
		t.Errorf("did  %s\nwant %s", did, want)
	}
}

// Without the panel's limit iwd is somebody else's, and has the card anyway.
func TestLendToIWD(t *testing.T) {
	ctx := context.Background()
	b := newIWDBox(t)
	put(t, filepath.Join(b.dir, "on"), "", 0o644)
	if err := LendToIWD(ctx, b.p, []string{"wlan0"}); err != nil || b.did() != "" {
		t.Errorf("touched an iwd that isn't ours: %v", err)
	}
	b.limit("wlan0", "wlxhome")
	b.did()
	if err := LendToIWD(ctx, b.p, []string{"wlan0"}); err != nil || b.did() != "" {
		t.Errorf("restarted an iwd that has the card: %v", err)
	}
	b.limit("wlan0")
	b.did()
	if err := LendToIWD(ctx, b.p, []string{"wlan0", "wlxhome"}); err != nil || b.runs() != "iwd -i wlan0,wlxhome" {
		t.Errorf("err %v, runs %q", err, b.runs())
	}
}

func TestRestoreRadios_OnlyTheOnesWithoutAnInterface(t *testing.T) {
	b := newIWDBox(t)
	if err := RestoreRadios(context.Background(), nil); err != nil || b.did() != "" {
		t.Errorf("nothing was lost: %v", err)
	}
	if err := os.RemoveAll(filepath.Join(sysClass, "net", "wlan0")); err != nil {
		t.Fatal(err)
	}
	if err := RestoreRadios(context.Background(), nil); err != nil {
		t.Fatal(err)
	}
	if did := b.did(); did != "iw phy phy0 interface add wlan%d type managed" {
		t.Errorf("did %q", did)
	}
}

func TestLostCard(t *testing.T) {
	newIWDBox(t)
	if !lostCard("wlan0") {
		t.Error("a card outside the home bridge counts as an access point")
	}
	if err := os.Symlink("../lan0", filepath.Join(sysClass, "net", "wlan0", "master")); err != nil {
		t.Fatal(err)
	}
	if lostCard("wlan0") || lostCard("wlan9") {
		t.Error("a card in the bridge, or one that isn't there, counts as lost")
	}
}

func TestRestore_PutsTheLimitOfIWDBack(t *testing.T) {
	ctx := context.Background()
	s, _, host, p := hostSnapshotter(t)
	p.IWDDropIn = filepath.Join(filepath.Dir(p.StateDir), "iwd.service.d", "10-nasnet.conf")
	s.Paths = p
	host.on["iwd"] = true
	put(t, p.IWDDropIn, "one card\n", 0o644)
	snap, err := s.Capture(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	put(t, p.IWDDropIn, "two cards\n", 0o644)
	host.did = nil
	if err := s.Restore(ctx, snap); err != nil {
		t.Fatal(err)
	}
	if body, _ := os.ReadFile(p.IWDDropIn); string(body) != "one card\n" {
		t.Errorf("drop-in = %q", body)
	}
	if got := strings.Join(host.did, ", "); got != "daemon-reload , restart iwd" {
		t.Errorf("did %s", got)
	}
}
