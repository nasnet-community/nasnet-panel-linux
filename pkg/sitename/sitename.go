// SPDX-License-Identifier: AGPL-3.0-or-later

// Package sitename says what a host name looks like to someone watching
// traffic: a site's own name, some other name under a site, or a machine's.
// The node's scan for REALITY targets and the hub that picks among them share
// it.
package sitename

import (
	"regexp"
	"strings"

	"golang.org/x/net/publicsuffix"
)

// The classes, best first. People browse sites; a hosting server's own name
// (server30e.irwebspace.com) is a valid target but an odd thing to visit.
const (
	Site      = iota // a site's own name: example.ir or www.example.ir
	Subdomain        // some other name under a site: api.example.ir
	Server           // a machine's name: cp12.host.com, server.example.ir
)

var (
	// serverLabel is a first label that names a machine rather than a site.
	serverLabel = regexp.MustCompile(`^(server|srv|cp|host|hosting|panel|ns|vps|vds|box|node|web|s|mx|smtp|ftp|db|dns|cloud|di)[0-9]*[a-z]?[0-9]*$`)
	// numbered is a label of digits and dashes, such as an address written out
	// (185-94-96-186.plesk.page, where plesk.page is a public suffix).
	numbered = regexp.MustCompile(`^[0-9-]+$`)
)

// Class is which of the classes above a name is in.
func Class(name string) int {
	name = strings.ToLower(strings.TrimSuffix(name, "."))
	site, err := publicsuffix.EffectiveTLDPlusOne(name)
	if err != nil {
		return Server
	}
	first, _, _ := strings.Cut(name, ".")
	switch {
	case numbered.MatchString(first):
		return Server
	case name == site || name == "www."+site:
		return Site
	case serverLabel.MatchString(first):
		return Server
	}
	return Subdomain
}
