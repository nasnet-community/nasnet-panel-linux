package dnsforward

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"sync"
	"syscall"
	"time"

	"golang.org/x/net/dns/dnsmessage"
)

const (
	resendAfter = time.Second     // a lost packet is asked again on the same socket
	addrTry     = 2 * time.Second // per address of an encrypted server
	reuseTry    = 1500 * time.Millisecond
	idleConns   = 4
	idleFor     = 20 * time.Second
)

// upstream is one server and its open connections.
type upstream struct {
	srv  Server
	via  Via
	dial DialFunc
	find func(ctx context.Context, host string) ([]string, error)
	tls  *tls.Config

	mu   sync.Mutex
	idle []idleConn
	web  *http.Client
}

type idleConn struct {
	net.Conn
	since time.Time
}

func newUpstream(s Server, mark uint32, dial DialFunc, find func(context.Context, string) ([]string, error)) *upstream {
	return &upstream{
		srv: s, via: Via{Mark: mark, IfName: s.IfName}, dial: dial, find: find,
		tls: &tls.Config{ServerName: s.Host, MinVersion: tls.VersionTLS12,
			ClientSessionCache: tls.NewLRUClientSessionCache(4)},
	}
}

// exchange asks once. q's ID is the caller's and comes back in the answer.
func (u *upstream) exchange(ctx context.Context, q []byte) ([]byte, error) {
	if questionEnd(q) == 0 {
		return nil, errMessage
	}
	var r []byte
	var err error
	switch u.srv.Kind {
	case KindPlain:
		r, err = u.plain(ctx, withID(q, randomID()))
	case KindTLS:
		r, err = u.overTLS(ctx, withID(q, randomID()))
	case KindHTTPS:
		r, err = u.overHTTPS(ctx, withID(q, [2]byte{}))
	default:
		err = fmt.Errorf("unknown kind %q", u.srv.Kind)
	}
	if err != nil {
		return nil, err
	}
	return withID(r, [2]byte{q[0], q[1]}), nil
}

func (u *upstream) addrs(ctx context.Context) ([]string, error) {
	ips := u.srv.Addrs
	if len(ips) == 0 {
		found, err := u.find(ctx, u.srv.Host)
		if err != nil {
			return nil, &nameError{u.srv.Host, err}
		}
		ips = found
	}
	out := make([]string, 0, len(ips))
	for _, ip := range ips {
		out = append(out, net.JoinHostPort(ip, strconv.Itoa(u.srv.Port)))
	}
	return out, nil
}

func (u *upstream) plain(ctx context.Context, q []byte) ([]byte, error) {
	addrs, err := u.addrs(ctx)
	if err != nil {
		return nil, err
	}
	conn, err := u.dial(ctx, "udp4", addrs[0], u.via)
	if err != nil {
		return nil, err
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { _ = conn.SetDeadline(time.Unix(1, 0)) })
	defer stop()

	buf := make([]byte, maxLen)
	for ctx.Err() == nil {
		if _, err := conn.Write(q); err != nil {
			return nil, err
		}
		again := time.Now().Add(resendAfter)
		_ = conn.SetReadDeadline(again)
		if ctx.Err() != nil {
			break // the new deadline may have replaced the one that says stop
		}
		for {
			n, err := conn.Read(buf)
			if err != nil {
				if isTimeout(err) && ctx.Err() == nil {
					break // send it again
				}
				return nil, err
			}
			if !answers(q, buf[:n]) {
				continue // somebody else's, or made up
			}
			if truncated(buf[:n]) {
				return u.plainTCP(ctx, addrs[0], q)
			}
			return bytes.Clone(buf[:n]), nil
		}
	}
	return nil, ctx.Err()
}

func (u *upstream) plainTCP(ctx context.Context, addr string, q []byte) ([]byte, error) {
	conn, err := u.dial(ctx, "tcp4", addr, u.via)
	if err != nil {
		return nil, err
	}
	defer conn.Close()
	return ask(ctx, conn, q)
}

// ask sends q over a stream, with the length in front that TCP and TLS want.
func ask(ctx context.Context, conn net.Conn, q []byte) ([]byte, error) {
	stop := context.AfterFunc(ctx, func() { _ = conn.SetDeadline(time.Unix(1, 0)) })
	defer stop()
	if err := writeFramed(conn, q); err != nil {
		return nil, err
	}
	r, err := readFramed(conn)
	if err != nil {
		return nil, err
	}
	if !answers(q, r) {
		return nil, errMessage
	}
	return r, nil
}

func writeFramed(w io.Writer, m []byte) error {
	out := make([]byte, 2+len(m))
	binary.BigEndian.PutUint16(out, uint16(len(m)))
	copy(out[2:], m)
	_, err := w.Write(out)
	return err
}

func readFramed(r io.Reader) ([]byte, error) {
	var n [2]byte
	if _, err := io.ReadFull(r, n[:]); err != nil {
		return nil, err
	}
	m := make([]byte, binary.BigEndian.Uint16(n[:]))
	if _, err := io.ReadFull(r, m); err != nil {
		return nil, err
	}
	if len(m) < headerLen {
		return nil, errMessage
	}
	return m, nil
}

