package geoip

import (
	"net/netip"
	"slices"
	"testing"
)

func TestIranAnnounced(t *testing.T) {
	cs, err := IranAnnounced()
	if err != nil {
		t.Fatal(err)
	}
	if got, err := CheckRanges(cs.V4); err != nil || !slices.Equal(got, cs.V4) || len(got) < 2000 || len(cs.V6) < 100 {
		t.Fatalf("%d and %d ranges, %v", len(cs.V4), len(cs.V6), err)
	}
	has := func(ip string) bool {
		return slices.ContainsFunc(append(slices.Clone(cs.V4), cs.V6...), func(s string) bool {
			return netip.MustParsePrefix(s).Contains(netip.MustParseAddr(ip))
		})
	}
	for ip, want := range map[string]bool{
		"217.218.127.127": true, "217.218.155.155": true, "178.22.122.100": true, "5.22.0.9": true,
		"8.8.8.8": false, "1.1.1.1": false, "104.16.0.1": false, "10.0.0.1": false,
		// registered in Iran and rented out abroad
		"185.126.156.1": false, "62.60.236.1": false, "213.176.32.1": false,
	} {
		if has(ip) != want {
			t.Errorf("%s: on the list %v, want %v", ip, !want, want)
		}
	}
}
