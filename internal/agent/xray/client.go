package xray

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"time"

	handlerService "github.com/xtls/xray-core/app/proxyman/command"
	statsService "github.com/xtls/xray-core/app/stats/command"
	"github.com/xtls/xray-core/common/protocol"
	"github.com/xtls/xray-core/common/serial"
	hysteriaAccount "github.com/xtls/xray-core/proxy/hysteria/account"
	"github.com/xtls/xray-core/proxy/trojan"
	"github.com/xtls/xray-core/proxy/vless"
	"github.com/xtls/xray-core/proxy/vmess"
	"google.golang.org/grpc"
	"google.golang.org/grpc/connectivity"
	"google.golang.org/grpc/credentials/insecure"
)

// LocalClient wraps communication with the local xray-core gRPC API
type LocalClient struct {
	mu      sync.Mutex
	addr    string
	timeout time.Duration
	conn    *grpc.ClientConn
	closed  bool
}

// NewLocalClient creates a new client to talk to local xray-core API
func NewLocalClient(addr string, timeout time.Duration) *LocalClient {
	if timeout == 0 {
		timeout = 10 * time.Second
	}
	return &LocalClient{
		addr:    addr,
		timeout: timeout,
	}
}

// dial reuses one HTTP/2 connection. gRPC reconnects it after Xray restarts.
// Readiness waits remain bounded by the caller and the configured dial timeout.
func (c *LocalClient) dial(ctx context.Context) (*grpc.ClientConn, error) {
	dialCtx, cancel := context.WithTimeout(ctx, c.timeout)
	defer cancel()
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return nil, fmt.Errorf("local xray client is closed")
	}
	if c.conn == nil {
		conn, err := grpc.NewClient(c.addr, grpc.WithTransportCredentials(insecure.NewCredentials()))
		if err != nil {
			c.mu.Unlock()
			return nil, err
		}
		c.conn = conn
	}
	conn, addr := c.conn, c.addr
	c.mu.Unlock()
	for {
		if err := dialCtx.Err(); err != nil {
			return nil, fmt.Errorf("connect to local xray API at %s: %w", addr, err)
		}
		state := conn.GetState()
		if state == connectivity.Ready {
			return conn, nil
		}
		if state == connectivity.Shutdown {
			return nil, fmt.Errorf("local xray connection closed")
		}
		if state == connectivity.Idle {
			conn.Connect()
		}
		if !conn.WaitForStateChange(dialCtx, state) {
			return nil, fmt.Errorf("connect to local xray API at %s: %w", addr, dialCtx.Err())
		}
	}
}

// SetAddress updates the shared client in place, including traffic collectors
// holding this pointer, and releases the previous endpoint's connection.
func (c *LocalClient) SetAddress(addr string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.addr == addr {
		return
	}
	c.addr = addr
	if c.conn != nil {
		_ = c.conn.Close()
		c.conn = nil
	}
}

func (c *LocalClient) Close() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.closed = true
	if c.conn != nil {
		err := c.conn.Close()
		c.conn = nil
		return err
	}
	return nil
}

// AddUser adds a user to an inbound handler
func (c *LocalClient) AddUser(ctx context.Context, inboundTag, email, uuid, protocolType, flow, encryption string, level int32, reverseTags ...string) error {
	conn, err := c.dial(ctx)
	if err != nil {
		return err
	}

	client := handlerService.NewHandlerServiceClient(conn)

	// Build user based on protocol
	user := &protocol.User{
		Level: uint32(level),
		Email: email,
	}

	switch strings.ToLower(protocolType) {
	case "vless":
		account := &vless.Account{
			Id:         uuid,
			Flow:       flow,
			Encryption: encryption,
		}
		if len(reverseTags) > 0 && reverseTags[0] != "" {
			account.Reverse = &vless.Reverse{Tag: reverseTags[0]}
		}
		user.Account = serial.ToTypedMessage(account)
	case "vmess":
		user.Account = serial.ToTypedMessage(&vmess.Account{
			Id: uuid,
		})
	case "trojan":
		user.Account = serial.ToTypedMessage(&trojan.Account{
			Password: uuid, // Trojan uses password, not UUID
		})
	case "hysteria2", "hysteria":
		user.Account = serial.ToTypedMessage(&hysteriaAccount.Account{
			Auth: uuid,
		})
	default:
		return fmt.Errorf("unsupported protocol: %s", protocolType)
	}

	addUserOp := &handlerService.AddUserOperation{
		User: user,
	}

	req := &handlerService.AlterInboundRequest{
		Tag:       inboundTag,
		Operation: serial.ToTypedMessage(addUserOp),
	}

	_, err = client.AlterInbound(ctx, req)
	if err != nil {
		return fmt.Errorf("failed to add user %s: %w", email, err)
	}
	return nil
}

