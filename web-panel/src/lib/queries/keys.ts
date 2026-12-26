// Query Key Factory for TanStack Query
// Centralized query keys for consistent cache invalidation

export const queryKeys = {
    // Dashboard
    dashboard: ['dashboard'] as const,
    dashboardStats: () => [...queryKeys.dashboard, 'stats'] as const,
    xrayStats: () => [...queryKeys.dashboard, 'xray'] as const,
    onlineUsers: () => [...queryKeys.dashboard, 'online'] as const,
    onlineUsersWithIPs: () => [...queryKeys.dashboard, 'online-ips'] as const,
    blockedDomains: (days: number, top: number) => [...queryKeys.dashboard, 'blocked-domains', days, top] as const,
    onlineUsersHistory: (minutes: number) => [...queryKeys.dashboard, 'online-users-history', minutes] as const,

    // Users
    users: ['users'] as const,
    userList: (filters: object) => [...queryKeys.users, 'list', filters] as const,
    userDetails: (id: number) => [...queryKeys.users, 'details', id] as const,
    userSubscriptions: (id: number) => [...queryKeys.users, 'subscriptions', id] as const,
    userOverview: (id: number) => [...queryKeys.users, 'overview', id] as const,
    userTimeline: (id: number, kind: string, includeViews: boolean) => [...queryKeys.users, 'timeline', id, kind, includeViews] as const,

    // Nodes
    nodes: ['nodes'] as const,
    nodeList: () => [...queryKeys.nodes, 'list'] as const,
    nodeDetails: (id: number) => [...queryKeys.nodes, 'details', id] as const,
    nodeStats: (id: number) => [...queryKeys.nodes, 'stats', id] as const,
    nodeStatsSeries: (id: number, range: string) => [...queryKeys.nodes, 'stats_series', id, range] as const,
    nodeOverview: (id: number) => [...queryKeys.nodes, 'overview', id] as const,
    agentUpdates: () => [...queryKeys.nodes, 'agent_updates'] as const,
    nodeStatsBulk: (ids?: number[]) => [...queryKeys.nodes, 'stats_bulk', ids ?? 'all'] as const,
    // Prefix matcher for all bulk-stats variants (different sorted id lists).
    nodeStatsBulkAll: () => [...queryKeys.nodes, 'stats_bulk'] as const,
    nodeStatsHistory: (id: number) => [...queryKeys.nodes, 'stats_history', id] as const,
    nodeDigest: () => [...queryKeys.nodes, 'digest'] as const,
    nodeStatsHistoryBulk: (ids?: number[], limit?: number) =>
        [...queryKeys.nodes, 'stats_history_bulk', ids ?? 'all', limit ?? 'default'] as const,
    nodeStatsHistoryBulkAll: () => [...queryKeys.nodes, 'stats_history_bulk'] as const,
    nodeInbounds: (id: number) => [...queryKeys.nodes, 'inbounds', id] as const,
    nodeOutbounds: (id: number) => [...queryKeys.nodes, 'outbounds', id] as const,
    outboundTestSettings: (id: number) => [...queryKeys.nodes, 'outbound-test-settings', id] as const,
    nodeRouting: (id: number) => [...queryKeys.nodes, 'routing', id] as const,
    nodeReverseProxies: (id: number) => [...queryKeys.nodes, 'reverse-proxies', id] as const,
    reverseTunnels: () => [...queryKeys.nodes, 'reverse-tunnels'] as const,
    nodeReverseTunnels: (id: number) => [...queryKeys.nodes, 'reverse-tunnels', id] as const,
    reverseTunnelPeer: (id: number) => [...queryKeys.nodes, 'reverse-tunnels', 'peer', id] as const,
    nodeBalancingRules: (id: number) => [...queryKeys.nodes, 'balancing-rules', id] as const,
    nodeXrayConfigDiff: (id: number) => [...queryKeys.nodes, 'xray-config-diff', id] as const,
    nodeAccessLogs: (id: number, email?: string) => [...queryKeys.nodes, 'access-logs', id, email] as const,
    starlinkStatus: (id: number) => [...queryKeys.nodes, 'starlink-status', id] as const,
    starlinkMap: (id: number) => [...queryKeys.nodes, 'starlink-map', id] as const,
    starlinkHistory: (id: number, timeRange: string) => [...queryKeys.nodes, 'starlink-history', id, timeRange] as const,
    starlinkLive: (id: number) => [...queryKeys.nodes, 'starlink-live', id] as const,
    starlinkDevice: (id: number) => [...queryKeys.nodes, 'starlink-device', id] as const,
    starlinkEvents: (id: number, range: string) => [...queryKeys.nodes, 'starlink-events', id, range] as const,

    // Hosts
    hosts: ['hosts'] as const,
    hostList: (filters: object) => [...queryKeys.hosts, 'list', filters] as const,
    hostTags: () => [...queryKeys.hosts, 'tags'] as const,
    hostTemplates: ['hostTemplates'] as const,
    hostTemplateList: () => [...queryKeys.hostTemplates, 'list'] as const,

    // Accounts
    accounts: ['accounts'] as const,
    accountList: (filters: object) => [...queryKeys.accounts, 'list', filters] as const,
    accountDetails: (id: number) => [...queryKeys.accounts, 'details', id] as const,
    accountCounts: () => [...queryKeys.accounts, 'counts'] as const,

    // Subscriptions
    subscriptions: ['subscriptions'] as const,
    subscriptionList: (filters: object) => [...queryKeys.subscriptions, 'list', filters] as const,
    subscriptionUsagePattern: (id: number, days: number) => [...queryKeys.subscriptions, 'usage-pattern', id, days] as const,
    subscriptionDetails: (id: number) => [...queryKeys.subscriptions, 'details', id] as const,
    subscriptionCounts: () => [...queryKeys.subscriptions, 'counts'] as const,
    subscriptionExpiringCount: (days: number) => [...queryKeys.subscriptions, 'expiring-count', days] as const,
    subscriptionAccessHistory: (id: number, from: string, to: string, granularity: string, includeIps: boolean) =>
        [...queryKeys.subscriptions, 'access-history', id, from, to, granularity, includeIps] as const,
    subscriptionAccessSearch: (id: number, from: string, to: string, q: string, kinds: string[], includeIps: boolean) =>
        [...queryKeys.subscriptions, 'access-history-search', id, from, to, q, kinds.slice().sort().join(','), includeIps] as const,
    accessHistoryGlobalSearch: (
        from: string,
        to: string,
        q: string,
        kinds: string[],
        nodeIds: number[],
        subscriptionIds: number[],
        emails: string[],
        includeIps: boolean,
        limit: number,
        match: string,
    ) =>
        [
            'access-history',
            'global-search',
            from,
            to,
            q,
            match,
            kinds.slice().sort().join(','),
            nodeIds.slice().sort().join(','),
            subscriptionIds.slice().sort().join(','),
            emails.slice().sort().join(','),
            includeIps,
            limit,
        ] as const,

    // Settings
    settings: ['settings'] as const,
    retentionStats: () => ['settings', 'retention-stats'] as const,
    settingsStatus: () => ['settings', 'status'] as const,
    updates: () => ['settings', 'updates'] as const,

    // Certificates
    certificates: ['certificates'] as const,
    ca: () => [...queryKeys.certificates, 'ca'] as const,
    masterCert: () => [...queryKeys.certificates, 'master'] as const,
    agentCert: (nodeId: number) => [...queryKeys.certificates, 'agent', nodeId] as const,
    certBundle: (nodeId: number) => [...queryKeys.certificates, 'bundle', nodeId] as const,
    certOverview: () => [...queryKeys.certificates, 'overview'] as const,
    certDetails: (id: number) => [...queryKeys.certificates, 'details', id] as const,

    // Tunnels (SSH, MTProto)
    cores: ['cores'] as const,
    coreInbounds: (nodeId: number) => [...queryKeys.cores, 'inbounds', nodeId] as const,
    // Distinct from the per-node coreInbounds(nodeId) key so the cross-node
    // overview and a node tab don't collide in the cache.
    coreAllInbounds: () => [...queryKeys.cores, 'inbounds', 'all'] as const,
    coreUsers: (inboundId: number) => [...queryKeys.cores, 'users', inboundId] as const,
    coreUserConfig: (userId: number, host?: string) =>
        [...queryKeys.cores, 'user-config', userId, host ?? ''] as const,
    coreInboundStatus: (inboundId: number) => [...queryKeys.cores, 'status', inboundId] as const,
    coreNodeProtocols: (nodeId: number) => [...queryKeys.cores, 'node-protocols', nodeId] as const,
    coreNodeDeps: (nodeId: number) => [...queryKeys.cores, 'node-deps', nodeId] as const,

    // SNI (Domain TLS Certificates)
    sni: ['sni'] as const,
    sniList: () => [...queryKeys.sni, 'list'] as const,
    sniDetails: (id: number) => [...queryKeys.sni, 'details', id] as const,

    // Analytics
    userUsagePattern: (userId: number, days: number) => [...queryKeys.users, 'usage-pattern', userId, days] as const,
    exhaustionPrediction: (subId: number) => [...queryKeys.subscriptions, 'exhaustion', subId] as const,

    // Access Logs (aggregated)
    accessLogs: ['accessLogs'] as const,
    accessLogList: (params: object) => [...queryKeys.accessLogs, 'list', params] as const,

    // Audit Logs
    auditLogs: (params: object) => ['auditLogs', params] as const,

    // Backups
    backups: ['backups'] as const,
    backupList: () => [...queryKeys.backups, 'list'] as const,

    // Chats
    chats: ['chats'] as const,
    chatList: (filters: object) => [...queryKeys.chats, 'list', filters] as const,
    chatMessages: (subscriptionId: number) => [...queryKeys.chats, 'messages', subscriptionId] as const,
    chatSearch: (subscriptionId: number, q: string) => [...queryKeys.chats, 'search', subscriptionId, q] as const,
    chatUnreadCount: () => [...queryKeys.chats, 'unread-count'] as const,
    chatPinned: (subscriptionId: number) => [...queryKeys.chats, 'pinned', subscriptionId] as const,
    chatReactions: (messageId: number) => [...queryKeys.chats, 'reactions', messageId] as const,

    // Sub panel chat
    subChat: (uuid: string) => ['sub-chat', uuid] as const,

    // Panel role and mode, and the setup wizards
    setup: ['setup'] as const,
    setupView: () => [...queryKeys.setup, 'view'] as const,
    serverAddress: () => [...queryKeys.setup, 'server', 'address'] as const,
    serverRun: () => [...queryKeys.setup, 'server', 'run'] as const,
    serverFirst: (subscriptionId: number) => [...queryKeys.setup, 'server', 'first', subscriptionId] as const,
    serverOverview: () => [...queryKeys.setup, 'server', 'overview'] as const,

    // The VPN server on a router
    homeVPN: ['home-vpn'] as const,
    homeVPNView: () => [...queryKeys.homeVPN, 'view'] as const,
    homeVPNCheck: () => [...queryKeys.homeVPN, 'check'] as const,
    homeVPNRun: () => [...queryKeys.homeVPN, 'run'] as const,
    homeVPNSites: () => [...queryKeys.homeVPN, 'sites'] as const,
    homeVPNLink: (subscriptionId: number) => [...queryKeys.homeVPN, 'link', subscriptionId] as const,
    homeVPNFirst: (subscriptionId: number) => [...queryKeys.homeVPN, 'first', subscriptionId] as const,

    // Network / router mode
    network: ['network'] as const,
    networkSetupDetect: () => [...queryKeys.network, 'setup', 'detect'] as const,
    networkSetupRun: () => [...queryKeys.network, 'setup', 'run'] as const,
    networkSetupCurrent: () => [...queryKeys.network, 'setup', 'current'] as const,
    networkOverview: () => [...queryKeys.network, 'overview'] as const,
    networkHistory: (hours: number) => [...queryKeys.network, 'history', hours] as const,
    networkInterfaces: () => [...queryKeys.network, 'interfaces'] as const,
    networkState: () => [...queryKeys.network, 'state'] as const,
    networkLAN: () => [...queryKeys.network, 'lan'] as const,
    networkLANDevices: () => [...queryKeys.network, 'lan', 'devices'] as const,
    networkDomesticList: () => [...queryKeys.network, 'domestic-list'] as const,
    networkDNS: () => [...queryKeys.network, 'dns'] as const,
    networkDNSStatus: () => [...queryKeys.network, 'dns', 'status'] as const,
    networkPortForwards: () => [...queryKeys.network, 'port-forwards'] as const,
    networkPortMapStatus: () => [...queryKeys.network, 'portmap', 'status'] as const,
    networkPortMapRules: () => [...queryKeys.network, 'portmap', 'rules'] as const,
    networkVPNProfiles: () => [...queryKeys.network, 'vpn', 'profiles'] as const,
    networkVPNStatus: () => [...queryKeys.network, 'vpn', 'status'] as const,
    networkNasNetVPN: () => [...queryKeys.network, 'vpn', 'nasnet'] as const,
    networkWifi: () => [...queryKeys.network, 'wifi'] as const,
    networkWifiNetworks: () => [...queryKeys.network, 'wifi-networks'] as const,
    networkWifiClients: () => [...queryKeys.network, 'wifi-clients'] as const,
    // Outside "network": every read is logged, so a refresh of the rest must not repeat it.
    networkWifiPassword: (key: string) => ['wifi-password', key] as const,
    networkHealth: () => [...queryKeys.network, 'health'] as const,
    networkFlow: () => [...queryKeys.network, 'flow'] as const,
    networkFlowConns: () => [...queryKeys.network, 'flow', 'conns'] as const,
    networkFlowEvents: () => [...queryKeys.network, 'flow', 'events'] as const,
}
