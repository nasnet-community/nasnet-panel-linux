package http

import (
	"context"
	"crypto/tls"
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/nasnet-community/nasnet-panel-linux/config"
	accessHistoryHttp "github.com/nasnet-community/nasnet-panel-linux/internal/access_history/delivery/http"
	accessHistoryUC "github.com/nasnet-community/nasnet-panel-linux/internal/access_history/usecase"
	accountHttp "github.com/nasnet-community/nasnet-panel-linux/internal/account/delivery/http"
	accountUC "github.com/nasnet-community/nasnet-panel-linux/internal/account/usecase"
	adminHttp "github.com/nasnet-community/nasnet-panel-linux/internal/admin/delivery/http"
	adminUC "github.com/nasnet-community/nasnet-panel-linux/internal/admin/usecase"
	alertHttp "github.com/nasnet-community/nasnet-panel-linux/internal/alerting/delivery/http"
	alertUC "github.com/nasnet-community/nasnet-panel-linux/internal/alerting/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/internal/audit"
	auditHttp "github.com/nasnet-community/nasnet-panel-linux/internal/audit/delivery/http"
	auditDomain "github.com/nasnet-community/nasnet-panel-linux/internal/audit/domain"
	authHttp "github.com/nasnet-community/nasnet-panel-linux/internal/auth/delivery/http"
	authMiddleware "github.com/nasnet-community/nasnet-panel-linux/internal/auth/middleware"
	chatHttp "github.com/nasnet-community/nasnet-panel-linux/internal/chat/delivery/http"
	chatDomain "github.com/nasnet-community/nasnet-panel-linux/internal/chat/domain"
	coreHttp "github.com/nasnet-community/nasnet-panel-linux/internal/core/delivery/http"
	coreUsecase "github.com/nasnet-community/nasnet-panel-linux/internal/core/usecase"
	eventsHttp "github.com/nasnet-community/nasnet-panel-linux/internal/events/delivery/http"
	homevpnHttp "github.com/nasnet-community/nasnet-panel-linux/internal/homevpn/delivery/http"
	mntHTTP "github.com/nasnet-community/nasnet-panel-linux/internal/maintenance/delivery/http"
	mntUC "github.com/nasnet-community/nasnet-panel-linux/internal/maintenance/usecase"
	networkHttp "github.com/nasnet-community/nasnet-panel-linux/internal/network/delivery/http"
	networkUC "github.com/nasnet-community/nasnet-panel-linux/internal/network/usecase"
	nodeHttp "github.com/nasnet-community/nasnet-panel-linux/internal/node/delivery/http"
	nodeHandler "github.com/nasnet-community/nasnet-panel-linux/internal/node/handler"
	nodeRepo "github.com/nasnet-community/nasnet-panel-linux/internal/node/repository"
	nodeUCPkg "github.com/nasnet-community/nasnet-panel-linux/internal/node/usecase"
	serverOverviewHttp "github.com/nasnet-community/nasnet-panel-linux/internal/serveroverview/delivery/http"
	serverOverviewUC "github.com/nasnet-community/nasnet-panel-linux/internal/serveroverview/usecase"
	settingHttp "github.com/nasnet-community/nasnet-panel-linux/internal/setting/delivery/http"
	settingDomain "github.com/nasnet-community/nasnet-panel-linux/internal/setting/domain"
	settingRepo "github.com/nasnet-community/nasnet-panel-linux/internal/setting/repository"
	setupHttp "github.com/nasnet-community/nasnet-panel-linux/internal/setup/delivery/http"
	sniHttp "github.com/nasnet-community/nasnet-panel-linux/internal/sni/delivery/http"
	sniUC "github.com/nasnet-community/nasnet-panel-linux/internal/sni/usecase"
	subHttp "github.com/nasnet-community/nasnet-panel-linux/internal/subscription/delivery/http"
	subRepo "github.com/nasnet-community/nasnet-panel-linux/internal/subscription/repository"
	subUC "github.com/nasnet-community/nasnet-panel-linux/internal/subscription/usecase"
	updateHttp "github.com/nasnet-community/nasnet-panel-linux/internal/update/delivery/http"
	updateUC "github.com/nasnet-community/nasnet-panel-linux/internal/update/usecase"
	userHttp "github.com/nasnet-community/nasnet-panel-linux/internal/user/delivery/http"
	userRepo "github.com/nasnet-community/nasnet-panel-linux/internal/user/repository"
	userUCPkg "github.com/nasnet-community/nasnet-panel-linux/internal/user/usecase"
	userProfileHttp "github.com/nasnet-community/nasnet-panel-linux/internal/userprofile/delivery/http"
	userProfileUC "github.com/nasnet-community/nasnet-panel-linux/internal/userprofile/usecase"
	wireguardUC "github.com/nasnet-community/nasnet-panel-linux/internal/wireguard/usecase"
	xrayHandler "github.com/nasnet-community/nasnet-panel-linux/internal/xray/handler"
	xrayUsecase "github.com/nasnet-community/nasnet-panel-linux/internal/xray/usecase"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/acme"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/auth"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/events"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/httpclient"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/jwt"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/logger"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/maintenance"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/metrics"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/runtimestatus"
	"github.com/nasnet-community/nasnet-panel-linux/pkg/selfsigned"
	httpMiddleware "github.com/nasnet-community/nasnet-panel-linux/transport/http/middleware"
	"gorm.io/gorm"
)

