package dnsforward

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"time"

	"golang.org/x/net/dns/dnsmessage"
)

// Reply is one question's outcome, for the test button.
type Reply struct {
	OK bool `json:"ok"`
	// Code is "ok", "no_name", "no_address" or why it failed.
	Code  string   `json:"code"`
	Addrs []string `json:"addrs"`
	Ms    int      `json:"ms"`
}

// Asker asks single servers over a named way, outside the service.
type Asker struct {
	Finder Finder
	Dial   DialFunc
}

// Ask puts one question to one server.
func (a Asker) Ask(ctx context.Context, s Server, mark uint32, name string) Reply {
	dial := a.Dial
	if dial == nil {
		dial = Dial
	}
	up := newUpstream(s, mark, dial, newFinder(a.Finder, dial, "").find)
	defer up.drop()
	return reply(ctx, up, name)
}

// AskLocal asks a resolver on this very box, the way a device at home does.
func AskLocal(ctx context.Context, ip, name string) Reply {
	up := newUpstream(Server{Kind: KindPlain, Addrs: []string{ip}, Port: 53}, 0,
		func(ctx context.Context, network, addr string, _ Via) (net.Conn, error) {
			var d net.Dialer
			return d.DialContext(ctx, network, addr)
		}, nil)
	return reply(ctx, up, name)
}

func reply(ctx context.Context, up *upstream, name string) Reply {
	out := Reply{Addrs: []string{}}
	q, err := question(name, dnsmessage.TypeA)
	if err != nil {
		out.Code = WhyBroken
		return out
	}
	begin := time.Now()
	r, err := up.exchange(ctx, q)
	out.Ms = int(time.Since(begin).Milliseconds())
	if err != nil {
		out.Code = why(err)
		return out
	}
	switch rcode(r) {
	case dnsmessage.RCodeSuccess:
	case dnsmessage.RCodeNameError:
		out.OK, out.Code = true, "no_name"
		return out
	case dnsmessage.RCodeRefused:
		out.Code = WhyRefused
		return out
	default:
		out.Code = WhyBroken
		return out
	}
	addrs, err := addresses(r)
	if err != nil {
		out.Code = WhyBroken
		return out
	}
	for _, x := range addrs {
		out.Addrs = append(out.Addrs, x.String())
	}
	out.OK, out.Code = true, "ok"
	if len(out.Addrs) == 0 {
		out.Code = "no_address"
	}
	return out
}

// ReadStatus asks the running service how its servers do.
func ReadStatus(ctx context.Context, socket string) (map[string][]State, error) {
	c := http.Client{Timeout: 2 * time.Second, Transport: &http.Transport{
		DisableKeepAlives: true,
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			var d net.Dialer
			return d.DialContext(ctx, "unix", socket)
		}}}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://nasnet-dns/", nil)
	if err != nil {
		return nil, err
	}
	resp, err := c.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	out := map[string][]State{}
	return out, json.NewDecoder(resp.Body).Decode(&out)
}
