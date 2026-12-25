package linux

import (
	"bufio"
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"testing"

	"golang.org/x/crypto/ssh"
)

const testDir = "/var/tmp/nasnet-installer.AbC123"

// host is an SSH server that knows just the commands the installer sends.
type host struct {
	addr     string
	keys     []ssh.Signer
	password string
	userKey  ssh.PublicKey
	uid      string
	sudoPass string // "" lets sudo through without one
	sudoSays string // sudo refuses everything, with these words
	freeKB   int64
	corrupt  bool          // uploads arrive damaged
	deaf     chan struct{} // closed: keep-alives get no answer any more
	// tool plays nasnet-tool.sh; a negative exit code cuts the connection
	tool func(h *host, cmd string, out io.Writer) int

	mu    sync.Mutex
	files map[string][]byte
	ran   []string // what ran as root through tool
	lines []string // every raw command line
	dirs  int      // work directories still there
}

func newSigner(t *testing.T, kind string) ssh.Signer {
	t.Helper()
	var key any
	var err error
	if kind == "rsa" {
		key, err = rsa.GenerateKey(rand.Reader, 2048)
	} else {
		_, key, err = ed25519.GenerateKey(rand.Reader)
	}
	if err != nil {
		t.Fatal(err)
	}
	s, err := ssh.NewSignerFromKey(key)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func startHost(t *testing.T, h *host) *host {
	t.Helper()
	if h.keys == nil {
		h.keys = []ssh.Signer{newSigner(t, "ed25519")}
	}
	if h.password == "" {
		h.password = "login-pass"
	}
	if h.uid == "" {
		h.uid = "0"
	}
	if h.freeKB == 0 {
		h.freeKB = 10 << 20
	}
	h.files = map[string][]byte{}
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	h.addr = l.Addr().String()
	t.Cleanup(func() { _ = l.Close() })
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			go h.serve(c)
		}
	}()
	return h
}

func (h *host) serve(raw net.Conn) {
	defer func() { _ = raw.Close() }()
	cfg := &ssh.ServerConfig{
		ServerVersion: "SSH-2.0-OpenSSH_9.6p1",
		// like Ubuntu's PAM: the password goes through keyboard-interactive
		KeyboardInteractiveCallback: func(_ ssh.ConnMetadata, ask ssh.KeyboardInteractiveChallenge) (*ssh.Permissions, error) {
			got, err := ask("", "", []string{"Password: "}, []bool{false})
			if err != nil || len(got) != 1 || got[0] != h.password {
				return nil, errors.New("no")
			}
			return nil, nil
		},
		PublicKeyCallback: func(_ ssh.ConnMetadata, k ssh.PublicKey) (*ssh.Permissions, error) {
			if h.userKey == nil || !bytes.Equal(k.Marshal(), h.userKey.Marshal()) {
				return nil, errors.New("no")
			}
			return nil, nil
		},
	}
	h.mu.Lock()
	for _, k := range h.keys {
		cfg.AddHostKey(k)
	}
	h.mu.Unlock()
	_, chans, reqs, err := ssh.NewServerConn(raw, cfg)
	if err != nil {
		return
	}
	go func() {
		for r := range reqs {
			select {
			case <-h.deaf:
			default:
				_ = r.Reply(false, nil)
			}
		}
	}()
	for nc := range chans {
		ch, creqs, err := nc.Accept()
		if err != nil {
			return
		}
		go func() {
			for r := range creqs {
				_ = r.Reply(r.Type == "exec", nil)
				if r.Type != "exec" {
					continue
				}
				var p struct{ Command string }
				_ = ssh.Unmarshal(r.Payload, &p)
				code := h.exec(p.Command, ch)
				if code < 0 {
					_ = raw.Close()
					return
				}
				_, _ = ch.SendRequest("exit-status", false, ssh.Marshal(struct{ Code uint32 }{uint32(code)}))
				_ = ch.Close()
			}
		}()
	}
}

func unquote(s string) string {
	return strings.ReplaceAll(strings.TrimSuffix(strings.TrimPrefix(s, "'"), "'"), `'\''`, "'")
}

