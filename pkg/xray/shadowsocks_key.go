package xray

import (
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"net/url"
	"strings"

	"github.com/google/uuid"
)

// ss2022KeyLen is the key size a 2022-blake3 method wants, 0 for older methods.
func ss2022KeyLen(method string) int {
	switch strings.ToLower(method) {
	case "2022-blake3-aes-128-gcm":
		return 16
	case "2022-blake3-aes-256-gcm", "2022-blake3-chacha20-poly1305":
		return 32
	}
	return 0
}

// ShadowsocksUserKey turns an account's id into the password its method takes.
// The 2022 methods want a base64 key of an exact size, and Xray refuses the
// whole config over a plain UUID.
func ShadowsocksUserKey(method, id string) string {
	n := ss2022KeyLen(method)
	if n == 0 {
		return id
	}
	if raw, err := base64.StdEncoding.DecodeString(id); err == nil && len(raw) == n {
		return id
	}
	if u, err := uuid.Parse(id); err == nil && n == len(u) {
		return base64.StdEncoding.EncodeToString(u[:])
	}
	sum := sha256.Sum256([]byte(id))
	return base64.StdEncoding.EncodeToString(sum[:n])
}

// generateShadowsocksLink builds an ss:// URI.
func generateShadowsocksLink(info *InboundInfo, id, host, port, remark string) string {
	method := info.SSMethod
	if method == "" {
		return ""
	}
	password := ShadowsocksUserKey(method, id)
	// 2022 AES servers tell users apart, so the client needs both keys.
	if strings.HasPrefix(strings.ToLower(method), "2022-blake3-aes-") && info.SSPassword != "" {
		password = info.SSPassword + ":" + password
	}
	// Encoded for the 2022 methods too: phone apps split a plain user part at
	// the first two colons and lose the second key.
	user := base64.RawURLEncoding.EncodeToString([]byte(method + ":" + password))
	return fmt.Sprintf("ss://%s@%s:%s#%s", user, host, port, url.PathEscape(remark))
}
