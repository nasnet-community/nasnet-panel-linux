package usecase

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"slices"
	"strconv"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	nodeUC "github.com/nasnet-community/nasnet-panel-linux/internal/node/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/xray"
)

const (
	// connectionName is what people see in their app, after the server's name.
	connectionName = "VPN server"
	// maxSites is how many names a connection answers to: old codes carry the old one.
	maxSites = 8
	// The loopback port that leads to the site. Below the ports the system hands
	// out by itself.
	firstTarget, lastTarget = 21443, 21542
)

// buildHomeInbound is VLESS with REALITY over XHTTP: one TCP port, no flow, and
// a path nobody can guess.
func buildHomeInbound(sv server) (*nodeDomain.Inbound, error) {
	if sv.Site == nil {
		return nil, errors.New("no site to use yet")
	}
	keys, err := xray.GenerateX25519Keys()
	if err != nil {
		return nil, err
	}
	shortID, err := xray.GenerateShortID(8)
	if err != nil {
		return nil, err
	}
	random := make([]byte, 11)
	if _, err := rand.Read(random); err != nil {
		return nil, err
	}
	in := &nodeDomain.Inbound{
		NodeID:            sv.NodeID,
		Tag:               fmt.Sprintf("home-vpn-%s", hex.EncodeToString(random[:3])),
		Protocol:          "vless",
		Listen:            "0.0.0.0",
		Remark:            connectionName,
		Network:           "xhttp",
		Security:          "reality",
		VLESSSettings:     &nodeDomain.VLESSSettings{},
		TransportSettings: &nodeDomain.TransportSettings{Path: "/" + hex.EncodeToString(random[3:]), Mode: "auto"},
		SniffingSettings:  &nodeDomain.SniffingSettings{Enabled: true, DestOverride: []string{"http", "tls"}},
		RealitySettings: &nodeDomain.RealitySettings{
			PrivateKey: keys.PrivateKey, PublicKey: keys.PublicKey, ShortID: shortID, Fingerprint: "chrome",
		},
	}
	fit(in, sv)
	return in, nil
}

// fit gives a connection the port, the address and the site of sv, and says if
// anything was different.
func fit(in *nodeDomain.Inbound, sv server) (changed bool) {
	if in.Port != sv.Port || in.Address != sv.host() {
		in.Port, in.Address, changed = sv.Port, sv.host(), true
	}
	r := in.RealitySettings
	if r == nil || sv.Site == nil || (r.Dest == sv.Site.Dest && len(r.ServerNames) > 0 && r.ServerNames[0] == sv.Site.Name) {
		return changed
	}
	// The site was looked at already, and it doesn't have to know the old names.
	in.SkipDestCheck = len(r.ServerNames) > 0
	names := []string{sv.Site.Name}
	for _, old := range r.ServerNames {
		if !slices.Contains(names, old) && len(names) < maxSites {
			names = append(names, old)
		}
	}
	r.Dest, r.ServerNames = sv.Site.Dest, names
	return true
}

// inboundOf finds the connection of sv, also one whose id was never written
// down. Nil when there is none.
func (s *Service) inboundOf(ctx context.Context, sv server) (*nodeDomain.Inbound, error) {
	if sv.Tag == "" {
		return nil, nil
	}
	list, err := s.d.Nodes.ListInbounds(ctx, sv.NodeID)
	if err != nil {
		return nil, err
	}
	for _, in := range list {
		if in.Tag == sv.Tag {
			return in, nil
		}
	}
	return nil, nil
}

// start brings the connection up, or makes the one that is there fit.
func (s *Service) start(ctx context.Context) (domain.StepState, string, error) {
	sv := s.now().Job.New
	if sv.Way == domain.WayPublicIP && sv.TargetPort == 0 {
		port, err := s.freeTarget(ctx)
		if err != nil {
			return "", "", err
		}
		if err := s.saveJob(ctx, func(j *job) { j.New.TargetPort = port }); err != nil {
			return "", "", err
		}
		sv.TargetPort = port
	}
	id, err := s.bringUp(ctx, sv)
	if err != nil {
		return "", "", s.whyNotStarted(ctx, sv, err)
	}
	err = s.saveJob(ctx, func(j *job) { j.New.InboundID = id })
	return domain.StepOK, strconv.Itoa(sv.Port), err
}

func (s *Service) bringUp(ctx context.Context, sv server) (id uint, err error) {
	in, err := s.inboundOf(ctx, sv)
	if err != nil {
		return 0, err
	}
	if in == nil {
		if in, err = buildHomeInbound(sv); err != nil {
			return 0, err
		}
		// First in the row: a power cut must not leave a connection nobody knows,
		// and the config is built from it.
		if err := s.saveJob(ctx, func(j *job) { j.New.Tag, j.New.InboundID = in.Tag, 0 }); err != nil {
			return 0, err
		}
		if err := s.d.Nodes.AddInbound(ctx, in); err != nil {
			return 0, err
		}
		return in.ID, nil
	}
	return in.ID, s.bringBack(ctx, in, sv, s.noteJob(ctx))
}

