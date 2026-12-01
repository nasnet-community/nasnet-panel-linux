// SPDX-License-Identifier: AGPL-3.0-or-later

package sitename

import "testing"

func TestClass(t *testing.T) {
	for name, want := range map[string]int{
		"digikala.com":             Site,
		"www.digikala.com":         Site,
		"WWW.Digikala.com.":        Site,
		"shop.co.ir":               Site,
		"api.example.ir":           Subdomain,
		"academy.nabigold.com":     Subdomain,
		"server30e.irwebspace.com": Server,
		"cp195.mihan.me":           Server,
		"server.bamorabi.ir":       Server,
		"host.farasign.com":        Server,
		"2.cloud59.example.com":    Server,
		"185-94-96-186.plesk.page": Server,
		"box116.routesniff.net":    Server,
		"localhost":                Server,
	} {
		if got := Class(name); got != want {
			t.Errorf("%s: class %d, want %d", name, got, want)
		}
	}
}