type Server struct {
	engine          *gin.Engine
	httpServer      *http.Server
	chatRateLimiter *chatHttp.ChatRateLimiter
	// what SelfSignedPlainHTTP needs to tell the panel from the rest
	basePath    string
	metricsPath string
	distFS      fs.FS
}

// CoreDeps holds the core business usecases (required)
type CoreDeps struct {
	UserUsecase userUCPkg.UserUsecase
	SubUsecase  subUC.SubscriptionUsecase
	ChatUsecase chatDomain.ChatUsecase
	WGDevice    wireguardUC.DeviceUsecase
	// Tunnels manages the SSH and MTProto tunnel inbounds (optional).
	Tunnels *coreUsecase.CoreUsecase
	// TunnelInstall installs tunnel binaries (telemt) on nodes (optional).
	TunnelInstall *coreUsecase.InstallUsecase
}

// AdminDeps holds admin-panel and extended usecases (optional)
type AdminDeps struct {
	NodePools          *nodeUCPkg.OutboundPoolService
	AdminUsecase       adminUC.AdminUsecase
	AccountUsecase     accountUC.AccountUsecase
	NodeUsecase        nodeUCPkg.NodeUsecase
	SNIUsecase         sniUC.SNIUsecase
	SettingUsecase     settingDomain.SettingUsecase
	CertificateUsecase nodeUCPkg.CertificateUsecase
	AuditUsecase       auditDomain.AuditLogUsecase
	BackupService      *adminUC.BackupService
	PanelUpdates       *updateUC.Usecase
	AlertUsecase       alertUC.AlertUsecase
	MaintenanceUsecase mntUC.Usecase
	NetworkUsecase     networkUC.NetworkUsecase
	RouterMode         bool
	Setup              *setupHttp.Handler
	// HomeVPN is the VPN server on a router.
	HomeVPN *homevpnHttp.Handler

	// UserProfileUsecase serves the admin user page overview and timeline.
	UserProfileUsecase userProfileUC.Usecase
	// ServerOverview is the VPN server's dashboard.
	ServerOverview serverOverviewUC.Usecase
}

// InfraDeps holds infrastructure-level dependencies
type InfraDeps struct {
	DB                *gorm.DB
	JWTManager        *jwt.Manager
	TokenManager      *auth.TokenManager
	EventBus          *events.EventBus
	ACMEManager       *acme.CertManager
	ShutdownCtx       context.Context
	HTTPClientFactory *httpclient.Factory
	// RuntimeStatus is what the running panel knows about itself (settings page).
	RuntimeStatus *runtimestatus.Registry
	// SelfSigned is the panel's own certificate; Active only when it is served.
	SelfSigned *selfsigned.Manager
}

// ConfigDeps holds configuration values
type ConfigDeps struct {
	AdminConfig      config.AdminConfig
	AppConfig        config.AppConfig
	DatabaseConfig   config.DatabaseConfig
	MetricsConfig    config.MetricsConfig
	TelegramBotToken string
	WebFS            embed.FS // embedded SPA filesystem from embed.go
	Version          string   // panel release tag; paste installs fetch the agent of this release
}