func (u *upstream) overTLS(ctx context.Context, q []byte) ([]byte, error) {
	for conn := u.takeIdle(); conn != nil; conn = u.takeIdle() {
		// It may be closed by now, or lead into a tunnel that is gone. Then a new
		// one is asked.
		one, cancel := context.WithTimeout(ctx, reuseTry)
		r, err := ask(one, conn, q)
		if err == nil {
			_ = conn.SetDeadline(time.Time{})
			u.keep(ctx, conn)
		}
		cancel()
		if err == nil {
			return r, nil
		}
		conn.Close()
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
	}
	raw, err := u.connect(ctx)
	if err != nil {
		return nil, err
	}
	conn := tls.Client(raw, u.tls)
	if err := conn.HandshakeContext(ctx); err != nil {
		raw.Close()
		return nil, &tlsError{err}
	}
	r, err := ask(ctx, conn, q)
	if err != nil {
		conn.Close()
		return nil, err
	}
	u.keep(ctx, conn)
	return r, nil
}

// connect tries the server's addresses in turn.
func (u *upstream) connect(ctx context.Context) (net.Conn, error) {
	addrs, err := u.addrs(ctx)
	if err != nil {
		return nil, err
	}
	var last error
	for _, a := range addrs {
		one, cancel := context.WithTimeout(ctx, addrTry)
		conn, err := u.dial(one, "tcp4", a, u.via)
		cancel()
		if err == nil {
			return conn, nil
		}
		last = err
		if ctx.Err() != nil {
			break
		}
	}
	return nil, last
}

func (u *upstream) takeIdle() net.Conn {
	u.mu.Lock()
	defer u.mu.Unlock()
	for len(u.idle) > 0 {
		c := u.idle[len(u.idle)-1]
		u.idle = u.idle[:len(u.idle)-1]
		if time.Since(c.since) < idleFor {
			return c.Conn
		}
		c.Close()
	}
	return nil
}

func (u *upstream) keep(ctx context.Context, c net.Conn) {
	u.mu.Lock()
	defer u.mu.Unlock()
	if len(u.idle) >= idleConns || ctx.Err() != nil {
		c.Close()
		return
	}
	u.idle = append(u.idle, idleConn{c, time.Now()})
}

// drop forgets open connections: after a silence they may lead into a tunnel
// that is gone.
func (u *upstream) drop() {
	u.mu.Lock()
	defer u.mu.Unlock()
	for _, c := range u.idle {
		c.Close()
	}
	u.idle = nil
	if u.web != nil {
		u.web.CloseIdleConnections()
		u.web = nil
	}
}

func (u *upstream) client() *http.Client {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.web == nil {
		u.web = &http.Client{
			Transport: &http.Transport{
				DialContext:       func(ctx context.Context, _, _ string) (net.Conn, error) { return u.connect(ctx) },
				TLSClientConfig:   u.tls.Clone(),
				ForceAttemptHTTP2: true,
				MaxIdleConns:      idleConns,
				IdleConnTimeout:   time.Minute,
				HTTP2:             &http.HTTP2Config{SendPingTimeout: 15 * time.Second, PingTimeout: 5 * time.Second},
			},
			// Another host would be asked by a name nobody checked.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		}
	}
	return u.web
}

const dnsType = "application/dns-message"

func (u *upstream) overHTTPS(ctx context.Context, q []byte) ([]byte, error) {
	host := u.srv.Host
	if u.srv.Port != 443 {
		host = net.JoinHostPort(host, strconv.Itoa(u.srv.Port))
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://"+host+u.srv.Path, bytes.NewReader(q))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", dnsType)
	req.Header.Set("Accept", dnsType)
	req.Header.Set("User-Agent", "") // says nothing about who asks
	resp, err := u.client().Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%w: HTTP %d", errMessage, resp.StatusCode)
	}
	r, err := io.ReadAll(io.LimitReader(resp.Body, maxLen))
	if err != nil {
		return nil, err
	}
	if len(r) < headerLen || !answers(q, r) {
		return nil, errMessage
	}
	return r, nil
}

type nameError struct {
	host string
	err  error
}

func (e *nameError) Error() string { return fmt.Sprintf("find %s: %v", e.host, e.err) }
func (e *nameError) Unwrap() error { return e.err }

type tlsError struct{ err error }

func (e *tlsError) Error() string { return "TLS: " + e.err.Error() }
func (e *tlsError) Unwrap() error { return e.err }

// Why a server didn't help, for the page to put into words.
const (
	WhySilent  = "silent"
	WhyRefused = "refused" // it answers, but not our questions
	WhyBlocked = "blocked" // no way out, usually the VPN is down
	WhyTLS     = "tls"
	WhyName    = "name"
	WhyBroken  = "broken"
)

func why(err error) string {
	var name *nameError
	var cert *tls.CertificateVerificationError
	var errno syscall.Errno
	var shake *tlsError
	switch {
	case errors.As(err, &errno) && blockedErrno(errno), errors.Is(err, errNoWay):
		return WhyBlocked
	case errors.As(err, &name):
		return WhyName
	case errors.As(err, &cert):
		return WhyTLS
	case isTimeout(err), errors.Is(err, context.Canceled):
		return WhySilent
	case errors.As(err, &shake):
		return WhyTLS
	case errors.Is(err, syscall.ECONNREFUSED):
		return WhyRefused
	case errors.Is(err, errMessage):
		return WhyBroken
	}
	return WhySilent
}

func isTimeout(err error) bool {
	var ne net.Error
	return errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &ne) && ne.Timeout())
}

// useful: the server did its job, even if the name doesn't exist.
func useful(r []byte) bool {
	c := rcode(r)
	return c == dnsmessage.RCodeSuccess || c == dnsmessage.RCodeNameError
}
