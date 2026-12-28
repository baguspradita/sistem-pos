import * as React from "react"
import { cn } from "cn"

type BrandLogoMarkSize = "sm" | "md" | "lg"

const CONTAINER_SIZES: Record<BrandLogoMarkSize, string> = {
  sm: "size-7 rounded-lg",
  md: "size-9 rounded-[10px]",
  lg: "size-12 rounded-xl",
}

const ICON_PIXELS: Record<BrandLogoMarkSize, number> = {
  sm: 16,
  md: 22,
  lg: 28,
}

const ICON_SIZES: Record<BrandLogoMarkSize, string> = {
  sm: "size-4",
  md: "size-[22px]",
  lg: "size-7",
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
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/icon-bagita.png"
        alt=""
        aria-hidden="true"
        width={ICON_PIXELS[size]}
        height={ICON_PIXELS[size]}
        className={cn("object-contain select-none", ICON_SIZES[size])}
      />
    </span>
  )
}

export { BrandLogoMark, type BrandLogoMarkProps }
