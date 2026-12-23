import { StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { UIProvider } from '@nasnet-community/ui'
import { App } from './App'
import { JobsProvider } from './components/jobs'
import { ToastProvider } from './components/ui'
import { ConfigProvider } from './hooks/useConfig'
import { LangProvider, useLang } from './i18n'
import './index.css'

/** The design system's provider, in the page's reading direction: Radix's menus and tabs mirror with it. */
function UI({ children }: { children: ReactNode }) {
  const { dir } = useLang()
  return <UIProvider dir={dir}>{children}</UIProvider>
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LangProvider>
      <UI>
        <ToastProvider>
          <ConfigProvider>
            <JobsProvider>
              <App />
            </JobsProvider>
          </ConfigProvider>
        </ToastProvider>
      </UI>
    </LangProvider>
  </StrictMode>,
)
