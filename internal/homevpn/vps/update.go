package vps

import (
	"bytes"
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/domain"
	nodeDomain "github.com/nasnet-community/nasnet-panel-linux/internal/node/domain"
	nodeUC "github.com/nasnet-community/nasnet-panel-linux/internal/node/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/internal/remotenodes/agentops"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/agent/wanted"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/release"
)

// waits is how patient an update is. Tests are not.
type waits struct {
	every time.Duration
	// back is a little less than the minute after which the VPS helps itself.
	back time.Duration
	// settle is for a VPS that is just swapping the files when a call breaks off.
	settle time.Duration
}

var patient = waits{every: 2 * time.Second, back: 50 * time.Second, settle: 3 * time.Second}

// whereIs is where the install puts our programs.
var whereIs = map[domain.VPSPart]string{domain.PartXray: agentops.XrayBinary, domain.PartAgent: agentops.AgentBinary}

const maxVersion = 60 // of what the VPS says it runs

func (i *Installer) NewerForVPS(ctx context.Context, on domain.VPSInstalled, xray string) (_ []domain.VPSUpdate, err error) {
	defer func() { err = tame(err) }()
	c, err := i.d.Nodes.GetNodeClient(ctx, on.NodeID)
	if err != nil {
		return nil, err
	}
	defer c.Close()
	has, err := c.GetVersion(ctx)
	if err != nil {
		return nil, err
	}
	build, err := c.GetSelfChecksum(ctx)
	if err != nil {
		return nil, err
	}
	var out []domain.VPSUpdate
	if to, from := cmp.Or(xray, i.d.Xray.Pinned()), nodeUC.XrayVersionNumber(has.XrayVersion); newer(to, from) {
		out = append(out, domain.VPSUpdate{Part: domain.PartXray, From: agentops.Said(from, maxVersion), To: to})
	}
	if to, shipped := i.shippedAgent(has.Arch); nodeUC.AgentUpdateDue(has.AgentVersion, build.Checksum, to, shipped) {
		out = append(out, domain.VPSUpdate{Part: domain.PartAgent, From: agentops.Said(has.AgentVersion, maxVersion), To: to, Build: shipped})
	}
	return out, nil
}

// newer is false for versions that can't be read.
func newer(a, b string) bool {
	x, errA := release.Parse("v" + a)
	y, errB := release.Parse("v" + b)
	return errA == nil && errB == nil && x.Newer(y)
}

// shippedAgent has no checksum when this panel has no agent for that processor.
func (i *Installer) shippedAgent(arch string) (version, build string) {
	build = nodeUC.BundledAgentSum(i.agentPath(arch))
	v, err := os.ReadFile(filepath.Join(i.d.AgentDir, "VERSION"))
	if err != nil || build == "" {
		return "", ""
	}
	return strings.TrimSpace(string(v)), build
}

func (i *Installer) UpdateVPS(ctx context.Context, on domain.VPSInstalled, u domain.VPSUpdate, tunnelID uint) (err error) {
	defer func() { err = tame(err) }()
	c, err := i.d.Nodes.GetNodeClient(ctx, on.NodeID)
	if err != nil {
		return err
	}
	defer c.Close()
	send, err := i.sender(ctx, c, on, u)
	if err != nil {
		return err
	}
	was, err := look(ctx, c, tunnelID)
	if err != nil {
		return err
	}
	bin := i.whereIs[u.Part]
	whole := context.WithoutCancel(ctx) // stopping halfway is worse than going on
	// A click doesn't end this call: nobody could tell if the guard is on then.
	if err := cmp.Or(run(whole, c, watchOver(bin)), ctx.Err()); err != nil {
		return errors.Join(fmt.Errorf("keep the old build on the VPS: %w", err), i.keep(whole, c, bin))
	}
	sent := send(wanted.Only(ctx))
	short, cancel := context.WithTimeout(whole, i.waits.back)
	defer cancel()
	if sent != nil {
		same, err := i.takeBack(short, c, bin)
		if err != nil {
			// Out of reach. If the build got there, the VPS takes the old one again.
			if i.waitForOld(whole, c, bin, tunnelID) == nil {
				return fmt.Errorf("%w: %w", domain.ErrWentBack, sent)
			}
			return sent
		}
		if same {
			return errors.Join(sent, i.keep(whole, c, bin))
		}
	}
	if err := i.until(short, func(ctx context.Context) error { return works(ctx, c, u, was, tunnelID) }); err != nil {
		_ = i.waitForOld(whole, c, bin, tunnelID)
		return fmt.Errorf("%w: %w", domain.ErrWentBack, errors.Join(sent, err))
	}
	return i.keep(whole, c, bin)
}

