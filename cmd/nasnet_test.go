package cmd

import (
	"errors"
	"testing"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/nasnetapi"
)

func TestNasNetDeviceID(t *testing.T) {
	machine := func() (string, error) { return "0123456789abcdef0123456789abcdef", nil }
	const override = "6e6e7001-7631-6d6b-abcd-aaaabbbbcccc"

	if id, err := nasnetDeviceID("", "", machine); !errors.Is(err, nasnetapi.ErrNoSecret) || id != "" {
		t.Errorf("a build with no secret gave %q, %v", id, err)
	}
	if id, err := nasnetDeviceID("", "made-up-secret", machine); err != nil || !nasnetapi.ValidDeviceID(id) {
		t.Errorf("got %q, %v", id, err)
	}
	if id, err := nasnetDeviceID(override, "", machine); err != nil || id != override {
		t.Errorf("the override gave %q, %v", id, err)
	}
	if id, err := nasnetDeviceID("my-router", "made-up-secret", machine); err == nil {
		t.Errorf("a malformed override gave %q", id)
	}
}

// Source builds have to work, and to say what they can't do.
func TestRouterKeySecret_IsNotInTheSource(t *testing.T) {
	if RouterKeySecret != "" {
		t.Error("a signing secret is committed")
	}
}
