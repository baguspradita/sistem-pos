import * as React from "react"
import { cn } from "cn"

type StateCardTone = "neutral" | "warning" | "danger"

const ICON_TONE_CLASSES: Record<StateCardTone, string> = {
  neutral: "bg-secondary text-ink-secondary",
  warning: "bg-amber-50 text-amber-800",
  danger: "bg-rose-50 text-rose-700",
}

interface StateCardProps {
  icon: React.ReactNode
  tone?: StateCardTone
  title: string
  description: string
  actions?: React.ReactNode
  className?: string
  compact?: boolean
}

function StateCard({
  icon,
  tone = "neutral",
  title,
  description,
  actions,
  className,
  compact = false,
}: StateCardProps) {
  return (
    <div
      data-slot="state-card"
      data-tone={tone}
      className={cn(
        "flex min-w-0 flex-col items-center justify-center rounded-xl border border-border bg-card text-center",
        compact ? "p-6" : "p-8",
        className
      )}
    >
      <div
        aria-hidden="true"
        className={cn(
          "mb-4 inline-flex size-10 shrink-0 items-center justify-center rounded-[10px] [&_svg:not([class*='size-'])]:size-5",
          ICON_TONE_CLASSES[tone]
        )}
      >
        {icon}
      </div>
      <h2 className="text-base font-semibold text-foreground">{title}</h2>
      <p className="mt-1.5 max-w-md text-sm text-ink-secondary">{description}</p>
      {actions ? (
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
          {actions}
        </div>
      ) : null}
    </div>
  )
}

export { StateCard, type StateCardProps, type StateCardTone }
