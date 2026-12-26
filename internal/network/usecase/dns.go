package usecase

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/network/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/network/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/dnsforward"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/netmark"
)

var ErrNoHomeNetwork = errors.New("Set up the home network first.")

// dnsmasq takes several names in one line, with a slash between them.
var domesticZones = strings.Join(domain.DomesticZones, "/")

// dnsKeeper is what the DNS page needs between two calls.
type dnsKeeper struct {
	// writing lets one change at a time read what is stored and write the resolver's files.
	writing sync.Mutex
	making  sync.Mutex // the first use of the two below
	forward *system.DNSForward
	names   *system.Names

	// looking is held while the servers are asked, seenMu never that long.
	looking sync.Mutex
	seenMu  sync.Mutex
	seen    *DNSStatusView
	seenAt  time.Time
	changes int // what was seen before a change says nothing about it

	adsMu sync.Mutex
	ask   func(ctx context.Context, s dnsforward.Server, mark uint32, name string) dnsforward.Reply
	local func(ctx context.Context, ip, name string) dnsforward.Reply
}

func (u *networkUsecase) dnsForward() *system.DNSForward {
	u.dns.making.Lock()
	defer u.dns.making.Unlock()
	if u.dns.forward == nil {
		u.dns.forward = system.NewDNSForward(u.Paths)
	}
	return u.dns.forward
}

// dnsSettings falls back to Automatic, which asks nobody new.
func (u *networkUsecase) dnsSettings(ctx context.Context) domain.DNSSettings {
	if u.DNSRepo == nil {
		return domain.DNSSettings{}
	}
	s, err := u.DNSRepo.Settings(ctx)
	if err != nil {
		logger.GetLogger().WithError(err).Warn("[DNS] the settings can't be read, so the servers are Automatic")
		return domain.DNSSettings{}
	}
	return *s
}

// homeNames is what answers the home.
type homeNames struct {
	Conf system.DNSMasqConfig
	Fwd  dnsforward.Config
	// Direct is Conf without the forwarder, for the day an uninstall takes it away.
	Direct system.DNSMasqConfig
	// Automatic: nobody chose a server.
	Automatic bool

	lan   domain.LANConfig
	views []nameView
}

// The two servers of Automatic. Both of a pair give the same answers.
var (
	autoForeign  = [2]string{DefaultForeignDNS, "8.8.8.8"}
	autoDomestic = [2]string{DefaultDomesticDNS, "217.218.155.155"}
)

type autoServer = system.ForeignServer

// withBackup gives every line or tunnel with one server a second one, asked the
// same way. ordered: there is a server that came with the VPN or was set on the
// WAN page. It has to come first, and dnsmasq keeps no order without waiting.
func withBackup(servers []autoServer, pair [2]string) (all []autoServer, ordered bool) {
	perLine := map[string]int{}
	for _, s := range servers {
		perLine[s.IfName]++
		ordered = ordered || !slices.Contains(pair[:], s.Server)
	}
	all = slices.Clone(servers)
	for _, s := range servers {
		if perLine[s.IfName] > 1 {
			continue
		}
		backup := pair[0]
		if s.Server == backup {
			backup = pair[1]
		}
		all = append(all, autoServer{Server: backup, IfName: s.IfName})
	}
	return all, ordered
}

func domesticAuto(cfg system.DNSMasqConfig) ([]autoServer, bool) {
	servers := make([]autoServer, 0, len(cfg.Domestic))
	for _, d := range cfg.Domestic {
		servers = append(servers, autoServer(d))
	}
	return withBackup(servers, autoDomestic)
}

func plainServers(list []autoServer) []dnsforward.Server {
	out := make([]dnsforward.Server, 0, len(list))
	for _, s := range list {
		out = append(out, plainServer(s.Server, s.IfName))
	}
	return out
}

