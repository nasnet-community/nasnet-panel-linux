package linux

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// knownHosts remembers each machine's SSH key, by host:port.
type knownHosts struct {
	path string
	mu   sync.Mutex
}

type pin struct {
	Type  string    `json:"type"` // ssh-ed25519, ...
	Key   string    `json:"key"`  // SHA256:...
	Added time.Time `json:"added"`
}

func (k *knownHosts) load() (map[string]pin, error) {
	pins := map[string]pin{}
	data, err := os.ReadFile(k.path)
	if errors.Is(err, fs.ErrNotExist) {
		return pins, nil
	}
	if err == nil {
		err = json.Unmarshal(data, &pins)
	}
	if err != nil {
		// starting over by itself would accept any key again
		return nil, fmt.Errorf("the saved server keys in %s can't be read (%w). Delete the file to start over", k.path, err)
	}
	return pins, nil
}

func (k *knownHosts) get(addr string) (pin, bool, error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	pins, err := k.load()
	p, ok := pins[addr]
	return p, ok, err
}

func (k *knownHosts) set(addr string, p pin) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	pins, err := k.load()
	if err != nil {
		return err
	}
	pins[addr] = p
	data, err := json.MarshalIndent(pins, "", "  ")
	if err != nil {
		return err
	}
	if err := writeFile(k.path, append(data, '\n')); err != nil {
		return fmt.Errorf("couldn't remember the server's key: %w", err)
	}
	return nil
}

// writeFile replaces path in one move, readable by its owner only.
func writeFile(path string, data []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".tmp-*") // 0600
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(f.Name()) }()
	_, err = f.Write(data)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}
