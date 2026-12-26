package domain

import "testing"

func TestGuestCIDR_KeepsClearOfTheHomeAndTheLines(t *testing.T) {
	wan := func(addr string) []NetworkInterface { return []NetworkInterface{{Role: RoleWAN, StaticAddress: addr}} }
	for name, c := range map[string]struct {
		home string
		rows []NetworkInterface
		want string
	}{
		"as it comes":         {"10.77.0.1/24", nil, "10.79.0.1/24"},
		"a home that has it":  {"10.79.0.5/24", nil, "172.30.79.1/24"},
		"a very big home":     {"10.0.0.1/8", nil, "172.30.79.1/24"},
		"a line that has it":  {"10.77.0.1/24", wan("10.79.0.2/16"), "172.30.79.1/24"},
		"a home and a line":   {"10.0.0.1/8", wan("172.16.0.5/12"), "192.168.179.1/24"},
		"a line with no home": {"192.168.0.1/16", append(wan("10.79.0.2/24"), wan("172.30.0.2/16")...), "10.179.0.1/24"},
		"nothing is free":     {"192.168.0.1/16", append(wan("10.79.0.2/8"), wan("172.30.0.2/16")...), ""},
	} {
		if got := GuestCIDR(LANConfig{CIDR: c.home}, c.rows, "192.168.99.1/24"); got != c.want {
			t.Errorf("%s: %q, want %q", name, got, c.want)
		}
	}
}