// homeDNS puts dnsmasq in front, and behind it either the Automatic servers or
// the forwarder with the chosen ones.
func (u *networkUsecase) homeDNS(ctx context.Context, lan domain.LANConfig, uplinks []Uplink,
	pool vpnPool, nftSetOK bool) (homeNames, error) {

	guest, err := u.guestNet(ctx, &lan)
	if err != nil {
		return homeNames{}, err
	}
	views, err := u.viewsFor(ctx, &lan)
	if err != nil {
		return homeNames{}, err
	}
	cfg := LANDNSConfig(lan, uplinks, DefaultDomesticDNS, poolForeignDNS(pool), domesticZones, nftSetOK)
	cfg.AskAll, cfg.Guest = true, guestDHCP(guest)
	s := u.dnsSettings(ctx)
	foreign := forwardServers(s.ForeignInUse(), domain.DNSForeign, pool)
	domestic := forwardServers(s.Domestic, domain.DNSDomestic, pool)
	if all, ordered := withBackup(cfg.Foreign, autoForeign); !ordered {
		cfg.Foreign = all
	} else if len(foreign) == 0 {
		foreign = plainServers(all)
	}
	if all, ordered := domesticAuto(cfg); !ordered {
		cfg.Domestic = nil
		for _, d := range all {
			cfg.Domestic = append(cfg.Domestic, system.DomesticServer(d))
		}
	} else if len(domestic) == 0 {
		domestic = plainServers(all)
	}
	direct := cfg
	fwd := dnsforward.Config{Finder: dnsFinder()}
	// Without a VPN there is no server for foreign names at all, so a device
	// hears "no" at once.
	if len(foreign) > 0 && pool.Active() {
		fwd.Groups = append(fwd.Groups, dnsforward.Group{Name: string(domain.DNSForeign),
			Listen: system.DNSForeignListen + ":53", Mark: netmark.GroupMark(netmark.GroupForeign), Probe: "com", Servers: foreign})
		cfg.Foreign = []system.ForeignServer{{Server: system.DNSForeignListen}}
	}
	if len(domestic) > 0 && len(cfg.Domestic) > 0 {
		fwd.Groups = append(fwd.Groups, dnsforward.Group{Name: string(domain.DNSDomestic),
			Listen: system.DNSDomesticListen + ":53", Mark: netmark.GroupMark(netmark.GroupDomestic), Probe: "ir", Servers: domestic})
		if slices.ContainsFunc(views, func(v nameView) bool { return v.group == netmark.GroupHomeLine }) {
			fwd.Groups = append(fwd.Groups, dnsforward.Group{Name: "home-line",
				Listen: system.DNSHomeLineListen + ":53", Mark: netmark.GroupMark(netmark.GroupHomeLine), Probe: "ir", Servers: domestic})
		}
		cfg.Domestic = []system.DomesticServer{{Server: system.DNSDomesticListen}}
	}

	if u.DNSRepo != nil {
		rows, err := u.DNSRepo.Records(ctx)
		if err != nil {
			logger.GetLogger().WithError(err).Warn("[DNS] the home's own names can't be read")
		}
		cfg.Records = localNames(rows)
		direct.Records = cfg.Records
	}
	if s.AdBlock {
		if _, err := os.Stat(u.dnsForward().AdListPath()); err == nil {
			cfg.HostsFiles = []string{u.dnsForward().AdListPath()}
		}
	}
	return homeNames{Conf: cfg, Fwd: fwd, Direct: direct, lan: lan, views: views,
		Automatic: len(s.ForeignInUse())+len(s.Domestic) == 0}, nil
}

func localNames(rows []domain.DNSRecord) []system.LocalName {
	var out []system.LocalName
	for _, r := range rows {
		// Checked once more: this goes into a config file.
		if !r.Enabled || r.Clean() != nil {
			continue
		}
		name, below := strings.CutPrefix(r.Name, "*.")
		out = append(out, system.LocalName{Name: name, Address: r.Address, Below: below})
	}
	return out
}

func dnsFinder() dnsforward.Finder {
	return dnsforward.Finder{
		DomesticSuffixes: domain.DomesticZones,
		Domestic: dnsforward.Path{Mark: netmark.GroupMark(netmark.GroupDomestic),
			Servers: []string{DefaultDomesticDNS, "178.22.122.100"}},
		Foreign: dnsforward.Path{Mark: netmark.GroupMark(netmark.GroupForeign),
			Servers: []string{DefaultForeignDNS, "9.9.9.9", "8.8.8.8"}},
	}
}

// forwardServers turns the stored list into what the forwarder asks. The VPN's
// own server is one per tunnel, each inside its tunnel.
func forwardServers(specs []string, group domain.DNSGroup, pool vpnPool) []dnsforward.Server {
	var out []dnsforward.Server
	for _, spec := range specs {
		s, err := domain.ParseDNSServer(spec, group)
		if err != nil {
			continue
		}
		if s.Kind == domain.DNSVPN {
			for _, f := range poolForeignDNS(pool) {
				out = append(out, dnsforward.Server{ID: spec, Kind: dnsforward.KindPlain,
					Addrs: []string{f.Server}, Port: 53, IfName: f.IfName})
			}
			continue
		}
		out = append(out, dnsforward.Server{ID: spec, Kind: s.Kind, Addrs: s.Known(),
			Port: s.Port, Host: hostOf(s), Path: s.Path})
	}
	return out
}