// RemoveUser removes a user from an inbound handler
func (c *LocalClient) RemoveUser(ctx context.Context, inboundTag, email string) error {
	conn, err := c.dial(ctx)
	if err != nil {
		return err
	}

	client := handlerService.NewHandlerServiceClient(conn)

	removeUserOp := &handlerService.RemoveUserOperation{
		Email: email,
	}

	req := &handlerService.AlterInboundRequest{
		Tag:       inboundTag,
		Operation: serial.ToTypedMessage(removeUserOp),
	}

	_, err = client.AlterInbound(ctx, req)
	if err != nil {
		return fmt.Errorf("failed to remove user %s: %w", email, err)
	}
	return nil
}

// RemoveOutbound removes an outbound handler by tag
func (c *LocalClient) RemoveOutbound(ctx context.Context, tag string) error {
	conn, err := c.dial(ctx)
	if err != nil {
		return err
	}
	_, err = handlerService.NewHandlerServiceClient(conn).RemoveOutbound(ctx, &handlerService.RemoveOutboundRequest{Tag: tag})
	if err != nil {
		return fmt.Errorf("failed to remove outbound %s: %w", tag, err)
	}
	return nil
}

// User represents a user in Xray
type User struct {
	Email string
	Level uint32
	// UUID is the id of a VLESS or VMess client, empty for other protocols. A
	// hub needs it to see a client that Xray took back from its config file.
	UUID string
}

// GetInboundUsers retrieves users from an inbound handler
func (c *LocalClient) GetInboundUsers(ctx context.Context, inboundTag string) ([]*User, error) {
	conn, err := c.dial(ctx)
	if err != nil {
		return nil, err
	}

	client := handlerService.NewHandlerServiceClient(conn)

	req := &handlerService.GetInboundUserRequest{
		Tag: inboundTag,
	}

	resp, err := client.GetInboundUsers(ctx, req)
	if err != nil {
		return nil, fmt.Errorf("failed to get users from inbound %s: %w", inboundTag, err)
	}

	users := make([]*User, 0, len(resp.Users))
	for _, u := range resp.Users {
		users = append(users, &User{
			Email: u.Email,
			Level: u.Level,
			UUID:  accountID(u.Account),
		})
	}

	return users, nil
}

// accountID is the id in a VLESS or VMess account, or "" for any other.
func accountID(account *serial.TypedMessage) string {
	if account == nil {
		return ""
	}
	inst, err := account.GetInstance()
	if err != nil {
		return ""
	}
	switch a := inst.(type) {
	case *vless.Account:
		return a.Id
	case *vmess.Account:
		return a.Id
	}
	return ""
}

// UserStats holds user traffic statistics
type UserStats struct {
	Email    string
	Uplink   int64
	Downlink int64
}

// GetUserStats retrieves traffic statistics for a user
func (c *LocalClient) GetUserStats(ctx context.Context, email string, reset bool) (*UserStats, error) {
	conn, err := c.dial(ctx)
	if err != nil {
		return nil, err
	}

	client := statsService.NewStatsServiceClient(conn)

	// Get uplink
	uplinkReq := &statsService.GetStatsRequest{
		Name:   fmt.Sprintf("user>>>%s>>>traffic>>>uplink", email),
		Reset_: reset,
	}
	uplinkResp, err := client.GetStats(ctx, uplinkReq)
	var uplink int64
	if err == nil && uplinkResp.Stat != nil {
		uplink = uplinkResp.Stat.Value
	}

	// Get downlink
	downlinkReq := &statsService.GetStatsRequest{
		Name:   fmt.Sprintf("user>>>%s>>>traffic>>>downlink", email),
		Reset_: reset,
	}
	downlinkResp, err := client.GetStats(ctx, downlinkReq)
	var downlink int64
	if err == nil && downlinkResp.Stat != nil {
		downlink = downlinkResp.Stat.Value
	}

	return &UserStats{
		Email:    email,
		Uplink:   uplink,
		Downlink: downlink,
	}, nil
}

// XrayStats holds aggregated traffic statistics
type XrayStats struct {
	UserUplink       map[string]int64
	UserDownlink     map[string]int64
	InboundUplink    map[string]int64
	InboundDownlink  map[string]int64
	OutboundUplink   map[string]int64
	OutboundDownlink map[string]int64
	TotalUplink      int64
	TotalDownlink    int64
}

// countsInTotal reports whether an inbound's bytes belong in the node total.
// The api inbound is loopback control traffic, and a tunnel's SOCKS inbound
// (tag prefix pkg/xray.TunnelSocksTagPrefix) carries bytes its tunnel core
// already counts. hv-target only carries REALITY's handshakes with its site,
// and hv-udp-hop what came in by the people's connection a moment before.
func countsInTotal(tag string) bool {
	return tag != "api" && tag != "hv-target" && tag != "hv-udp-hop" && !strings.HasPrefix(tag, "tunnel-socks-")
}

