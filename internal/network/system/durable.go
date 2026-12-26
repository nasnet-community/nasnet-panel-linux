package system

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// WriteDurable replaces a file so that a power cut leaves the old one or the new
// one. Without the syncs it can leave an empty one.
func WriteDurable(path string, body []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
		return fmt.Errorf("state dir: %w", err)
	}
	return writeBeside(path, path+".tmp", body, 0o600)
}

// writeConf is os.WriteFile for a config: on a full disk the old file stays whole.
// dnsmasq reads all of its folder, but nothing that ends in ~.
func writeConf(path string, body []byte, mode os.FileMode) error {
	return writeBeside(path, path+"~", body, mode)
}

func writeBeside(path, tmp string, body []byte, mode os.FileMode) error {
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	_, err = f.Write(body)
	if err = errors.Join(err, f.Chmod(mode), f.Sync(), f.Close()); err == nil {
		err = os.Rename(tmp, path)
	}
	if err != nil {
		return errors.Join(err, os.Remove(tmp))
	}
	syncDir(filepath.Dir(path))
	return nil
}

// syncDir is best effort: not every file system can do it.
func syncDir(dir string) {
	if d, err := os.Open(dir); err == nil {
		_ = d.Sync()
		_ = d.Close()
	}
}
