package main

import (
	"fmt"
	"strings"
	"testing"
)

func TestRender(t *testing.T) {
	var v4 []string
	for i := range 1200 {
		v4 = append(v4, fmt.Sprintf("198.18.%d.%d/32", i/256, i%256))
	}
	got, err := render("202612250510", append(v4, "10.0.0.0/24"), []string{"2a01:5ec0::/29"})
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(got)), "\n")
	if len(lines) != 1202 || !strings.Contains(lines[0], "202612250510") || lines[1201] != "2a01:5ec0::/29" {
		t.Errorf("%d lines, from %q to %q", len(lines), lines[0], lines[len(lines)-1])
	}
	for name, bad := range map[string][2][]string{
		"half a list":     {v4[:500], nil},
		"everything":      {append([]string{"0.0.0.0/0"}, v4...), nil},
		"all of IPv6":     {v4, []string{"::/0"}},
		"private IPv6":    {v4, []string{"fd00::/32"}},
		"IPv4 as IPv6":    {v4, []string{"198.18.0.0/24"}},
		"a page of words": {[]string{"<html>"}, nil},
	} {
		if _, err := render("x", bad[0], bad[1]); err == nil {
			t.Errorf("%s was written", name)
		}
	}
}
