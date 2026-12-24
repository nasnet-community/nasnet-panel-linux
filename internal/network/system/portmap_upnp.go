package system

import (
	"bytes"
	"encoding/xml"
	"fmt"
	"io"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	ssdpMulticast = "239.255.255.250:1900"
	stSSDPAll     = "ssdp:all"
	stIGD         = "urn:schemas-upnp-org:device:InternetGatewayDevice:1"
)

// Each search is sent on its own: some devices answer ssdp:all with only their
// first descriptor, and some answer only the search they were written for.
var ssdpSearches = []string{
	stSSDPAll,
	stIGD,
	"urn:schemas-upnp-org:service:WANIPConnection:1",
	"urn:schemas-upnp-org:service:WANPPPConnection:1",
	"upnp:rootdevice",
}

// The only services worth having. v2 resolves port conflicts itself with
// AddAnyPortMapping; PPP is what most DSL and fiber modems dial with. The
// dslforum names are the same service on older Huawei modems.
var upnpPreference = []string{
	"urn:schemas-upnp-org:service:WANIPConnection:2",
	"urn:schemas-upnp-org:service:WANIPConnection:1",
	"urn:schemas-upnp-org:service:WANPPPConnection:1",
	"urn:dslforum-org:service:WANIPConnection:1",
	"urn:dslforum-org:service:WANPPPConnection:1",
}

func ssdpSearchPacket(st string) []byte {
	return []byte("M-SEARCH * HTTP/1.1\r\n" +
		"HOST: " + ssdpMulticast + "\r\n" +
		"MAN: \"ssdp:discover\"\r\n" +
		"MX: 1\r\n" + // a modem may wait this long before it answers
		"ST: " + st + "\r\n\r\n")
}

type ssdpResponse struct {
	Location string
	Server   string
	USN      string
	ST       string
	// FromGateway: the answer came from the gateway itself, which outranks
	// whatever a random LAN box claims to be.
	FromGateway bool
}

// LooksLikeIGD keeps the description fetches off the TVs and media servers
// that also answer ssdp:all.
func (r ssdpResponse) LooksLikeIGD() bool {
	hay := r.USN + " " + r.ST + " " + r.Server
	for _, want := range []string{"InternetGatewayDevice", "WANConnectionDevice", "WANIPConnection", "WANPPPConnection"} {
		if strings.Contains(hay, want) {
			return true
		}
	}
	return false
}

// parseSSDPResponse reads an HTTP answer sent over UDP. By hand, because real
// devices forget the closing blank line and mangle headers we do not need.
func parseSSDPResponse(b []byte) (ssdpResponse, bool) {
	lines := strings.Split(string(b), "\n")
	status := strings.Fields(lines[0])
	if len(status) < 2 || !strings.HasPrefix(status[0], "HTTP/") || status[1] != "200" {
		return ssdpResponse{}, false
	}
	var r ssdpResponse
	for _, line := range lines[1:] {
		k, v, ok := strings.Cut(line, ":")
		if !ok {
			continue
		}
		v = strings.TrimSpace(v)
		switch strings.ToUpper(strings.TrimSpace(k)) {
		case "LOCATION":
			r.Location = v
		case "SERVER":
			r.Server = v
		case "USN":
			r.USN = v
		case "ST":
			r.ST = v
		}
	}
	return r, r.Location != ""
}

// newXMLDecoder reads what routers really send: other charsets, control
// characters in names, bare ampersands, tags left open. The fields we need are
// plain ASCII, so a byte lost in a device name costs nothing.
func newXMLDecoder(body []byte) *xml.Decoder {
	clean := bytes.Map(func(r rune) rune {
		switch {
		case r == utf8.RuneError:
			return '?'
		case r < ' ' && r != '\t' && r != '\n' && r != '\r':
			return -1
		}
		return r
	}, body)
	dec := xml.NewDecoder(bytes.NewReader(clean))
	dec.Strict = false
	dec.CharsetReader = func(_ string, in io.Reader) (io.Reader, error) { return in, nil }
	return dec
}

// igdDescription is the part of a device's own description we use.
type igdDescription struct {
	Model    string
	Services []UPnPServiceInfo
}

