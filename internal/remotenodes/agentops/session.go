// SPDX-License-Identifier: AGPL-3.0-or-later

package agentops

import (
	"bytes"
	"cmp"
	"context"
	"crypto/x509"
	"errors"
	"io"
	"net"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/nasnet-community/mtproto-remote-plugin/installer"
	"golang.org/x/crypto/ssh"

	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/model"
)

// session is one operation's SSH connection to a server, with the ways it
// runs commands: every one under a time limit, its failure said in a
// sentence, and no login in it.
type session struct {
	secrets []string
	limits  lineLimits
	// reopen signs in again, to the same server with the same login and pinned
	// key. Nil for a session that has no way to.
	reopen func(context.Context) (Shell, error)

	mu   sync.Mutex
	sh   Shell
	gone error // why there is no connection any more
}

// keepAliveEvery is how often keepAlive speaks to the server. It is a
// variable so that a test can make it short.
var keepAliveEvery = 15 * time.Second

func (e *Env) openSession(ctx context.Context, node model.Node, login Login) (*session, error) {
	sh, err := e.openShell(ctx, node, login)
	if err != nil {
		return nil, err
	}
	return &session{
		sh: sh, secrets: login.secrets(), limits: e.limits(),
		reopen: func(ctx context.Context) (Shell, error) { return e.openShell(ctx, node, login) },
	}, nil
}

// shell is the connection now in use, which is not always the one the session
// opened with: a dropped one is made again.
func (s *session) shell() Shell {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.sh
}

func (s *session) close() { s.shell().Close() }

// connectionGone says whether a command failed because the connection to the
// server is gone, not because the command did. Everything a command that ran
// reports is an installer.CommandError, so any other failure to run it, such as
// a session that can't be opened on a connection something has cut, means it
// never started and is safe to run again.
func connectionGone(err error) bool {
	var ce *installer.CommandError
	switch {
	case err == nil || errors.As(err, &ce):
		return false
	case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		return false
	case lineEnded(err):
		return true
	}
	msg := err.Error()
	return strings.Contains(msg, "unexpected packet in response to channel open") || strings.Contains(msg, "ssh: disconnect") ||
		strings.Contains(msg, "use of closed network connection") || strings.Contains(msg, "broken pipe") || strings.Contains(msg, "connection reset by peer")
}

func lineEnded(err error) bool {
	for _, end := range []error{io.EOF, net.ErrClosed, syscall.EPIPE, syscall.ECONNRESET, os.ErrDeadlineExceeded} {
		if errors.Is(err, end) {
			return true
		}
	}
	return false
}

// cutOff says whether the connection ended under a command that was running,
// so nobody knows how far it got.
func cutOff(err error) bool {
	var ce *installer.CommandError
	var noStatus *ssh.ExitMissingError
	return errors.As(err, &ce) && (errors.As(ce.Err, &noStatus) || lineEnded(ce.Err))
}

// reconnect replaces a connection that is gone with a new one, unless
// something has done that already. gone is the connection that failed.
func (s *session) reconnect(ctx context.Context, gone Shell) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.sh != gone {
		return nil
	}
	if s.reopen == nil {
		return errors.New("agentops: the connection to the server is gone")
	}
	sh, err := s.reopen(ctx)
	if err != nil {
		return err
	}
	gone.Close()
	s.sh = sh
	return nil
}

// keepAlive speaks to the server every keepAliveEvery until stop is called, so
// that a long wait with nothing to say to it (the agent's download, over a slow
// link) doesn't let a router, a firewall or the server itself forget the
// connection. A connection found dead is made again here, not by the next real
// command.
func (s *session) keepAlive(ctx context.Context) (stop func()) {
	quit, done := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(done)
		t := time.NewTicker(keepAliveEvery)
		defer t.Stop()
		for {
			select {
			case <-quit:
				return
			case <-ctx.Done():
				return
			case <-t.C:
				s.ping(ctx)
			}
		}
	}()
	return func() {
		close(quit)
		<-done
	}
}