// hostOf is the name the certificate has to show, an address if it was given so.
func hostOf(s domain.DNSServer) string {
	if s.Kind == domain.DNSPlain {
		return ""
	}
	return s.Host
}

// runHomeDNS brings the forwarder and dnsmasq in line, in an order where no one
// asks a service that isn't there: the forwarder comes first and goes last. The
// caller holds dns.writing since before homeDNS, or older settings could win.
// With a dnsHelperError the home's own dnsmasq has all it needs.
func (u *networkUsecase) runHomeDNS(ctx context.Context, n homeNames) error {
	cfg, fwd := n.Conf, n.Fwd
	n.Direct.DomesticOverVPN = cfg.DomesticOverVPN
	u.forgetDNSStatus()

	var fwdErr error
	if len(fwd.Groups) > 0 {
		fwdErr = errors.Join(u.dnsForward().Apply(ctx, fwd), u.dnsForward().KeepDirect(n.Direct))
	}
	if fwdErr != nil && n.Automatic {
		// Nobody asked for the service, so a home doesn't lose its names over it.
		logger.GetLogger().WithError(fwdErr).Warn("[DNS] the forwarder doesn't run, so dnsmasq asks the servers itself")
		cfg, fwd, fwdErr = n.Direct, dnsforward.Config{}, nil
	}
	if _, known := u.dnsmasq.DomesticOverVPN(); known {
		if err := u.dnsmasq.Replace(ctx, cfg); err != nil {
			return errors.Join(fwdErr, err)
		}
	} else if err := errors.Join(u.dnsmasq.Write(cfg), u.dnsmasq.Restart(ctx)); err != nil {
		return errors.Join(fwdErr, err)
	}
	var direct []system.NamesView
	if len(fwd.Groups) > 0 {
		direct = namesFrom(n.views, n.lan, n.Direct)
	}
	fwdErr = errors.Join(fwdErr, u.names().Apply(ctx, namesFrom(n.views, n.lan, cfg), direct))
	if len(fwd.Groups) == 0 {
		fwdErr = errors.Join(fwdErr, u.dnsForward().Stop(ctx))
	}
	if fwdErr != nil {
		return dnsHelperError{fwdErr}
	}
	return nil
}

// dnsHelperError: the forwarder or a resolver beside dnsmasq has a problem. No reason
// for a home to go without its Wi-Fi and its VPN.
type dnsHelperError struct{ error }

func (e dnsHelperError) Unwrap() error { return e.error }

// applyHomeDNS renders everything again from the database, with the network
// itself left alone.
func (u *networkUsecase) applyHomeDNS(ctx context.Context) error {
	lan := u.lanConfig(ctx)
	if lan == nil || !lan.Enabled || u.dnsmasq == nil {
		return nil
	}
	u.dns.writing.Lock()
	defer u.dns.writing.Unlock()
	uplinks, err := u.uplinks(ctx)
	if err != nil {
		return err
	}
	pool, err := u.vpnPoolRead(ctx)
	if err != nil {
		return err
	}
	_, nftSetOK, err := u.domesticSets(ctx)
	if err != nil {
		return err
	}
	names, err := u.homeDNS(ctx, *lan, uplinks, pool, nftSetOK)
	if err != nil {
		return err
	}
	over, _ := u.dnsmasq.DomesticOverVPN()
	names.Conf.DomesticOverVPN = over && pool.Active()
	return u.runHomeDNS(ctx, names)
}

// DNSServerView is one server that is asked now.
type DNSServerView struct {
	dnsforward.State
	// Line is the internet line or the VPN it is asked over, empty for all.
	Line string `json:"line,omitempty"`
}

type DNSView struct {
	domain.DNSSettings
	// Auto is what Automatic means in this home right now.
	Auto map[domain.DNSGroup][]DNSServerView `json:"auto"`
	// AutoOrdered groups are asked in this order. The others all at once.
	AutoOrdered map[domain.DNSGroup]bool `json:"auto_ordered"`
	Records     []domain.DNSRecord       `json:"records"`
	Ads         AdListView               `json:"ads"`
	// FamilyServers are asked while Family is on.
	FamilyServers []string `json:"family_servers"`
	// Providers is the list to choose from.
	Providers []domain.DNSProvider `json:"providers"`
	// Home is false until there is a home network to answer.
	Home bool `json:"home"`
	VPN  bool `json:"vpn"`
}

