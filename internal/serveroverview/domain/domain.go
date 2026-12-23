package domain

import "time"

// DayMark is what this month's traffic said when the panel's own day began. The
// daily rows follow UTC days, so "today" is what came after the mark.
type DayMark struct {
	Day       string `gorm:"primaryKey;size:10"` // 2026-12-22, in the panel's timezone
	Rx        int64
	Tx        int64
	CreatedAt time.Time
}

func (DayMark) TableName() string { return "server_day_marks" }

// Kinds of attention, in the order people should hear about them.
const (
	KindEnded  = "ended"
	KindUsedUp = "used_up"
	KindEnding = "ending"
	KindData   = "data"
)

const (
	HealthGood    = "good"
	HealthBusy    = "busy"
	HealthProblem = "problem"
)

const (
	ServerWorking     = "working"
	ServerDown        = "down"
	ServerMaintenance = "maintenance"
	ServerOff         = "off"
)
