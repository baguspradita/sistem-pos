import { isIP } from "node:net";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  AppError,
  ForbiddenError,
  RateLimitError,
  ValidationError,
} from "@/lib/auth/errors";

export const UNVERIFIED_DIRECT_IP = "unverified-direct";

function getTrustedProxyCount(): number {
  const raw = process.env.TRUSTED_PROXY_COUNT?.trim();
  if (!raw || !/^\d+$/.test(raw)) {
    return 0;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

function readTrustedHeaderHop(
  rawValue: string | null,
  trustedProxyCount: number,
): string | null {
  if (!rawValue || trustedProxyCount <= 0) {
    return null;
  }

  const hops = rawValue
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (hops.length < trustedProxyCount) {
    return null;
  }

  return hops[hops.length - trustedProxyCount] ?? null;
}

export function resolveExpectedOrigin(request: NextRequest): string {
  const configuredOrigin = process.env.APP_ORIGIN?.trim();
  if (configuredOrigin) {
    try {
      const parsed = new URL(configuredOrigin);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.origin;
      }
    } catch {
      // Ignore invalid APP_ORIGIN and fall back to request headers.
    }
  }

  const trustedProxyCount = getTrustedProxyCount();
  const rawHost =
    trustedProxyCount > 0
      ? (readTrustedHeaderHop(
          request.headers.get("x-forwarded-host"),
          trustedProxyCount,
        ) ?? request.headers.get("host")?.trim())
      : request.headers.get("host")?.trim();

  const rawProto =
    trustedProxyCount > 0
      ? readTrustedHeaderHop(
          request.headers.get("x-forwarded-proto"),
          trustedProxyCount,
        )?.toLowerCase()
      : undefined;

  const protocol =
    rawProto === "http" || rawProto === "https"
      ? `${rawProto}:`
      : request.nextUrl.protocol;

  if (rawHost) {
    if (/[\s/?#@]/.test(rawHost)) {
      throw new ForbiddenError("Header Host permintaan tidak valid.");
    }
    try {
      return new URL(`${protocol}//${rawHost}`).origin;
    } catch {
      throw new ForbiddenError("Header Host permintaan tidak valid.");
    }
  }

  return request.nextUrl.origin;
}

export function assertSameOriginRequest(request: NextRequest): void {
  const expectedOrigin = resolveExpectedOrigin(request);

  const secFetchSite = request.headers
    .get("sec-fetch-site")
    ?.trim()
    .toLowerCase();
  if (secFetchSite && secFetchSite !== "same-origin") {
    throw new ForbiddenError("Permintaan lintas situs tidak diizinkan.");
  }

  const originHeader = request.headers.get("origin")?.trim();
  if (originHeader) {
    if (originHeader === "null") {
      throw new ForbiddenError("Origin permintaan tidak valid.");
    }
    let parsedOrigin: string;
    try {
      parsedOrigin = new URL(originHeader).origin;
    } catch {
      throw new ForbiddenError("Origin permintaan tidak valid.");
    }
    if (parsedOrigin !== expectedOrigin) {
      throw new ForbiddenError("Permintaan lintas origin tidak diizinkan.");
    }
    return;
  }

  const refererHeader = request.headers.get("referer")?.trim();
  if (refererHeader) {
    let parsedRefererOrigin: string;
    try {
      parsedRefererOrigin = new URL(refererHeader).origin;
    } catch {
      throw new ForbiddenError("Referer permintaan tidak valid.");
    }
    if (parsedRefererOrigin !== expectedOrigin) {
      throw new ForbiddenError("Permintaan lintas origin tidak diizinkan.");
    }
    return;
  }

  if (secFetchSite === "same-origin") {
    return;
  }

  throw new ForbiddenError(
    "Permintaan ditolak: header Origin atau Referer diperlukan.",
  );
}

export async function parseJsonBody<T>(
  request: NextRequest,
  schema: z.ZodType<T>,
): Promise<T> {
  const contentType = request.headers.get("content-type");
  const mimeType = contentType?.split(";")[0]?.trim().toLowerCase();
  if (mimeType !== "application/json") {
    throw new ValidationError(
      "Header Content-Type harus berupa application/json.",
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    throw new ValidationError("Format JSON tidak valid.");
  }

  const parsed = schema.safeParse(rawBody);
  if (!parsed.success) {
    const details: Record<string, string[]> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path.length > 0 ? issue.path.join(".") : "_form";
      if (!details[key]) {
        details[key] = [];
      }
      details[key].push(issue.message);
    }

    const firstMessage =
      parsed.error.issues[0]?.message ?? "Data yang dikirim tidak valid.";
    throw new ValidationError(firstMessage, details);
  }

  return parsed.data;
}

export function parseUuidParam(raw: string, errorMessage: string): string {
  const parsed = z.uuid(errorMessage).safeParse(raw);
  if (!parsed.success) {
    throw new ValidationError(errorMessage);
  }
  return parsed.data;
}

export function parseOptionalUuidQueryParam(
  raw: string | null,
  errorMessage: string,
): string | undefined {
  if (raw === null || raw.trim() === "") {
    return undefined;
  }
  return parseUuidParam(raw.trim(), errorMessage);
}

export function parseBooleanQueryParam(
  rawValue: string | null,
  paramName: string,
): boolean {
  if (rawValue === null || rawValue === "") {
    return false;
  }
  if (rawValue === "true") {
    return true;
  }
  if (rawValue === "false") {
    return false;
  }
  throw new ValidationError(
    `Parameter ${paramName} harus bernilai "true" atau "false".`,
  );
}

export function extractClientIp(request: NextRequest): string {
  const trustedProxyCount = getTrustedProxyCount();
  if (trustedProxyCount <= 0) {
    return UNVERIFIED_DIRECT_IP;
  }

  const forwardedFor = request.headers.get("x-forwarded-for");
  if (forwardedFor) {
    const hops = forwardedFor
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    if (hops.length >= trustedProxyCount) {
      const candidate = hops[hops.length - trustedProxyCount];
      if (candidate && isIP(candidate) !== 0) {
        return candidate;
      }
    }
    return UNVERIFIED_DIRECT_IP;
  }

  if (trustedProxyCount === 1) {
    const realIp = request.headers.get("x-real-ip")?.trim();
    if (realIp && isIP(realIp) !== 0) {
      return realIp;
    }
  }

  return UNVERIFIED_DIRECT_IP;
}

export function handleApiError(error: unknown): NextResponse {
  if (error instanceof RateLimitError) {
    return NextResponse.json(
      {
        error: error.message,
        code: error.code,
        retryAfterSeconds: error.retryAfterSeconds,
      },
      {
        status: error.statusCode,
        headers: {
          "Retry-After": String(error.retryAfterSeconds),
        },
      },
    );
  }

  if (error instanceof AppError) {
    return NextResponse.json(
      {
        error: error.message,
        code: error.code,
        ...(error.details ? { details: error.details } : {}),
      },
      { status: error.statusCode },
    );
  }

  console.error("Unhandled API error:", error);
  return NextResponse.json(
    {
      error: "Terjadi kesalahan pada server.",
      code: "INTERNAL_SERVER_ERROR",
    },
    { status: 500 },
  );
}