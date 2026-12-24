package usecase

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"math/big"
	"net"
	"net/netip"
	"sync"
	"time"

	homevpn "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/netmark"
)

const (
	callConnect = 6 * time.Second // three tries of the kernel: at 0, 1 and 3 seconds
	callShake   = 3 * time.Second
	callGuests  = 16
)

// caller is a way to the internet to call this home from.
type caller struct {
	dial lineDial
	dns  []netip.Addr
}

// vpnCaller calls through the VPN, never over Starlink in the clear. Nil while
// the VPN is down.
func (u *networkUsecase) vpnCaller(ctx context.Context) *caller {
	if !u.poolConnectedNow(ctx) {
		return nil
	}
	return &caller{dns: u.lineDNS(nil, netip.Addr{}), dial: func(ctx context.Context, network, addr string) (net.Conn, error) {
		return u.lines().Dial(ctx, "", netmark.GroupMark(netmark.GroupForeign), network, addr)
	}}
}

func (u *networkUsecase) lineCaller(l *openedLine) *caller {
	return &caller{dial: u.dialOver(l), dns: u.lineDNS(l.dns, l.path.Gateway)}
}

// elsewhere makes sure the caller really is somewhere else: online, and not
// behind the address it is about to call.
func (u *networkUsecase) elsewhere(ctx context.Context, c *caller, home netip.Addr) bool {
	from := u.lineAsker().PublicAddr(ctx, c.dial, c.dns)
	return from.IsValid() && from != home
}

// callHome listens on the home internet line, calls its public address and looks
// if it was us who answered. The word to know us by is a certificate made for
// this one call, so on the way it looks like any phone. Empty means nobody
// could call.
func (u *networkUsecase) callHome(ctx context.Context, home *openedLine, from *caller, to netip.AddrPort) homevpn.CallResult {
	word, err := oneTimeWord()
	if err != nil {
		return ""
	}
	l, err := u.lines().Listen(ctx, home.path.IfName, home.mark, netip.AddrPortFrom(home.addr.Addr(), to.Port()))
	if err != nil {
		// A program here has the port already
		logger.GetLogger().WithError(err).Warnf("[Lines] could not listen on %s for a call", home.path.IfName)
		return ""
	}
	defer answerWith(l, word)()

	same := func(s tls.ConnectionState) error {
		if len(s.PeerCertificates) == 1 && bytes.Equal(s.PeerCertificates[0].Raw, word.Certificate[0]) {
			return nil
		}
		return errors.New("something else has this port")
	}
	err = shakeHands(ctx, from.dial, to, &tls.Config{MinVersion: tls.VersionTLS13, VerifyConnection: same})
	switch {
	case ctx.Err() != nil:
		return ""
	case err != nil:
		logger.GetLogger().WithError(err).Info("[Lines] the call from outside did not arrive")
		return homevpn.CallFailed
	}
	return homevpn.CallOK
}

// errNoConnect means the call ended before anybody spoke.
var errNoConnect = errors.New("no connection")

// shakeHands does one TLS handshake. cfg's VerifyConnection decides who that was.
func shakeHands(ctx context.Context, dial lineDial, to netip.AddrPort, cfg *tls.Config) error {
	dctx, cancel := context.WithTimeout(ctx, callConnect)
	defer cancel()
	conn, err := dial(dctx, "tcp4", to.String())
	if err != nil {
		return errors.Join(errNoConnect, err)
	}
	endAtOnce(conn)
	defer conn.Close()
	hctx, done := context.WithTimeout(ctx, callShake)
	defer done()
	cfg.InsecureSkipVerify = true // VerifyConnection knows whom we want
	return tls.Client(conn, cfg).HandshakeContext(hctx)
}

func oneTimeWord() (tls.Certificate, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return tls.Certificate{}, err
	}
	n, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 120))
	if err != nil {
		return tls.Certificate{}, err
	}
	now := time.Now()
	cert := &x509.Certificate{SerialNumber: n, NotBefore: now.Add(-time.Hour), NotAfter: now.Add(time.Hour)}
	raw, err := x509.CreateCertificate(rand.Reader, cert, cert, &key.PublicKey, key)
	return tls.Certificate{Certificate: [][]byte{raw}, PrivateKey: key}, err
}

// answerWith shows the word to whoever comes in, until the returned func runs.
// Strangers may come too, so nobody can hold the others up.
func answerWith(l net.Listener, word tls.Certificate) func() {
	cfg := &tls.Config{MinVersion: tls.VersionTLS13, Certificates: []tls.Certificate{word}, SessionTicketsDisabled: true}
	ctx, cancel := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	room := make(chan struct{}, callGuests)
	wg.Go(func() {
		for {
			conn, err := l.Accept()
			if err != nil {
				return
			}
			endAtOnce(conn)
			select {
			case room <- struct{}{}:
			default:
				_ = conn.Close()
				continue
			}
			wg.Go(func() {
				defer func() { <-room }()
				defer conn.Close()
				hctx, done := context.WithTimeout(ctx, callShake)
				defer done()
				if tls.Server(conn, cfg).HandshakeContext(hctx) == nil {
					// The caller hangs up first, or our reset could overtake the word
					_ = conn.SetReadDeadline(time.Now().Add(time.Second))
					_, _ = conn.Read(make([]byte, 1))
				}
			})
		}
	})
	return func() { cancel(); _ = l.Close(); wg.Wait() }
}

// endAtOnce makes a close final: on a line that is about to go nobody answers a
// goodbye, and the socket would stay.
func endAtOnce(c net.Conn) {
	if t, ok := c.(*net.TCPConn); ok {
		_ = t.SetLinger(0)
	}
}

// CallFromOutside calls through the VPN and wants the site's own certificate:
// REALITY passes a stranger on to the site.
func (u *networkUsecase) CallFromOutside(ctx context.Context, to netip.AddrPort, site string) (homevpn.Outside, error) {
	from := u.vpnCaller(ctx)
	if from == nil || u.holdsAddr(ctx, to.Addr()) {
		return homevpn.OutsideUnknown, nil
	}
	errOther := errors.New("something else has this port")
	err := shakeHands(ctx, from.dial, to, &tls.Config{ServerName: site, NextProtos: []string{"h2", "http/1.1"},
		VerifyConnection: func(s tls.ConnectionState) error {
			if len(s.PeerCertificates) > 0 && s.PeerCertificates[0].VerifyHostname(site) == nil {
				return nil
			}
			return errOther
		}})
	var notTLS tls.RecordHeaderError
	switch {
	case err == nil:
		return homevpn.OutsideReached, nil
	case ctx.Err() != nil:
		return homevpn.OutsideUnknown, ctx.Err()
	case errors.Is(err, errOther), errors.As(err, &notTLS):
		return homevpn.OutsideNotReached, nil
	case !errors.Is(err, errNoConnect):
		// Somebody is there but the site isn't behind them right now
		return homevpn.OutsideUnknown, nil
	}
	logger.GetLogger().WithError(err).Info("[Lines] the call through the VPN did not arrive")
	// Before the port gets the blame: does the VPN carry anything right now?
	if !u.elsewhere(ctx, from, to.Addr()) {
		return homevpn.OutsideUnknown, ctx.Err()
	}
	return homevpn.OutsideNotReached, nil
}
