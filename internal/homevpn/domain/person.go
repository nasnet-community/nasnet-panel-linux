package domain

import "time"

// MaxLimit is far more than a home line moves, and far from where int64 ends.
const MaxLimit = 1_000_000 << 30

// PersonRequest is somebody new.
type PersonRequest struct {
	Name   string     `json:"name"`
	Limit  int64      `json:"limit_bytes"` // both directions, 0 for none
	EndsAt *time.Time `json:"ends_at"`     // nil for never
}

// PersonChange is one Save of the page. What is nil stays as it is.
type PersonChange struct {
	Name      *string    `json:"name"`
	Limit     *int64     `json:"limit_bytes"`
	EndsAt    *time.Time `json:"ends_at"`
	NoEnd     bool       `json:"no_end"`
	ResetUsed bool       `json:"reset_used"`
}

func (r PersonRequest) Check(now time.Time) []Finding {
	return checkPerson(&r.Name, &r.Limit, r.EndsAt, now)
}

func (c PersonChange) Check(now time.Time) []Finding {
	return checkPerson(c.Name, c.Limit, c.EndsAt, now)
}

func checkPerson(name *string, limit *int64, ends *time.Time, now time.Time) (out []Finding) {
	reject := func(field, say string) { out = append(out, Finding{LevelReject, field, say}) }
	if name != nil && *name == "" {
		reject(FieldPerson, SayNoPerson)
	}
	if limit != nil && (*limit < 0 || *limit > MaxLimit) {
		reject(FieldLimit, SayBadLimit)
	}
	if ends != nil && !ends.After(now) {
		reject(FieldEndsAt, SayDayPassed)
	}
	return out
}
