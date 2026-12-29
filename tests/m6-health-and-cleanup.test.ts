import { inArray } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { GET as getHealth } from "@/app/api/health/route";
import { db, pool } from "@/db";
import { loginAttempts, tenants, userSessions, users } from "@/db/schema.mysql";
import { cleanupExpiredAuthRecords } from "../scripts/cleanup-auth";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const DUMMY_PASSWORD_HASH =
  "$2b$10$cleanupTestDummyHashNotARealCredential000000000000000000";

const trackedTenantIds = new Set<string>();
const trackedUserIds = new Set<string>();
const trackedSessionIds = new Set<string>();
const trackedAttemptIds = new Set<string>();
const trackedAttemptEmails = new Set<string>();

function makeRunPrefix(): string {
  return `cleanup-test-${uuidv7()}`;
}

async function cleanupTrackedRows(): Promise<void> {
  const sessionIds = Array.from(trackedSessionIds);
  const attemptIds = Array.from(trackedAttemptIds);
  const attemptEmails = Array.from(trackedAttemptEmails);
  const userIds = Array.from(trackedUserIds);
  const tenantIds = Array.from(trackedTenantIds);

  if (sessionIds.length > 0) {
    await db.delete(userSessions).where(inArray(userSessions.id, sessionIds));
  }
  if (tenantIds.length > 0) {
    await db
      .delete(userSessions)
      .where(inArray(userSessions.tenantId, tenantIds));
  }
  if (attemptIds.length > 0) {
    await db
      .delete(loginAttempts)
      .where(inArray(loginAttempts.id, attemptIds));
  }
  if (attemptEmails.length > 0) {
    await db
      .delete(loginAttempts)
      .where(inArray(loginAttempts.email, attemptEmails));
  }
  if (userIds.length > 0) {
    await db.delete(users).where(inArray(users.id, userIds));
  }
  if (tenantIds.length > 0) {
    await db.delete(users).where(inArray(users.tenantId, tenantIds));
    await db.delete(tenants).where(inArray(tenants.id, tenantIds));
  }

  trackedSessionIds.clear();
  trackedAttemptIds.clear();
  trackedAttemptEmails.clear();
  trackedUserIds.clear();
  trackedTenantIds.clear();
}

