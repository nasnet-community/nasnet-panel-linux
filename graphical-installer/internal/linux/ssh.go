package linux

import (
	"bytes"
	"context"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"golang.org/x/crypto/ssh"
)

const (
	sshTimeout = 20 * time.Second
	cmdTimeout = 60 * time.Second
)

// how often a quiet connection is tested, and how long an answer may take; an
// upload over a slow line keeps the answer waiting behind it
var (
	keepAliveEvery   = 15 * time.Second
	keepAliveTimeout = 2 * time.Minute
)

// HostKeyError: the machine shows another key than the one remembered for it.
type HostKeyError struct{ Old, New string }

func (e *HostKeyError) Error() string {
	return fmt.Sprintf("the machine's SSH key has changed: it was %s and is now %s", e.Old, e.New)
}

// conn is a logged-in SSH connection.
type conn struct {
	c        *ssh.Client
	isRoot   bool
	nopasswd bool   // sudo asks for no password
	sudoPass string // what sudo gets on stdin
	asked    bool   // sudoPass was typed for sudo, not borrowed from the login
	closed   chan struct{}
}

func (o Options) addr() (string, error) {
	host := strings.Trim(strings.TrimSpace(o.Host), "[]")
	if host == "" {
		return "", errors.New("enter the machine's address")
	}
	if strings.ContainsAny(host, "/@ \t") {
		return "", errors.New("enter only the machine's address, such as 192.168.1.10")
	}
	port := o.Port
	if port == 0 {
		port = 22
	}
	if port < 1 || port > 65535 {
		return "", errors.New("the SSH port has to be between 1 and 65535")
	}
	return net.JoinHostPort(strings.ToLower(host), strconv.Itoa(port)), nil
}

func (o Options) auth() ([]ssh.AuthMethod, error) {
	var auth []ssh.AuthMethod
	if o.KeyPath != "" {
		signer, err := loadKey(o.KeyPath, o.KeyPassphrase)
		if err != nil {
			return nil, err
		}
		auth = append(auth, ssh.PublicKeys(signer))
	}
	if o.Password != "" {
		auth = append(auth, ssh.Password(o.Password), ssh.KeyboardInteractive(
			func(_, _ string, questions []string, _ []bool) ([]string, error) {
				answers := make([]string, len(questions))
				for i := range answers {
					answers[i] = o.Password
				}
				return answers, nil
			}))
	}
	if len(auth) == 0 {
		return nil, errors.New("enter the password, or pick an SSH key file")
	}
	return auth, nil
}

func loadKey(path, passphrase string) (ssh.Signer, error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, fmt.Errorf("couldn't open the key file: %w", err)
	}
	if !info.Mode().IsRegular() || info.Size() > 1<<20 {
		return nil, errors.New("that isn't an SSH private key file")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("couldn't open the key file: %w", err)
	}
	var signer ssh.Signer
	if passphrase != "" {
		signer, err = ssh.ParsePrivateKeyWithPassphrase(data, []byte(passphrase))
	}
	if passphrase == "" || (err != nil && !errors.Is(err, x509.IncorrectPasswordError)) {
		// a passphrase given for a key without one is no reason to stop
		signer, err = ssh.ParsePrivateKey(data)
	}
	var locked *ssh.PassphraseMissingError
	switch {
	case err == nil:
		return signer, nil
	case errors.As(err, &locked):
		return nil, errors.New("this key is protected. Enter its passphrase")
	case errors.Is(err, x509.IncorrectPasswordError):
		return nil, errors.New("the passphrase doesn't open this key")
	case bytes.HasPrefix(data, []byte("PuTTY-User-Key-File")):
		return nil, errors.New("this is a PuTTY key. Open it in PuTTYgen and use Conversions, Export OpenSSH key")
	}
	if _, _, _, _, perr := ssh.ParseAuthorizedKey(data); perr == nil {
		return nil, errors.New("this is the public half of the key. Pick the file without .pub")
	}
	return nil, errors.New("that isn't an SSH private key file")
}

