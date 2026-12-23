package unit

import (
	"errors"
	"testing"
)

func TestStartGetsPastTheStartLimit(t *testing.T) {
	retryWait = 0
	starts, refuse := 0, false
	run := func(args ...string) ([]byte, error) {
		if args[len(args)-1] != "xray" {
			t.Fatalf("systemctl %v is not about xray", args)
		}
		if args[0] == "reset-failed" {
			starts = 0
			return nil, nil
		}
		if starts++; starts > 5 || refuse {
			refuse = false
			return []byte("start request repeated too quickly"), errors.New("exit status 1")
		}
		return nil, nil
	}
	for i := range 12 {
		if out, err := Start(run, "xray"); err != nil {
			t.Fatalf("restart %d: %s: %v", i+1, out, err)
		}
	}
	refuse = true
	if out, err := Start(run, "xray"); err != nil {
		t.Fatalf("a refused start wasn't tried again: %s: %v", out, err)
	}
}
