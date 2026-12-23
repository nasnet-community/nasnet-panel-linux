package system

import "testing"

func TestBootTime(t *testing.T) {
	stat := "cpu  1 2 3\nintr 5\nctxt 9\nbtime 1797900000\nprocesses 12\n"
	if got := bootTime(stat); got.Unix() != 1797900000 {
		t.Errorf("boot = %v", got)
	}
	if got := bootTime("cpu 1 2 3\n"); !got.IsZero() {
		t.Errorf("boot = %v with nothing to read", got)
	}
}