// connect logs in, and only to the machine it knows by this address. The first
// key it sees there is remembered.
func (in *Installer) connect(ctx context.Context, o Options) (*conn, error) {
	addr, err := o.addr()
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(o.User) == "" {
		return nil, errors.New("enter the user name")
	}
	auth, err := o.auth()
	if err != nil {
		return nil, err
	}
	known, isKnown, err := in.known.get(addr)
	if err != nil {
		return nil, err
	}

	var seen pin
	cfg := &ssh.ClientConfig{User: strings.TrimSpace(o.User), Auth: auth, Timeout: sshTimeout}
	accept := func(k ssh.PublicKey) error {
		seen = pin{Type: k.Type(), Key: ssh.FingerprintSHA256(k), Added: time.Now().UTC()}
		if isKnown && seen.Key != known.Key && seen.Key != o.TrustHostKey {
			return &HostKeyError{Old: known.Key, New: seen.Key}
		}
		return nil
	}
	if isKnown {
		cfg.HostKeyAlgorithms = keyAlgorithms(known.Type)
	}
	client, err := dial(ctx, addr, cfg, accept)
	if err != nil && isKnown && strings.Contains(err.Error(), "no common algorithm for host key") {
		cfg.HostKeyAlgorithms = nil // the remembered kind of key is gone: see what there is now
		client, err = dial(ctx, addr, cfg, accept)
	}
	if err != nil {
		return nil, o.loginError(ctx, addr, err)
	}
	if !isKnown || seen.Key != known.Key {
		if err := in.known.set(addr, seen); err != nil {
			_ = client.Close()
			return nil, err
		}
	}

	c := &conn{c: client, sudoPass: o.Password, closed: make(chan struct{})}
	if o.SudoPassword != "" {
		c.sudoPass, c.asked = o.SudoPassword, true
	}
	go func() {
		_ = client.Wait()
		close(c.closed)
	}()
	go c.keepAlive()
	uname, err := c.output(ctx, "uname -s; id -u")
	if err != nil {
		c.close()
		return nil, fmt.Errorf("the login works, but commands don't: %w", err)
	}
	lines := strings.Fields(uname)
	if len(lines) < 2 || lines[len(lines)-2] != "Linux" {
		c.close()
		return nil, errors.New("this machine doesn't run Linux")
	}
	c.isRoot = lines[len(lines)-1] == "0"
	return c, nil
}

// keyAlgorithms asks for one type of key only, so a server with several types
// doesn't look like a changed one.
func keyAlgorithms(keyType string) []string {
	if keyType == ssh.KeyAlgoRSA {
		return []string{ssh.KeyAlgoRSASHA512, ssh.KeyAlgoRSASHA256, ssh.KeyAlgoRSA}
	}
	return []string{keyType}
}

// dial connects and logs in. accept sees the server's key before any password is sent.
func dial(ctx context.Context, addr string, cfg *ssh.ClientConfig, accept func(ssh.PublicKey) error) (*ssh.Client, error) {
	d := net.Dialer{Timeout: sshTimeout}
	raw, err := d.DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil, err
	}
	own := *cfg
	own.HostKeyCallback = func(_ string, _ net.Addr, k ssh.PublicKey) error { return accept(k) }
	// a host that takes the connection and never speaks SSH would hang this
	_ = raw.SetDeadline(time.Now().Add(sshTimeout))
	stop := context.AfterFunc(ctx, func() { _ = raw.Close() })
	cc, chans, reqs, err := ssh.NewClientConn(raw, addr, &own)
	if !stop() && err == nil {
		_ = cc.Close()
		return nil, ctx.Err()
	}
	if err != nil {
		_ = raw.Close()
		return nil, err
	}
	_ = raw.SetDeadline(time.Time{})
	return ssh.NewClient(cc, chans, reqs), nil
}

func (o Options) loginError(ctx context.Context, addr string, err error) error {
	var changed *HostKeyError
	var op *net.OpError
	host, port, _ := net.SplitHostPort(addr)
	switch {
	case ctx.Err() != nil:
		return ctx.Err()
	case errors.As(err, &changed):
		return changed
	case strings.Contains(err.Error(), "unable to authenticate"):
		hint := "Check the user name and the password"
		if o.KeyPath != "" {
			hint = "Check the user name, and that this key is in the user's authorized_keys"
		} else if strings.TrimSpace(o.User) == "root" {
			hint = "Ubuntu doesn't let root log in with a password: use your own user, or an SSH key"
		}
		return fmt.Errorf("the machine refused the login. %s", hint)
	case errors.As(err, &op) && op.Op == "dial":
		return fmt.Errorf("can't reach %s on port %s. Check the address, and that the machine runs an SSH server (sudo apt install openssh-server)", host, port)
	}
	return fmt.Errorf("no SSH server answers on %s port %s: %w", host, port, err)
}

