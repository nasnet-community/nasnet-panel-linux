package usecase

import (
	"errors"
	"net/netip"
	"testing"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/homevpntest"
)

func TestFirstLine(t *testing.T) {
	gone := domain.LineStatus{}
	quiet := domain.LineStatus{Address: homevpntest.LineAddr}
	up := domain.LineStatus{Address: homevpntest.LineAddr, Up: true}
	odd := domain.LineStatus{Address: netip.Addr{}, Up: true}
	for _, c := range []struct {
		name   string
		looks  []domain.LineStatus // the last one ends it
		missed bool
		came   int // the look since when it is there
	}{
		{name: "there from the start", looks: []domain.LineStatus{up}},
		{name: "not asked yet", looks: []domain.LineStatus{quiet, up}},
		{name: "no address yet", looks: []domain.LineStatus{gone, up, up}, missed: true, came: 1},
		{name: "a modem without internet", looks: []domain.LineStatus{quiet, quiet, quiet, up, up}, missed: true, came: 3},
		{name: "answers once", looks: []domain.LineStatus{gone, up, quiet, up, gone, up, up}, missed: true, came: 5},
		{name: "up without an address", looks: []domain.LineStatus{odd, odd, up, up}, missed: true, came: 2},
	} {
		var f firstLine
		for i, l := range c.looks {
			if over := f.see(l, testNow.Add(time.Duration(i)*time.Second)); over != (i == len(c.looks)-1) {
				t.Errorf("%s: look %d: over is %v", c.name, i, over)
			}
		}
		if f.missed != c.missed || c.missed && !f.cameAt.Equal(testNow.Add(time.Duration(c.came)*time.Second)) {
			t.Errorf("%s: %+v", c.name, f)
		}
	}
}

func (w *world) restarts() (n int) {
	for _, c := range w.history() {
		if c == "RestartXray 1" {
			n++
		}
	}
	return n
}

// The panel starts while the line is down, and the line comes a minute later.
func TestXrayStartedBeforeTheLine(t *testing.T) {
	for _, c := range []struct {
		name   string
		way    domain.Way
		change func(w *world, p *panel) // while the line is still down
		want   int
	}{
		{name: "public address", way: domain.WayPublicIP, want: 1},
		{name: "the restart fails once", way: domain.WayPublicIP, change: func(w *world, _ *panel) { w.fail("RestartXray", errors.New("boom")) }, want: 2},
		{name: "it was restarted since", way: domain.WayPublicIP, change: func(w *world, _ *panel) {
			w.mu.Lock()
			defer w.mu.Unlock()
			w.xrayAt = w.now.Add(2 * time.Minute)
		}},
		{name: "somebody stopped Xray", way: domain.WayPublicIP, change: func(w *world, _ *panel) {
			w.mu.Lock()
			defer w.mu.Unlock()
			w.xrayStopped = true
		}},
		{name: "switched off by then", way: domain.WayPublicIP, change: func(_ *world, p *panel) {
			if _, err := p.TurnOn(t.Context(), false); err != nil {
				t.Fatal(err)
			}
		}},
		{name: "over a VPS", way: domain.WayVPS},
	} {
		w, p := setUp(t, c.way)
		p.stop()
		w.Home.SetLine(domain.LineStatus{InterfaceID: 3})
		p = w.boot()
		p.waits.line = time.Millisecond
		p.start()
		time.Sleep(20 * time.Millisecond)
		if c.change != nil {
			c.change(w, p)
		}
		if w.restarts() != 0 {
			t.Fatalf("%s: restarted without the line", c.name)
		}
		w.later(time.Minute)
		there := domain.LineStatus{InterfaceID: 3, Address: homevpntest.LineAddr, Up: true}
		w.Home.SetLine(there)
		if c.want > 0 {
			p.until("Xray was restarted", func() bool { return w.restarts() == c.want })
		}
		for _, l := range []domain.LineStatus{there, {InterfaceID: 3}, there} {
			w.Home.SetLine(l)
			time.Sleep(10 * time.Millisecond)
		}
		if got := w.restarts(); got != c.want {
			t.Errorf("%s: %d restarts, want %d", c.name, got, c.want)
		}
	}
}

func TestXrayStartedWithTheLine(t *testing.T) {
	w, p := setUp(t, domain.WayPublicIP)
	p.stop()
	p = w.boot()
	p.waits.line = time.Millisecond
	p.start()
	time.Sleep(20 * time.Millisecond)
	line := w.Home.Line
	for _, l := range []domain.LineStatus{{InterfaceID: 3}, line} {
		w.Home.SetLine(l)
		time.Sleep(10 * time.Millisecond)
	}
	if w.restarts() != 0 {
		t.Error("restarted for a line that was there")
	}
}
