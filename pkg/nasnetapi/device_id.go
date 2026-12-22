package nasnetapi

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
)

// deviceIDPrefix marks a NasNet install; the MikroTik panel sends the same one.
const deviceIDPrefix = "6e6e7001-7631-6d6b"

// ErrNoSecret means the build carries no signing secret.
var ErrNoSecret = errors.New("this build can't get a NasNet VPN; install an official release")

var deviceIDForm = regexp.MustCompile("^" + deviceIDPrefix + "-[0-9a-f]{4}-[0-9a-f]{12}$")

// DeviceID is the signed ID the API knows a router by: six bytes of the
// machine's hash, and two of their HMAC in front.
func DeviceID(machineID, secret string) (string, error) {
	if secret == "" {
		return "", ErrNoSecret
	}
	if machineID == "" {
		return "", errors.New("this machine has no ID to sign")
	}
	sum := sha256.Sum256([]byte(machineID))
	machine := hex.EncodeToString(sum[:6])
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(machine))
	return fmt.Sprintf("%s-%x-%s", deviceIDPrefix, mac.Sum(nil)[:2], machine), nil
}

// ValidDeviceID checks the shape only; the signature is the API's to check.
func ValidDeviceID(id string) bool { return deviceIDForm.MatchString(id) }