func (s *session) ping(ctx context.Context) {
	cctx, cancel := context.WithTimeout(ctx, s.limits.dial)
	defer cancel()
	sh := s.shell()
	_, err := bounded(cctx, sh, func(ctx context.Context, sh Shell) (string, error) { return sh.Run(ctx, "true", nil) })
	if ctx.Err() == nil && (connectionGone(err) || cutOff(err) || errors.Is(err, context.DeadlineExceeded)) {
		s.reconnect(ctx, sh)
	}
}

// run executes cmd as the login user. It is for commands that only read, so
// one that was cut off runs again.
func (s *session) run(ctx context.Context, what, cmd string) (string, error) {
	return s.exec(ctx, s.limits.command, what, true, func(ctx context.Context, sh Shell) (string, error) { return sh.Run(ctx, cmd, nil) })
}

// look is run as root.
func (s *session) look(ctx context.Context, what, cmd string) (string, error) {
	return s.exec(ctx, s.limits.command, what, true, func(ctx context.Context, sh Shell) (string, error) { return sh.Root(ctx, cmd, nil) })
}

// root executes cmd as root, with stdin when there is some.
func (s *session) root(ctx context.Context, what, cmd string, stdin io.Reader) (string, error) {
	return s.exec(ctx, s.limits.command, what, false, func(ctx context.Context, sh Shell) (string, error) { return sh.Root(ctx, cmd, stdin) })
}

// ask runs a command that answers with its exit status. A broken line is no answer.
func (s *session) ask(ctx context.Context, cmd string) (bool, error) {
	_, err := s.run(ctx, "Couldn't look at the server", cmd)
	var ce *installer.CommandError
	if errors.As(err, &ce) && !errors.Is(err, ErrConnectionLost) {
		return false, nil
	}
	return err == nil, err
}

// upload streams stdin into cmd, for as long as the server takes some of it.
func (s *session) upload(ctx context.Context, what, cmd string, stdin io.Reader) error {
	_, err := s.exec(ctx, uploadTimeout, what, false, func(ctx context.Context, sh Shell) (string, error) {
		if w, ok := sh.(interface{ watch(time.Duration) func() }); ok {
			defer w.watch(s.limits.quiet)()
		}
		return sh.Root(ctx, cmd, stdin)
	})
	return err
}

type shellCall func(context.Context, Shell) (string, error)

// exec makes a call within limit. One that never reached the server is made
// again on a new connection, and so is one that was cut off when again says so.
func (s *session) exec(ctx context.Context, limit time.Duration, what string, again bool, call shellCall) (string, error) {
	if err := s.lost(); err != nil {
		return "", err
	}
	cctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	used := s.shell()
	out, err := bounded(cctx, used, call)
	if ctx.Err() == nil && (connectionGone(err) || again && cutOff(err)) {
		if s.reconnect(ctx, used) == nil {
			out, err = bounded(cctx, s.shell(), call)
		}
	}
	if err == nil {
		return out, nil
	}
	if ctx.Err() != nil {
		return out, ctx.Err() // the job was cancelled, which isn't the command's doing
	}
	err = s.fail(what, err)
	if errors.Is(err, ErrConnectionLost) {
		s.mu.Lock()
		s.gone = err
		s.mu.Unlock()
	}
	return out, err
}

// lost is the end of the connection, for callers that only hear that something failed.
func (s *session) lost() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.gone
}

// bounded ends the connection with ctx: on a dead line nothing less gets a call back.
func bounded(ctx context.Context, sh Shell, call shellCall) (string, error) {
	release := context.AfterFunc(ctx, func() { sh.Close() })
	defer release()
	out, err := call(ctx, sh)
	if err != nil && ctx.Err() != nil {
		err = ctx.Err()
	}
	return out, err
}

// sudoSaid is what sudo prints when it won't do it.
var sudoSaid = []string{"incorrect password", "a password is required", "Sorry, try again", "not in the sudoers", "may not run sudo", "is not allowed to execute", "must have a tty"}

