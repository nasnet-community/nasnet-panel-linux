import { useEffect, useState } from 'react'

export type RootTab = 'nodes' | 'subscriptions' | 'outbounds' | 'backup'
export type NodeTab = 'subscriptions' | 'status' | 'events' | 'settings'

export type Route = { page: 'root'; tab: RootTab } | { page: 'node'; id: string; tab: NodeTab } | { page: 'router'; tab: NodeTab }

/** Where a link or navigate() goes; a node's id may be a number, its tab defaults to General (status). */
export type Target = { page: 'root'; tab: RootTab } | { page: 'node'; id: string | number; tab?: NodeTab } | { page: 'router'; tab?: NodeTab }

const NODE_TABS: NodeTab[] = ['status', 'subscriptions', 'events', 'settings']

export function parseRoute(hash: string): Route {
  const [, page, id, tab] = hash.replace(/^#/, '').split('/')
  if (page === 'nodes' && /^\d+$/.test(id ?? '')) {
    return { page: 'node', id, tab: NODE_TABS.includes(tab as NodeTab) ? (tab as NodeTab) : 'status' }
  }
  // the router's own entry has the tabs of a node, and no id
  if (page === 'router') return { page: 'router', tab: NODE_TABS.includes(id as NodeTab) ? (id as NodeTab) : 'status' }
  if (page === 'subscriptions' || page === 'outbounds' || page === 'backup') return { page: 'root', tab: page }
  // the Backup tab was called Settings
  if (page === 'settings') return { page: 'root', tab: 'backup' }
  return { page: 'root', tab: 'nodes' }
}

/** "#/", "#/subscriptions", "#/outbounds", "#/nodes/3", "#/nodes/3/subscriptions", "#/router/settings": the inverse of parseRoute. */
export function routeHash(to: Target): string {
  if (to.page === 'root') return to.tab === 'nodes' ? '#/' : `#/${to.tab}`
  if (to.page === 'router') return `#/router${!to.tab || to.tab === 'status' ? '' : `/${to.tab}`}`
  return `#/nodes/${to.id}${!to.tab || to.tab === 'status' ? '' : `/${to.tab}`}`
}

export function navigate(to: Target) {
  window.location.hash = routeHash(to).slice(1)
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash))
  useEffect(() => {
    const onChange = () => setRoute(parseRoute(window.location.hash))
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
  }, [])
  return route
}
