"use client";

import { useSyncExternalStore } from "react";

function subscribeDesktopMedia(callback: () => void): () => void {
  const media = window.matchMedia("(min-width: 768px)");
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
}

function getDesktopSnapshot(): boolean {
  return window.matchMedia("(min-width: 768px)").matches;
}

function getDesktopServerSnapshot(): boolean {
  return true;
}

export function useIsDesktopModal(): boolean {
  return useSyncExternalStore(
    subscribeDesktopMedia,
    getDesktopSnapshot,
    getDesktopServerSnapshot,
  );
}

function subscribeNoop(): () => void {
  return () => {};
}

export function useIsClient(): boolean {
  return useSyncExternalStore(
    subscribeNoop,
    () => true,
    () => false,
  );
}