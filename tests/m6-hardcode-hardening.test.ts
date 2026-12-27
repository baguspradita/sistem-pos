import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseDbPoolLimit, pool } from "@/db";
import { getAuthSecret, isSessionCookieSecure } from "@/lib/auth/session";
import { resolveExpectedOrigin } from "@/lib/http/api-response";
import { escapeLikePattern } from "@/lib/sql-utils";

const envRecord = process.env as Record<string, string | undefined>;
const TRACKED_ENV_KEYS = [
  "SESSION_COOKIE_SECURE",
  "NODE_ENV",
  "AUTH_SECRET",
  "APP_ORIGIN",
  "TRUSTED_PROXY_COUNT",
] as const;

type TrackedEnvKey = (typeof TRACKED_ENV_KEYS)[number];
const originalEnv = new Map<TrackedEnvKey, string | undefined>();

function makeRequest(
  url: string,
  headers: Record<string, string> = {},
): NextRequest {
  return new NextRequest(url, { headers });
}

beforeEach(() => {
  originalEnv.clear();
  for (const key of TRACKED_ENV_KEYS) {
    originalEnv.set(key, envRecord[key]);
  }
});

afterEach(() => {
  for (const key of TRACKED_ENV_KEYS) {
    const previous = originalEnv.get(key);
    if (previous === undefined) {
      delete envRecord[key];
    } else {
      envRecord[key] = previous;
    }
  }
});

afterAll(async () => {
  await pool.end();
});

