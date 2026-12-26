package system

import (
	"context"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/godbus/dbus/v5"
)

// The states of a unit. Empty means systemd didn't say.
const (
	UnitRunning  = "running"
	UnitStarting = "starting"
	UnitStopped  = "stopped"
)

type UnitNow struct {
	State string
	// For is how long it has been running.
	For time.Duration
}

// StationNow is one card in iwd's own words.
type StationNow struct {
	State   string // "connected", "connecting", "disconnected", ...
	Network string // the network it is on or on its way to
	Sees    []string
}

// WifiNow is what the Wi-Fi really does, whatever was saved.
type WifiNow struct {
	Hostapd UnitNow
	IWD     UnitNow
	// Sends holds every card in access point mode with the name it sends out,
	// empty while it doesn't. Nil when the kernel couldn't be asked.
	Sends map[string]string
	// Stations is nil when iwd couldn't be asked.
	Stations map[string]StationNow
}

// WifiWatch answers for a page that asks every few seconds.
type WifiWatch interface {
	Now(ctx context.Context) WifiNow
	// Clients are the devices on one of our networks.
	Clients(ctx context.Context, ifName string) []WifiClient
}

// WifiClient is a device in the kernel's own words.
type WifiClient struct {
	MAC       string
	SignalDBm int
	Seconds   int
}

const (
	wifiLookFor  = 2 * time.Second // several pages share one look
	wifiLookTime = 3 * time.Second
)

type wifiWatch struct {
	mu   sync.Mutex
	at   time.Time
	last WifiNow
}

func NewWifiWatch() WifiWatch { return &wifiWatch{} }

func (w *wifiWatch) Now(ctx context.Context) WifiNow {
	w.mu.Lock()
	defer w.mu.Unlock()
	if !w.at.IsZero() && time.Since(w.at) < wifiLookFor {
		return w.last
	}
	// The next page gets this answer too, so one that leaves doesn't end it.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), wifiLookTime)
	defer cancel()

	var now WifiNow
	out, err := exec.CommandContext(ctx, "systemctl", "show", "hostapd", "iwd",
		"--property=Id,ActiveState,SubState,NRestarts,ActiveEnterTimestampMonotonic").Output()
	if err == nil {
		units := parseUnits(string(out), uptime())
		now.Hostapd, now.IWD = units["hostapd.service"], units["iwd.service"]
	}
	if out, err := exec.CommandContext(ctx, "iw", "dev").Output(); err == nil {
		now.Sends = parseIWDev(string(out))
	}
	if now.IWD.State == UnitRunning {
		now.Stations = askStations(ctx)
	}
	w.last, w.at = now, time.Now()
	return now
}

func (w *wifiWatch) Clients(ctx context.Context, ifName string) []WifiClient {
	ctx, cancel := context.WithTimeout(ctx, wifiLookTime)
	defer cancel()
	out, err := exec.CommandContext(ctx, "iw", "dev", ifName, "station", "dump").Output()
	if err != nil {
		return nil // it isn't on the air
	}
	return parseStationDump(string(out))
}

// parseStationDump reads `iw dev X station dump`.
func parseStationDump(out string) []WifiClient {
	var all []WifiClient
	for line := range strings.Lines(out) {
		if rest, ok := strings.CutPrefix(line, "Station "); ok {
			mac, _, _ := strings.Cut(rest, " ")
			all = append(all, WifiClient{MAC: strings.ToLower(mac), SignalDBm: -100})
			continue
		}
		key, val, ok := strings.Cut(strings.TrimSpace(line), ":")
		f := strings.Fields(val)
		if !ok || len(all) == 0 || len(f) == 0 {
			continue
		}
		c := &all[len(all)-1]
		switch key {
		case "signal":
			if n, err := strconv.Atoi(f[0]); err == nil {
				c.SignalDBm = n
			}
		case "connected time":
			c.Seconds, _ = strconv.Atoi(f[0])
		}
	}
	return all
}

