package cmd

import (
	"errors"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/nasnetapi"
)

// RouterKeySecret signs this machine's NasNet device ID. Release builds set it
// with -ldflags; without it the panel runs but can't get a NasNet VPN.
var RouterKeySecret = ""

// nasnetDeviceID prefers override, which only exists for testing.
func nasnetDeviceID(override, secret string, machineID func() (string, error)) (string, error) {
	if override != "" {
		if !nasnetapi.ValidDeviceID(override) {
			return "", errors.New("NASNET_DEVICE_ID is not a NasNet device ID")
		}
		return override, nil
	}
	if secret == "" {
		return "", nasnetapi.ErrNoSecret
	}
	id, err := machineID()
	if err != nil {
		return "", err
	}
	return nasnetapi.DeviceID(id, secret)
}