describe("M6 Hardcode Hardening", () => {
  describe("isSessionCookieSecure()", () => {
    it.each(["false", " FALSE "])(
      "returns false when SESSION_COOKIE_SECURE=%j even in production",
      (configuredValue) => {
        envRecord.SESSION_COOKIE_SECURE = configuredValue;
        envRecord.NODE_ENV = "production";

        expect(isSessionCookieSecure()).toBe(false);
      },
    );

    it.each(["true", " TRUE "])(
      "returns true when SESSION_COOKIE_SECURE=%j even in development",
      (configuredValue) => {
        envRecord.SESSION_COOKIE_SECURE = configuredValue;
        envRecord.NODE_ENV = "development";

        expect(isSessionCookieSecure()).toBe(true);
      },
    );

    it.each([
      [undefined, "production", true],
      ["", "production", true],
      ["   ", "production", true],
      [undefined, "development", false],
      ["", "development", false],
      [undefined, "test", false],
    ] as const)(
      "falls back to NODE_ENV === 'production' when SESSION_COOKIE_SECURE=%j and NODE_ENV=%j",
      (configuredValue, nodeEnv, expected) => {
        if (configuredValue === undefined) {
          delete envRecord.SESSION_COOKIE_SECURE;
        } else {
          envRecord.SESSION_COOKIE_SECURE = configuredValue;
        }
        envRecord.NODE_ENV = nodeEnv;

        expect(isSessionCookieSecure()).toBe(expected);
      },
    );
  });

  describe("getAuthSecret() placeholder blocklist [SEC-01]", () => {
    it.each([
      "replace-with-64-char-hex-secret",
      "REPLACE-WITH-64-CHAR-HEX-SECRET",
      "ISI_DENGAN_HASIL_ACAK_MINIMAL_32_BYTE",
      "isi_dengan_hasil_acak_minimal_32_byte",
    ])("rejects placeholder secret %j", (placeholder) => {
      envRecord.AUTH_SECRET = placeholder;

      expect(() => getAuthSecret()).toThrow(/placeholder/i);
    });

    it.each([undefined, "", "   "])(
      "rejects missing or blank secret %j",
      (secret) => {
        if (secret === undefined) {
          delete envRecord.AUTH_SECRET;
        } else {
          envRecord.AUTH_SECRET = secret;
        }

        expect(() => getAuthSecret()).toThrow(/AUTH_SECRET/i);
      },
    );

    it("rejects secrets shorter than 32 UTF-8 bytes", () => {
      envRecord.AUTH_SECRET = "a".repeat(31);

      expect(() => getAuthSecret()).toThrow(/32 UTF-8 bytes/i);
    });

    it("accepts a valid random secret of at least 32 UTF-8 bytes and returns a Uint8Array", () => {
      const secret = randomBytes(32).toString("hex");
      envRecord.AUTH_SECRET = secret;

      const result = getAuthSecret();
      expect(result).toBeInstanceOf(Uint8Array);
      expect(result).toEqual(new TextEncoder().encode(secret));
    });

    it("accepts an exact 32-byte boundary secret", () => {
      const secret = randomBytes(16).toString("hex");
      envRecord.AUTH_SECRET = secret;

      const result = getAuthSecret();
      expect(result).toBeInstanceOf(Uint8Array);
      expect(result.byteLength).toBe(32);
    });
  });

  describe("resolveExpectedOrigin() [SEC-02] + APP_ORIGIN", () => {
    it("strips path segments when APP_ORIGIN is a valid https URL", () => {
      envRecord.APP_ORIGIN = "https://kasir.tokoanda.id/extra/path";

      const request = makeRequest("http://localhost:3000/api/auth/login", {
        host: "evil.example",
      });
      expect(resolveExpectedOrigin(request)).toBe("https://kasir.tokoanda.id");
    });

    it.each(["javascript:alert(1)", "not-a-url"])(
      "ignores invalid APP_ORIGIN=%j and falls back cleanly to request headers",
      (invalidOrigin) => {
        envRecord.APP_ORIGIN = invalidOrigin;
        delete envRecord.TRUSTED_PROXY_COUNT;

        const request = makeRequest("http://localhost:3000/api/auth/login", {
          host: "kasir.local:3000",
        });
        expect(resolveExpectedOrigin(request)).toBe("http://kasir.local:3000");
      },
    );

    it("selects the rightmost trusted hop when TRUSTED_PROXY_COUNT=1 and client spoofs headers", () => {
      delete envRecord.APP_ORIGIN;
      envRecord.TRUSTED_PROXY_COUNT = "1";

      const request = makeRequest("http://localhost:3000/api/auth/login", {
        host: "internal:3000",
        "x-forwarded-host": "evil.com, kasir.tokoanda.id",
        "x-forwarded-proto": "http, https",
      });
      expect(resolveExpectedOrigin(request)).toBe("https://kasir.tokoanda.id");
    });

    it("ignores spoofed single-hop forwarded headers when TRUSTED_PROXY_COUNT=2", () => {
      delete envRecord.APP_ORIGIN;
      envRecord.TRUSTED_PROXY_COUNT = "2";

      const request = makeRequest("http://localhost:3000/api/auth/login", {
        host: "kasir.internal:3000",
        "x-forwarded-host": "evil.com",
        "x-forwarded-proto": "https",
      });
      expect(resolveExpectedOrigin(request)).toBe("http://kasir.internal:3000");
    });
  });

  describe("parseDbPoolLimit()", () => {
    it.each([undefined, "", "abc", "-5", "0", "101", "10.5"])(
      "returns default 10 for invalid input %j",
      (rawValue) => {
        expect(parseDbPoolLimit(rawValue)).toBe(10);
      },
    );

    it.each([
      ["1", 1],
      ["25", 25],
      ["100", 100],
      [" 15 ", 15],
    ] as const)("parses valid input %j as %d", (rawValue, expected) => {
      expect(parseDbPoolLimit(rawValue)).toBe(expected);
    });
  });

  describe("escapeLikePattern()", () => {
    it("escapes %, _, and backslash characters", () => {
      expect(escapeLikePattern("50%_off\\test")).toBe("50\\%\\_off\\\\test");
    });

    it("leaves plain text unchanged", () => {
      expect(escapeLikePattern("kopi susu 123")).toBe("kopi susu 123");
    });
  });
});
