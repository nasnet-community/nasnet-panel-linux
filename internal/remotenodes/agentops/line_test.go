// SPDX-License-Identifier: AGPL-3.0-or-later

package agentops

import (
	"context"
	"errors"
	"io"
	"net"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/agentops/fakeagent"
	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/model"
)

// cable is the line to a server. Pulled, it loses everything and tells nobody.
type cable struct {
	t      *testing.T
	to     string
	ln     net.Listener
	pulled chan struct{}
	pull   func()

	left atomic.Int64 // bytes until then happens, 0 for never
	then func()

	mu    sync.Mutex
	conns []net.Conn
}

// after does something to the line once n bytes have gone over it.
func (c *cable) after(n int64, then func()) {
	c.then = then
	c.left.Store(n)
}

func newCable(t *testing.T, to string) *cable {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	c := &cable{t: t, to: to, ln: ln, pulled: make(chan struct{})}
	c.pull = sync.OnceFunc(func() { close(c.pulled) })
	t.Cleanup(func() {
		c.pull()
		ln.Close()
		c.cut()
	})
	go func() {
		for {
			near, err := ln.Accept()
			if err != nil {
				return
			}
			far, err := net.Dial("tcp", c.to)
			if err != nil {
				near.Close()
				continue
			}
			c.mu.Lock()
			c.conns = append(c.conns, near, far)
			c.mu.Unlock()
			go c.carry(near, far)
			go c.carry(far, near)
		}
	}()
	return c
}

func (c *cable) carry(from, to net.Conn) {
	buf := make([]byte, 4096)
	for {
		n, err := from.Read(buf)
		select {
		case <-c.pulled:
			return // neither end is told
		default:
		}
		if err != nil {
			to.Close()
			return
		}
		if c.left.Load() > 0 && c.left.Add(int64(-n)) <= 0 {
			c.left.Store(0)
			c.then()
			return
		}
		to.Write(buf[:n])
	}
}

// cut ends the connections, which both ends hear of at once.
func (c *cable) cut() {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, conn := range c.conns {
		conn.Close()
	}
	c.conns = nil
}

func (c *cable) dial(ctx context.Context, network, _ string) (net.Conn, error) {
	select {
	case <-c.pulled:
		<-ctx.Done() // nothing answers a pulled cable
		return nil, ctx.Err()
	default:
	}
	var d net.Dialer
	return d.DialContext(ctx, network, c.ln.Addr().String())
}

// lineRig is an install through the real SSH client, over a cable.
func lineRig(t *testing.T) (*installRig, *cable) {
	t.Helper()
	r := newInstallRig(t)
	h := newSSHD(t, r.sb, "root", "hunter2")
	c := newCable(t, h.ln.Addr().String())
	r.env.connectSSH, r.env.DialContext = nil, c.dial
	r.env.line = lineLimits{dial: time.Second, signIn: 2 * time.Second, command: 2 * time.Second, write: 500 * time.Millisecond, quiet: time.Second}
	r.node.SSHHostKey = h.fp
	return r, c
}

// inTime fails a test that hangs, and says so instead of taking the package down.
func inTime(t *testing.T, limit time.Duration, what string, call func() error) error {
	t.Helper()
	done := make(chan error, 1)
	go func() { done <- call() }()
	select {
	case err := <-done:
		return err
	case <-time.After(limit):
		t.Fatalf("%s still hangs after %s", what, limit)
		return nil
	}
}

func TestInstall_ALineThatDiesDuringTheUploadEndsIt(t *testing.T) {
	r, c := lineRig(t)
	r.files.padding = 24 << 20 // more than the buffers on the way take
	r.onStep = func(s Step) {
		if s.Name == StepUploadAgent {
			c.pull()
		}
	}
	err := inTime(t, 10*time.Second, "the install", func() error { _, err := r.install(); return err })
	if !errors.Is(err, ErrConnectionLost) || !strings.Contains(err.Error(), "Couldn't upload the agent") {
		t.Errorf("the install ended with %v", err)
	}
	err = inTime(t, 10*time.Second, "the clean-up", func() error {
		return r.env.UndoInstall(context.Background(), r.node, r.login, nil)
	})
	if !errors.Is(err, ErrUnreachable) {
		t.Errorf("the clean-up ended with %v", err)
	}
}

// The last of an upload fits in the buffers, so no write ever blocks.
func TestInstall_ALineThatDiesAfterTheLastByteEndsIt(t *testing.T) {
	r, c := lineRig(t)
	r.onStep = func(s Step) {
		if s.Name == StepUploadAgent {
			c.pull()
		}
	}
	err := inTime(t, 10*time.Second, "the install", func() error { _, err := r.install(); return err })
	if !errors.Is(err, ErrConnectionLost) {
		t.Errorf("the install ended with %v", err)
	}
}

func TestInstall_ALineThatDiesBetweenTwoCommandsEndsIt(t *testing.T) {
	r, c := lineRig(t)
	r.onStep = func(s Step) {
		if s.Name == StepCertificate {
			c.pull()
		}
	}
	err := inTime(t, 10*time.Second, "the install", func() error { _, err := r.install(); return err })
	if err == nil || !strings.Contains(err.Error(), "it took too long") {
		t.Errorf("the install ended with %v", err)
	}
}