func (c *conn) close() { _ = c.c.Close() }

// keepAlive notices a dead line, which a silent apt run otherwise hides for hours.
func (c *conn) keepAlive() {
	t := time.NewTicker(keepAliveEvery)
	defer t.Stop()
	for {
		select {
		case <-c.closed:
			return
		case <-t.C:
		}
		answered := make(chan error, 1)
		go func() {
			_, _, err := c.c.SendRequest("keepalive@openssh.com", true, nil)
			answered <- err
		}()
		select {
		case err := <-answered:
			if err == nil {
				continue
			}
		case <-time.After(keepAliveTimeout):
		}
		c.close()
		return
	}
}

// cmdError is a command that ran and failed.
type cmdError struct {
	stderr string
	err    error
}

func (e *cmdError) Error() string {
	for _, line := range strings.Split(e.stderr, "\n") {
		if line = strings.TrimSpace(line); line != "" {
			return line
		}
	}
	return e.err.Error()
}

func (e *cmdError) Unwrap() error { return e.err }

// run executes a full command line. A cmdError means it ran; any other error
// is the connection's.
func (c *conn) run(ctx context.Context, line string, stdin io.Reader, stdout io.Writer) error {
	sess, err := c.c.NewSession()
	if err != nil {
		return err
	}
	defer func() { _ = sess.Close() }()
	var errb bytes.Buffer
	sess.Stdin, sess.Stdout, sess.Stderr = stdin, stdout, &limited{w: &errb, left: 64 << 10}
	done := make(chan error, 1)
	go func() { done <- sess.Run(line) }()
	select {
	case err = <-done:
	case <-ctx.Done():
		return ctx.Err()
	}
	var exit *ssh.ExitError
	if errors.As(err, &exit) {
		return &cmdError{stderr: errb.String(), err: exit}
	}
	return err
}

// limited drops what is over the limit instead of failing the writer.
type limited struct {
	w    io.Writer
	left int
}

func (l *limited) Write(p []byte) (int, error) {
	keep := p[:min(len(p), l.left)]
	l.left -= len(keep)
	if _, err := l.w.Write(keep); err != nil {
		return 0, err
	}
	return len(p), nil
}

// output runs a short command as the login user.
func (c *conn) output(ctx context.Context, cmd string) (string, error) {
	return c.short(ctx, func(ctx context.Context, out io.Writer) error {
		return c.run(ctx, "sh -c "+shq(cmd), nil, out)
	})
}

// rootOutput runs a command as root and returns what it prints.
func (c *conn) rootOutput(ctx context.Context, cmd string) (string, error) {
	return c.short(ctx, func(ctx context.Context, out io.Writer) error { return c.root(ctx, cmd, out) })
}

func (c *conn) short(ctx context.Context, run func(context.Context, io.Writer) error) (string, error) {
	if _, ok := ctx.Deadline(); !ok {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, cmdTimeout)
		defer cancel()
	}
	var out bytes.Buffer
	err := run(ctx, &limited{w: &out, left: 1 << 20})
	if errors.Is(err, context.DeadlineExceeded) {
		err = errors.New("the machine took too long to answer")
	}
	return out.String(), err
}

// root runs a command as root. The password goes to sudo on stdin, never on a command line.
func (c *conn) root(ctx context.Context, cmd string, stdout io.Writer) error {
	switch {
	case c.isRoot:
		return c.run(ctx, "sh -c "+shq(cmd), nil, stdout)
	case c.nopasswd:
		return c.run(ctx, "sudo -n sh -c "+shq(cmd), nil, stdout)
	}
	// -k: with a cached login sudo would leave the password for the command to read
	return c.run(ctx, "sudo -k -S -p '' sh -c "+shq(cmd), strings.NewReader(c.sudoPass+"\n"), stdout)
}

const (
	sudoNeeded = "needed"
	sudoWrong  = "wrong"
	sudoDenied = "denied"
)

