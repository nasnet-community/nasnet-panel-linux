package usecase

import (
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/events"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/geoip"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/nasnetapi"
)

const (
	listFromNasNet = "nasnet"
	listFromGitHub = "github"
)

// twoSources is NasNet and GitHub behind the one client that uses the VPN.
type twoSources struct {
	u                    *networkUsecase
	nasnet, github       func(w http.ResponseWriter, offset int)
	nasnetAsks, ghubAsks atomic.Int32
	vpnDown              atomic.Bool
	silent               string // this host never answers
}

func (s *twoSources) RoundTrip(r *http.Request) (*http.Response, error) {
	if s.vpnDown.Load() {
		return nil, &net.OpError{Op: "dial", Err: errors.New("network is unreachable")}
	}
	if r.URL.Host == s.silent {
		<-r.Context().Done()
		return nil, r.Context().Err()
	}
	w := httptest.NewRecorder()
	if r.URL.Host == nasnetapi.Host {
		s.nasnetAsks.Add(1)
		offset, _ := strconv.Atoi(r.URL.Query().Get("offset"))
		s.nasnet(w, offset)
	} else {
		if strings.Contains(r.URL.String(), testDeviceID) {
			return nil, errors.New("GitHub got the ID")
		}
		s.ghubAsks.Add(1)
		s.github(w, 0)
	}
	return w.Result(), nil
}

func apiList(second, total int) func(http.ResponseWriter, int) {
	return func(w http.ResponseWriter, offset int) {
		var ps []string
		for i := offset; i < min(offset+1000, total); i++ {
			ps = append(ps, fmt.Sprintf("198.%d.%d.%d/27", second+i/2048, i/8%256, i%8*32))
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"country": "IR", "source": "bgp", "total": total,
			"offset": offset, "updated_at": "2026-12-25", "prefixes": ps})
	}
}

func textList(second, total int) func(http.ResponseWriter, int) {
	return func(w http.ResponseWriter, _ int) {
		for i := range total {
			fmt.Fprintf(w, "198.%d.%d.%d/27\n", second+i/2048, i/8%256, i%8*32)
		}
	}
}

func answer(status int, body string) func(http.ResponseWriter, int) {
	return func(w http.ResponseWriter, _ int) {
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}
}

func newTwoSources(t *testing.T) *twoSources {
	t.Helper()
	// 2048 of these fit into 198.18, so each source has a /16 of its own
	s := &twoSources{u: newRangesUsecase(t, nil), nasnet: apiList(18, 2040), github: textList(19, 2040)}
	s.u.RangesClient = &http.Client{Transport: s}
	s.u.NasNetDeviceID = func() (string, error) { return testDeviceID, nil }
	_, err := s.u.domesticSets(t.Context())
	setsBuilt(t, err)
	return s
}

func (s *twoSources) inUse(t *testing.T) string {
	t.Helper()
	c, err := geoip.LoadCachedRanges(s.u.rangesCachePath())
	from := ""
	if err == nil && c != nil {
		if from = listFromGitHub; c.Source == nasnetapi.AddressesURL {
			from = listFromNasNet
		}
	}
	nasnet := s.u.IsDomesticAddr(t.Context(), netip.MustParseAddr("198.18.5.9"))
	github := s.u.IsDomesticAddr(t.Context(), netip.MustParseAddr("198.19.5.9"))
	if nasnet != (from == listFromNasNet) || github != (from == listFromGitHub) {
		t.Errorf("stored is %q, in use: nasnet %v, github %v", from, nasnet, github)
	}
	return from
}

func TestDomesticList_ComesFromNasNet(t *testing.T) {
	s := newTwoSources(t)
	if err := s.u.UpdateDomesticList(t.Context()); err != nil {
		t.Fatal(err)
	}
	if s.inUse(t) != listFromNasNet || s.nasnetAsks.Load() != 3 || s.ghubAsks.Load() != 0 {
		t.Errorf("%q after %d and %d requests", s.inUse(t), s.nasnetAsks.Load(), s.ghubAsks.Load())
	}
}

func TestDomesticList_FallsBackToGitHub(t *testing.T) {
	synctest.Test(t, testDomesticListFallsBackToGitHub)
}