func (u *networkUsecase) DNS(ctx context.Context) (*DNSView, error) {
	if u.DNSRepo == nil {
		return nil, fmt.Errorf("no DNS storage configured")
	}
	s, err := u.DNSRepo.Settings(ctx)
	if err != nil {
		return nil, err
	}
	records, err := u.DNSRepo.Records(ctx)
	if err != nil {
		return nil, err
	}
	auto, ordered, err := u.autoDNS(ctx)
	if err != nil {
		return nil, err
	}
	lan := u.lanConfig(ctx)
	return &DNSView{
		DNSSettings: *s, Auto: auto, AutoOrdered: ordered, Records: records, Ads: u.adListView(),
		FamilyServers: domain.FamilyDNSServers(),
		Providers:     domain.DNSProviders(),
		Home:          lan != nil && lan.Enabled, VPN: u.vpnPoolNow(ctx).Active(),
	}, nil
}

// autoDNS lists what is asked with no servers chosen, and which groups are
// asked in order, by the forwarder.
func (u *networkUsecase) autoDNS(ctx context.Context) (map[domain.DNSGroup][]DNSServerView, map[domain.DNSGroup]bool, error) {
	uplinks, err := u.uplinks(ctx)
	if err != nil {
		return nil, nil, err
	}
	pool := u.vpnPoolNow(ctx)
	out := map[domain.DNSGroup][]DNSServerView{domain.DNSForeign: {}, domain.DNSDomestic: {}}
	names := map[string]string{}
	for _, up := range uplinks {
		names[up.IfName] = string(up.Slot)
	}
	for _, t := range pool.Tunnels {
		names[t.IfName] = t.Profile.Name
	}
	cfg := LANDNSConfig(domain.LANConfig{}, uplinks, DefaultDomesticDNS, poolForeignDNS(pool), domesticZones, false)
	ordered := map[domain.DNSGroup]bool{}
	add := func(g domain.DNSGroup, servers []autoServer, inOrder bool) {
		ordered[g] = inOrder
		for _, s := range servers {
			out[g] = append(out[g], DNSServerView{Line: names[s.IfName],
				State: dnsforward.State{ID: s.Server, IfName: s.IfName}})
		}
	}
	servers, inOrder := withBackup(cfg.Foreign, autoForeign)
	add(domain.DNSForeign, servers, inOrder)
	servers, inOrder = domesticAuto(cfg)
	add(domain.DNSDomestic, servers, inOrder)
	return out, ordered, nil
}

// DNSStatusView is what works right now. Nothing in it says what was asked.
type DNSStatusView struct {
	Foreign  []DNSServerView `json:"foreign"`
	Domestic []DNSServerView `json:"domestic"`
	// ResolverRunning is the one every device asks.
	ResolverRunning bool `json:"resolver_running"`
	// DomesticOverVPN: no home line works, so domestic names go through the VPN.
	DomesticOverVPN bool `json:"domestic_over_vpn"`
	// NamesDown: guests, or an added Wi-Fi network at home, get no names at all.
	GuestNamesDown bool      `json:"guest_names_down"`
	WifiNamesDown  bool      `json:"wifi_names_down"`
	At             time.Time `json:"at"`
}

// dnsStatusFor spares the servers a question for every open page.
const dnsStatusFor = 5 * time.Second

func (u *networkUsecase) forgetDNSStatus() {
	u.dns.seenMu.Lock()
	defer u.dns.seenMu.Unlock()
	u.dns.seen = nil
	u.dns.changes++
}

func (u *networkUsecase) lastDNSStatus() (*DNSStatusView, int) {
	u.dns.seenMu.Lock()
	defer u.dns.seenMu.Unlock()
	if time.Since(u.dns.seenAt) >= dnsStatusFor {
		return nil, u.dns.changes
	}
	return u.dns.seen, u.dns.changes
}

