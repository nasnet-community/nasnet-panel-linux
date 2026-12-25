import { useEffect, type MouseEvent } from 'react'
import { AppHeader, LanguageSwitcher, PageShell, ThemeToggle, useAppliedTheme } from '@nasnet-community/ui'
import enFlag from './assets/flags/en.svg'
import faFlag from './assets/flags/fa.svg'
import { JobTray } from './components/jobs'
import { BookOpen, GitCommit, RemoteNodesLogo } from './components/icons'
import { Badge, ErrorBox } from './components/ui'
import { useConfigState } from './hooks/useConfig'
import { navigate, routeHash, useRoute } from './hooks/useRoute'
import { LANGS, useErrorText, useLang } from './i18n'
import { NodeScreen } from './screens/NodeScreen'
import { RootScreen } from './screens/RootScreen'
import { RouterScreen } from './screens/RouterScreen'

const HOME = { page: 'root', tab: 'nodes' } as const

function Theme() {
  const { t } = useLang()
  const theme = useAppliedTheme()
  const set = (next: 'light' | 'dark' | 'system') => {
    document.documentElement.dataset.theme = next
    try {
      localStorage.setItem('theme', next)
    } catch {
      // Storage may be blocked; the choice then lasts for this page view.
    }
  }
  return (
    <ThemeToggle
      variant="button"
      value={theme}
      onValueChange={set}
      labels={{ toggle: theme === 'dark' ? t('app.themeToLight') : t('app.themeToDark') }}
    />
  )
}

// the same flags as nasnet-panel's language menu
const FLAGS = { en: enFlag, fa: faFlag }

/** nasnet-ui's flag menu, each language named in its own script. */
function LanguageMenu() {
  const { t, lang, setLang } = useLang()
  const options = (Object.keys(LANGS) as (keyof typeof LANGS)[]).map((code) => ({
    value: code,
    label: <span lang={code}>{LANGS[code].name}</span>,
    flag: FLAGS[code],
  }))
  return <LanguageSwitcher options={options} value={lang} onValueChange={(v) => setLang(v as keyof typeof LANGS)} label={t('app.language')} className="max-sm:h-11" />
}

// The plugin is set up from the panel, so its guide is the panel guide's page on plugins (English or Farsi).
const GUIDE = (lang: string) => `https://www.joinnasnet.com/${lang === 'fa' ? 'fa' : 'en'}/guides/nasnet-panel/plugins/`

/** "Read the user guide" at the bottom of every page, above the footer, however short the page. */
function GuideLink() {
  const { t, lang } = useLang()
  return (
    <div className="mt-auto px-6 pt-12 pb-6 text-center text-sm">
      <a
        href={GUIDE(lang)}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1 text-primary hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      >
        <BookOpen className="h-4 w-4" />
        {t('app.userGuide')}
      </a>
    </div>
  )
}

/**
 * The header's own link to the first page is a plain "#/": under the hub's <base href> it can reload
 * the page, so a plain click on it navigates here instead, as RouteLink does.
 */
function homeClick(e: MouseEvent<HTMLElement>) {
  const link = (e.target as HTMLElement).closest('a[data-home], [data-slot="app-header"] > div > a:first-child')
  if (!link || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
  e.preventDefault()
  navigate(HOME)
}

export function App() {
  const route = useRoute()
  const errorText = useErrorText()
  const config = useConfigState()

  // a new page starts at the top, a new tab on the same page doesn't
  const page = route.page === 'node' ? `node-${route.id}` : route.page
  useEffect(() => window.scrollTo(0, 0), [page])

  return (
    <div className="flex min-h-screen flex-col">
      <AppHeader
        sticky
        onClick={homeClick}
        homeHref={routeHash(HOME)}
        logo={<RemoteNodesLogo size={30} />}
        title={<span dir="ltr">V2ray/Xray</span>}
        // its row is padded 32 px from sm up, PageShell's 24: this lines the two up
        className="sm:[&>div]:px-6"
        actions={
          <div className="flex items-center gap-1 sm:gap-2">
            <JobTray />
            <LanguageMenu />
            {/* a thumb needs 44 px, and the toggle takes no class of its own */}
            <span className="inline-flex max-sm:[&>button]:size-11">
              <Theme />
            </span>
          </div>
        }
      />
      <main className="flex flex-1 flex-col">
        <PageShell>
          {config.error != null && !config.data && <ErrorBox>{errorText(config.error)}</ErrorBox>}
          {route.page === 'root' ? (
            <RootScreen tab={route.tab} config={config.data} onConfigChanged={config.reload} />
          ) : route.page === 'router' ? (
            <RouterScreen tab={route.tab} />
          ) : (
            <NodeScreen key={route.id} id={route.id} tab={route.tab} />
          )}
        </PageShell>
        <GuideLink />
      </main>
      <footer className="border-t border-border bg-surface px-6 py-4 text-center text-xs text-muted-foreground">
        {config.data && (
          <span dir="ltr">
            V2ray/Xray v{config.data.version}{' '}
            <Badge tone="idle" icon={<GitCommit className="h-3.5 w-3.5" />} className="ms-1 font-mono">
              {config.data.commit}
            </Badge>
          </span>
        )}
      </footer>
    </div>
  )
}
