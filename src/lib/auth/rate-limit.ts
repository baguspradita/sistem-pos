import { and, asc, eq, inArray } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { db } from "@/db";
import { loginAttempts } from "@/db/schema.mysql";
import {
  isMysqlDeadlockError,
  isMysqlDuplicateEntryError,
} from "@/lib/db/errors";

export const MAX_LOGIN_ATTEMPTS = 5;
export const MAX_GLOBAL_LOGIN_ATTEMPTS = 15;
export const GLOBAL_IP_SCOPE = "__global__";
export const REGISTER_RATE_LIMIT_EMAIL = "__register__";
export const MAX_REGISTER_ATTEMPTS = 5;
export const REGISTER_WINDOW_MS = 60 * 60 * 1000;
export const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
export const LOCKOUT_DURATION_MS = 15 * 60 * 1000;
const MAX_IP_LENGTH = 45;
const MAX_DEADLOCK_RETRIES = 6;

export interface RateLimitCheckResult {
  allowed: boolean;
  retryAfterSeconds?: number;
}

export interface FailedLoginRecordResult {
  attempts: number;
  locked: boolean;
  retryAfterSeconds?: number;
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase().slice(0, 255);
}

function normalizeIp(ip: string): string {
  const cleaned = ip.trim();
  if (!cleaned || cleaned === GLOBAL_IP_SCOPE) {
    return "unknown";
  }
  return cleaned.slice(0, MAX_IP_LENGTH);
}

function getRetryAfterSeconds(
  lockedUntil: Date | null,
  nowMs: number,
): number | null {
  if (!lockedUntil || lockedUntil.getTime() <= nowMs) {
    return null;
  }
  return Math.max(1, Math.ceil((lockedUntil.getTime() - nowMs) / 1000));
}

function computeNextBucketState(
  row: { attempts: number; lockedUntil: Date | null; lastAttemptAt: Date },
  maxAttempts: number,
  windowMs: number,
  lockoutMs: number,
  now: Date,
): { attempts: number; lockedUntil: Date | null } {
  const nowMs = now.getTime();
  const windowExpired = nowMs - row.lastAttemptAt.getTime() > windowMs;
  const lockExpired =
    row.lockedUntil !== null && row.lockedUntil.getTime() <= nowMs;

  const nextAttempts = windowExpired || lockExpired ? 1 : row.attempts + 1;
  const lockedUntil =
    nextAttempts >= maxAttempts ? new Date(nowMs + lockoutMs) : null;

  return {
    attempts: nextAttempts,
    lockedUntil,
  };
}

async function runWithDeadlockRetry<T>(
  operation: () => Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (!isMysqlDeadlockError(error) || attempt >= MAX_DEADLOCK_RETRIES) {
        throw error;
      }
      await new Promise((resolve) =>
        setTimeout(resolve, 5 + Math.floor(Math.random() * 15)),
      );
    }
  }
}

async function ensureScopeRowsExist(
  normalizedEmail: string,
  scopes: readonly string[],
  now: Date,
): Promise<void> {
  for (const scope of scopes) {
    await runWithDeadlockRetry(() =>
      db
        .insert(loginAttempts)
        .ignore()
        .values({
          id: uuidv7(),
          email: normalizedEmail,
          ipAddress: scope,
          attempts: 0,
          lockedUntil: null,
          lastAttemptAt: now,
        }),
    );
  }
}

export async function checkLoginRateLimit(
  email: string,
  ip: string,
): Promise<RateLimitCheckResult> {
  const normalizedEmail = normalizeEmail(email);
  const normalizedIp = normalizeIp(ip);

  const rows = await db
    .select({
      attempts: loginAttempts.attempts,
      lockedUntil: loginAttempts.lockedUntil,
      lastAttemptAt: loginAttempts.lastAttemptAt,
    })
    .from(loginAttempts)
    .where(
      and(
        eq(loginAttempts.email, normalizedEmail),
        inArray(loginAttempts.ipAddress, [normalizedIp, GLOBAL_IP_SCOPE]),
      ),
    );

  const nowMs = Date.now();
  let maxRetryAfterSeconds = 0;
  for (const record of rows) {
    const retryAfter = getRetryAfterSeconds(record.lockedUntil, nowMs);
    if (retryAfter !== null && retryAfter > maxRetryAfterSeconds) {
      maxRetryAfterSeconds = retryAfter;
    }
  }

  if (maxRetryAfterSeconds > 0) {
    return {
      allowed: false,
      retryAfterSeconds: maxRetryAfterSeconds,
    };
  }

  return { allowed: true };
}