// parseIGD collects every service in the tree, in document order. Token by
// token, so a description cut short still gives what came before the cut.
func parseIGD(body []byte, base *url.URL, gateway netip.Addr) igdDescription {
	dec := newXMLDecoder(body)
	var text strings.Builder
	var svc UPnPServiceInfo
	var found []UPnPServiceInfo
	names := map[string]string{}
	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		switch t := tok.(type) {
		case xml.StartElement:
			text.Reset()
			if t.Name.Local == "service" {
				svc = UPnPServiceInfo{}
			}
		case xml.CharData:
			text.Write(t)
		case xml.EndElement:
			val := strings.TrimSpace(text.String())
			text.Reset()
			switch t.Name.Local {
			case "serviceType":
				svc.ServiceType = val
			case "controlURL":
				svc.ControlURL = val
			case "service":
				found = append(found, svc)
			case "URLBase", "manufacturer", "modelName", "friendlyName":
				// The first one is the root device's, the box itself.
				if names[t.Name.Local] == "" {
					names[t.Name.Local] = val
				}
			}
		}
	}
	// UPnP 1.0 descriptions may move their relative URLs with URLBase.
	if u, err := url.Parse(names["URLBase"]); err == nil && u.Host != "" {
		base = u
	}
	out := igdDescription{Model: igdModel(names)}
	for _, s := range found {
		ref, err := url.Parse(s.ControlURL)
		if err != nil || s.ControlURL == "" {
			continue
		}
		s.ControlURL = repointToGateway(base.ResolveReference(ref).String(), gateway)
		out.Services = append(out.Services, s)
	}
	return out
}

func igdModel(names map[string]string) string {
	maker, model := names["manufacturer"], names["modelName"]
	name := strings.TrimSpace(maker + " " + model)
	switch {
	case name == "":
		name = names["friendlyName"]
	case strings.HasPrefix(strings.ToLower(model), strings.ToLower(maker)):
		name = model
	}
	if r := []rune(name); len(r) > 60 {
		name = string(r[:60])
	}
	return name
}

// usableUPnPServices keeps the services that can map a port, best kind first.
// One modem often lists several, one per internet connection it could have.
func usableUPnPServices(svcs []UPnPServiceInfo) []UPnPServiceInfo {
	var out []UPnPServiceInfo
	for _, want := range upnpPreference {
		for _, s := range svcs {
			if strings.EqualFold(s.ServiceType, want) {
				out = append(out, s)
			}
		}
	}
	return out
}

func soapEnvelope(serviceType, action string, args [][2]string) []byte {
	var b strings.Builder
	b.WriteString(`<?xml version="1.0"?>` + "\n")
	b.WriteString(`<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" ` +
		`s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>`)
	fmt.Fprintf(&b, `<u:%s xmlns:u="%s">`, action, serviceType)
	for _, kv := range args {
		var esc bytes.Buffer
		_ = xml.EscapeText(&esc, []byte(kv[1]))
		fmt.Fprintf(&b, "<%s>%s</%s>", kv[0], esc.String(), kv[0])
	}
	fmt.Fprintf(&b, "</u:%s></s:Body></s:Envelope>", action)
	return []byte(b.String())
}

func soapActionHeader(serviceType, action string) string {
	return `"` + serviceType + "#" + action + `"`
}

// xmlText returns the text of the first element with that local name. SOAP
// replies vary too much across routers for strict structs to survive.
func xmlText(body []byte, local string) string {
	text, _ := xmlFind(body, local)
	return text
}

// xmlFind also says if the element was there at all: an empty answer and no
// answer mean different things. Case is ignored, NewUpTime is NewUptime.
func xmlFind(body []byte, local string) (string, bool) {
	dec := newXMLDecoder(body)
	depth := 0
	var text strings.Builder
	for {
		tok, err := dec.Token()
		if err != nil {
			return "", false
		}
		switch t := tok.(type) {
		case xml.StartElement:
			if depth > 0 || strings.EqualFold(t.Name.Local, local) {
				depth++
			}
		case xml.EndElement:
			if depth == 1 {
				return strings.TrimSpace(text.String()), true
			}
			if depth > 0 {
				depth--
			}
		case xml.CharData:
			if depth == 1 {
				text.Write(t)
			}
		}
	}
}

func soapFaultCode(body []byte) int {
	if !bytes.Contains(body, []byte("Fault")) {
		return 0
	}
	n, _ := strconv.Atoi(xmlText(body, "errorCode"))
	return n
}

// portMapDescription makes a name every router stores. Rule notes can be in any
// language, and some modems choke on anything but plain ASCII.
func portMapDescription(s string) string {
	s = strings.TrimSpace(strings.Map(func(r rune) rune {
		if r < ' ' || r > '~' || strings.ContainsRune("<>&\"'", r) {
			return -1
		}
		return r
	}, s))
	if s == "" || s == "nasnet:" {
		return "nasnet"
	}
	if len(s) > 40 {
		s = s[:40]
	}
	return s
}
