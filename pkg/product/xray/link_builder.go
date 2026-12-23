package xray

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/url"
	"slices"
	"strings"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/product"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/xray"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/xray/link"
)

// Link is the only place a link is made: for a person's list and page, the bot,
// the owner, the setup and the bridge of a reverse tunnel. A template wins, and
// what it leaves out comes from the connection.
func Link(detail product.InboundDetail, name string) (string, error) {
	info := BuildInboundInfo(&detail)
	if detail.LinkFormat == "" {
		return xray.GenerateConfigLink(info, detail.ConfigID, detail.NodeIP, name)
	}
	made := NewLinkBuilder().BuildLinkWithFallback(detail.LinkFormat, detail.ConfigID, detail.NodeIP, detail.PublicPort, name)
	return enrichLinkWithInboundInfo(made, info), nil
}

// LinkBuilder provides methods for parsing and generating VPN config links
type LinkBuilder struct{}

// NewLinkBuilder creates a new link builder
func NewLinkBuilder() *LinkBuilder {
	return &LinkBuilder{}
}

// BuildVlessLink puts a person and a name in a VLESS template link
func (lb *LinkBuilder) BuildVlessLink(templateLink, uuid, remark string) (string, error) {
	return fillTemplate(templateLink, uuid, remark, true)
}

// fillTemplate edits a template link in place: whatever else is in it is
// somebody's own setting, and stays as it was written.
func fillTemplate(templateLink, uuid, remark string, fingerprint bool) (string, error) {
	u, err := url.Parse(strings.TrimSpace(templateLink))
	if err != nil {
		return "", fmt.Errorf("failed to parse template: %w", err)
	}
	if u.Scheme == "" || u.Host == "" {
		return "", fmt.Errorf("template is not a link")
	}
	u.User = url.User(uuid)
	if remark != "" {
		u.Fragment, u.RawFragment = remark, url.PathEscape(remark)
	}
	q := query(u.RawQuery)
	// Templates without fp= always came back with this one.
	if s := q.get("security"); fingerprint && (s == "tls" || s == "reality") {
		q.fill("fp", "chrome")
	}
	u.RawQuery = string(q)
	return u.String(), nil
}

// query is the part of a link after the "?", edited one value at a time.
// url.Values would drop or rewrite what it doesn't understand.
type query string

func (q query) find(key string) (parts []string, at int) {
	if q == "" {
		return nil, -1
	}
	parts = strings.Split(string(q), "&")
	return parts, slices.IndexFunc(parts, func(part string) bool {
		name, _, _ := strings.Cut(part, "=")
		return name == key
	})
}

func (q query) get(key string) string {
	parts, at := q.find(key)
	if at < 0 {
		return ""
	}
	_, value, _ := strings.Cut(parts[at], "=")
	if plain, err := url.QueryUnescape(value); err == nil {
		return plain
	}
	return value
}

// set changes a value where it stands, or adds it at the end. "" takes it out.
func (q *query) set(key, value string) {
	parts, at := q.find(key)
	switch pair := key + "=" + url.QueryEscape(value); {
	case value == "" && at >= 0:
		parts = slices.Delete(parts, at, at+1)
	case value == "":
	case at >= 0:
		parts[at] = pair
	default:
		parts = append(parts, pair)
	}
	*q = query(strings.Join(parts, "&"))
}

// fill is set for what isn't there yet.
func (q *query) fill(key, value string) {
	if value != "" && q.get(key) == "" {
		q.set(key, value)
	}
}