describe("M6 health endpoint and auth cleanup script (MySQL 8.4 integration)", () => {
  afterEach(async () => {
    await cleanupTrackedRows();
  });

  afterAll(async () => {
    try {
      await cleanupTrackedRows();
    } finally {
      await pool.end();
    }
  });

  it("GET /api/health returns 200, no-store header, and valid ISO timestamp", async () => {
    const response = await getHealth();

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");

    const body = (await response.json()) as {
      status?: unknown;
      database?: unknown;
      timestamp?: unknown;
    };

    expect(body.status).toBe("ok");
    expect(body.database).toBe("ok");
    expect(typeof body.timestamp).toBe("string");

    const parsedTimestamp = Date.parse(body.timestamp as string);
    expect(Number.isNaN(parsedTimestamp)).toBe(false);
    expect(new Date(parsedTimestamp).toISOString()).toBe(body.timestamp);
  });

  it("GET /api/health returns 503 with no-store header and hides connection details on DB error", async () => {
    const fakeSecretUrl = "mysql://dbuser:supersecret@db.internal:3306/prod_db";
    const dbSpy = vi
      .spyOn(db, "execute")
      .mockRejectedValueOnce(new Error(`Connection failed: ${fakeSecretUrl}`));
    const consoleSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    try {
      const response = await getHealth();

      expect(response.status).toBe(503);
      expect(response.headers.get("Cache-Control")).toBe("no-store");

      const body = (await response.json()) as {
        status?: unknown;
        database?: unknown;
        timestamp?: unknown;
      };

      expect(body.status).toBe("error");
      expect(body.database).toBe("unavailable");
      expect(typeof body.timestamp).toBe("string");
      expect(Number.isNaN(Date.parse(body.timestamp as string))).toBe(false);
      expect(JSON.stringify(body)).not.toContain("supersecret");
      expect(JSON.stringify(body)).not.toContain("db.internal");

      expect(consoleSpy).toHaveBeenCalledTimes(1);
      const loggedMessage = String(consoleSpy.mock.calls[0]?.[0] ?? "");
      expect(loggedMessage).not.toContain("supersecret");
      expect(loggedMessage).not.toContain("mysql://");
    } finally {
      dbSpy.mockRestore();
      consoleSpy.mockRestore();
    }
  });

  it("cleanupExpiredAuthRecords respects dry-run and deletes only expired/stale unlocked records", async () => {
    const prefix = makeRunPrefix();
    const now = new Date();

    const tenantId = uuidv7();
    const userId = uuidv7();
    trackedTenantIds.add(tenantId);
    trackedUserIds.add(userId);

    await db.insert(tenants).values({
      id: tenantId,
      name: `Cleanup Test Tenant ${prefix}`,
      businessType: "retail",
    });

    await db.insert(users).values({
      id: userId,
      tenantId,
      name: "Cleanup Test User",
      email: `${prefix}@example.test`,
      passwordHash: DUMMY_PASSWORD_HASH,
      role: "owner",
    });

    const expiredSessionId = uuidv7();
    const oldRevokedSessionId = uuidv7();
    const recentRevokedSessionId = uuidv7();
    const activeSessionId = uuidv7();
    const allSessionIds = [
      expiredSessionId,
      oldRevokedSessionId,
      recentRevokedSessionId,
      activeSessionId,
    ];
    for (const id of allSessionIds) {
      trackedSessionIds.add(id);
    }

    await db.insert(userSessions).values([
      {
        id: expiredSessionId,
        tenantId,
        userId,
        expiresAt: new Date(now.getTime() - HOUR_MS),
        revokedAt: null,
      },
      {
        id: oldRevokedSessionId,
        tenantId,
        userId,
        expiresAt: new Date(now.getTime() + 7 * DAY_MS),
        revokedAt: new Date(now.getTime() - 8 * DAY_MS),
      },
      {
        id: recentRevokedSessionId,
        tenantId,
        userId,
        expiresAt: new Date(now.getTime() + 7 * DAY_MS),
        revokedAt: new Date(now.getTime() - DAY_MS),
      },
      {
        id: activeSessionId,
        tenantId,
        userId,
        expiresAt: new Date(now.getTime() + 7 * DAY_MS),
        revokedAt: null,
      },
    ]);

    const staleUnlockedAttemptId = uuidv7();
    const staleLockedAttemptId = uuidv7();
    const freshAttemptId = uuidv7();
    const staleUnlockedEmail = `${prefix}-stale-unlocked@example.test`;
    const staleLockedEmail = `${prefix}-stale-locked@example.test`;
    const freshEmail = `${prefix}-fresh@example.test`;

    const allAttemptIds = [
      staleUnlockedAttemptId,
      staleLockedAttemptId,
      freshAttemptId,
    ];
    for (const id of allAttemptIds) {
      trackedAttemptIds.add(id);
    }
    trackedAttemptEmails.add(staleUnlockedEmail);
    trackedAttemptEmails.add(staleLockedEmail);
    trackedAttemptEmails.add(freshEmail);

    await db.insert(loginAttempts).values([
      {
        id: staleUnlockedAttemptId,
        email: staleUnlockedEmail,
        ipAddress: "127.0.0.1",
        attempts: 2,
        lockedUntil: null,
        lastAttemptAt: new Date(now.getTime() - 2 * DAY_MS),
      },
      {
        id: staleLockedAttemptId,
        email: staleLockedEmail,
        ipAddress: "127.0.0.1",
        attempts: 5,
        lockedUntil: new Date(now.getTime() + HOUR_MS),
        lastAttemptAt: new Date(now.getTime() - 2 * DAY_MS),
      },
      {
        id: freshAttemptId,
        email: freshEmail,
        ipAddress: "127.0.0.1",
        attempts: 1,
        lockedUntil: null,
        lastAttemptAt: new Date(now.getTime() - HOUR_MS),
      },
    ]);

    const dryRunResult = await cleanupExpiredAuthRecords({ now, apply: false });
    expect(dryRunResult.dryRun).toBe(true);
    expect(dryRunResult.sessionsFound).toBeGreaterThanOrEqual(2);
    expect(dryRunResult.loginAttemptsFound).toBeGreaterThanOrEqual(1);
    expect(dryRunResult.sessionsDeleted).toBe(0);
    expect(dryRunResult.loginAttemptsDeleted).toBe(0);

    const sessionsAfterDryRun = await db
      .select({ id: userSessions.id })
      .from(userSessions)
      .where(inArray(userSessions.id, allSessionIds));
    const attemptsAfterDryRun = await db
      .select({ id: loginAttempts.id })
      .from(loginAttempts)
      .where(inArray(loginAttempts.id, allAttemptIds));

    expect(sessionsAfterDryRun.map((row) => row.id).sort()).toEqual(
      [...allSessionIds].sort(),
    );
    expect(attemptsAfterDryRun.map((row) => row.id).sort()).toEqual(
      [...allAttemptIds].sort(),
    );

    const applyResult = await cleanupExpiredAuthRecords({ now, apply: true });
    expect(applyResult.dryRun).toBe(false);
    expect(applyResult.sessionsDeleted).toBeGreaterThanOrEqual(2);
    expect(applyResult.loginAttemptsDeleted).toBeGreaterThanOrEqual(1);
    expect(applyResult.sessionsFound).toBe(applyResult.sessionsDeleted);
    expect(applyResult.loginAttemptsFound).toBe(
      applyResult.loginAttemptsDeleted,
    );

    const sessionsAfterApply = await db
      .select({ id: userSessions.id })
      .from(userSessions)
      .where(inArray(userSessions.id, allSessionIds));
    const attemptsAfterApply = await db
      .select({ id: loginAttempts.id })
      .from(loginAttempts)
      .where(inArray(loginAttempts.id, allAttemptIds));

    expect(sessionsAfterApply.map((row) => row.id).sort()).toEqual(
      [recentRevokedSessionId, activeSessionId].sort(),
    );
    expect(attemptsAfterApply.map((row) => row.id).sort()).toEqual(
      [staleLockedAttemptId, freshAttemptId].sort(),
    );
  });
});