// sender gets the build ready first: what fails here leaves the VPS alone.
func (i *Installer) sender(ctx context.Context, c agent.NodeClient, on domain.VPSInstalled, u domain.VPSUpdate) (func(context.Context) error, error) {
	if u.Part == domain.PartAgent {
		// Checksum and signature go along, and nothing is sent that runs already.
		return func(ctx context.Context) error { return i.d.Nodes.AutoUpdateAgent(ctx, on.NodeID, nil) }, nil
	}
	has, err := c.GetVersion(ctx)
	if err == nil && !known(has.Arch) {
		err = unfit(domain.VPSUnsupported)
	}
	if err != nil {
		return nil, err
	}
	type build struct {
		gz  []byte
		sum string
	}
	b, err := within(ctx, func() (b build, err error) {
		plain, hash, err := i.d.Xray.EnsureAndLoad(u.To, has.Arch)
		if err != nil {
			return b, err
		}
		b.sum = hash
		b.gz, err = packed(plain)
		return b, err
	})
	if err != nil {
		return nil, err
	}
	return func(ctx context.Context) error {
		push, cancel := context.WithCancel(context.WithoutCancel(ctx))
		defer cancel()
		stop := context.AfterFunc(ctx, cancel)
		defer stop()
		// Once all of it is sent the agent swaps it in, and nobody may hang up.
		all := &whenRead{bytes.NewReader(b.gz), func() { stop() }}
		return c.PushXrayBinary(push, u.To, b.sum, all, true, true)
	}, nil
}

// whenRead says when everything was read.
type whenRead struct {
	r    io.Reader
	done func()
}

func (w *whenRead) Read(p []byte) (int, error) {
	n, err := w.r.Read(p)
	if err == io.EOF {
		w.done()
	}
	return n, err
}

// sight is what matters to people: Xray runs, and this router is connected.
type sight struct {
	pid    int64 // 0 while Xray doesn't run
	xray   string
	tunnel bool
}

func look(ctx context.Context, c agent.NodeClient, tunnelID uint) (sight, error) {
	st, err := c.GetStatus(ctx)
	if err != nil {
		return sight{}, err
	}
	if !st.XrayRunning {
		return sight{}, nil
	}
	// Asked right now. The panel's own state of the tunnel may be from before.
	ips, err := c.GetUserOnlineIPs(ctx, (&nodeDomain.ReverseTunnel{ID: tunnelID}).Email())
	return sight{pid: st.XrayPid, xray: nodeUC.XrayVersionNumber(st.XrayVersion), tunnel: len(ips) > 0}, err
}

// works is nil once the new build runs and the tunnel is back, if there was one.
func works(ctx context.Context, c agent.NodeClient, u domain.VPSUpdate, was sight, tunnelID uint) error {
	now, err := look(ctx, c, tunnelID)
	switch {
	case err != nil:
		return err
	case now.pid == 0:
		return errors.New("no Xray runs on the VPS")
	case now.pid == was.pid:
		return errors.New("the VPS didn't start the new build yet") // both updates restart Xray
	case u.Part == domain.PartXray && now.xray != u.To:
		return fmt.Errorf("the VPS runs Xray %s, not %s", agentops.Said(now.xray, maxVersion), u.To)
	case was.tunnel && !now.tunnel:
		return errors.New("this router isn't connected to the VPS again")
	case u.Part == domain.PartXray:
		return nil
	}
	build, err := c.GetSelfChecksum(ctx)
	if err == nil && !strings.EqualFold(build.Checksum, u.Build) {
		err = errors.New("the VPS runs another agent than the one that was sent")
	}
	return err
}