export async function consumeLoginAttemptSlot(
  email: string,
  ip: string,
): Promise<RateLimitCheckResult> {
  const normalizedEmail = normalizeEmail(email);
  const normalizedIp = normalizeIp(ip);
  const now = new Date();
  const nowMs = now.getTime();
  // Lock scopes in deterministic lexicographical order to avoid InnoDB deadlocks.
  const scopes = [normalizedIp, GLOBAL_IP_SCOPE].sort();

  await ensureScopeRowsExist(normalizedEmail, scopes, now);

  return runWithDeadlockRetry(() =>
    db.transaction(async (tx) => {
      const selectLockedRows = async () =>
        tx
          .select()
          .from(loginAttempts)
          .where(
            and(
              eq(loginAttempts.email, normalizedEmail),
              inArray(loginAttempts.ipAddress, scopes),
            ),
          )
          .orderBy(asc(loginAttempts.ipAddress))
          .for("update");

      let lockedRows = await selectLockedRows();

      // Re-create if a concurrent reset deleted a row between pre-insert and FOR UPDATE.
      if (lockedRows.length < scopes.length) {
        const present = new Set(lockedRows.map((row) => row.ipAddress));
        const missing = scopes.filter((scope) => !present.has(scope));
        for (const scope of missing) {
          await tx
            .insert(loginAttempts)
            .ignore()
            .values({
              id: uuidv7(),
              email: normalizedEmail,
              ipAddress: scope,
              attempts: 0,
              lockedUntil: null,
              lastAttemptAt: now,
            });
        }
        lockedRows = await selectLockedRows();
      }

      let maxRetryAfterSeconds = 0;
      for (const row of lockedRows) {
        const retryAfter = getRetryAfterSeconds(row.lockedUntil, nowMs);
        if (retryAfter !== null && retryAfter > maxRetryAfterSeconds) {
          maxRetryAfterSeconds = retryAfter;
        }
      }

      if (maxRetryAfterSeconds > 0) {
        return {
          allowed: false,
          retryAfterSeconds: maxRetryAfterSeconds,
        };
      }

      for (const row of lockedRows) {
        const maxForScope =
          row.ipAddress === GLOBAL_IP_SCOPE
            ? MAX_GLOBAL_LOGIN_ATTEMPTS
            : MAX_LOGIN_ATTEMPTS;
        const nextState = computeNextBucketState(
          row,
          maxForScope,
          RATE_LIMIT_WINDOW_MS,
          LOCKOUT_DURATION_MS,
          now,
        );

        await tx
          .update(loginAttempts)
          .set({
            attempts: nextState.attempts,
            lockedUntil: nextState.lockedUntil,
            lastAttemptAt: now,
          })
          .where(eq(loginAttempts.id, row.id));
      }

      return { allowed: true };
    }),
  );
}

