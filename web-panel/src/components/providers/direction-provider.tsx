import { useTranslation } from "react-i18next"
import { Direction } from "radix-ui"

/** Our menus and tabs don't read the page's direction; nasnet-ui's have their own context and take `dir`. */
export function DirectionProvider({ children }: { children: React.ReactNode }) {
  const { i18n } = useTranslation()
  return <Direction.Provider dir={i18n.dir()}>{children}</Direction.Provider>
}
