package system

import (
	"errors"
	"os"
	"testing"
	"time"
)

func TestMarker_RoundTripAndAbsence(t *testing.T) {
	p := tmpPaths(t)

	got, err := ReadMarker(p)
	if err != nil {
		t.Fatalf("ReadMarker with no marker: %v", err)
	}
	if got != nil {
		t.Fatal("ReadMarker invented a marker")
	}

	m := Marker{PlanID: 7, Snapshot: "/var/lib/nasnet/snap-7.json",
		DeadlineUnix: time.Now().Add(ConfirmWindow).Unix()}
	if err := WriteMarker(p, m); err != nil {
		t.Fatal(err)
	}
	back, err := ReadMarker(p)
	if err != nil || back == nil {
		t.Fatalf("ReadMarker after write: %v %v", back, err)
	}
	if back.PlanID != 7 || back.Snapshot != m.Snapshot || back.DeadlineUnix != m.DeadlineUnix {
		t.Errorf("marker changed across the round trip: %+v", back)
	}

	if err := DeleteMarker(p); err != nil {
		t.Fatal(err)
	}
	if err := DeleteMarker(p); err != nil {
		t.Errorf("deleting an absent marker must succeed: %v", err)
	}
	if _, err := os.Stat(MarkerPath(p)); !os.IsNotExist(err) {
		t.Error("marker survived deletion")
	}
}

// 90s survives a DHCP renewal plus a browser reconnect.
func TestConfirmWindow(t *testing.T) {
	if ConfirmWindow != 90*time.Second {
		t.Errorf("ConfirmWindow = %v, want 90s", ConfirmWindow)
	}
}

func TestMarker_Expired(t *testing.T) {
	now := time.Unix(1_800_000_000, 0)
	future := Marker{DeadlineUnix: now.Add(time.Minute).Unix()}
	past := Marker{DeadlineUnix: now.Add(-time.Second).Unix()}
	if future.Expired(Moment{Wall: now}) {
		t.Error("a future deadline reported expired")
	}
	if !past.Expired(Moment{Wall: now}) {
		t.Error("a past deadline reported unexpired")
	}
}

// Without a clock battery the time can jump by years in the middle of the window.
func TestMarker_AClockStepChangesNothing(t *testing.T) {
	began := Moment{Wall: time.Unix(1_000_000, 0), BootID: "one", Up: time.Minute}
	var m Marker
	m.start(began, SetupWindow)
	for name, wall := range map[string]time.Time{
		"forward": began.Wall.AddDate(40, 0, 0), "back": began.Wall.Add(-240 * time.Hour),
	} {
		at := Moment{Wall: wall, BootID: "one", Up: began.Up + time.Minute}
		if m.Expired(at) || m.SecondsLeft(at) != 120 {
			t.Errorf("%s: %d seconds left, want 120", name, m.SecondsLeft(at))
		}
		if got := m.Deadline(at); got != wall.Add(2*time.Minute).Unix() {
			t.Errorf("%s: the page counts to %d", name, got)
		}
		at.Up = began.Up + SetupWindow
		if !m.Expired(at) || m.SecondsLeft(at) != 0 {
			t.Errorf("%s: still open after the window", name)
		}
	}
}

// The end the page shows must not wobble by a second between two answers.
func TestMarker_TheDeadlineStandsStill(t *testing.T) {
	at := Moment{Wall: time.Unix(1_800_000_000, 999_000_000), BootID: "one", Up: time.Minute}
	var m Marker
	m.start(at, ConfirmWindow)
	for range 90 {
		if got := m.Deadline(at); got != m.DeadlineUnix {
			t.Fatalf("moved from %d to %d", m.DeadlineUnix, got)
		}
		at.Wall, at.Up = at.Wall.Add(time.Second+3*time.Millisecond), at.Up+time.Second
	}
}

func TestMarker_AfterARestart(t *testing.T) {
	var m Marker
	m.start(Moment{Wall: time.Unix(1_800_000_000, 0), BootID: "one", Up: time.Hour}, SetupWindow)
	// The clock starts in the past or years ahead: neither says anything.
	for _, wall := range []int64{0, 1_800_000_010, 4_000_000_000} {
		up := func(d time.Duration) Moment { return Moment{Wall: time.Unix(wall, 0), BootID: "two", Up: d} }
		if m.Expired(up(20 * time.Second)) {
			t.Errorf("clock %d: gone before the panel could answer", wall)
		}
		if !m.Expired(up(panelStartWait + SetupWindow)) {
			t.Errorf("clock %d: a panel that never starts keeps it forever", wall)
		}
	}
	half := m
	half.Working = true
	if !half.Expired(Moment{BootID: "two", Up: time.Second}) {
		t.Error("half a change waits for someone to keep it")
	}
}

func TestReadMarker_SaysWhenItIsBroken(t *testing.T) {
	p := tmpPaths(t)
	for _, body := range []string{"", "{\"plan_id\":", "\x00\x00\x00"} {
		if err := os.WriteFile(MarkerPath(p), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		if m, err := ReadMarker(p); m != nil || !errors.Is(err, ErrMarkerBroken) {
			t.Errorf("%q: %+v %v", body, m, err)
		}
	}
}

// Miss a table and a revert leaves a stale default inside it.
func TestSnapshotCoversEveryUplinkTable(t *testing.T) {
	have := map[int]bool{}
	for _, tb := range tablesToSnapshot {
		have[tb] = true
	}
	for _, want := range []int{201, 211, 212, 213, 202, 204, 205, 206, WGTable, 207, 208, 209, 210} {
		if !have[want] {
			t.Errorf("table %d is not snapshotted", want)
		}
	}
}
