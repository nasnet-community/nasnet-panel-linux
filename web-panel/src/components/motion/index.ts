/*
 * How things move in this panel. Few pieces, one voice, and only where it shows what changed.
 *
 *   <Swap on={state} room={[t("checking"), t("working")]}>{word}</Swap>   a word or icon changes in place; room keeps the width
 *   <Swap on={state} drawn={state === "ok"}><Check /></Swap>               the new icon draws itself: spinner to check
 *   <Swap as="div" fit on={!!error}>{error ?? help}</Swap>                 a text gives way to a longer one, and the room follows
 *   <Reveal open={!!error}>{error}</Reveal>                                opens and closes with its height: errors, options, fields
 *   <Step id={screen} at={2}><Screen /></Step>                             wizard screens: slides in the direction of travel; data-pinned parts stay
 *   <SameStep id={part} of={ref}><Screen ref={ref} /></SameStep>           a screen inside it that becomes another one by itself: only fades
 *   <Rows on={ids.join()} instant={sort}>{rows}</Rows>                     rows come, go and change places; sorting is instant
 *   <TabStrip active={id} tabs={ids.join()}><TabsList /></TabStrip>        the green mark slides; tabs make room
 *   <Drain left={useSecondsLeft(…)} total={180} />                         the time left, the same number as the words next to it
 *   <Fit on={openLine}>…</Fit>                                             one part closes while another opens: the box goes straight to its new height
 *   <span className="mo-steady" data-word={label}>{label}</span>           a tab that turns bold without getting wider
 *   <Loaded ready={!!data} skeleton={<Bones />}>{content}</Loaded>          a skeleton after 200 ms, then the content in its place
 *   className="mo-grow"                                                    bars, the first time their data comes
 *   useMoment()                                                            "Copied" for 1.5 s
 *   useAsleep()                                                            a ref for anything with a loop
 *
 * All of them move only when on, open, id or active changes. The first time something is on the page it is simply there.
 * The page is in its new state at once: focus, typing and tests never wait. What leaves is only a picture of it,
 * hidden from screen readers. With less motion asked for, and in a hidden tab, nothing plays.
 * Times and curves are the tokens (--dur-fast, --dur-base, --dur-slow). Don't add more on top, and nothing on a card just because it is there.
 */
import "./motion.css"

export { Swap, type SwapProps } from "./swap"
export { Reveal, type RevealProps } from "./reveal"
export { SameStep, Step, type StepProps } from "./step"
export { Fit, type FitProps } from "./fit"
export { Rows, type RowsProps } from "./rows"
export { TabStrip, type TabStripProps } from "./tab-strip"
export { Drain, type DrainProps } from "./drain"
export { Late, Loaded, type LoadedProps } from "./loaded"
export { useAsleep, useMoment } from "./hooks"