func TestInstall_CancelWorksOnADeadLine(t *testing.T) {
	for _, at := range []string{StepCertificate, StepUploadAgent} {
		r, c := lineRig(t)
		r.env.line = lineLimits{dial: time.Minute, signIn: time.Minute, command: time.Minute, write: time.Minute, quiet: time.Minute}
		r.files.padding = 24 << 20
		ctx, cancel := context.WithCancel(context.Background())
		r.onStep = func(s Step) {
			if s.Name == at && s.State == StateRunning {
				c.pull()
				time.AfterFunc(200*time.Millisecond, cancel)
			}
		}
		err := inTime(t, 5*time.Second, "a cancelled install", func() error {
			_, err := r.env.InstallAgent(ctx, r.node, r.login, r.opts, r.progress)
			return err
		})
		if !errors.Is(err, context.Canceled) {
			t.Errorf("%s: the install ended with %v", at, err)
		}
		cancel()
	}
}

// The wait for the download speaks to the server too.
func TestInstall_ALineThatDiesDuringTheDownloadEndsIt(t *testing.T) {
	old := keepAliveEvery
	keepAliveEvery = 20 * time.Millisecond
	t.Cleanup(func() { keepAliveEvery = old })
	r, c := lineRig(t)
	r.files.delay = 200 * time.Millisecond
	r.onStep = func(s Step) {
		if s.Name == StepDownloadAgent {
			c.pull()
		}
	}
	err := inTime(t, 15*time.Second, "the install", func() error { _, err := r.install(); return err })
	if err == nil {
		t.Error("the install went through on a dead line")
	}
}

func TestInstallXray_ALineThatDiesDuringThePushEndsIt(t *testing.T) {
	ca := testCA(t)
	a := fakeagent.Start(t, ca, "127.0.0.1")
	a.Configure(func(a *fakeagent.Agent) { a.Full = true })
	node := model.Node{ID: 1, Host: "127.0.0.1", AgentPort: a.Port()}
	c := newCable(t, a.Addr())
	files := newFakeFiles(t)
	files.xrayPad = 24 << 20
	env := &Env{CA: ca, Files: files, Profile: ProfileFull, DialContext: c.dial, line: lineLimits{dial: time.Second, write: 500 * time.Millisecond, quiet: time.Second}}
	c.after(4<<20, c.pull)
	err := inTime(t, 10*time.Second, "the push", func() error { return env.InstallXray(context.Background(), node, nil) })
	if !errors.Is(err, ErrUnreachable) {
		t.Errorf("the push ended with %v", err)
	}

	env.DialContext = nil
	var sent, total int64
	env.Sent = func(s, t int64) { sent, total = s, t }
	if err := env.InstallXray(context.Background(), node, nil); err != nil {
		t.Fatal(err)
	}
	if total < 24<<20 || sent != total || len(a.Pushes()) == 0 {
		t.Errorf("told %d of %d bytes", sent, total)
	}
}

// A server that never heard the line die still has the first upload open.
func TestInstall_AnUploadFromADeadLineCantTouchTheNextOne(t *testing.T) {
	r := newInstallRig(t)
	r.env.Profile = ProfileFull
	r.sb.put(agentUpload, "half", 0o600)
	old, err := os.OpenFile(r.sb.path(agentUpload), os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer old.Close()
	if _, err := r.install(); err != nil {
		t.Fatal(err)
	}
	good := r.sb.read(agentBin)
	if _, err := old.WriteAt([]byte("late bytes"), 0); err != nil {
		t.Fatal(err)
	}
	if r.sb.read(agentBin) != good {
		t.Error("the first upload wrote into the agent that is installed")
	}
}

func TestSignIn_AServerThatGoesSilentAfterTheLogin(t *testing.T) {
	r, _ := lineRig(t)
	r.sb.addScript("id", "sleep 6")
	err := inTime(t, 10*time.Second, "signing in", func() error { _, err := r.install(); return err })
	if !errors.Is(err, ErrUnreachable) {
		t.Errorf("signing in ended with %v", err)
	}
}

func TestLineConn_EveryAnswerHasTheSameRoom(t *testing.T) {
	near, far := net.Pipe()
	defer far.Close()
	go func() {
		for b := make([]byte, 1<<20); ; {
			if _, err := far.Write(b); err != nil {
				return
			}
		}
	}()
	c := &lineConn{Conn: near, limit: time.Second}
	read := func(n int64) error { _, err := io.CopyN(io.Discard, c, n); return err }
	if err := read(2 * maxAnswer); err != nil {
		t.Errorf("the agent's connection has a limit: %v", err)
	}
	for range 2 {
		c.answer()
		if err := read(maxAnswer - 1); err != nil {
			t.Errorf("a long answer: %v", err)
		}
	}
	if err := read(2); !errors.Is(err, errTooMuch) {
		t.Errorf("an answer that is too long: %v", err)
	}
}

func TestLineConn_ASilenceIsOnlyCountedWhileSomebodyWatches(t *testing.T) {
	near, far := net.Pipe()
	defer far.Close()
	c := &lineConn{Conn: near, limit: time.Second}
	stop := c.watch(50 * time.Millisecond)
	go far.Write([]byte("x"))
	if _, err := io.ReadFull(c, make([]byte, 1)); err != nil {
		t.Fatal(err)
	}
	stop()
	go func() {
		time.Sleep(150 * time.Millisecond)
		far.Write([]byte("y"))
	}()
	if _, err := io.ReadFull(c, make([]byte, 1)); err != nil {
		t.Errorf("a quiet connection was given up: %v", err)
	}
	c.watch(30 * time.Millisecond)
	if _, err := c.Read(make([]byte, 1)); err == nil {
		t.Error("a silent connection was kept")
	}
}