// before is the old build's second name while a new one is tried.
func before(bin string) string { return bin + agentops.OldBuild }

// watchOver lets the VPS take the old build again a minute after the new one
// came, unless it hears that all is well. A bad build may leave us no way in.
// systemd-run would read a dollar sign, so there is none. The old build keeps its
// second name until it runs: that is how waitForOld knows. A build only goes in
// while the third file is there, and that one never outlives the guard.
func watchOver(bin string) string {
	watch := fmt.Sprintf(`timeout 1800 sh -c "while [ %[1]s -ef %[2]s ]; do sleep 1; done" || exec rm -f %[3]s %[2]s; `+
		`sleep 60; [ ! -e %[2]s ] || { ln -f %[2]s %[2]s.2 && mv -f %[2]s.2 %[1]s && systemctl restart nasnet-agent; rm -f %[3]s %[2]s; }`,
		bin, before(bin), bin+wanted.Suffix)
	return fmt.Sprintf(`systemctl stop %[1]s 2>/dev/null
systemctl reset-failed %[1]s 2>/dev/null
ln -f %[2]s %[3]s && : > %[4]s && systemd-run --quiet --unit=%[1]s sh -c '%[5]s'`, agentops.PutBackUnit, bin, before(bin), bin+wanted.Suffix, watch)
}

// keep tells the VPS to stay with what it has now.
func (i *Installer) keep(ctx context.Context, c agent.NodeClient, bin string) error {
	ctx, cancel := context.WithTimeout(ctx, i.waits.back/10) // what is left of the minute
	defer cancel()
	err := i.until(ctx, func(ctx context.Context) error {
		return run(ctx, c, "systemctl stop "+agentops.PutBackUnit+"; rm -f "+bin+wanted.Suffix+" "+before(bin))
	})
	if err != nil {
		return fmt.Errorf("tell the VPS that it can keep the new build: %w", err)
	}
	return nil
}

// takeBack is for a call that broke off, after which the VPS may still go on. A
// build that isn't in by now can't stay any more, however slow the VPS is, and
// same is whether it has the one from before.
func (i *Installer) takeBack(ctx context.Context, c agent.NodeClient, bin string) (same bool, err error) {
	err = i.until(ctx, func(ctx context.Context) error { return run(ctx, c, "rm -f "+bin+wanted.Suffix) })
	if err != nil {
		return false, err
	}
	time.Sleep(i.waits.settle)
	err = i.until(ctx, func(ctx context.Context) error {
		r, err := c.ExecuteCommand(ctx, fmt.Sprintf("[ %s -ef %s ]", bin, before(bin)), 10)
		if err == nil {
			same = r.Success
		}
		return err
	})
	return same, err
}

// waitForOld gives the VPS the time to go back, so that the next change doesn't
// meet it halfway. It is nil once the old build runs again.
func (i *Installer) waitForOld(ctx context.Context, c agent.NodeClient, bin string, tunnelID uint) error {
	ctx, cancel := context.WithTimeout(ctx, i.waits.back)
	defer cancel()
	return i.until(ctx, func(ctx context.Context) error {
		if err := run(ctx, c, "[ ! -e "+before(bin)+" ]"); err != nil {
			return err
		}
		now, err := look(ctx, c, tunnelID)
		if err == nil && now.pid == 0 {
			err = errors.New("no Xray runs on the VPS")
		}
		return err
	})
}

// until asks again and again, for as long as ctx lasts.
func (i *Installer) until(ctx context.Context, ask func(context.Context) error) error {
	for {
		err := ask(ctx)
		if err == nil {
			return nil
		}
		select {
		case <-ctx.Done():
			return err
		case <-time.After(i.waits.every):
		}
	}
}

func run(ctx context.Context, c agent.NodeClient, script string) error {
	r, err := c.ExecuteCommand(ctx, script, 30)
	if err == nil && !r.Success {
		err = fmt.Errorf("exit %d: %s", r.ExitCode, agentops.Said(r.Stderr, 300))
	}
	return err
}
