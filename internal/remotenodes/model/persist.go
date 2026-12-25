// SPDX-License-Identifier: AGPL-3.0-or-later

package model

import (
	"encoding/json"
	"errors"
	"fmt"
)

// Encode is the file's form of s: indented, with empty lists written as []
// rather than null.
func Encode(s State) ([]byte, error) {
	if s.Nodes == nil {
		s.Nodes = []Node{}
	}
	if s.Subscriptions == nil {
		s.Subscriptions = []Subscription{}
	}
	if s.Enablements == nil {
		s.Enablements = []Enablement{}
	}
	if s.LocalClients == nil {
		s.LocalClients = []LocalClient{}
	}
	if s.Outbounds == nil {
		s.Outbounds = []Outbound{}
	}
	b, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return nil, err
	}
	return append(b, '\n'), nil
}

// Decode reads what Encode wrote, by this release or an older one. ErrNewer
// means a newer release wrote it;
// any other error means the contents can't be used as they are. An install
// the file holds as running comes back as an unfinished one: whatever ran it
// is gone.
// sourceOf is how a target from before version 4 was chosen, as well as can
// be told: one of the old foreign defaults was the plugin's, any other a
// person's.
func sourceOf(target, source string) string {
	switch {
	case target == "" || source != "":
		return source
	case IsLegacyTarget(target):
		return TargetLegacy
	}
	return TargetTyped
}

func Decode(b []byte) (State, error) {
	// the version first: a newer file may differ in ways the full decode would trip on
	var head struct {
		Version int `json:"version"`
	}
	if err := json.Unmarshal(b, &head); err != nil {
		return State{}, fmt.Errorf("unreadable state: %w", err)
	}
	switch {
	case head.Version > SchemaVersion:
		return State{}, fmt.Errorf("%w: the file is version %d and this build reads up to %d", ErrNewer, head.Version, SchemaVersion)
	case head.Version < 1:
		return State{}, errors.New("unreadable state: the file has no version")
	}
	var s State
	if err := json.Unmarshal(b, &s); err != nil {
		return State{}, fmt.Errorf("unreadable state: %w", err)
	}
	// An older file lacks only what later versions added, and the zero value
	// of each addition is what it meant: the router's entry off, no outbounds
	// and every route the VPN. The outbounds' counter is the one that has to
	// start somewhere.
	if head.Version < 3 && s.NextOutboundID == 0 {
		s.NextOutboundID = 1
	}
	// Nodes from before version 4 never said how their target was chosen. One
	// of the foreign sites the plugin used to choose was its choice; any
	// other, a person's.
	if head.Version < 4 {
		for i := range s.Nodes {
			n := &s.Nodes[i]
			n.RealitySource = sourceOf(n.RealityTarget, n.RealitySource)
		}
		s.Local.RealitySource = sourceOf(s.Local.RealityTarget, s.Local.RealitySource)
	}
	// Before version 5 the entry's links carried the router's IP Cloud name
	// unless one was set by hand. They still work while IP Cloud does, and the
	// page asks for them to be shared again.
	if head.Version < 5 && s.Local.Host == "" && len(s.LocalClients) > 0 {
		s.Local.OldHost = OldHostDDNS
	}
	for i := range s.Nodes {
		if len(s.Nodes[i].RealityKeptNames) == 0 {
			s.Nodes[i].RealityKeptNames = nil
		}
	}
	if len(s.Local.RealityKeptNames) == 0 {
		s.Local.RealityKeptNames = nil
	}
	s.Version = SchemaVersion
	// as a state that never had one, which is what the file's [] stands for
	if len(s.LocalClients) == 0 {
		s.LocalClients = nil
	}
	if len(s.Outbounds) == 0 {
		s.Outbounds = nil
	}
	for i := range s.Outbounds {
		if len(s.Outbounds[i].Settings.ALPN) == 0 {
			s.Outbounds[i].Settings.ALPN = nil
		}
	}
	if err := s.Validate(); err != nil {
		return State{}, err
	}
	s.settleInstalls()
	return s, nil
}
