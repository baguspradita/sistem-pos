import { and, eq, gt, isNull } from "drizzle-orm";
import { jwtVerify, SignJWT } from "jose";
import { cookies } from "next/headers";
import { v7 as uuidv7 } from "uuid";
import { db } from "@/db";
import {
  tenants,
  USER_ROLES,
  userSessions,
  users,
  type TenantTimezone,
  type UserRole,
} from "@/db/schema.mysql";

export const SESSION_COOKIE_NAME = "pos_session";
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7; // 7 days
export const SESSION_ISSUER = "kasirumkm";
export const SESSION_AUDIENCE = "pos-session";
const INSECURE_PLACEHOLDER_SECRETS = new Set([
  "replace-with-64-char-hex-secret",
  "isi_dengan_hasil_acak_minimal_32_byte",
]);
const MIN_AUTH_SECRET_BYTES = 32;

export interface SessionPayload {
  userId: string;
  tenantId: string;
  role: UserRole;
}

export interface VerifiedSessionPayload extends SessionPayload {
  jti: string;
}

export interface AuthenticatedSession {
  userId: string;
  tenantId: string;
  role: UserRole;
  name: string;
  email: string;
  tenantName: string;
  timezone: TenantTimezone;
}

export function isSessionCookieSecure(): boolean {
  const configured = process.env.SESSION_COOKIE_SECURE?.trim().toLowerCase();
  if (configured === "false") {
    return false;
  }
  if (configured === "true") {
    return true;
  }
  return process.env.NODE_ENV === "production";
}

export function getAuthSecret(): Uint8Array {
  const rawSecret = process.env.AUTH_SECRET;
  if (!rawSecret || rawSecret.trim().length === 0) {
    throw new Error(
      "AUTH_SECRET environment variable is not set. Configure AUTH_SECRET before signing or verifying sessions.",
    );
  }

  const trimmedSecret = rawSecret.trim();
  if (INSECURE_PLACEHOLDER_SECRETS.has(trimmedSecret.toLowerCase())) {
    throw new Error(
      "AUTH_SECRET must not use the default placeholder value. Configure a strong random secret.",
    );
  }

  const encoded = new TextEncoder().encode(trimmedSecret);
  if (encoded.length < MIN_AUTH_SECRET_BYTES) {
    throw new Error(
      `AUTH_SECRET must be at least ${MIN_AUTH_SECRET_BYTES} UTF-8 bytes.`,
    );
  }

  return encoded;
}

function isUserRole(value: unknown): value is UserRole {
  return typeof value === "string" && (USER_ROLES as readonly string[]).includes(value);
}

export async function signSessionToken(
  payload: SessionPayload & { jti?: string },
): Promise<string> {
  const secret = getAuthSecret();
  const jti = payload.jti ?? uuidv7();
  return new SignJWT({
    userId: payload.userId,
    tenantId: payload.tenantId,
    role: payload.role,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setJti(jti)
    .setIssuer(SESSION_ISSUER)
    .setAudience(SESSION_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${SESSION_MAX_AGE_SECONDS}s`)
    .sign(secret);
}

export async function verifySessionToken(
  token: string,
): Promise<VerifiedSessionPayload | null> {
  if (!token) {
    return null;
  }

  const secret = getAuthSecret();

  try {
    const { payload } = await jwtVerify(token, secret, {
      algorithms: ["HS256"],
      issuer: SESSION_ISSUER,
      audience: SESSION_AUDIENCE,
      requiredClaims: ["jti", "exp", "iat"],
    });

    if (
      typeof payload.jti !== "string" ||
      payload.jti.trim().length === 0 ||
      typeof payload.userId !== "string" ||
      typeof payload.tenantId !== "string" ||
      !isUserRole(payload.role)
    ) {
      return null;
    }

    return {
      jti: payload.jti,
      userId: payload.userId,
      tenantId: payload.tenantId,
      role: payload.role,
    };
  } catch {
    return null;
  }
}

export async function createSessionCookie(
  payload: SessionPayload,
): Promise<void> {
  const jti = uuidv7();
  const expiresAt = new Date(Date.now() + SESSION_MAX_AGE_SECONDS * 1000);
  const token = await signSessionToken({ ...payload, jti });

  await db.insert(userSessions).values({
    id: jti,
    tenantId: payload.tenantId,
    userId: payload.userId,
    expiresAt,
    revokedAt: null,
  });

  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: isSessionCookieSecure(),
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
}

export async function clearSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: isSessionCookieSecure(),
    path: "/",
    maxAge: 0,
  });
}

export async function revokeCurrentSession(): Promise<void> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;

  if (token) {
    const verified = await verifySessionToken(token);
    if (verified) {
      await db
        .update(userSessions)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(userSessions.id, verified.jti),
            eq(userSessions.userId, verified.userId),
            eq(userSessions.tenantId, verified.tenantId),
            isNull(userSessions.revokedAt),
          ),
        );
    }
  }

  await clearSessionCookie();
}

export async function getSession(): Promise<AuthenticatedSession | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!token) {
    return null;
  }

  const verified = await verifySessionToken(token);
  if (!verified) {
    return null;
  }

  const now = new Date();

  // Verify non-revoked, unexpired DB session along with active user and tenant.
  const rows = await db
    .select({
      userId: users.id,
      tenantId: users.tenantId,
      role: users.role,
      name: users.name,
      email: users.email,
      isActive: users.isActive,
      tenantName: tenants.name,
      timezone: tenants.timezone,
    })
    .from(userSessions)
    .innerJoin(
      users,
      and(
        eq(userSessions.userId, users.id),
        eq(userSessions.tenantId, users.tenantId),
      ),
    )
    .innerJoin(tenants, eq(users.tenantId, tenants.id))
    .where(
      and(
        eq(userSessions.id, verified.jti),
        eq(userSessions.userId, verified.userId),
        eq(userSessions.tenantId, verified.tenantId),
        isNull(userSessions.revokedAt),
        gt(userSessions.expiresAt, now),
      ),
    )
    .limit(1);

  const row = rows[0];
  if (!row || !row.isActive) {
    return null;
  }

  return {
    userId: row.userId,
    tenantId: row.tenantId,
    role: row.role,
    name: row.name,
    email: row.email,
    tenantName: row.tenantName,
    timezone: row.timezone,
  };
}