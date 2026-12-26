package domain

// What a TrafficHour counts, and so what its Subject names.
const (
	TrafficPath = "path" // PathDomestic or PathForeign
	TrafficLine = "line" // the interface name
	TrafficVPN  = "vpn"  // the profile ID
)

const (
	PathDomestic = "domestic"
	PathForeign  = "foreign"
)

// States a PathSpan can hold. A path uses the first four, a VPN down, in use and
// spare, a line working and down.
const (
	SpanWorking = "working"
	SpanBlocked = "blocked"
	SpanDown    = "down"
	SpanOff     = "off" // nobody was watching: the router was off
	SpanInUse   = "in_use"
	SpanSpare   = "spare"
)

// TrafficHour is the bytes of one local hour.
type TrafficHour struct {
	ID       uint   `gorm:"primarykey"`
	HourUnix int64  `gorm:"uniqueIndex:ux_net_traffic_hour,priority:1;not null"`
	Kind     string `gorm:"uniqueIndex:ux_net_traffic_hour,priority:2;size:8;not null"`
	Subject  string `gorm:"uniqueIndex:ux_net_traffic_hour,priority:3;size:32;not null"`
	RxBytes  int64  `gorm:"not null;default:0"`
	TxBytes  int64  `gorm:"not null;default:0"`
}

func (TrafficHour) TableName() string { return "network_traffic_hours" }

// VPNTraffic is what a VPN carried since someone last reset it. The hours stay as
// they are: a reset is about this number only.
type VPNTraffic struct {
	ProfileID uint  `gorm:"primarykey;autoIncrement:false"`
	RxBytes   int64 `gorm:"not null;default:0"`
	TxBytes   int64 `gorm:"not null;default:0"`
	SinceUnix int64 `gorm:"not null;default:0"`
}

func (VPNTraffic) TableName() string { return "network_vpn_traffic" }

// PathSpan is one stretch in one state. ToUnix keeps moving while it is open, so
// after a crash it already says when the panel last knew.
type PathSpan struct {
	ID       uint   `gorm:"primarykey"`
	Subject  string `gorm:"index;size:40;not null"` // a path, "vpn:<id>" or "line:<if>"
	State    string `gorm:"size:16;not null"`
	Name     string `gorm:"size:120;not null;default:''"` // what it was called then
	FromUnix int64  `gorm:"not null"`
	ToUnix   int64  `gorm:"index;not null"`
	Open     bool   `gorm:"not null"`
}

func (PathSpan) TableName() string { return "network_path_spans" }

// TrafficCounter is the last reading of one interface, so a restarted panel
// counts on from it.
type TrafficCounter struct {
	IfName    string `gorm:"primarykey;size:32"`
	Owner     string `gorm:"size:32;not null;default:''"` // the VPN behind a tunnel
	BootID    string `gorm:"size:40;not null;default:''"`
	RxBytes   int64  `gorm:"not null;default:0"`
	TxBytes   int64  `gorm:"not null;default:0"`
	RxPackets int64  `gorm:"not null;default:0"`
	TxPackets int64  `gorm:"not null;default:0"`
	AtUnix    int64  `gorm:"not null;default:0"`
}

func (TrafficCounter) TableName() string { return "network_traffic_counters" }
