package domain

import (
	"context"
	"encoding/json"
	"net"
	"net/netip"
)

// What the job and the parts it is made of hand each other. The calls are in
// internal/homevpn/usecase/parts.go.

// DialFunc dials out over one line.
type DialFunc func(ctx context.Context, network, address string) (net.Conn, error)

// LineStatus is the home internet line as it is set up. InterfaceID is 0
// without one.
type LineStatus struct {
	InterfaceID uint
	Label       string
	IfName      string
	Address     netip.Addr // the router's own on this line
	Gateway     netip.Addr // the modem
	Outside     netip.Addr // what the internet sees, zero while unknown
	Up          bool
	Unknown     bool // not Up only because nobody looked yet, right after a start
	VPNUp       bool // the way out for foreign sites
}

// LinePick is a line, maybe before it is set up. InterfaceID 0 is the home
// internet line. Peer is the browser's address: its own port is left alone.
type LinePick struct {
	InterfaceID uint
	Peer        string
}

type PublicIPQuestion struct {
	Line    LinePick
	Outside uint // the port to call from, 0 for none
	Port    int
	Call    bool
}

// OnModem is how the port on the modem is. One that has to be opened by hand is
// no error.
type OnModem struct {
	OpenedBy OpenedBy
	Reason   ForwardReason // why by hand
	Name     string
	Outside  netip.Addr // as the modem says, zero when it doesn't
	Forward  Forward
}

// SiteQuery is a search for a site REALITY can pair with.
type SiteQuery struct {
	NodeID uint         // whose Xray will use it. That server looks
	Public netip.Addr   // its neighbours come first. Zero skips them
	Skip   []netip.Addr // this router's own and the modem's
	Keep   []string     // names in codes handed out, the site should answer them too
	More   bool         // look on after the first one, for a list to choose from
}

type Site struct {
	Name    string
	Dest    string // host:port that REALITY calls, an address when a scan found it
	FoundIn SiteFoundIn
	Ms      int
	Keeps   bool // it answers Keep too, so old codes go on working
}

// VPSAccess is one VPS and how to get in.
type VPSAccess struct {
	Address netip.Addr
	SSHPort int
	User    string
	HostKey string // pinned, empty the first time
	Login   Login
	Dial    DialFunc // over the home internet line
}

type VPSInstall struct {
	Access VPSAccess
	NodeID uint // its row exists already
	Port   int  // for people, opened in the VPS's firewall
}

// VPSInstalled is saved with the VPN server, so no login may be in it.
type VPSInstalled struct {
	Address   netip.Addr `json:"address"`
	SSHPort   int        `json:"ssh_port"`
	User      string     `json:"user"`
	HostKey   string     `json:"host_key"`
	NodeID    uint       `json:"node_id"`
	AgentPort int        `json:"agent_port"`
	// OwnAddrs is every public address the VPS had at the install, Address first.
	// All of them are closed to people.
	OwnAddrs []netip.Addr `json:"own_addrs,omitempty"`
	// Took is what has to be taken back, in the installer's own words.
	Took json.RawMessage `json:"took,omitempty"`
}

// VPSPart is a program of ours on the VPS.
type VPSPart string

const (
	PartXray  VPSPart = "xray"
	PartAgent VPSPart = "agent"
)

// VPSUpdate is a newer build than the one the VPS runs.
type VPSUpdate struct {
	Part VPSPart `json:"part"`
	From string  `json:"from"`
	To   string  `json:"to"`
	// Build is the agent's checksum: two builds can share a version.
	Build string `json:"build,omitempty"`
}

// Progress is told while a step works. Percent is -1 when it can't be known.
type Progress func(detail string, percent int)

type XrayRole string

const (
	XrayRouter XrayRole = "router"
	XrayVPS    XrayRole = "vps"
)

// XrayPart is what the built config of one node needs to know. It is asked for
// on every build and never stored in the node.
type XrayPart struct {
	Role        XrayRole
	InboundTags []string // the people's, two while the way changes
	TunnelTags  []string
	Site        string       // host:port, REALITY's stored dest
	TargetPort  int          // the loopback port that leads to Site, router only
	OwnAddrs    []netip.Addr // the server's public addresses, closed to people
}

// XraySource answers false for a node without the VPN server.
type XraySource interface {
	XrayPart(nodeID uint) (XrayPart, bool)
}
