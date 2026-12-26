// Package dnsforward carries the home's DNS questions to the servers somebody
// chose, in order and encrypted if asked. dnsmasq stays in front of it: the
// cache, the home's own names and the routing of domestic sites are its job.
//
// Every socket names its way out, a mark or a card. One without is refused, so
// no question can leave by a route nobody meant.
package dnsforward

import (
	"encoding/json"
	"fmt"
	"os"
)

// How a server is asked.
const (
	KindPlain = "plain"
	KindTLS   = "tls"
	KindHTTPS = "https"
)

// Via is the way out: the mark of a group, or one card.
type Via struct {
	Mark   uint32 `json:"mark,omitempty"`
	IfName string `json:"if_name,omitempty"`
}

// Server is one DNS server as the panel wrote it down.
type Server struct {
	// ID is how the panel spells it, and what the status names it by.
	ID   string `json:"id"`
	Kind string `json:"kind"`
	// Addrs are known addresses. Empty means Host has to be looked up first.
	Addrs []string `json:"addrs,omitempty"`
	Port  int      `json:"port"`
	Host  string   `json:"host,omitempty"`
	Path  string   `json:"path,omitempty"`
	// IfName pins this one server to a card, on top of the group's mark.
	IfName string `json:"if_name,omitempty"`
}

// Group is one list of servers behind one local address.
type Group struct {
	Name   string `json:"name"`
	Listen string `json:"listen"`
	Mark   uint32 `json:"mark"`
	// Probe is the name health is asked with. Never a name from the home.
	Probe   string   `json:"probe"`
	Servers []Server `json:"servers"`
}

// Finder looks up the names of encrypted servers. The name decides the way, as
// it does for every other name in the home.
type Finder struct {
	DomesticSuffixes []string `json:"domestic_suffixes"`
	Domestic         Path     `json:"domestic"`
	Foreign          Path     `json:"foreign"`
}

// Path is where the Finder asks, over plain DNS, inside that way.
type Path struct {
	Mark    uint32   `json:"mark"`
	Servers []string `json:"servers"`
}

type Config struct {
	Groups []Group `json:"groups"`
	Finder Finder  `json:"finder"`
}

func LoadConfig(path string) (Config, error) {
	var c Config
	b, err := os.ReadFile(path)
	if err != nil {
		return c, err
	}
	if err := json.Unmarshal(b, &c); err != nil {
		return c, fmt.Errorf("parse %s: %w", path, err)
	}
	return c, c.check()
}

func (c Config) check() error {
	if len(c.Groups) == 0 {
		return fmt.Errorf("no groups to serve")
	}
	for _, g := range c.Groups {
		if g.Mark == 0 {
			return fmt.Errorf("group %s has no way out", g.Name)
		}
		if len(g.Servers) == 0 {
			return fmt.Errorf("group %s has no servers", g.Name)
		}
	}
	return nil
}