// bringBack turns a connection on that fits sv.
func (s *Service) bringBack(ctx context.Context, in *nodeDomain.Inbound, sv server, save note) error {
	if sv.VPS != nil {
		return s.bringBackOnVPS(ctx, in, sv, save)
	}
	changed := fit(in, sv)
	if changed {
		if err := s.d.Nodes.UpdateInbound(ctx, in); err != nil {
			return err
		}
	}
	if in.IsDisabled {
		if _, err := s.d.Nodes.ToggleInboundDisabled(ctx, in.ID); err != nil {
			return err
		}
	} else if changed {
		return nil
	}
	// The switch alone doesn't tell when Xray turns the config down.
	return s.d.Xray.PushConfigViaAgent(ctx, in.NodeID)
}

// bringBackOnVPS sends the connection and the tunnel's rule in one config. The
// old codes work at once, and without that rule people would leave from the VPS.
func (s *Service) bringBackOnVPS(ctx context.Context, in *nodeDomain.Inbound, sv server, save note) error {
	later := nodeUC.ContextWithSkipPush(ctx)
	if fit(in, sv) {
		if err := s.d.Nodes.UpdateInbound(later, in); err != nil {
			return err
		}
	}
	if in.IsDisabled {
		if _, err := s.d.Nodes.ToggleInboundDisabled(later, in.ID); err != nil {
			return err
		}
	}
	sv.InboundID = in.ID
	return s.openTunnel(ctx, sv, save)
}

func (s *Service) whyNotStarted(ctx context.Context, sv server, err error) error {
	var silent *nodeUC.RealityDestError
	if errors.As(err, &silent) {
		return domain.Fail(domain.CodeNoSite, nil, err)
	}
	if problem(err).Code != domain.CodeInternal {
		return err
	}
	if sv.Way == domain.WayPublicIP {
		if holder, free, held := s.p.Server.PortHolder(ctx, sv.Port, sv.InboundID); held == nil && holder != "" {
			return portTaken(sv.Port, holder, free)
		}
	}
	return domain.Fail(domain.CodeStartFailed, nil, err)
}

func portTaken(port int, holder string, free int) *domain.Problem {
	return domain.Fail(domain.CodePortTaken, domain.Params{"port": port, "holder": holder, "free": free}, nil)
}

// freeTarget finds a loopback port for REALITY's own way to its site.
func (s *Service) freeTarget(ctx context.Context) (int, error) {
	list, err := s.d.Nodes.ListInbounds(ctx, s.d.Nodes.LocalNodeID())
	if err != nil {
		return 0, err
	}
	for port := firstTarget; port <= lastTarget; port++ {
		if slices.ContainsFunc(list, func(in *nodeDomain.Inbound) bool { return in.ListensOn(port) }) {
			continue
		}
		l, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
		if err != nil {
			continue
		}
		_ = l.Close()
		return port, nil
	}
	return 0, errors.New("no free port on this router itself")
}

// XrayPart tells the config of a node what it has to know. It is asked on every
// build, so it answers from memory.
func (s *Service) XrayPart(nodeID uint) (domain.XrayPart, bool) {
	v := s.now()
	part, found := domain.XrayPart{Role: domain.XrayVPS}, false
	if nodeID == s.d.Nodes.LocalNodeID() {
		part.Role = domain.XrayRouter
	}
	servers := v.Down
	for i := range servers {
		servers[i].Off = true
	}
	if v.Server != nil {
		servers = append(servers, *v.Server)
	}
	if v.Job != nil && v.Job.Phase != domain.PhaseDone {
		servers = append(servers, v.Job.New) // last: of two sites the new one counts
	}
	for _, sv := range servers {
		if part.Role == domain.XrayRouter {
			found = sv.onRouter(&part) || found
		} else if sv.NodeID == nodeID {
			found = sv.onItsVPS(&part) || found
		}
	}
	return part, found
}

// onItsVPS names the people's connection also while it is off or on its way out:
// a config sent in between must not let them out there.
func (v server) onItsVPS(part *domain.XrayPart) bool {
	if v.VPS == nil || v.Tag == "" {
		return false
	}
	part.InboundTags = withText(part.InboundTags, v.Tag)
	part.TunnelTags = withText(part.TunnelTags, v.PortalTag)
	for _, own := range append([]netip.Addr{v.VPS.Address}, v.VPS.OwnAddrs...) {
		closeTo(part, own)
	}
	return true
}

// onRouter adds what sv brings into the router's own config. Its tunnel counts
// for as long as it is there.
func (v server) onRouter(part *domain.XrayPart) bool {
	if v.Way == domain.WayPublicIP {
		if v.Off || v.Tag == "" || v.Site == nil {
			return false
		}
		part.InboundTags = withText(part.InboundTags, v.Tag)
		part.Site, part.TargetPort = v.Site.Dest, v.TargetPort
	} else {
		if v.BridgeTag == "" {
			return false
		}
		part.TunnelTags = withText(part.TunnelTags, v.BridgeTag)
	}
	if own, ok := addrOf(v.Home); ok {
		closeTo(part, own)
	}
	return true
}

// closeTo keeps people away from an address of the server itself.
func closeTo(part *domain.XrayPart, own netip.Addr) {
	if own = own.Unmap(); !slices.Contains(part.OwnAddrs, own) {
		part.OwnAddrs = append(part.OwnAddrs, own)
	}
}

func withText(list []string, more string) []string {
	if more == "" || slices.Contains(list, more) {
		return list
	}
	return append(list, more)
}