func (h *host) exec(line string, ch ssh.Channel) int {
	h.mu.Lock()
	h.lines = append(h.lines, line)
	h.mu.Unlock()
	say := ch.Stderr()
	root := h.uid == "0"
	in := bufio.NewReader(ch)
	line = strings.TrimPrefix(line, "LC_ALL=C ")
	if rest, ok := strings.CutPrefix(line, "sudo -k -S -p '' "); ok {
		pass, _ := in.ReadString('\n')
		if h.sudoSays != "" || strings.TrimSuffix(pass, "\n") != h.sudoPass {
			fmt.Fprintln(say, "sudo: 1 incorrect password attempt", h.sudoSays)
			return 1
		}
		line, root = rest, true
	} else if rest, ok := strings.CutPrefix(line, "sudo -n "); ok {
		if h.sudoPass != "" || h.sudoSays != "" {
			fmt.Fprintln(say, "sudo: a password is required")
			return 1
		}
		line, root = rest, true
	}
	if line == "true" {
		return 0
	}
	cmd := unquote(strings.TrimPrefix(line, "sh -c "))
	if strings.HasPrefix(cmd, "sudo ") {
		return h.exec(cmd, ch)
	}
	return h.sh(cmd, root, in, ch)
}

var quotedPath = regexp.MustCompile(`'(/var/tmp/[^']+)'`)

func (h *host) sh(cmd string, root bool, in io.Reader, out io.Writer) int {
	path := ""
	if m := quotedPath.FindStringSubmatch(cmd); m != nil {
		path = m[1]
	}
	h.mu.Lock()
	data := h.files[path]
	h.mu.Unlock()
	switch {
	case cmd == "uname -s; id -u":
		fmt.Fprintf(out, "Linux\n%s\n", h.uid)
	case cmd == "uname -m":
		fmt.Fprintln(out, "aarch64")
	case strings.HasPrefix(cmd, "command -v sudo"), strings.HasPrefix(cmd, "find /var/tmp"):
	case strings.Contains(cmd, "mktemp -d"):
		h.mu.Lock()
		h.dirs++
		h.mu.Unlock()
		fmt.Fprintln(out, testDir)
	case strings.HasPrefix(cmd, "df -Pk"):
		fmt.Fprintln(out, strconv.FormatInt(h.freeKB, 10))
	case strings.HasPrefix(cmd, "umask 077; cat > "):
		data, _ = io.ReadAll(in)
		if h.corrupt {
			data = append(data, '!')
		}
		h.mu.Lock()
		h.files[path] = data
		h.mu.Unlock()
	case strings.HasPrefix(cmd, "sha256sum "):
		sum := sha256.Sum256(data)
		fmt.Fprintf(out, "%s  %s\n", hex.EncodeToString(sum[:]), path)
	case strings.HasPrefix(cmd, "cat ") && root:
		_, _ = out.Write(data)
	case strings.HasPrefix(cmd, "rm -rf ") && path == testDir:
		h.mu.Lock()
		h.dirs--
		h.mu.Unlock()
	case strings.Contains(cmd, "tar --no-same-owner") && root:
	case strings.Contains(cmd, "nasnet-tool.sh") || strings.Contains(cmd, "install.sh"):
		if !root {
			return 126
		}
		h.mu.Lock()
		h.ran = append(h.ran, cmd)
		h.mu.Unlock()
		return h.tool(h, cmd, out)
	default:
		fmt.Fprintln(out, "unexpected command:", cmd)
		return 127
	}
	return 0
}

// options logs in to h with its password.
func (h *host) options() Options {
	name, port, _ := net.SplitHostPort(h.addr)
	n, _ := strconv.Atoi(port)
	return Options{Host: name, Port: n, User: "ali", Password: h.password, Source: SourceAuto}
}

const testScript = "#!/usr/bin/env bash\nNASNET_APP_API=1\n"

func testInstaller(t *testing.T) *Installer {
	t.Helper()
	in := New()
	dir := t.TempDir()
	in.known = &knownHosts{path: filepath.Join(dir, "config", "known_hosts.json")}
	in.cache = filepath.Join(dir, "cache")
	in.fakeTool = func() (*tool, error) {
		return &tool{script: []byte(testScript), version: "v1.5.0"}, nil
	}
	return in
}

// record collects what a run reports.
type record struct {
	mu    sync.Mutex
	steps []string
	log   []string
	locks int
	done  *Done
}

func (r *record) events() Events {
	add := func(to *[]string, s string) {
		r.mu.Lock()
		defer r.mu.Unlock()
		*to = append(*to, s)
	}
	return Events{
		Step:       func(id, status, detail string) { add(&r.steps, id+" "+status); add(&r.log, detail) },
		Log:        func(line string) { add(&r.log, line) },
		Progress:   func(string, float64, string) {},
		Cancelable: func(bool) { r.locks++ },
		Done:       func(d Done) { r.done = &d },
	}
}
