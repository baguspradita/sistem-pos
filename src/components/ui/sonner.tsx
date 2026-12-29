"use client"

import { Toaster as Sonner, type ToasterProps } from "sonner"
import {
  CircleCheckIcon,
  InfoIcon,
  TriangleAlertIcon,
  OctagonXIcon,
  Loader2Icon,
  XIcon,
} from "lucide-react"

// Desktop offset clears the h-16 (64px) topbar by 12px with 20px right breathing room.
const DEFAULT_TOASTER_OFFSET: ToasterProps["offset"] = { top: 76, right: 20 }
// Mobile offset clears the h-16 header by 8px and keeps 16px side gutters on 375px viewports.
const DEFAULT_MOBILE_TOASTER_OFFSET: ToasterProps["mobileOffset"] = {
  top: 72,
  left: 16,
  right: 16,
}
const DEFAULT_TOAST_DURATION_MS = 3800
const DEFAULT_VISIBLE_TOASTS = 4
const DEFAULT_TOAST_GAP = 10
const DEFAULT_SWIPE_DIRECTIONS: ToasterProps["swipeDirections"] = [
  "right",
  "top",
]

const Toaster = ({
  theme = "light",
  position = "top-right",
  offset = DEFAULT_TOASTER_OFFSET,
  mobileOffset = DEFAULT_MOBILE_TOASTER_OFFSET,
  visibleToasts = DEFAULT_VISIBLE_TOASTS,
  gap = DEFAULT_TOAST_GAP,
  swipeDirections = DEFAULT_SWIPE_DIRECTIONS,
  duration = DEFAULT_TOAST_DURATION_MS,
  closeButton = true,
  containerAriaLabel = "Notifikasi",
  className,
  icons,
  style,
  toastOptions,
  ...props
}: ToasterProps) => {
  return (
    <Sonner
      theme={theme}
      position={position}
      offset={offset}
      mobileOffset={mobileOffset}
      visibleToasts={visibleToasts}
      gap={gap}
      swipeDirections={swipeDirections}
      duration={duration}
      closeButton={closeButton}
      containerAriaLabel={containerAriaLabel}
      className={
        className
          ? `toaster group pointer-events-auto ${className}`
          : "toaster group pointer-events-auto"
      }
      icons={{
        success: (
          <CircleCheckIcon
            className="size-4"
            strokeWidth={1.75}
            aria-hidden="true"
          />
        ),
        info: (
          <InfoIcon className="size-4" strokeWidth={1.75} aria-hidden="true" />
        ),
        warning: (
          <TriangleAlertIcon
            className="size-4"
            strokeWidth={1.75}
            aria-hidden="true"
          />
        ),
        error: (
          <OctagonXIcon
            className="size-4"
            strokeWidth={1.75}
            aria-hidden="true"
          />
        ),
        loading: (
          <Loader2Icon
            className="size-4 animate-spin"
            strokeWidth={1.75}
            aria-hidden="true"
          />
        ),
        close: (
          <XIcon className="size-4" strokeWidth={1.75} aria-hidden="true" />
        ),
        ...icons,
      }}
      style={
        {
          "--normal-bg": "var(--card)",
          "--normal-text": "var(--foreground)",
          "--normal-border": "var(--control-border)",
          "--border-radius": "var(--radius)",
          ...style,
        } as React.CSSProperties
      }
      toastOptions={{
        ...toastOptions,
        closeButtonAriaLabel:
          toastOptions?.closeButtonAriaLabel ?? "Tutup notifikasi",
        classNames: {
          toast: "cn-toast",
          ...toastOptions?.classNames,
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