func (u *networkUsecase) DNSStatus(ctx context.Context) (*DNSStatusView, error) {
	u.dns.looking.Lock()
	defer u.dns.looking.Unlock()
	seen, changes := u.lastDNSStatus()
	if seen != nil {
		return seen, nil
	}
	// Everybody gets this answer, so a page that closes must not cut it short
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*dnsTry)
	defer cancel()
	auto, ordered, err := u.autoDNS(ctx)
	if err != nil {
		return nil, err
	}
	v := &DNSStatusView{ResolverRunning: u.dnsmasqStatus(ctx).Running, At: time.Now(),
		Foreign: []DNSServerView{}, Domestic: []DNSServerView{}}
	if u.dnsmasq != nil {
		v.DomesticOverVPN, _ = u.dnsmasq.DomesticOverVPN()
	}
	views, err := u.viewsFor(ctx, u.lanConfig(ctx))
	if err != nil {
		return nil, err
	}
	for _, n := range views {
		down := !u.names().Running(ctx, n.name)
		v.GuestNamesDown = v.GuestNamesDown || (down && n.guest)
		v.WifiNamesDown = v.WifiNamesDown || (down && !n.guest)
	}
	s, pool := u.dnsSettings(ctx), u.vpnPoolNow(ctx)
	live, _ := dnsforward.ReadStatus(ctx, u.dnsForward().Socket)

	fill := func(g domain.DNSGroup, chosen []string, probe string) []DNSServerView {
		if len(chosen) == 0 && (!ordered[g] || !u.dnsForward().Serves(string(g))) {
			return u.lookAtAuto(ctx, auto[g], probe)
		}
		if states, ok := live[string(g)]; ok {
			out := make([]DNSServerView, 0, len(states))
			for _, st := range states {
				line := ""
				if i := slices.IndexFunc(pool.Tunnels, func(t tunnel) bool { return t.IfName == st.IfName }); i >= 0 {
					line = pool.Tunnels[i].Profile.Name
				} else if i := slices.IndexFunc(auto[g], func(a DNSServerView) bool { return st.IfName != "" && a.IfName == st.IfName }); i >= 0 {
					line = auto[g][i].Line
				}
				out = append(out, DNSServerView{State: st, Line: line})
			}
			return out
		}
		// The forwarder isn't there. Without a VPN, that is how it should be.
		why := "stopped"
		if g == domain.DNSForeign && !pool.Active() {
			why = dnsforward.WhyBlocked
		}
		out := make([]DNSServerView, 0, len(chosen))
		for _, spec := range chosen {
			out = append(out, DNSServerView{State: dnsforward.State{ID: spec, Why: why}})
		}
		if len(chosen) == 0 {
			for _, a := range auto[g] {
				a.Why = why
				out = append(out, a)
			}
		}
		return out
	}
	var wg sync.WaitGroup
	wg.Go(func() { v.Foreign = fill(domain.DNSForeign, s.ForeignInUse(), "com") })
	wg.Go(func() { v.Domestic = fill(domain.DNSDomestic, s.Domestic, "ir") })
	wg.Wait()
	u.dns.seenMu.Lock()
	defer u.dns.seenMu.Unlock()
	if u.dns.changes == changes {
		u.dns.seen, u.dns.seenAt = v, time.Now()
	}
	return v, nil
}

// dnsTry is how long one server may take in a check.
const dnsTry = 4 * time.Second

func (u *networkUsecase) askDNS(ctx context.Context, s dnsforward.Server, mark uint32, name string) dnsforward.Reply {
	ctx, cancel := context.WithTimeout(ctx, dnsTry)
	defer cancel()
	if u.dns.ask != nil {
		return u.dns.ask(ctx, s, mark, name)
	}
	return dnsforward.Asker{Finder: dnsFinder()}.Ask(ctx, s, mark, name)
}

// lookAtAuto asks each server the way dnsmasq does: bound to its card. dnsmasq
// asks them all at once, so every one that answers is in use.
func (u *networkUsecase) lookAtAuto(ctx context.Context, servers []DNSServerView, probe string) []DNSServerView {
	out := slices.Clone(servers)
	var wg sync.WaitGroup
	for i := range out {
		wg.Go(func() {
			r := u.askDNS(ctx, plainServer(out[i].ID, out[i].IfName), 0, probe)
			out[i].Up, out[i].InUse, out[i].Ms = r.OK, r.OK, r.Ms
			if r.OK {
				now := time.Now()
				out[i].LastOK = &now
			} else {
				out[i].Why = r.Code
			}
		})
	}
	wg.Wait()
	return out
}

func plainServer(ip, ifName string) dnsforward.Server {
	return dnsforward.Server{ID: ip, Kind: dnsforward.KindPlain, Addrs: []string{ip}, Port: 53, IfName: ifName}
}

// DNSChange is what goes through the confirm: who is asked.
type DNSChange struct {
	Foreign   []string `json:"foreign"`
	Domestic  []string `json:"domestic"`
	Family    bool     `json:"family"`
	Confirmed bool     `json:"confirmed"`
}

