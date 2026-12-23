package usecase

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"

	settingDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setting/domain"
	"github.com/nasnet-community/nasnet-panel-linux/internal/setup/system"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"gorm.io/gorm"
)

// ledger is what the setup did to this server and may have to take back. Each
// thing is written down before it is done, in one settings row, so a power cut
// can't leave anything nobody knows about. No secrets and no names go in.
type ledger struct {
	Ports []system.Rule `json:"ports,omitempty"` // closed again once nothing needs them
	Run   *unfinished   `json:"run,omitempty"`
}

// unfinished is a setup under way, or one that isn't taken back yet.
type unfinished struct {
	ID          string         `json:"id"`
	Steps       []string       `json:"steps"`
	At          string         `json:"at,omitempty"`
	Ports       []system.Rule  `json:"ports,omitempty"`
	Certificate string         `json:"certificate,omitempty"` // the domain a new one is for
	Address     *addressChange `json:"address,omitempty"`
	Connection  string         `json:"connection,omitempty"` // its tag, which exists before its id
	Person      *newPerson     `json:"person,omitempty"`
}

type addressChange struct {
	Old string `json:"old"`
	New string `json:"new"`
}

// newPerson finds the person even when the power went before the id was known.
type newPerson struct {
	ID    uint   `json:"id,omitempty"`
	After uint   `json:"after"` // the newest person before this one
	Mark  string `json:"mark"`
}

func personMark(run, name string) string {
	sum := sha256.Sum256([]byte(run + " " + name))
	return hex.EncodeToString(sum[:8])
}

func (s *ServerSetup) readLedger(ctx context.Context) (ledger, error) {
	var l ledger
	row, err := s.d.Repo.GetByKey(ctx, settingDomain.SetupPortsKey)
	if errors.Is(err, gorm.ErrRecordNotFound) || (err == nil && row.Value == "") {
		return l, nil
	}
	if err != nil {
		return l, err
	}
	if err := json.Unmarshal([]byte(row.Value), &l); err != nil {
		// Holding on to it would block every later setup.
		logger.GetLogger().WithError(err).Error("[Setup] The list of what the setup did can't be read; starting a new one")
		return ledger{}, nil
	}
	return l, nil
}

func (l ledger) row() (*settingDomain.Setting, error) {
	b, err := json.Marshal(l)
	if err != nil {
		return nil, err
	}
	return settingDomain.SetupSetting(settingDomain.SetupPortsKey, string(b)), nil
}

// keep makes what the run did final. Its ports are closed with the others.
func (l *ledger) keep() {
	if l.Run != nil {
		l.Ports, l.Run = withRules(l.Ports, l.Run.Ports), nil
	}
}

func (s *ServerSetup) saveLedger(ctx context.Context, l ledger) error {
	row, err := l.row()
	if err != nil {
		return err
	}
	return s.d.Repo.UpdateMany(ctx, []*settingDomain.Setting{row})
}

func (s *ServerSetup) changeLedger(ctx context.Context, change func(*ledger)) error {
	s.books.Lock()
	defer s.books.Unlock()
	l, err := s.readLedger(ctx)
	if err != nil {
		return err
	}
	change(&l)
	return s.saveLedger(ctx, l)
}

// note changes the entry of run id.
func (s *ServerSetup) note(ctx context.Context, id string, change func(*unfinished)) error {
	found := false
	err := s.changeLedger(ctx, func(l *ledger) {
		if found = l.Run != nil && l.Run.ID == id; found {
			change(l.Run)
		}
	})
	if err == nil && !found {
		err = errors.New("this setup is no longer on record")
	}
	return err
}

func withRules(have, more []system.Rule) []system.Rule {
	for _, r := range more {
		if !slices.Contains(have, r) {
			have = append(have, r)
		}
	}
	return have
}

// begin puts a new run on record. What an earlier one left has to go first.
func (s *ServerSetup) begin(ctx context.Context, id string, steps []string) error {
	if err := s.takeBack(ctx); err != nil {
		return &stepError{message: "Something from the last try couldn't be taken back. The panel's log has the details.", cause: err}
	}
	return s.changeLedger(ctx, func(l *ledger) { l.Run = &unfinished{ID: id, Steps: steps} })
}
