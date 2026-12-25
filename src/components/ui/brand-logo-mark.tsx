import * as React from "react"
import { cn } from "cn"

type BrandLogoMarkSize = "sm" | "md" | "lg"

const CONTAINER_SIZES: Record<BrandLogoMarkSize, string> = {
  sm: "size-7 rounded-lg",
  md: "size-9 rounded-[10px]",
  lg: "size-12 rounded-xl",
}

const ICON_SIZES: Record<BrandLogoMarkSize, string> = {
  sm: "size-4",
  md: "size-5",
  lg: "size-6",
}

interface BrandLogoMarkProps {
  size?: BrandLogoMarkSize
  className?: string
}

function BrandLogoMark({ size = "md", className }: BrandLogoMarkProps) {
  return (
    <span
      data-slot="brand-logo-mark"
      data-size={size}
      className={cn(
        "inline-flex shrink-0 items-center justify-center bg-primary text-primary-foreground",
        CONTAINER_SIZES[size],
        className
      )}
    >
      <svg
        viewBox="0 0 20 20"
        fill="none"
        className={ICON_SIZES[size]}
        aria-hidden="true"
      >
        <path
          d="M5 3V17M5 10L14 3M8.5 7.8L15 17"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  )
}

export { BrandLogoMark, type BrandLogoMarkProps }