// SetDNSServers rides the two-phase apply: a wrong server leaves a home without
// names, and then the old ones come back by themselves.
func (u *networkUsecase) SetDNSServers(ctx context.Context, req DNSChange) ([]domain.Verdict, *ApplyView, error) {
	if u.DNSRepo == nil {
		return nil, nil, fmt.Errorf("no DNS storage configured")
	}
	lan := u.lanConfig(ctx)
	if lan == nil || !lan.Enabled {
		return nil, nil, ErrNoHomeNetwork
	}
	home, _ := netip.ParsePrefix(lan.CIDR)
	reject := func(field string, err error) ([]domain.Verdict, *ApplyView, error) {
		return []domain.Verdict{{Rule: "DNS_SERVER", Level: domain.LevelReject, Field: field, Message: err.Error()}},
			nil, ErrValidationFailed
	}
	foreign, err := domain.ParseDNSServers(req.Foreign, domain.DNSForeign, home)
	if err != nil {
		return reject("foreign", err)
	}
	domestic, err := domain.ParseDNSServers(req.Domestic, domain.DNSDomestic, home)
	if err != nil {
		return reject("domestic", err)
	}
	prev, err := u.DNSRepo.Settings(ctx)
	if err != nil {
		return nil, nil, err
	}
	next := *prev
	next.Foreign, next.Domestic, next.Family = foreign, domestic, req.Family

	verdicts := []domain.Verdict{}
	if !req.Confirmed {
		if verdicts = u.checkDNSServers(ctx, *prev, next); needsConfirm(verdicts) {
			return verdicts, nil, ErrConfirmRequired
		}
	}

	u.planMu.Lock()
	defer u.planMu.Unlock()
	// The browser may lose its names while they change. The work goes on.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 75*time.Second)
	defer cancel()
	var was domain.DNSSettings
	started := false
	rec, err := u.send(ctx, system.Plan{Ops: []system.Op{
		{Desc: "choose the DNS servers for the home",
			Do: func(ctx context.Context) error {
				// The checks took their time, and only these three are asked for
				s, err := u.DNSRepo.Settings(ctx)
				if err != nil {
					return err
				}
				was, started = *s, true
				s.Foreign, s.Domestic, s.Family = next.Foreign, next.Domestic, next.Family
				return u.DNSRepo.SaveSettings(ctx, s)
			}},
		{Desc: "ask the new DNS servers",
			Do: func(ctx context.Context) error { return u.applyHomeDNS(ctx) }},
	}}, false)
	if err != nil && started {
		err = errors.Join(err, u.DNSRepo.SaveSettings(ctx, &was))
	}
	if err != nil {
		return verdicts, nil, err
	}
	return verdicts, applyViewOf(rec), nil
}

// checkDNSServers asks every server that is new, over its own way.
func (u *networkUsecase) checkDNSServers(ctx context.Context, prev, next domain.DNSSettings) []domain.Verdict {
	type job struct {
		group  domain.DNSGroup
		server dnsforward.Server
		reply  dnsforward.Reply
	}
	var jobs []job
	pool := u.vpnPoolNow(ctx)
	add := func(g domain.DNSGroup, was, now []string) {
		for _, s := range forwardServers(now, g, pool) {
			if !slices.Contains(was, s.ID) {
				jobs = append(jobs, job{group: g, server: s})
			}
		}
	}
	add(domain.DNSForeign, prev.ForeignInUse(), next.ForeignInUse())
	add(domain.DNSDomestic, prev.Domestic, next.Domestic)
	var wg sync.WaitGroup
	for i := range jobs {
		wg.Go(func() { jobs[i].reply = u.askGroup(ctx, jobs[i].group, jobs[i].server, probeName(jobs[i].group)) })
	}
	wg.Wait()

	out := []domain.Verdict{}
	blocked := map[domain.DNSGroup]bool{}
	for _, j := range jobs {
		say := func(level domain.Level, rule, msg string) {
			out = append(out, domain.Verdict{Rule: rule, Level: level, Field: string(j.group), Message: msg})
		}
		if a, err := netip.ParseAddr(firstOf(j.server.Addrs)); err == nil && j.server.IfName == "" {
			switch at := u.IsDomesticAddr(ctx, a); {
			case at && j.group == domain.DNSForeign:
				say(domain.LevelConfirm, "DNS_PLACE", fmt.Sprintf("%s is a domestic server. It may give wrong answers for foreign names.", j.server.ID))
			case !at && j.group == domain.DNSDomestic && !a.IsPrivate():
				say(domain.LevelConfirm, "DNS_PLACE", fmt.Sprintf("%s is a foreign server. It may not know every domestic site.", j.server.ID))
			}
		}
		if j.reply.OK {
			continue
		}
		if j.reply.Code == dnsforward.WhyBlocked {
			if !blocked[j.group] {
				msg := "The VPN is down, so the foreign servers couldn't be checked."
				if j.group == domain.DNSDomestic {
					msg = "The home internet line is down, so the domestic servers couldn't be checked."
				}
				say(domain.LevelConfirm, "DNS_CHECK", msg)
			}
			blocked[j.group] = true
			continue
		}
		say(domain.LevelConfirm, "DNS_CHECK", j.server.ID+" "+dnsTrouble(j.reply.Code))
	}
	return out
}