// BuildVmessLink parses a template VMess link and regenerates it with new credentials.
//
// The payload is rebuilt by hand rather than round-tripped through Parse/Generate
// so that template fields we don't model (or don't recognise) survive untouched —
// only "id" and "ps" are overwritten. Parse is still called first, to reject
// malformed templates before we edit them.
func (lb *LinkBuilder) BuildVmessLink(templateLink, uuid, remark string) (string, error) {
	if _, err := link.Parse(templateLink); err != nil {
		return "", fmt.Errorf("failed to parse vmess template: %w", err)
	}

	payload := strings.TrimPrefix(templateLink, "vmess://")
	decoded, err := decodeBase64Permissive(payload)
	if err != nil {
		return "", fmt.Errorf("failed to decode vmess payload: %w", err)
	}

	var obj map[string]interface{}
	if err := json.Unmarshal(decoded, &obj); err != nil {
		return "", fmt.Errorf("failed to parse vmess json: %w", err)
	}
	obj["id"] = uuid
	obj["ps"] = remark

	out, err := json.Marshal(obj)
	if err != nil {
		return "", fmt.Errorf("failed to encode vmess json: %w", err)
	}
	return "vmess://" + base64.StdEncoding.EncodeToString(out), nil
}

// decodeBase64Permissive tries the encodings vmess templates can be produced
// with: std / raw-std / url / raw-url. Returns the first successful decode.
func decodeBase64Permissive(s string) ([]byte, error) {
	for _, dec := range []func(string) ([]byte, error){
		base64.StdEncoding.DecodeString,
		base64.RawStdEncoding.DecodeString,
		base64.URLEncoding.DecodeString,
		base64.RawURLEncoding.DecodeString,
	} {
		if b, err := dec(s); err == nil {
			return b, nil
		}
	}
	return nil, fmt.Errorf("invalid base64 payload")
}

// BuildTrojanLink puts a person and a name in a Trojan template link
func (lb *LinkBuilder) BuildTrojanLink(templateLink, uuid, remark string) (string, error) {
	return fillTemplate(templateLink, uuid, remark, true)
}

// BuildLink detects protocol and builds the appropriate link
func (lb *LinkBuilder) BuildLink(templateLink, uuid, remark string) (string, error) {
	if templateLink == "" {
		return "", fmt.Errorf("empty template link")
	}

	// Detect protocol from scheme
	uri, err := url.Parse(templateLink)
	if err != nil {
		return "", fmt.Errorf("failed to parse link URL: %w", err)
	}

	switch strings.ToLower(uri.Scheme) {
	case "vless":
		return lb.BuildVlessLink(templateLink, uuid, remark)
	case "vmess":
		return lb.BuildVmessLink(templateLink, uuid, remark)
	case "trojan":
		return lb.BuildTrojanLink(templateLink, uuid, remark)
	case "hysteria2", "hysteria":
		return lb.BuildHysteria2Link(templateLink, uuid, remark)
	default:
		return "", fmt.Errorf("unsupported protocol: %s", uri.Scheme)
	}
}

// BuildHysteria2Link puts a person and a name in a hysteria2 template link
func (lb *LinkBuilder) BuildHysteria2Link(templateLink, uuid, remark string) (string, error) {
	return fillTemplate(templateLink, uuid, remark, false)
}

// BuildLinkWithFallback fills in the placeholders, and then the person and the
// name if the template is a link we can parse.
func (lb *LinkBuilder) BuildLinkWithFallback(templateLink, uuid, host string, port int, remark string) string {
	if templateLink == "" {
		return ""
	}

	// Pre-replace placeholders so the parser sees a valid UUID and {name}
	// doesn't survive literal into the output.
	preprocessed := strings.NewReplacer(
		"{uuid}", uuid,
		"{email}", "", // the panel's own name for the person, and links are public
		"[{host}]", xray.URLHost(host),
		"{host}", xray.URLHost(host),
		"{port}", fmt.Sprintf("%d", port),
		"{name}", url.PathEscape(remark),
	).Replace(templateLink)

	// Try a structured parse/regenerate with the preprocessed link
	built, err := lb.BuildLink(preprocessed, uuid, remark)
	if err == nil && built != "" {
		return built
	}

	// Fallback to simple placeholder replacement (already done above, so just return)
	return preprocessed
}