// QueryStats queries traffic statistics matching a pattern
func (c *LocalClient) QueryStats(ctx context.Context, pattern string, reset bool) (*XrayStats, error) {
	conn, err := c.dial(ctx)
	if err != nil {
		return nil, err
	}

	client := statsService.NewStatsServiceClient(conn)

	// Query all stats
	req := &statsService.QueryStatsRequest{
		Pattern: pattern,
		Reset_:  reset,
	}

	resp, err := client.QueryStats(ctx, req)
	if err != nil {
		return nil, fmt.Errorf("failed to query stats: %w", err)
	}

	stats := &XrayStats{
		UserUplink:       make(map[string]int64),
		UserDownlink:     make(map[string]int64),
		InboundUplink:    make(map[string]int64),
		InboundDownlink:  make(map[string]int64),
		OutboundUplink:   make(map[string]int64),
		OutboundDownlink: make(map[string]int64),
	}

	for _, stat := range resp.Stat {
		parts := strings.Split(stat.Name, ">>>")
		if len(parts) < 4 {
			continue
		}

		category := parts[0]
		name := parts[1]
		direction := parts[3]

		switch category {
		case "user":
			if direction == "uplink" {
				stats.UserUplink[name] = stat.Value
				stats.TotalUplink += stat.Value
			} else if direction == "downlink" {
				stats.UserDownlink[name] = stat.Value
				stats.TotalDownlink += stat.Value
			}
		case "inbound":
			if direction == "uplink" {
				stats.InboundUplink[name] = stat.Value
				if countsInTotal(name) {
					stats.TotalUplink += stat.Value
				}
			} else if direction == "downlink" {
				stats.InboundDownlink[name] = stat.Value
				if countsInTotal(name) {
					stats.TotalDownlink += stat.Value
				}
			}
		case "outbound":
			if direction == "uplink" {
				stats.OutboundUplink[name] = stat.Value
			} else if direction == "downlink" {
				stats.OutboundDownlink[name] = stat.Value
			}
		}
	}

	return stats, nil
}

// Ping checks if the local xray API is reachable
func (c *LocalClient) Ping(ctx context.Context) error {
	_, err := c.dial(ctx)
	if err != nil {
		return err
	}

	// Just establishing a connection is enough for a ping
	return nil
}

// GetVersion: xray-core doesn't expose version via gRPC. Callers needing
// the version must shell out to `xray version`.
func (c *LocalClient) GetVersion(ctx context.Context) (string, error) {
	return "", nil
}

// GetAllOnlineUsers returns emails with active sessions using Xray's GetStatsOnline API.
// Falls back to traffic-based heuristic if the API is unavailable.
func (c *LocalClient) GetAllOnlineUsers(ctx context.Context) ([]string, error) {
	conn, err := c.dial(ctx)
	if err != nil {
		return nil, err
	}

	client := statsService.NewStatsServiceClient(conn)

	// Try statsUserOnline: query all user online stats
	req := &statsService.QueryStatsRequest{
		Pattern: "user>>>",
		Reset_:  false,
	}

	resp, err := client.QueryStats(ctx, req)
	if err != nil {
		return nil, fmt.Errorf("failed to query stats: %w", err)
	}

	// Collect users with online sessions (stat name: user>>>email>>>online, value > 0)
	onlineEmails := make(map[string]struct{})
	hasOnlineStats := false

	for _, stat := range resp.Stat {
		parts := strings.Split(stat.Name, ">>>")
		if len(parts) >= 3 && parts[2] == "online" && stat.Value > 0 {
			hasOnlineStats = true
			onlineEmails[parts[1]] = struct{}{}
		}
	}

	// If we found online stats, use them (statsUserOnline is available)
	if hasOnlineStats {
		result := make([]string, 0, len(onlineEmails))
		for email := range onlineEmails {
			result = append(result, email)
		}
		return result, nil
	}

	// Fallback: traffic-based heuristic (users with traffic > 0)
	userTraffic := make(map[string]int64)
	for _, stat := range resp.Stat {
		if !strings.Contains(stat.Name, ">>>traffic>>>") {
			continue
		}
		parts := strings.Split(stat.Name, ">>>")
		if len(parts) >= 2 && parts[1] != "" {
			userTraffic[parts[1]] += stat.Value
		}
	}

	var result []string
	for email, traffic := range userTraffic {
		if traffic > 0 {
			result = append(result, email)
		}
	}
	return result, nil
}

// GetUserOnlineIPs returns the IPs currently connected for a specific user
// using Xray's GetStatsOnlineIpList API
func (c *LocalClient) GetUserOnlineIPs(ctx context.Context, email string) (map[string]int64, error) {
	conn, err := c.dial(ctx)
	if err != nil {
		return nil, err
	}

	client := statsService.NewStatsServiceClient(conn)

	statName := fmt.Sprintf("user>>>%s>>>online", email)
	req := &statsService.GetStatsRequest{
		Name:   statName,
		Reset_: false,
	}

	resp, err := client.GetStatsOnlineIpList(ctx, req)
	if err != nil {
		if strings.Contains(err.Error(), "not found") {
			return nil, nil
		}
		return nil, fmt.Errorf("failed to get online IPs for %s: %w", email, err)
	}

	return resp.Ips, nil
}