func firstOf(list []string) string {
	if len(list) == 0 {
		return ""
	}
	return list[0]
}

func dnsTrouble(code string) string {
	switch code {
	case dnsforward.WhyRefused:
		return "refuses to answer."
	case dnsforward.WhyTLS:
		return "has no valid certificate."
	case dnsforward.WhyName:
		return "couldn't be found by its name."
	case dnsforward.WhyBroken:
		return "didn't send a DNS answer."
	}
	return "didn't answer."
}

// probeName is asked in checks, by its group's way.
func probeName(g domain.DNSGroup) string {
	if g == domain.DNSDomestic {
		return "nic.ir"
	}
	return "example.com"
}

func (u *networkUsecase) askGroup(ctx context.Context, g domain.DNSGroup, s dnsforward.Server, name string) dnsforward.Reply {
	group := netmark.GroupForeign
	if g == domain.DNSDomestic {
		group = netmark.GroupDomestic
	}
	return u.askDNS(ctx, s, netmark.GroupMark(group), name)
}

// TryDNSServer asks one server before it is chosen, over the way it would have.
func (u *networkUsecase) TryDNSServer(ctx context.Context, group domain.DNSGroup, spec string) ([]dnsforward.Reply, error) {
	if group != domain.DNSForeign && group != domain.DNSDomestic {
		return nil, fmt.Errorf("%w: unknown group", ErrValidationFailed)
	}
	if _, err := domain.ParseDNSServer(spec, group); err != nil {
		return nil, fmt.Errorf("%w: %w", ErrValidationFailed, err)
	}
	servers := forwardServers([]string{strings.TrimSpace(spec)}, group, u.vpnPoolNow(ctx))
	out := make([]dnsforward.Reply, len(servers))
	var wg sync.WaitGroup
	for i := range servers {
		wg.Go(func() { out[i] = u.askGroup(ctx, group, servers[i], probeName(group)) })
	}
	wg.Wait()
	return out, nil
}

// DNSTestView is one name, asked as a device would and at every server.
type DNSTestView struct {
	Name  string           `json:"name"`
	Group domain.DNSGroup  `json:"group"`
	Home  dnsforward.Reply `json:"home"`
	// Own: the home answers this name itself, so no server is asked.
	Own bool `json:"own"`
	// Blocked: the ad list has it.
	Blocked bool              `json:"blocked"`
	Servers []DNSTestAtServer `json:"servers"`
}

type DNSTestAtServer struct {
	DNSServerView
	Reply dnsforward.Reply `json:"reply"`
}

var errTestName = errors.New("Enter a name like example.com.")

