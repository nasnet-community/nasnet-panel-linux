package usecase

import (
	"io"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/sirupsen/logrus"

	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
)

// logs is everything any test here logged.
var logs logged

type logged struct {
	mu   sync.Mutex
	text strings.Builder
}

func (l *logged) Levels() []logrus.Level { return logrus.AllLevels }

func (l *logged) Fire(e *logrus.Entry) error {
	line, err := e.String()
	l.mu.Lock()
	defer l.mu.Unlock()
	l.text.WriteString(line)
	return err
}

func (l *logged) has(text string) bool { return l.count(text) > 0 }

func (l *logged) count(text string) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return strings.Count(l.text.String(), text)
}

func TestMain(m *testing.M) {
	logger.GetLogger().AddHook(&logs)
	logger.GetLogger().SetOutput(io.Discard)
	os.Exit(m.Run())
}
