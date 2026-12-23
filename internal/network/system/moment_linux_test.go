package system

import (
	"testing"
	"time"
)

func TestNow_ReadsTheBootClock(t *testing.T) {
	a := Now()
	time.Sleep(20 * time.Millisecond)
	b := Now()
	if a.BootID == "" || a.BootID != b.BootID {
		t.Fatalf("boot %q, then %q", a.BootID, b.BootID)
	}
	if passed := b.Up - a.Up; a.Up <= 0 || passed < 20*time.Millisecond || passed > 5*time.Second {
		t.Errorf("up %v, then %v", a.Up, b.Up)
	}
}
