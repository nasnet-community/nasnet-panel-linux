package system

import (
	"io"
	"os"
	"path/filepath"
	"testing"
)

func TestWriteDurable_LeavesNothingBesideIt(t *testing.T) {
	path := filepath.Join(t.TempDir(), "snap-1.json")
	if err := os.MkdirAll(filepath.Join(path, "in the way"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := WriteDurable(path, []byte("a key")); err == nil {
		t.Fatal("it says it worked")
	}
	if left, _ := filepath.Glob(path + ".*"); len(left) != 0 {
		t.Errorf("left behind: %v", left)
	}
}

// On a full disk, or when the power goes, the old config has to be there whole.
func TestConfigs_AreNeverHalfWritten(t *testing.T) {
	dir := t.TempDir()
	d := &DNSMasq{ConfPath: filepath.Join(dir, "nasnet-lan.conf"), Bin: "no-dnsmasq-here"}
	h := &Hostapd{ConfPath: filepath.Join(dir, "nasnet-ap.conf"), DefaultsPath: filepath.Join(dir, "defaults")}
	for path, write := range map[string]func() error{
		d.ConfPath:     func() error { return d.Write(DNSMasqConfig{}) },
		h.ConfPath:     func() error { return h.write([]string{"ssid=New\n"}) },
		h.DefaultsPath: func() error { return h.write([]string{"ssid=New\n"}) },
		filepath.Join(dir, "sysctl.conf"): func() error {
			return putFileBack(filepath.Join(dir, "sysctl.conf"), &SavedFile{Body: []byte("new"), Mode: 0o644})
		},
	} {
		if err := os.WriteFile(path, []byte("the old one"), 0o600); err != nil {
			t.Fatal(err)
		}
		f, err := os.Open(path)
		if err != nil {
			t.Fatal(err)
		}
		if err := write(); err != nil {
			t.Fatal(err)
		}
		if old, _ := io.ReadAll(f); string(old) != "the old one" {
			t.Errorf("%s was written over: %q", filepath.Base(path), old)
		}
		f.Close()
	}
	left, _ := filepath.Glob(filepath.Join(dir, "*~"))
	if len(left) != 0 {
		t.Errorf("left behind: %v", left)
	}
}
