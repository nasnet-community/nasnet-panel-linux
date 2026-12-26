// Command gen-iran-list writes the list of Iranian ranges that pkg/geoip embeds,
// from one release of nasnet-community/prefix-fetcher: the ranges networks in
// Iran announce, like the NasNet API's "bgp" list, but without a router's ID. It
// is run by hand, so a build needs neither the ID nor the network.
package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/netip"
	"os"
	"strings"
	"time"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/geoip"
)

const releases = "https://github.com/nasnet-community/prefix-fetcher/releases/download/"

func main() {
	release := flag.String("release", "", "the prefix-fetcher release to take")
	out := flag.String("o", "", "the file to write")
	flag.Parse()
	if err := run(*release, *out); err != nil {
		fmt.Fprintln(os.Stderr, "gen-iran-list:", err)
		os.Exit(1)
	}
}

func run(release, out string) error {
	if release == "" || out == "" {
		return errors.New("-release and -o are needed")
	}
	v4, err := fetch(release + "/ir_prefixes_v4_collapsed.txt")
	if err != nil {
		return err
	}
	v6, err := fetch(release + "/ir_prefixes_v6_collapsed.txt")
	if err != nil {
		return err
	}
	data, err := render(release, v4, v6)
	if err != nil {
		return err
	}
	return os.WriteFile(out, data, 0o644)
}

func fetch(path string) ([]string, error) {
	resp, err := (&http.Client{Timeout: time.Minute}).Get(releases + path)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%s: %s", path, resp.Status)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	return strings.Fields(string(b)), err
}

func render(release string, v4, v6 []string) ([]byte, error) {
	v4, err := geoip.CheckRanges(v4)
	if err != nil {
		return nil, err
	}
	if err := geoip.AcceptRefresh(len(v4), 0); err != nil {
		return nil, err
	}
	for _, s := range v6 {
		if p, err := netip.ParsePrefix(s); err != nil || !p.Addr().Is6() || !p.Addr().IsGlobalUnicast() || p.Addr().IsPrivate() || p.Bits() < 20 || p != p.Masked() {
			return nil, fmt.Errorf("bad IPv6 range %q", s)
		}
	}
	return []byte("# Announced by networks in Iran, from prefix-fetcher " + release + ". Written by cmd/gen-iran-list.\n" +
		strings.Join(append(v4, v6...), "\n") + "\n"), nil
}