// fail says a failed command in a sentence, with the secrets taken out. what
// is what was being done ("Couldn't write the config"); empty means the
// failure is an answer and needs no words.
func (s *session) fail(what string, err error) error {
	err = scrub(err, s.secrets)
	var ce *installer.CommandError
	if errors.As(err, &ce) {
		for _, said := range sudoSaid {
			if strings.Contains(ce.Stderr, said) {
				return newErr(ErrNeedsRoot, err, "This login can't act as root: sudo didn't accept the password, or the user isn't allowed to use it.")
			}
		}
	}
	if connectionGone(err) || cutOff(err) {
		return newErr(ErrConnectionLost, err, "%s: the connection to the server was lost.", cmp.Or(what, "Couldn't go on"))
	}
	if what == "" {
		return err
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return &opError{msg: sentence(what + ": it took too long"), cause: err}
	}
	return &opError{msg: sentence(what + ": " + brief(err)), cause: err}
}

// write puts bytes in a file on the server, as cmdWrite says.
func (s *session) write(ctx context.Context, path, mode string, data []byte) error {
	_, err := s.root(ctx, "Couldn't write "+path, cmdWrite(path, mode), bytes.NewReader(data))
	return err
}

// listeners reads the TCP ports in use on the server, and who has them where
// the server says. ss is asked first, then the kernel's own table; a server
// that answers neither is taken to have nothing in the way, which a busy port
// then shows up as later.
func (s *session) listeners(ctx context.Context) (map[int][]string, error) {
	const what = "Couldn't see which ports are in use"
	out, err := s.look(ctx, what, cmdListeners)
	if err == nil {
		return parseListeners(out), nil
	}
	if !errors.Is(err, ErrConnectionLost) {
		if out, err = s.look(ctx, what, cmdProcNet); err == nil {
			return parseProcNet(out), nil
		}
	}
	if errors.Is(err, ErrConnectionLost) {
		return nil, err
	}
	return nil, nil
}

// serverState is what the server says about an earlier install.
type serverState struct {
	present map[string]bool
	nodeCA  []byte
	marker  *marker
}

// readState reads what an operation has to know before it acts: which of the
// paths it cares about exist, the CA the agent trusts, and the marker. All of
// it as root: a folder only root can open (the official Xray script leaves its
// config folder 750 root:xray) shows a login that isn't root none of what is in
// it, and a path taken for free is a path that gets written over.
func (s *session) readState(ctx context.Context) (serverState, error) {
	var st serverState
	out, err := s.look(ctx, "Couldn't look at the server", cmdPresent(presentPaths))
	if err != nil {
		return st, err
	}
	st.present = parsePresent(out)
	if out, err = s.look(ctx, "Couldn't read the agent's CA file", cmdCA); err != nil {
		return st, err
	}
	st.nodeCA = []byte(out)
	if out, err = s.look(ctx, "Couldn't read what the install left", cmdMarker); err != nil {
		return st, err
	}
	if st.marker, err = parseMarker(out); err != nil {
		return st, &opError{msg: sentence(err.Error()), cause: err}
	}
	return st, nil
}

// ownership says whose agent is on the server: this hub's, another's, or
// nobody's. The CA file and the marker each say it, and either can be gone,
// so an agent is another hub's if either says so.
func (st serverState) ownership(ours *x509.Certificate) (mine, other bool) {
	ca := bytes.TrimSpace(st.nodeCA)
	if len(ca) > 0 {
		if isOurCA(ca, ours) {
			mine = true
		} else {
			other = true
		}
	}
	if st.marker != nil {
		if st.marker.CASHA256 == caFingerprint(ours) {
			mine = true
		} else {
			other = true
		}
	}
	return mine && !other, other
}

// allowedByUFW reads the TCP ports a ufw status lists as allowed.
func allowedByUFW(status string) []int {
	var ports []int
	for _, line := range strings.Split(status, "\n") {
		f := strings.Fields(line)
		if len(f) < 2 || !slices.Contains(f, "ALLOW") {
			continue
		}
		spec, proto, _ := strings.Cut(f[0], "/")
		if proto != "" && proto != "tcp" {
			continue
		}
		if p, err := strconv.Atoi(spec); err == nil && !slices.Contains(ports, p) {
			ports = append(ports, p)
		}
	}
	return ports
}
