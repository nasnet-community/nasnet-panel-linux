import * as React from "react"
import { ChevronUp, ChevronDown } from "lucide-react"

import { Input as UiInput } from "@nasnet-community/ui"
import { cn } from "@/lib/utils"
import i18n from "@/i18n"

// Number inputs keep their own stepper box. It wears nasnet-ui's field look
// (fieldClasses, which the package does not export); every other type is
// nasnet-ui's Input itself. Both are filled white (bg-surface) instead of
// nasnet-ui's light grey, which vanishes on the grey page background and
// does not match the white select boxes next to it.
const FIELD_CHROME =
  "w-full min-w-0 h-9 rounded-md border border-border bg-surface text-base text-foreground transition-[border-color,box-shadow] duration-(--dur-fast) outline-none placeholder:text-muted-foreground hover:border-border-strong disabled:cursor-not-allowed disabled:opacity-60 md:text-sm"

function mergeRefs<T>(...refs: Array<React.Ref<T> | undefined>) {
  return (node: T | null) => {
    for (const ref of refs) {
      if (typeof ref === "function") ref(node)
      else if (ref) (ref as React.MutableRefObject<T | null>).current = node
    }
  }
}

// decimalsOf("0.1") -> 1, decimalsOf("1") -> 0. Keeps step math free of the
// float dust that makes 0.1 + 0.2 render as 0.30000000000000004.
function decimalsOf(step: string): number {
  const dot = step.indexOf(".")
  return dot === -1 ? 0 : step.length - dot - 1
}

function Input({ className, type, ref, ...props }: React.ComponentProps<"input">) {
  if (type !== "number") {
    return <UiInput ref={ref} type={type} className={cn("bg-surface md:text-sm", className)} {...props} />
  }

  return <NumberInput ref={ref} className={className} {...props} />
}

function NumberInput({
  className,
  ref,
  ...props
}: React.ComponentProps<"input">) {
  const innerRef = React.useRef<HTMLInputElement>(null)
  const repeatTimer = React.useRef<number | undefined>(undefined)

  const stopRepeat = React.useCallback(() => {
    if (repeatTimer.current !== undefined) {
      window.clearTimeout(repeatTimer.current)
      repeatTimer.current = undefined
    }
  }, [])

  React.useEffect(() => stopRepeat, [stopRepeat])

  // Nudge the value by one step, clamp to min/max, and route it through the
  // native value setter so React's onChange fires for controlled inputs.
  const step = React.useCallback((dir: 1 | -1) => {
    const el = innerRef.current
    if (!el || el.disabled || el.readOnly) return

    const stepStr = el.step && el.step !== "any" ? el.step : "1"
    const stepVal = Number(stepStr) || 1
    const min = el.min === "" ? Number.NEGATIVE_INFINITY : Number(el.min)
    const max = el.max === "" ? Number.POSITIVE_INFINITY : Number(el.max)
    const current = el.value === "" ? 0 : Number(el.value)
    if (!Number.isFinite(current)) return

    let next = current + dir * stepVal
    next = Math.min(max, Math.max(min, next))
    const nextStr = next.toFixed(decimalsOf(stepStr))

    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value",
    )?.set
    setter?.call(el, nextStr)
    el.dispatchEvent(new Event("input", { bubbles: true }))
  }, [])

  // Press-and-hold: fire once, then accelerate from 400ms toward 40ms.
  const startRepeat = React.useCallback(
    (dir: 1 | -1) => {
      stopRepeat()
      step(dir)
      let delay = 400
      const tick = () => {
        step(dir)
        delay = Math.max(40, delay * 0.82)
        repeatTimer.current = window.setTimeout(tick, delay)
      }
      repeatTimer.current = window.setTimeout(tick, delay)
    },
    [step, stopRepeat],
  )

  const stepperButton =
    "flex-1 grid place-items-center text-muted-foreground/70 transition-colors hover:bg-accent hover:text-foreground active:bg-accent/70 disabled:pointer-events-none disabled:opacity-40"

  return (
    <div
      data-slot="input"
      className={cn(
        FIELD_CHROME,
        "relative flex items-stretch gap-0 p-0 pe-0 overflow-hidden",
        "focus-within:border-ring focus-within:ring-ring/20 focus-within:ring-[3px]",
        "has-[input:disabled]:pointer-events-none has-[input:disabled]:opacity-50",
        "has-[input[aria-invalid=true]]:border-destructive has-[input[aria-invalid=true]]:ring-destructive/20 dark:has-[input[aria-invalid=true]]:ring-destructive/40",
        className,
      )}
    >
      <input
        ref={mergeRefs(innerRef, ref)}
        type="number"
        className="peer h-full w-full min-w-0 bg-transparent px-3 py-1 text-base outline-none placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground disabled:cursor-not-allowed md:text-sm [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        {...props}
      />
      <div className="flex w-7 shrink-0 flex-col divide-y divide-border border-s border-border">
        <button
          type="button"
          tabIndex={-1}
          aria-label={i18n.t("common:actions.increase")}
          className={cn(stepperButton, "rounded-se-[inherit]")}
          onPointerDown={(e) => {
            e.preventDefault()
            startRepeat(1)
          }}
          onPointerUp={stopRepeat}
          onPointerLeave={stopRepeat}
          onPointerCancel={stopRepeat}
        >
          <ChevronUp className="size-3" strokeWidth={2.5} />
        </button>
        <button
          type="button"
          tabIndex={-1}
          aria-label={i18n.t("common:actions.decrease")}
          className={cn(stepperButton, "rounded-ee-[inherit]")}
          onPointerDown={(e) => {
            e.preventDefault()
            startRepeat(-1)
          }}
          onPointerUp={stopRepeat}
          onPointerLeave={stopRepeat}
          onPointerCancel={stopRepeat}
        >
          <ChevronDown className="size-3" strokeWidth={2.5} />
        </button>
      </div>
    </div>
  )
}

export { Input }
