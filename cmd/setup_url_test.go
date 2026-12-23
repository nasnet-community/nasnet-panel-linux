package cmd

import "testing"

func TestPanelURL(t *testing.T) {
	for _, c := range []struct {
		host, base string
		tls        bool
		want       string
	}{
		{"10.77.0.1", "", false, "http://10.77.0.1:9761"},
		{"10.77.0.1", "/x7k2m9", true, "https://10.77.0.1:9761/x7k2m9"},
		{"10.77.0.1", "/x7k2m9/", true, "https://10.77.0.1:9761/x7k2m9"},
		{"fd00::1", "/x", true, "https://[fd00::1]:9761/x"},
	} {
		if got := panelURL(c.host, 9761, c.base, c.tls); got != c.want {
			t.Errorf("%s %q: %s, want %s", c.host, c.base, got, c.want)
		}
	}
}