func (u *networkUsecase) TestDNS(ctx context.Context, typed string) (*DNSTestView, error) {
	name := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(typed), "."))
	// The same name check as a record's, so a single word works too.
	if rec := (domain.DNSRecord{Name: name, Address: "0.0.0.0"}); rec.Clean() != nil || strings.HasPrefix(name, "*") {
		return nil, fmt.Errorf("%w: %w", ErrValidationFailed, errTestName)
	}
	lan := u.lanConfig(ctx)
	if lan == nil || !lan.Enabled {
		return nil, ErrNoHomeNetwork
	}
	at, err := netip.ParsePrefix(lan.CIDR)
	if err != nil {
		return nil, err
	}
	v := &DNSTestView{Name: name, Group: domain.DNSForeign, Servers: []DNSTestAtServer{}}
	over := false
	if u.dnsmasq != nil {
		over, _ = u.dnsmasq.DomesticOverVPN()
	}
	if domain.IsDomesticName(name) && !over {
		v.Group = domain.DNSDomestic
	}
	if u.DNSRepo != nil {
		rows, err := u.DNSRepo.Records(ctx)
		if err != nil {
			return nil, err
		}
		v.Own = slices.ContainsFunc(localNames(rows), func(r system.LocalName) bool {
			return r.Name == name || (r.Below && strings.HasSuffix(name, "."+r.Name))
		})
	}

	ask := u.dns.local
	if ask == nil {
		ask = dnsforward.AskLocal
	}
	var wg sync.WaitGroup
	wg.Go(func() {
		ctx, cancel := context.WithTimeout(ctx, 2*dnsTry)
		defer cancel()
		v.Home = ask(ctx, at.Addr().String(), name)
	})
	// dnsmasq refuses to pass on a single word, so nobody else is asked either.
	if !v.Own && strings.Contains(name, ".") {
		servers, marked, err := u.dnsServersNow(ctx, v.Group)
		if err != nil {
			return nil, err
		}
		v.Servers = make([]DNSTestAtServer, len(servers))
		for i, s := range servers {
			v.Servers[i].DNSServerView = DNSServerView{State: dnsforward.State{ID: s.ID, IfName: s.IfName}}
			wg.Go(func() {
				if marked {
					v.Servers[i].Reply = u.askGroup(ctx, v.Group, s, name)
				} else {
					v.Servers[i].Reply = u.askDNS(ctx, s, 0, name)
				}
			})
		}
	}
	wg.Wait()
	v.Blocked = u.dnsSettings(ctx).AdBlock && slices.Equal(v.Home.Addrs, []string{"0.0.0.0"}) && !v.Own
	return v, nil
}

// dnsServersNow are the servers of a group and whether they are asked by mark.
func (u *networkUsecase) dnsServersNow(ctx context.Context, g domain.DNSGroup) ([]dnsforward.Server, bool, error) {
	s := u.dnsSettings(ctx)
	chosen := s.ForeignInUse()
	if g == domain.DNSDomestic {
		chosen = s.Domestic
	}
	if len(chosen) > 0 {
		return forwardServers(chosen, g, u.vpnPoolNow(ctx)), true, nil
	}
	auto, _, err := u.autoDNS(ctx)
	if err != nil {
		return nil, false, err
	}
	var out []dnsforward.Server
	for _, a := range auto[g] {
		out = append(out, plainServer(a.ID, a.IfName))
	}
	return out, false, nil
}

// ClearDNSCache has the home ask anew.
func (u *networkUsecase) ClearDNSCache(ctx context.Context) error {
	if !u.dnsmasqStatus(ctx).Running {
		return errors.New("dnsmasq isn't running, so there is nothing to clear.")
	}
	return u.forgetNames(ctx)
}

// SaveDNSRecord applies at once: a name of the home's own can't cut anybody off.
func (u *networkUsecase) SaveDNSRecord(ctx context.Context, rec domain.DNSRecord) error {
	if u.DNSRepo == nil {
		return fmt.Errorf("no DNS storage configured")
	}
	if err := rec.Clean(); err != nil {
		return fmt.Errorf("%w: %w", ErrValidationFailed, err)
	}
	u.planMu.Lock()
	defer u.planMu.Unlock()
	rows, err := u.DNSRepo.Records(ctx)
	if err != nil {
		return err
	}
	if slices.ContainsFunc(rows, func(r domain.DNSRecord) bool { return r.ID != rec.ID && r.Name == rec.Name }) {
		return fmt.Errorf("%w: %w", ErrValidationFailed, fmt.Errorf("%s is in the list already.", rec.Name))
	}
	if rec.ID == 0 && len(rows) >= domain.MaxDNSRecords {
		return fmt.Errorf("%w: %w", ErrValidationFailed, fmt.Errorf("The list is full: %d names.", domain.MaxDNSRecords))
	}
	if err := u.noChangeWaiting(); err != nil {
		return err
	}
	if err := u.DNSRepo.SaveRecord(ctx, &rec); err != nil {
		return err
	}
	return u.applyHomeDNS(context.WithoutCancel(ctx))
}

func (u *networkUsecase) DeleteDNSRecord(ctx context.Context, id uint) error {
	if u.DNSRepo == nil {
		return fmt.Errorf("no DNS storage configured")
	}
	u.planMu.Lock()
	defer u.planMu.Unlock()
	if err := u.noChangeWaiting(); err != nil {
		return err
	}
	if err := u.DNSRepo.DeleteRecord(ctx, id); err != nil {
		return err
	}
	return u.applyHomeDNS(context.WithoutCancel(ctx))
}