func uptime() time.Duration {
	b, err := os.ReadFile("/proc/uptime")
	if err != nil {
		return 0
	}
	first, _, _ := strings.Cut(string(b), " ")
	s, _ := strconv.ParseFloat(first, 64)
	return time.Duration(s * float64(time.Second))
}

// parseUnits reads `systemctl show` for several units, one block each.
func parseUnits(out string, up time.Duration) map[string]UnitNow {
	units := map[string]UnitNow{}
	for _, block := range strings.Split(out, "\n\n") {
		p := map[string]string{}
		for _, line := range strings.Split(block, "\n") {
			if k, v, ok := strings.Cut(strings.TrimSpace(line), "="); ok {
				p[k] = v
			}
		}
		var u UnitNow
		switch p["ActiveState"] {
		case "":
			continue
		case "active", "reloading":
			u.State = UnitRunning
			us, _ := strconv.ParseInt(p["ActiveEnterTimestampMonotonic"], 10, 64)
			u.For = max(up-time.Duration(us)*time.Microsecond, 0)
		case "activating", "deactivating":
			// systemd keeps trying a unit that dies, which isn't a start anymore
			u.State = UnitStarting
			if n := p["NRestarts"]; p["SubState"] == "auto-restart" || (n != "" && n != "0") {
				u.State = UnitStopped
			}
		default:
			u.State = UnitStopped
		}
		units[p["Id"]] = u
	}
	return units
}

// parseIWDev reads `iw dev`. The kernel names the network of an access point
// only while it is sending it out.
func parseIWDev(out string) map[string]string {
	sends := map[string]string{}
	card, ssid := "", ""
	for _, line := range strings.Split(out, "\n") {
		key, val, _ := strings.Cut(strings.TrimLeft(line, "\t "), " ")
		switch key {
		case "Interface":
			card, ssid = val, ""
		case "Unnamed/non-netdev":
			card, ssid = "", ""
		case "ssid":
			ssid = unescapeSSID(val)
		case "type":
			if val == "AP" && card != "" {
				sends[card] = ssid
			}
		}
	}
	return sends
}

// askStations asks iwd without starting it, which plain D-Bus calls do.
func askStations(ctx context.Context) map[string]StationNow {
	conn, err := dbus.SystemBus()
	if err != nil {
		return nil
	}
	objects := map[dbus.ObjectPath]map[string]map[string]dbus.Variant{}
	if err := conn.Object("net.connman.iwd", "/").CallWithContext(ctx,
		"org.freedesktop.DBus.ObjectManager.GetManagedObjects", dbus.FlagNoAutoStart).Store(&objects); err != nil {
		return nil
	}
	return stationsOf(objects)
}

func stationsOf(objects map[dbus.ObjectPath]map[string]map[string]dbus.Variant) map[string]StationNow {
	str := func(p map[string]dbus.Variant, key string) string { s, _ := p[key].Value().(string); return s }
	path := func(p map[string]dbus.Variant, key string) dbus.ObjectPath {
		s, _ := p[key].Value().(dbus.ObjectPath)
		return s
	}
	sees := map[dbus.ObjectPath][]string{}
	for _, o := range objects {
		if n, ok := o["net.connman.iwd.Network"]; ok {
			sees[path(n, "Device")] = append(sees[path(n, "Device")], str(n, "Name"))
		}
	}
	out := map[string]StationNow{}
	for at, o := range objects {
		st, ok := o["net.connman.iwd.Station"]
		if !ok {
			continue
		}
		network := objects[path(st, "ConnectedNetwork")]["net.connman.iwd.Network"]
		out[str(o["net.connman.iwd.Device"], "Name")] = StationNow{
			State: str(st, "State"), Network: str(network, "Name"), Sees: sees[at]}
	}
	return out
}

// FakeWifiWatch is the in-memory WifiWatch for tests.
type FakeWifiWatch struct {
	Is WifiNow
	On map[string][]WifiClient
}

func (f *FakeWifiWatch) Clients(_ context.Context, ifName string) []WifiClient { return f.On[ifName] }

func (f *FakeWifiWatch) Now(context.Context) WifiNow { return f.Is }