// sudo says whether commands can run as root: "" when they can.
func (c *conn) sudo(ctx context.Context) (string, error) {
	if c.isRoot {
		return "", nil
	}
	ran := func(err error) bool {
		var ce *cmdError
		return err == nil || errors.As(err, &ce)
	}
	_, err := c.output(ctx, "command -v sudo >/dev/null 2>&1")
	if !ran(err) {
		return "", err
	} else if err != nil {
		return sudoDenied, nil
	}
	if _, err = c.output(ctx, "sudo -n true"); err == nil {
		c.nopasswd = true
		return "", nil
	} else if !ran(err) {
		return "", err
	}
	if c.sudoPass == "" {
		return sudoNeeded, nil
	}
	cctx, cancel := context.WithTimeout(ctx, cmdTimeout)
	defer cancel()
	err = c.run(cctx, "LC_ALL=C sudo -k -S -p '' true", strings.NewReader(c.sudoPass+"\n"), io.Discard)
	if err == nil {
		return "", nil
	}
	var ce *cmdError
	if !errors.As(err, &ce) {
		return "", err
	}
	for _, said := range []string{"not in the sudoers", "may not run sudo", "not allowed to"} {
		if strings.Contains(ce.stderr, said) {
			return sudoDenied, nil
		}
	}
	if c.asked {
		return sudoWrong, nil
	}
	return sudoNeeded, nil
}

func sudoError(state string) error {
	switch state {
	case sudoNeeded:
		return errors.New("sudo on this machine wants a password. Enter the sudo password")
	case sudoWrong:
		return errors.New("sudo didn't accept the password")
	case sudoDenied:
		return errors.New("this user can't act as root. Log in as root, or as a user who can use sudo")
	}
	return nil
}

var workDirRe = regexp.MustCompile(`^/var/tmp/nasnet-installer\.[A-Za-z0-9]{6}$`)

// workDir makes a private directory on the machine. Not in /tmp, which can be
// too small for a bundle. Leftovers of runs that lost the connection go first.
func (c *conn) workDir(ctx context.Context) (string, error) {
	_, _ = c.rootOutput(ctx, "find /var/tmp -maxdepth 1 -type d -name 'nasnet-installer.??????' -mmin +120 -exec rm -rf {} +")
	out, err := c.output(ctx, "umask 077; mktemp -d /var/tmp/nasnet-installer.XXXXXX")
	if err != nil {
		return "", fmt.Errorf("couldn't make a folder on the machine: %w", err)
	}
	dir := lastLine(out)
	if !workDirRe.MatchString(dir) {
		return "", fmt.Errorf("couldn't make a folder on the machine: it said %q", dir)
	}
	return dir, nil
}

// cleanUp removes the work directory, also after a cancel.
func (c *conn) cleanUp(ctx context.Context, dir string) {
	if !workDirRe.MatchString(dir) {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 20*time.Second)
	defer cancel()
	_, _ = c.rootOutput(ctx, "rm -rf "+shq(dir))
}

func (c *conn) arch(ctx context.Context) (string, error) {
	out, err := c.output(ctx, "uname -m")
	if err != nil {
		return "", err
	}
	switch m := lastLine(out); m {
	case "x86_64":
		return "amd64", nil
	case "aarch64", "arm64":
		return "arm64", nil
	default:
		return "", fmt.Errorf("this machine's processor (%s) isn't supported. The panel needs 64-bit x86 or ARM", m)
	}
}

func lastLine(s string) string {
	lines := strings.Split(strings.TrimSpace(s), "\n")
	return strings.TrimSpace(lines[len(lines)-1])
}

// shq quotes s for a POSIX shell.
func shq(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

// scrub takes the login's secrets out of a text. The script never sees them,
// so this is for what a library or a command might echo.
func (o Options) scrub(s string) string {
	// hiding a word everybody expects in a log would only point at it
	plain := []string{strings.TrimSpace(o.User), "ubuntu", "root", "admin", "nasnet"}
	for _, secret := range []string{o.Password, o.SudoPassword, o.KeyPassphrase} {
		if len(secret) >= 4 && !slices.Contains(plain, secret) {
			s = strings.ReplaceAll(s, secret, "***")
		}
	}
	return s
}

// friendly makes an error fit to show: no secrets, and written as a sentence.
func (o Options) friendly(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, context.Canceled) {
		return errCancelled
	}
	msg := strings.TrimSpace(o.scrub(err.Error()))
	if msg == "" {
		msg = "something went wrong"
	}
	first, size := utf8.DecodeRuneInString(msg)
	msg = string(unicode.ToUpper(first)) + msg[size:]
	if !strings.ContainsAny(msg[len(msg)-1:], ".!?)") {
		msg += "."
	}
	return errors.New(msg)
}

var errCancelled = errors.New("cancelled by user")
