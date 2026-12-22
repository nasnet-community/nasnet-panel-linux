package nasnetapi

import (
	"errors"
	"testing"
)

const testMachine = "0123456789abcdef0123456789abcdef/4c4c4544-0000-1000-8000-000000000001"

// The value was computed apart from this code: the API checks the same bytes.
func TestDeviceID_MatchesTheKnownForm(t *testing.T) {
	got, err := DeviceID(testMachine, "made-up-secret")
	if err != nil {
		t.Fatal(err)
	}
	if want := "6e6e7001-7631-6d6b-b87a-a6641e15a415"; got != want {
		t.Errorf("id = %s, want %s", got, want)
	}
	if !ValidDeviceID(got) {
		t.Error("our own ID reads as invalid")
	}
}

func TestDeviceID_RefusesToGoUnsigned(t *testing.T) {
	if id, err := DeviceID(testMachine, ""); !errors.Is(err, ErrNoSecret) || id != "" {
		t.Errorf("got %q, %v", id, err)
	}
	if id, err := DeviceID("", "made-up-secret"); err == nil || id != "" {
		t.Errorf("signed a machine with no ID: %q", id)
	}
}

func TestValidDeviceID(t *testing.T) {
	for id, want := range map[string]bool{
		"6e6e7001-7631-6d6b-abcd-aaaabbbbcccc": true,
		"":                                     false,
		"6e6e7001-7631-6d6b-abcd-aaaabbbbcc":   false,
		"00000000-7631-6d6b-abcd-aaaabbbbcccc": false,
	} {
		if ValidDeviceID(id) != want {
			t.Errorf("ValidDeviceID(%q) = %v", id, !want)
		}
	}
}
