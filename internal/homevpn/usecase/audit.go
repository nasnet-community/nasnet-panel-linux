package usecase

import (
	"context"
	"encoding/json"

	auditDomain "github.com/nasnet-community/nasnet-panel-linux/internal/audit/domain"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/events"
)

const (
	auditSetUp         auditDomain.AuditAction = "home_vpn.set_up"
	auditRetry         auditDomain.AuditAction = "home_vpn.retry"
	auditTurn          auditDomain.AuditAction = "home_vpn.turn"
	auditHost          auditDomain.AuditAction = "home_vpn.host"
	auditSite          auditDomain.AuditAction = "home_vpn.site"
	auditRemove        auditDomain.AuditAction = "home_vpn.remove"
	auditLeave         auditDomain.AuditAction = "home_vpn.leave_run"
	auditLeft          auditDomain.AuditAction = "home_vpn.left_on_vps"
	auditUpdate        auditDomain.AuditAction = "home_vpn.vps_update"
	auditAddress       auditDomain.AuditAction = "home_vpn.address_changed"
	auditPersonAdd     auditDomain.AuditAction = "home_vpn.person_add"
	auditPersonLink    auditDomain.AuditAction = "home_vpn.person_link"
	auditPersonTurn    auditDomain.AuditAction = "home_vpn.person_turn"
	auditPersonRemove  auditDomain.AuditAction = "home_vpn.person_remove"
	auditPersonEdit    auditDomain.AuditAction = "home_vpn.person_edit"
	auditPersonNewLink auditDomain.AuditAction = "home_vpn.person_new_link"
	auditPanelAccess   auditDomain.AuditAction = "network.panel_access"
)

// eventAddressChanged tells the open pages that everybody needs a new code.
const eventAddressChanged events.EventType = "home_vpn.address_changed"

// audit writes down who changed what. Links and logins stay out of it.
func (s *Service) audit(ctx context.Context, action auditDomain.AuditAction, what any) {
	s.auditBy(ctx, whoAsks(ctx), action, what)
}

func (s *Service) auditBy(ctx context.Context, who by, action auditDomain.AuditAction, what any) {
	if s.d.Audit == nil {
		return
	}
	text, err := json.Marshal(what)
	if err != nil {
		text = nil
	}
	source := "web"
	if who.Name == "" {
		source = "system"
	}
	s.d.Audit.Log(ctx, &auditDomain.AuditLog{
		Action: string(action), ActorName: who.Name, EntityType: "home_vpn", NewValues: string(text),
		IPAddress: who.IP, RequestID: who.RequestID, Source: source,
	})
}

func (s *Service) tell(kind events.EventType, what map[string]any) {
	if s.d.Bus != nil {
		s.d.Bus.Publish(events.Event{Type: kind, Timestamp: s.d.Now(), Payload: what})
	}
}
