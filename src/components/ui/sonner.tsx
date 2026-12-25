"use client"

import { Toaster as Sonner, type ToasterProps } from "sonner"
import { CircleCheckIcon, InfoIcon, TriangleAlertIcon, OctagonXIcon, Loader2Icon } from "lucide-react"

const Toaster = ({
  theme = "light",
  position = "top-center",
  closeButton = true,
  icons,
  style,
  toastOptions,
  ...props
}: ToasterProps) => {
  return (
    <Sonner
      theme={theme}
      position={position}
      closeButton={closeButton}
      className="toaster group"
      icons={{
        success: (
          <CircleCheckIcon className="size-4 text-emerald-800" strokeWidth={1.75} />
        ),
        info: (
          <InfoIcon className="size-4 text-primary" strokeWidth={1.75} />
        ),
        warning: (
          <TriangleAlertIcon className="size-4 text-amber-800" strokeWidth={1.75} />
        ),
        error: (
          <OctagonXIcon className="size-4 text-rose-700" strokeWidth={1.75} />
        ),
        loading: (
          <Loader2Icon className="size-4 animate-spin text-primary" strokeWidth={1.75} />
        ),
        ...icons,
      }}
      style={
        {
          "--normal-bg": "var(--card)",
          "--normal-text": "var(--foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
          ...style,
        } as React.CSSProperties
      }
      toastOptions={{
        ...toastOptions,
        classNames: {
          // Trailing `!` ensures Tailwind v4 utilities override Sonner's unlayered runtime stylesheet.
          toast:
            "cn-toast rounded-xl! border! border-border! bg-card! text-foreground! shadow-lg!",
          title: "text-sm! font-semibold! text-foreground!",
          description: "text-xs! text-ink-secondary!",
          actionButton:
            "h-auto! rounded-lg! border! border-primary-border! bg-primary-soft! px-3! py-1.5! text-xs! font-semibold! text-primary! hover:bg-primary! hover:text-primary-foreground! cursor-pointer!",
          cancelButton:
            "h-auto! rounded-lg! border! border-border! bg-secondary! px-3! py-1.5! text-xs! font-medium! text-ink-secondary! cursor-pointer!",
          closeButton:
            "border-border! bg-secondary! text-ink-secondary! hover:bg-border/60!",
          ...toastOptions?.classNames,
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