func testDomesticListFallsBackToGitHub(t *testing.T) {
	page := func(good, bad func(http.ResponseWriter, int)) func(http.ResponseWriter, int) {
		return func(w http.ResponseWriter, offset int) {
			if offset == 0 {
				good(w, offset)
			} else {
				bad(w, offset)
			}
		}
	}
	full := apiList(18, 2040)
	for name, nasnet := range map[string]func(http.ResponseWriter, int){
		"a refusal":           answer(http.StatusForbidden, `{"error":"no"}`),
		"too often":           answer(http.StatusTooManyRequests, ""),
		"broken":              answer(http.StatusInternalServerError, "<html>"),
		"not JSON":            answer(http.StatusOK, "198.18.0.0/24\n"),
		"far too small":       apiList(18, 300),
		"too wide":            answer(http.StatusOK, `{"country":"IR","source":"bgp","total":1,"prefixes":["0.0.0.0/0"]}`),
		"too big":             answer(http.StatusOK, `{"country":"IR","source":"bgp","total":3,"prefixes":["100.0.0.0/9","101.0.0.0/9","102.0.0.0/9"]}`),
		"a page missing":      page(full, answer(http.StatusBadGateway, "")),
		"the same page again": page(full, func(w http.ResponseWriter, _ int) { full(w, 0) }),
		"a cut page":          page(full, func(w http.ResponseWriter, _ int) { apiList(18, 1500)(w, 1000) }),
	} {
		s := newTwoSources(t)
		s.nasnet = nasnet
		if err := s.u.RefreshDomesticRanges(t.Context()); err != nil {
			t.Errorf("%s: %v", name, err)
		}
		if got := s.inUse(t); got != listFromGitHub {
			t.Errorf("%s: the list is from %q", name, got)
		}
		// the hourly tries leave an API that said no alone, a person doesn't
		asks := s.nasnetAsks.Load()
		s.nasnet = full
		if err := s.u.RefreshDomesticRanges(t.Context()); err != nil || s.nasnetAsks.Load() != asks {
			t.Errorf("%s: asked again right away, %v", name, err)
		}
		if err := s.u.UpdateDomesticList(t.Context()); err != nil || s.inUse(t) != listFromNasNet {
			t.Errorf("%s: NasNet isn't first again, %v", name, err)
		}
	}
}

func TestDomesticList_WithoutASecretNasNetIsntAsked(t *testing.T) {
	s := newTwoSources(t)
	s.u.NasNetDeviceID = nil
	if err := s.u.UpdateDomesticList(t.Context()); err != nil || s.inUse(t) != listFromGitHub || s.nasnetAsks.Load() != 0 {
		t.Errorf("%q after %d requests, %v", s.inUse(t), s.nasnetAsks.Load(), err)
	}
}

func TestDomesticList_NoGoodSourceKeepsTheOldList(t *testing.T) {
	synctest.Test(t, testDomesticListNoGoodSourceKeepsTheOldList)
}

func testDomesticListNoGoodSourceKeepsTheOldList(t *testing.T) {
	s := newTwoSources(t)
	s.vpnDown.Store(true)
	if err := s.u.UpdateDomesticList(t.Context()); !errors.Is(err, errListDownload) || s.inUse(t) != "" {
		t.Errorf("without the VPN: %q, %v", s.inUse(t), err)
	}
	// it wasn't a refusal, so an hour later NasNet is first
	s.vpnDown.Store(false)
	if err := s.u.RefreshDomesticRanges(t.Context()); err != nil || s.inUse(t) != listFromNasNet {
		t.Errorf("with the VPN back: %q, %v", s.inUse(t), err)
	}
	s.nasnet, s.github = apiList(18, 20), textList(19, 20)
	if err := s.u.UpdateDomesticList(t.Context()); !errors.Is(err, errListBad) || s.inUse(t) != listFromNasNet {
		t.Errorf("two bad lists: %q, %v", s.inUse(t), err)
	}
	// without a client of its own it would leave by whatever way is open
	s.u.RangesClient = nil
	if _, err := s.u.rangesFromNasNet(t.Context(), 0); err == nil {
		t.Error("asked without the way through the VPN")
	}
}

func TestDomesticList_TheIDStaysInTheRequest(t *testing.T) {
	s := newTwoSources(t)
	s.nasnet = answer(http.StatusForbidden, `{"error":"unknown router `+testDeviceID+`"}`)
	s.github = answer(http.StatusBadGateway, testDeviceID)
	bus := events.NewEventBus()
	heard := bus.Subscribe("test")
	s.u.EventBus = bus
	var logged strings.Builder
	old := logger.GetLogger().Out
	logger.GetLogger().SetOutput(&logged)
	defer logger.GetLogger().SetOutput(old)

	err := s.u.RefreshDomesticRanges(t.Context())
	if err == nil {
		t.Fatal("no error")
	}
	s.u.emitRangesWarning(err)
	said := err.Error() + logged.String()
	select {
	case e := <-heard:
		said += fmt.Sprintf("%+v", e)
	case <-time.After(2 * time.Second):
		t.Error("no event")
	}
	v, _ := s.u.DomesticList(t.Context())
	page, _ := json.Marshal(v)
	if said += string(page); strings.Contains(said, testDeviceID) || !strings.Contains(said, "403") {
		t.Errorf("the ID is in it, or the reason isn't: %s", strings.ReplaceAll(said, testDeviceID, "(ID)"))
	}
}

// NasNet that never answers takes 90 seconds, and GitHub still has its turn.
func TestUpdateDomesticList_HasTimeForBoth(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := newTwoSources(t)
		s.silent = nasnetapi.Host
		start := time.Now()
		if err := s.u.UpdateDomesticList(t.Context()); err != nil || s.inUse(t) != listFromGitHub {
			t.Errorf("%q, %v", s.inUse(t), err)
		}
		if took := time.Since(start); took < 60*time.Second || took > nasnetListTime {
			t.Errorf("GitHub was asked after %s", took)
		}
		s.nasnet, s.silent = answer(http.StatusForbidden, ""), "github.com"
		start = time.Now()
		if err := s.u.UpdateDomesticList(t.Context()); !errors.Is(err, errListDownload) || time.Since(start) > listUpdateTime {
			t.Errorf("%v after %s", err, time.Since(start))
		}
	})
}
