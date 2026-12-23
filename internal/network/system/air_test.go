package system

import "testing"

const iwScanSample = `BSS 11:22:33:44:55:66(on wlp3s0)
	last seen: 1234.567s [boottime]
	TSF: 1234567 usec (0d, 00:00:01)
	freq: 2437.0
	beacon interval: 100 TUs
	capability: ESS Privacy ShortSlotTime (0x0411)
	signal: -47.00 dBm
	last seen: 20 ms ago
	SSID: STARLINK
	Supported rates: 1.0* 2.0* 5.5* 11.0*
	DS Parameter set: channel 6
	RSN:	 * Version: 1
		 * Group cipher: CCMP
BSS 22:22:33:44:55:66(on wlp3s0)
	freq: 5180
	capability: ESS (0x0001)
	signal: -81.00 dBm
	SSID: Cafe: free
BSS 33:22:33:44:55:66(on wlp3s0)
	freq: 2412
	capability: ESS Privacy (0x0011)
	signal: -60.00 dBm
	SSID: 
BSS 44:22:33:44:55:66(on wlp3s0) -- associated
	freq: 2462
	capability: ESS Privacy (0x0011)
	signal: -55.00 dBm
	SSID: \xd8\xae\xd8\xa7\xd9\x86\xd9\x87
	WPA:	 * Version: 1
`

func TestParseIWScan(t *testing.T) {
	got := ParseIWScan(iwScanSample)
	want := []AirNetwork{
		{SSID: "STARLINK", SignalDBm: -47, FreqMHz: 2437, Secure: true},
		{SSID: "خانه", SignalDBm: -55, FreqMHz: 2462, Secure: true},
		{SSID: "Cafe: free", SignalDBm: -81, FreqMHz: 5180},
	}
	if len(got) != len(want) {
		t.Fatalf("got %d networks, want %d (hidden ones out): %+v", len(got), len(want), got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("network %d = %+v, want %+v", i, got[i], want[i])
		}
	}
}

func TestParseIWScan_Garbage(t *testing.T) {
	for _, s := range []string{"", "command failed: Network is down (-100)", "\tSSID: before any BSS"} {
		if got := ParseIWScan(s); len(got) != 0 {
			t.Errorf("%q gave %+v", s, got)
		}
	}
}