// RepoDeps holds repository dependencies
type RepoDeps struct {
	NodeRepository      nodeRepo.NodeRepository
	UsedTokenRepository nodeRepo.UsedTokenRepository
	UserRepository      userRepo.UserRepository
	SubRepository       subRepo.SubscriptionRepository
}

// ServerDeps holds all dependencies for the HTTP server
type ServerDeps struct {
	Core   CoreDeps
	Admin  AdminDeps
	Infra  InfraDeps
	Config ConfigDeps
	Repos  RepoDeps
}

// NewServer creates a new HTTP server with all handlers registered
func NewServer(deps ServerDeps) *Server {
	gin.SetMode(gin.ReleaseMode)
	engine := gin.New()

	basePath := deps.Config.AppConfig.PanelBasePath

	// Middlewares
	engine.Use(gin.Recovery())
	engine.Use(httpMiddleware.RequestIDMiddleware())
	engine.Use(LoggerMiddleware())
	engine.Use(CORSMiddleware(deps.Config.AppConfig.CORSOrigins))
	engine.Use(maintenanceMiddleware(basePath))

	// Prometheus metrics middleware and endpoint; the switch in the settings
	// decides at run time whether they do anything
	var metricsPath string
	if metrics.Registry != nil {
		engine.Use(metrics.GinMiddleware(basePath))
		metricsPath = deps.Config.MetricsConfig.Path
		if metricsPath == "" {
			metricsPath = "/metrics"
		}
		engine.GET(metricsPath, metrics.Endpoint(metrics.Access{
			Username: deps.Config.MetricsConfig.Username, Password: deps.Config.MetricsConfig.Password,
			ScrapePassword: deps.Config.MetricsConfig.ScrapePassword,
		}))
	}

	// /health under the base path too, for whatever only knows the panel's URL
	if basePath := deps.Config.AppConfig.PanelBasePath; basePath != "" {
		engine.GET(basePath+"/health", func(c *gin.Context) { c.JSON(http.StatusOK, gin.H{"status": "ok"}) })
	}

	// the update runner's trial boot asks this over loopback
	if deps.Admin.PanelUpdates != nil {
		updateHttp.NewHandler(deps.Admin.PanelUpdates, nil).RegisterHealth(engine)
	}

	// Health check (liveness)
	engine.GET("/health", func(c *gin.Context) {
		body := gin.H{"status": "ok"}
		// what the installer prints for people to compare with their browser
		if deps.Infra.SelfSigned.Active() {
			body["tls_fingerprint"] = selfsigned.Fingerprint(deps.Infra.SelfSigned.Leaf())
		}
		c.JSON(http.StatusOK, body)
	})

	// Readiness check (checks DB connectivity)
	engine.GET("/health/ready", func(c *gin.Context) {
		if deps.Infra.DB != nil {
			sqlDB, err := deps.Infra.DB.DB()
			if err != nil {
				c.JSON(http.StatusServiceUnavailable, gin.H{"status": "error", "error": "db connection unavailable"})
				return
			}
			if err := sqlDB.Ping(); err != nil {
				c.JSON(http.StatusServiceUnavailable, gin.H{"status": "error", "error": "db ping failed"})
				return
			}
		}
		c.JSON(http.StatusOK, gin.H{"status": "ready"})
	})

	// ACME Challenge Handler (Let's Encrypt)
	if deps.Infra.ACMEManager != nil {
		engine.GET("/.well-known/acme-challenge/:token", func(c *gin.Context) {
			token := c.Param("token")
			if key, ok := deps.Infra.ACMEManager.GetHTTPChallengeKey(token); ok {
				c.String(http.StatusOK, key)
			} else {
				c.String(http.StatusNotFound, "Challenge not found")
			}
		})
	}

	// Public Routes (No Auth)
	// Used for Subscription Links (e.g., /sub/uuid)
	shutdownCtx := deps.Infra.ShutdownCtx
	if shutdownCtx == nil {
		shutdownCtx = context.Background()
	}
	var subAuthSecret string
	if deps.Infra.JWTManager != nil {
		subAuthSecret = deps.Infra.JWTManager.GetSecretKey()
	}
	subHandler := subHttp.NewHandler(deps.Core.SubUsecase, deps.Admin.AccountUsecase, deps.Config.AppConfig.BaseURL, deps.Config.AppConfig.SubPanelURL, shutdownCtx, deps.Admin.SettingUsecase, subAuthSecret)
	// Enable WireGuard device management on the public panel (same UUID+password auth).
	subHandler.SetDeviceUsecase(deps.Core.WGDevice)

	// Build the access-history usecase once for the admin route. The sub-panel
	// no longer exposes access history.
	var accessHistoryUsecase accessHistoryUC.Usecase
	if deps.Repos.NodeRepository != nil && deps.Admin.AccountUsecase != nil && deps.Admin.SettingUsecase != nil {
		accessHistoryUsecase = accessHistoryUC.New(
			deps.Repos.NodeRepository,
			deps.Admin.AccountUsecase,
			deps.Admin.SettingUsecase,
			nil,
		)
	}

	panel := engine.Group(basePath)

	// Subscription public routes live at the root (not behind basePath)
	// so that /sub/:uuid links remain stable regardless of panel base path.
	root := engine.Group("")

	// Maintenance mode: attach the write-guard BEFORE registering public
	// write routes so gin actually applies it. The guard is a pass-through
	// for GET/HEAD/OPTIONS, so it's safe to mount on the entire root group.
	// Admin routes live under api.Group("/api/v1/admin"), a separate subtree,
	// so they are NOT affected by this guard.
	if deps.Admin.MaintenanceUsecase != nil {
		guard := httpMiddleware.NewMaintenanceWriteGuard(deps.Admin.MaintenanceUsecase, deps.Core.SubUsecase)
		root.Use(guard)
	}

	subHandler.RegisterPublicRoutes(root)

	// Maintenance mode: public status endpoint (GET only).
	var mntHandler *mntHTTP.Handler
	if deps.Admin.MaintenanceUsecase != nil {
		mntHandler = mntHTTP.NewHandler(deps.Admin.MaintenanceUsecase, deps.Core.SubUsecase)
		mntHandler.RegisterPublicRoutes(root.Group("/api/v1/public"))
	}

	// Chat handlers (public REST + WebSocket)
	chatHandler := chatHttp.NewHandler(deps.Core.ChatUsecase, deps.Core.SubUsecase)
	chatRateLimiter := chatHttp.NewChatRateLimiter()
	subChatGroup := root.Group("/api/v1/public/sub/:uuid")
	if deps.Admin.MaintenanceUsecase != nil {
		guard := httpMiddleware.NewMaintenanceWriteGuard(deps.Admin.MaintenanceUsecase, deps.Core.SubUsecase)
		subChatGroup.Use(guard)
	}
	chatHandler.RegisterPublicRoutes(subChatGroup, chatRateLimiter)

	// Chat WebSocket — user (widget)
	chatWSHandler := chatHttp.NewWSHandler(
		deps.Core.ChatUsecase,
		deps.Infra.EventBus,
		func(ctx context.Context, configID string) (uint, error) {
			sub, err := deps.Core.SubUsecase.GetByConfigID(ctx, configID)
			if err != nil {
				return 0, err
			}
			if sub.User != nil && sub.User.IsBanned {
				// Banned customers can't chat; refuse the socket like an unknown sub.
				return 0, errors.New("chat closed")
			}
			return sub.ID, nil
		},
		chatRateLimiter,
	)
	chatWSHandler.RegisterRoutes(subChatGroup)

	// Chat WebSocket — admin (per conversation)
	chatWSAdminHandler := chatHttp.NewWSAdminHandler(deps.Core.ChatUsecase, deps.Infra.EventBus, chatRateLimiter)

	// API routes base
	api := panel.Group("/api/v1")
	// a login never works for a request another website sent
	api.Use(authMiddleware.SameSite(
		append(append([]string{}, deps.Config.AppConfig.CORSOrigins...), strings.Split(os.Getenv("NASNET_WS_ALLOWED_ORIGINS"), ",")...),
		func(c *gin.Context) []string {
			own := []string{deps.Config.AppConfig.BaseURL, deps.Config.AppConfig.SubPanelURL}
			if deps.Admin.SettingUsecase != nil {
				for _, key := range []string{"app_base_url", "sub_panel_url"} {
					if v, err := deps.Admin.SettingUsecase.GetByKey(c.Request.Context(), key); err == nil {
						own = append(own, v)
					}
				}
			}
			return own
		}))

	// Create JWT middleware if manager is provided
	var jwtMW *authMiddleware.JWTMiddleware
	if deps.Infra.JWTManager != nil {
		jwtMW = authMiddleware.NewJWTMiddleware(deps.Infra.JWTManager)

		// Register auth routes (public - no auth required)
		authHandler := authHttp.NewAuthHandler(deps.Core.UserUsecase, deps.Infra.JWTManager, deps.Admin.SettingUsecase, deps.Admin.AuditUsecase, deps.Config.TelegramBotToken, deps.Config.AdminConfig)
		authHandler.RegisterRoutes(api)
	}

	// ============================================================
	// PUBLIC API ROUTES (No authentication required)
	// ============================================================
	publicAPI := api.Group("")
	if deps.Admin.Setup != nil {
		deps.Admin.Setup.RegisterPublicRoutes(publicAPI)
	}

	// ============================================================
	// PROTECTED API ROUTES (Authentication required)
	// ============================================================
	protectedAPI := api.Group("")
	if jwtMW != nil {
		protectedAPI.Use(jwtMW.RequireAuth())
	}
	{
		// User endpoints
		userHandler := userHttp.NewHandler(deps.Core.UserUsecase)
		userHandler.RegisterRoutes(protectedAPI)

		// Subscription endpoints
		subHandler.RegisterRoutes(protectedAPI)
	}

	// ============================================================
	// ADMIN API ROUTES (Admin authentication required)
	// ============================================================
	adminAPI := api.Group("")
	if jwtMW != nil {
		adminAPI.Use(jwtMW.RequireAuth())
		adminAPI.Use(jwtMW.RequireAdmin())
		adminAPI.Use(audit.KeepActor)
	}
	if deps.Admin.ServerOverview != nil {
		adminAPI.Use(serverOverviewHttp.NewHandler(deps.Admin.ServerOverview).AfterChange)
	}
	{
		// Admin dashboard and management
		subHandler.RegisterAdminRoutes(adminAPI)
		if deps.Admin.AdminUsecase != nil {
			adminHandler := adminHttp.NewHandler(deps.Admin.AdminUsecase, deps.Config.AppConfig.BaseURL, deps.Admin.AuditUsecase, deps.Config.TelegramBotToken, deps.Admin.SettingUsecase)
			adminHandler.SetHTTPClientFactory(deps.Infra.HTTPClientFactory)
			adminHandler.RegisterRoutes(adminAPI)
		}

		// User page overview, timeline and per-subscription hourly pattern
		if deps.Admin.UserProfileUsecase != nil {
			userProfileHttp.NewHandler(deps.Admin.UserProfileUsecase).RegisterAdminRoutes(adminAPI)
		}

		// Audit log viewer
		if deps.Admin.AuditUsecase != nil {
			auditHandler := auditHttp.NewHandler(deps.Admin.AuditUsecase)
			auditHandler.RegisterRoutes(adminAPI)
		}

		// Data export
		if deps.Repos.UserRepository != nil && deps.Repos.SubRepository != nil {
			exportHandler := adminHttp.NewExportHandler(deps.Repos.UserRepository, deps.Repos.SubRepository)
			exportHandler.RegisterRoutes(adminAPI)
		}

		// Database backup
		if deps.Admin.PanelUpdates != nil {
			updateHttp.NewHandler(deps.Admin.PanelUpdates, deps.Admin.AuditUsecase).RegisterRoutes(adminAPI)
		}
		if deps.Admin.BackupService != nil {
			backupHandler := adminHttp.NewBackupHandler(deps.Admin.BackupService, deps.Admin.AuditUsecase, deps.Admin.SettingUsecase)
			backupHandler.RegisterRoutes(adminAPI)
		}

		// Account management (Xray accounts)
		if deps.Admin.AccountUsecase != nil {
			accountHandler := accountHttp.NewHandler(deps.Admin.AccountUsecase)
			accountHandler.RegisterRoutes(adminAPI)
		}

		// Per-subscription access-log history. Shares usecase with the
		// sub-panel path so retention + concurrency agree. Audited.
		if accessHistoryUsecase != nil {
			ahHandler := accessHistoryHttp.NewHandler(accessHistoryUsecase)
			if deps.Admin.AuditUsecase != nil {
				ahHandler.SetAuditUC(deps.Admin.AuditUsecase)
			}
			ahHandler.RegisterAdminRoutes(adminAPI)
		}

		// Node management
		if deps.Admin.NodeUsecase != nil {
			nodeHandler := nodeHttp.NewHandler(deps.Admin.NodeUsecase)
			nodeHandler.SetHTTPClientFactory(deps.Infra.HTTPClientFactory)
			nodeHandler.RegisterRoutes(adminAPI)
			if deps.Admin.NodePools != nil {
				nodeHttp.RegisterPoolRoutes(adminAPI, deps.Admin.NodePools)
			}
		}

		// SNI/Certificate management
		if deps.Admin.SNIUsecase != nil {
			sniHandler := sniHttp.NewHandler(deps.Admin.SNIUsecase)
			sniHandler.RegisterRoutes(adminAPI)
		}

		// Tunnels (SSH, MTProto)
		if deps.Core.Tunnels != nil {
			tunnels := deps.Core.Tunnels
			// Links point at the node's public address when the caller omits ?host=.
			hostFn := func(c *gin.Context, nodeID uint) string {
				host, _ := tunnels.ResolveNodeHost(c.Request.Context(), nodeID)
				return host
			}
			coreHandler := coreHttp.NewHandler(tunnels, hostFn)
			if deps.Core.TunnelInstall != nil {
				coreHandler.AttachInstall(deps.Core.TunnelInstall)
			}
			coreHandler.RegisterRoutes(adminAPI)
		}

		// Router mode
		if deps.Admin.NetworkUsecase != nil {
			networkHandler := networkHttp.NewHandler(deps.Admin.NetworkUsecase, deps.Admin.RouterMode)
			if deps.Admin.AuditUsecase != nil {
				networkHandler.SetAuditUC(deps.Admin.AuditUsecase)
			}
			networkHandler.RegisterRoutes(adminAPI)
		}
		if deps.Admin.HomeVPN != nil {
			deps.Admin.HomeVPN.RegisterRoutes(adminAPI)
		}

		// The VPN server's dashboard
		if deps.Admin.ServerOverview != nil {
			serverOverviewHttp.NewHandler(deps.Admin.ServerOverview).RegisterRoutes(adminAPI)
		}

		// System Settings
		if deps.Admin.SettingUsecase != nil {
			settingHandler := settingHttp.NewSettingHandler(deps.Admin.SettingUsecase)
			statusDeps := settingHttp.StatusDeps{Runtime: deps.Infra.RuntimeStatus}
			if deps.Admin.PanelUpdates != nil {
				statusDeps.Update = deps.Admin.PanelUpdates.Available
			}
			if deps.Infra.DB != nil {
				q := settingRepo.NewStatusQueries(deps.Infra.DB)
				statusDeps.ActiveReach, statusDeps.DBSize = q.ActiveReach, q.DBSize
			}
			settingHandler.SetStatusDeps(statusDeps)
			if deps.Infra.SelfSigned != nil {
				settingHandler.SetSelfSigned(deps.Infra.SelfSigned, deps.Admin.AuditUsecase)
			}
			settingHandler.RegisterRoutes(adminAPI)
		}

		// Setup wizard and mode
		if deps.Admin.Setup != nil {
			deps.Admin.Setup.RegisterRoutes(adminAPI)
		}

		// Alert rules + events
		if deps.Admin.AlertUsecase != nil {
			alertHandler := alertHttp.NewHandler(deps.Admin.AlertUsecase)
			alertHandler.RegisterRoutes(adminAPI)
		}

		// Maintenance mode admin routes
		if mntHandler != nil {
			mntGroup := adminAPI.Group("/admin/maintenance")
			mntHandler.RegisterAdminRoutes(mntGroup)
		}

		// Admin auth routes (change password, etc.)
		if deps.Infra.JWTManager != nil {
			authHandler := authHttp.NewAuthHandler(deps.Core.UserUsecase, deps.Infra.JWTManager, deps.Admin.SettingUsecase, deps.Admin.AuditUsecase, deps.Config.TelegramBotToken, deps.Config.AdminConfig)
			authHandler.RegisterAdminRoutes(adminAPI)
		}

		// Certificate management: hub CA, node certificates, strict mode
		if deps.Admin.CertificateUsecase != nil {
			certHandler := nodeHandler.NewCertificateHandler(deps.Admin.CertificateUsecase, deps.Admin.NodeUsecase, deps.Admin.AuditUsecase, deps.Infra.TokenManager)
			certHandler.SetUsedTokens(deps.Repos.UsedTokenRepository)
			certHandler.RegisterAdminRoutes(adminAPI)
			certHandler.RegisterPublicRoutes(publicAPI)
		}

		// Xray Binary Distribution
		xrayBM := xrayUsecase.NewBinaryManager(xrayUsecase.CacheDir, deps.Infra.HTTPClientFactory)
		xrayH := xrayHandler.NewXrayHandler(xrayBM, deps.Infra.TokenManager)
		xrayH.RegisterPublicRoutes(publicAPI.Group("/deploy/xray"))

		// Remote node deployment: pull install and self-contained script
		if deps.Admin.CertificateUsecase != nil && deps.Repos.NodeRepository != nil {
			deployHandler := nodeHandler.NewDeployHandler(deps.Repos.NodeRepository, deps.Admin.NodeUsecase, deps.Infra.TokenManager,
				deps.Admin.CertificateUsecase, deps.Repos.UsedTokenRepository, deps.Config.AppConfig.BaseURL, deps.Admin.SettingUsecase, xrayBM, deps.Config.Version)
			if deps.Infra.SelfSigned != nil {
				deployHandler.SetSelfSigned(deps.Infra.SelfSigned)
			}
			if deps.Infra.RuntimeStatus != nil {
				deployHandler.SetPanelHTTPS(deps.Infra.RuntimeStatus)
			}
			deployHandler.RegisterAdminRoutes(adminAPI)
			deployHandler.RegisterPublicRoutes(publicAPI)
		}

		// Wire xray deps into node usecase for hub-based xray updates
		if deps.Admin.NodeUsecase != nil {
			deps.Admin.NodeUsecase.SetXrayDeps(xrayBM, deps.Infra.TokenManager, deps.Config.AppConfig.BaseURL)
			deps.Admin.NodeUsecase.SetHTTPClientFactory(deps.Infra.HTTPClientFactory)
		}

		// every node runs the pinned build, so have it ready before the first one asks
		xrayBM.PrefetchVersion(xrayBM.Pinned())

		// Real-time Events (SSE streaming)
		if deps.Infra.EventBus != nil {
			eventsHandler := eventsHttp.NewHandler(deps.Infra.EventBus)
			eventsHandler.RegisterRoutes(adminAPI)
		}

		// Chat management (admin)
		chatHandler.RegisterAdminRoutes(adminAPI)
		chatWSAdminHandler.RegisterRoutes(adminAPI)

	}

	// Serve the embedded SPA (admin panel)
	runtimeConfig := fmt.Sprintf(`{"basePath":"%s","appName":"%s"}`,
		basePath, "NasNet Panel")
	spaConfig := ServeSPA(panel, engine, deps.Config.WebFS, basePath, runtimeConfig)

	// Wire SPA serving into the subscription handler so browser requests
	// to /sub/:uuid get the SPA instead of raw subscription config.
	// Use an empty basePath in the runtime config so React Router matches
	// /sub/:uuid (which lives outside the panel base path).
	subRuntimeConfig := fmt.Sprintf(`{"basePath":"","appName":"%s"}`, "NasNet Panel")
	subHandler.SetSPAServing(&subHttp.SPAConfig{
		DistFS:        spaConfig.DistFS,
		RuntimeConfig: subRuntimeConfig,
		BasePath:      spaConfig.BasePath,
	})

	return &Server{
		engine: engine, chatRateLimiter: chatRateLimiter,
		basePath: basePath, metricsPath: metricsPath, distFS: spaConfig.DistFS,
	}
}

