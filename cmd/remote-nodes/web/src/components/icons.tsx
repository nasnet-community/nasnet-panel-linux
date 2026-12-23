// Icons, drawn the way nasnet-panel draws them: lucide at stroke 1.75. Import
// icons from here, not from lucide-react, so the style stays consistent.
import { useId } from 'react'
import type { LucideIcon, LucideProps } from 'lucide-react'
import {
  Activity as LActivity,
  ArrowDownUp as LArrowDownUp,
  BookOpen as LBookOpen,
  CalendarDays as LCalendarDays,
  Check as LCheck,
  ChevronDown as LChevronDown,
  ChevronLeft as LChevronLeft,
  ChevronRight as LChevronRight,
  CircleCheck as LCircleCheck,
  Circle as LCircle,
  CircleX as LCircleX,
  Copy as LCopy,
  DatabaseBackup as LDatabaseBackup,
  Download as LDownload,
  Ellipsis as LEllipsis,
  ExternalLink as LExternalLink,
  GitCommitHorizontal as LGitCommit,
  Globe as LGlobe,
  History as LHistory,
  Infinity as LInfinity,
  Info as LInfo,
  KeyRound as LKeyRound,
  Languages as LLanguages,
  Loader2 as LLoader2,
  Moon as LMoon,
  Pencil as LPencil,
  Plus as LPlus,
  Power as LPower,
  QrCode as LQrCode,
  RefreshCw as LRefreshCw,
  RotateCcw as LRotateCcw,
  Router as LRouter,
  Search as LSearch,
  SearchX as LSearchX,
  Settings as LSettings,
  Server as LServer,
  Sun as LSun,
  Trash2 as LTrash2,
  TriangleAlert as LTriangleAlert,
  Undo2 as LUndo2,
  Upload as LUpload,
  Users as LUsers,
  Route as LRoute,
  Waypoints as LWaypoints,
  X as LX,
} from 'lucide-react'

const panel = (Icon: LucideIcon) => {
  const Styled = (props: LucideProps) => <Icon strokeWidth={1.75} aria-hidden {...props} />
  Styled.displayName = Icon.displayName
  return Styled
}

export const Activity = panel(LActivity)
export const ArrowDownUp = panel(LArrowDownUp)
export const BookOpen = panel(LBookOpen)
export const CalendarDays = panel(LCalendarDays)
export const Check = panel(LCheck)
export const ChevronDown = panel(LChevronDown)
export const ChevronLeft = panel(LChevronLeft)
export const ChevronRight = panel(LChevronRight)
export const CircleCheck = panel(LCircleCheck)
export const Circle = panel(LCircle)
export const CircleX = panel(LCircleX)
export const Copy = panel(LCopy)
export const DatabaseBackup = panel(LDatabaseBackup)
export const Download = panel(LDownload)
export const Ellipsis = panel(LEllipsis)
export const ExternalLink = panel(LExternalLink)
export const GitCommit = panel(LGitCommit)
export const Globe = panel(LGlobe)
export const History = panel(LHistory)
/** "No limit", "no end date": the infinity sign (named so as not to hide the global Infinity) */
export const InfinityIcon = panel(LInfinity)
export const Info = panel(LInfo)
export const KeyRound = panel(LKeyRound)
export const LanguagesIcon = panel(LLanguages)
export const Loader = panel(LLoader2)
export const Moon = panel(LMoon)
export const Pencil = panel(LPencil)
export const Plus = panel(LPlus)
export const Power = panel(LPower)
export const QrCode = panel(LQrCode)
export const RefreshCw = panel(LRefreshCw)
export const RotateCcw = panel(LRotateCcw)
export const RouterIcon = panel(LRouter)
export const Search = panel(LSearch)
export const SearchX = panel(LSearchX)
export const SettingsIcon = panel(LSettings)
export const Server = panel(LServer)
export const Sun = panel(LSun)
export const Trash2 = panel(LTrash2)
export const TriangleAlert = panel(LTriangleAlert)
export const Undo2 = panel(LUndo2)
export const Upload = panel(LUpload)
export const Users = panel(LUsers)
export const Route = panel(LRoute)
export const Waypoints = panel(LWaypoints)
export const X = panel(LX)

/** The page's logo: a hub with three spokes, in the purple the panel's plugin list uses. */
export function RemoteNodesLogo({ size = 32 }: { size?: number }) {
  // each logo on the page needs its own gradient id, or the first one's is used for all
  const grad = `rn-${useId().replace(/\W/g, '')}`
  // the Xray mark the panel and the store card use; the faint edge keeps the tile visible on a dark page
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} role="img" aria-label="V2ray/Xray logo">
      <defs>
        <linearGradient id={grad} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#3B3F51" />
          <stop offset="100%" stopColor="#14161F" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="14" fill={`url(#${grad})`} />
      <rect x="0.5" y="0.5" width="63" height="63" rx="13.5" fill="none" stroke="#ffffff" strokeOpacity="0.12" />
      <path d="M20 19h7.3l4.7 7.3 4.7-7.3H44L36.7 32 44 45h-7.3L32 37.7 27.3 45H20l7.3-13L20 19Z" fill="#ffffff" />
    </svg>
  )
}

/** The square tile beside a place's name, as on nasnet-panel's router cards: violet for this router, blue for a node. */
export function PlaceIcon({ router }: { router?: boolean }) {
  const Icon = router ? RouterIcon : Server
  return (
    <div aria-hidden="true" className={`inline-flex size-10 shrink-0 items-center justify-center rounded-md ${router ? 'bg-chart-6/15 text-chart-6' : 'bg-info-soft text-info'}`}>
      <Icon className="h-[22px] w-[22px]" />
    </div>
  )
}