export async function recordFailedLogin(
  email: string,
  ip: string,
): Promise<FailedLoginRecordResult> {
  const normalizedEmail = normalizeEmail(email);
  const normalizedIp = normalizeIp(ip);
  const now = new Date();
  const nowMs = now.getTime();

  return db.transaction(async (tx) => {
    const selectForUpdate = async () =>
      tx
        .select()
        .from(loginAttempts)
        .where(
          and(
            eq(loginAttempts.email, normalizedEmail),
            eq(loginAttempts.ipAddress, normalizedIp),
          ),
        )
        .for("update")
        .limit(1);

    let existing = (await selectForUpdate())[0];

    if (!existing) {
      try {
        await tx.insert(loginAttempts).values({
          id: uuidv7(),
          email: normalizedEmail,
          ipAddress: normalizedIp,
          attempts: 1,
          lockedUntil: null,
          lastAttemptAt: now,
        });
        return { attempts: 1, locked: false };
      } catch (error) {
        if (!isMysqlDuplicateEntryError(error)) {
          throw error;
        }
        // Concurrent request inserted the row first; lock and increment it.
        existing = (await selectForUpdate())[0];
        if (!existing) {
          throw error;
        }
      }
    }

    const existingRetryAfter = getRetryAfterSeconds(existing.lockedUntil, nowMs);
    if (existingRetryAfter !== null) {
      return {
        attempts: existing.attempts,
        locked: true,
        retryAfterSeconds: existingRetryAfter,
      };
    }

    const nextState = computeNextBucketState(
      existing,
      MAX_LOGIN_ATTEMPTS,
      RATE_LIMIT_WINDOW_MS,
      LOCKOUT_DURATION_MS,
      now,
    );

    await tx
      .update(loginAttempts)
      .set({
        attempts: nextState.attempts,
        lockedUntil: nextState.lockedUntil,
        lastAttemptAt: now,
      })
      .where(eq(loginAttempts.id, existing.id));

    if (nextState.lockedUntil) {
      return {
        attempts: nextState.attempts,
        locked: true,
        retryAfterSeconds: Math.ceil(LOCKOUT_DURATION_MS / 1000),
      };
    }

    return {
      attempts: nextState.attempts,
      locked: false,
    };
  });
}

export async function resetLoginRateLimit(
  email: string,
  ip: string,
): Promise<void> {
  const normalizedEmail = normalizeEmail(email);
  const normalizedIp = normalizeIp(ip);

  await db
    .delete(loginAttempts)
    .where(
      and(
        eq(loginAttempts.email, normalizedEmail),
        inArray(loginAttempts.ipAddress, [normalizedIp, GLOBAL_IP_SCOPE]),
      ),
    );
}

export async function checkRegisterRateLimit(
  ip: string,
): Promise<RateLimitCheckResult> {
  const normalizedIp = normalizeIp(ip);
  const now = new Date();
  const nowMs = now.getTime();

  await ensureScopeRowsExist(REGISTER_RATE_LIMIT_EMAIL, [normalizedIp], now);

  return runWithDeadlockRetry(() =>
    db.transaction(async (tx) => {
      const selectForUpdate = async () =>
        tx
          .select()
          .from(loginAttempts)
          .where(
            and(
              eq(loginAttempts.email, REGISTER_RATE_LIMIT_EMAIL),
              eq(loginAttempts.ipAddress, normalizedIp),
            ),
          )
          .for("update")
          .limit(1);

      let rows = await selectForUpdate();
      if (!rows[0]) {
        await tx
          .insert(loginAttempts)
          .ignore()
          .values({
            id: uuidv7(),
            email: REGISTER_RATE_LIMIT_EMAIL,
            ipAddress: normalizedIp,
            attempts: 0,
            lockedUntil: null,
            lastAttemptAt: now,
          });
        rows = await selectForUpdate();
      }

      const existing = rows[0];
      if (!existing) {
        return { allowed: true };
      }

      const retryAfter = getRetryAfterSeconds(existing.lockedUntil, nowMs);
      if (retryAfter !== null) {
        return {
          allowed: false,
          retryAfterSeconds: retryAfter,
        };
      }

      const nextState = computeNextBucketState(
        existing,
        MAX_REGISTER_ATTEMPTS,
        REGISTER_WINDOW_MS,
        REGISTER_WINDOW_MS,
        now,
      );

      await tx
        .update(loginAttempts)
        .set({
          attempts: nextState.attempts,
          lockedUntil: nextState.lockedUntil,
          lastAttemptAt: now,
        })
        .where(eq(loginAttempts.id, existing.id));

      return { allowed: true };
    }),
  );
}