func (s *Server) Run(addr string) error {
	s.httpServer = &http.Server{
		Addr:           addr,
		Handler:        s.engine,
		ReadTimeout:    5 * time.Minute,
		WriteTimeout:   5 * time.Minute,
		MaxHeaderBytes: 1 << 20,
	}
	return s.httpServer.ListenAndServe()
}

// RunTLS serves HTTPS, and plain HTTP on the same port: plainOK picks the
// plain-HTTP requests served as they are, the rest are sent to HTTPS.
func (s *Server) RunTLS(addr string, tlsConfig *tls.Config, plainOK func(*http.Request) bool) error {
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	s.httpServer = &http.Server{
		Addr:           addr,
		Handler:        redirectPlainHTTP(s.engine, plainOK),
		ReadTimeout:    5 * time.Minute,
		WriteTimeout:   5 * time.Minute,
		MaxHeaderBytes: 1 << 20,
	}
	return s.httpServer.Serve(newTLSAutoListener(ln, tlsConfig))
}

func (s *Server) Shutdown(ctx context.Context) error {
	err := s.httpServer.Shutdown(ctx)
	// After the HTTP server has stopped accepting requests, drain
	// auxiliary background goroutines we own. The chat rate limiter's
	// cleanup goroutine is the only one wired through this path today.
	if s.chatRateLimiter != nil {
		s.chatRateLimiter.Shutdown()
	}
	return err
}

func LoggerMiddleware() gin.HandlerFunc {
	log := logger.GetLogger()
	return func(c *gin.Context) {
		start := time.Now()
		path := c.Request.URL.Path

		c.Next()

		// Don't log health checks to reduce noise
		if path != "/health" && path != "/health/ready" {
			fields := map[string]interface{}{
				"status":   c.Writer.Status(),
				"method":   c.Request.Method,
				"path":     path,
				"latency":  time.Since(start),
				"clientIP": c.ClientIP(),
			}
			if reqID, exists := c.Get(httpMiddleware.RequestIDKey); exists {
				fields["request_id"] = reqID
			}
			log.WithFields(fields).Info("HTTP Request")
		}
	}
}

func CORSMiddleware(allowedOrigins []string) gin.HandlerFunc {
	originSet := make(map[string]bool, len(allowedOrigins))
	for _, o := range allowedOrigins {
		originSet[strings.TrimRight(o, "/")] = true
	}

	return func(c *gin.Context) {
		origin := c.Request.Header.Get("Origin")

		if origin != "" && len(originSet) > 0 {
			if originSet[origin] {
				c.Writer.Header().Set("Access-Control-Allow-Origin", origin)
				c.Writer.Header().Set("Access-Control-Allow-Credentials", "true")
			}
			// If not in allowlist, no ACAO header → browser blocks
		} else if origin != "" {
			// No allowlist configured: allow origin but WITHOUT credentials
			c.Writer.Header().Set("Access-Control-Allow-Origin", origin)
		}

		c.Writer.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS, PATCH")
		c.Writer.Header().Set("Access-Control-Allow-Headers", "Origin, Content-Type, Accept, Authorization, X-Requested-With, X-Base-URL, Cookie")
		c.Writer.Header().Set("Access-Control-Max-Age", "86400")
		c.Writer.Header().Set("Access-Control-Expose-Headers", "Set-Cookie, Content-Length, Content-Type")
		c.Writer.Header().Set("Vary", "Origin")

		if c.Request.Method == "OPTIONS" {
			c.AbortWithStatus(http.StatusNoContent)
			return
		}

		c.Next()
	}
}

// maintenanceMiddleware returns 503 for all requests during database maintenance,
// except for backup/restore endpoints, health checks, and ACME challenges.
func maintenanceMiddleware(basePath string) gin.HandlerFunc {
	return func(c *gin.Context) {
		if !maintenance.IsActive() {
			c.Next()
			return
		}
		path := c.Request.URL.Path
		checkPath := strings.TrimPrefix(path, basePath)
		if strings.HasPrefix(checkPath, "/api/v1/admin/backups") ||
			strings.HasPrefix(path, "/health") ||
			strings.HasPrefix(path, "/.well-known/") {
			c.Next()
			return
		}
		c.JSON(http.StatusServiceUnavailable, gin.H{
			"success": false,
			"error":   maintenance.Message(),
		})
		c.Abort()
	}
}
