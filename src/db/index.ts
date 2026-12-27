import { drizzle, type MySql2Database } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import * as schema from "./schema.mysql";

export type Database = MySql2Database<typeof schema>;

const globalForDb = globalThis as unknown as {
  mysqlPool: mysql.Pool | undefined;
  drizzleDb: Database | undefined;
};

const DEFAULT_DB_POOL_LIMIT = 10;
const MIN_DB_POOL_LIMIT = 1;
const MAX_DB_POOL_LIMIT = 100;

export function parseDbPoolLimit(raw?: string): number {
  const trimmed = raw?.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) {
    return DEFAULT_DB_POOL_LIMIT;
  }

  const parsed = Number.parseInt(trimmed, 10);
  if (
    !Number.isSafeInteger(parsed) ||
    parsed < MIN_DB_POOL_LIMIT ||
    parsed > MAX_DB_POOL_LIMIT
  ) {
    return DEFAULT_DB_POOL_LIMIT;
  }

  return parsed;
}

function createMysqlPool(): mysql.Pool {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL environment variable is not set");
  }

  const poolLimit = parseDbPoolLimit(process.env.DB_POOL_LIMIT);

  return mysql.createPool({
    uri: databaseUrl,
    waitForConnections: true,
    connectionLimit: poolLimit,
    maxIdle: poolLimit,
    idleTimeout: 60000,
    queueLimit: 0,
    enableKeepAlive: true,
    keepAliveInitialDelay: 0,
    timezone: "Z",
    supportBigNumbers: true,
  });
}

export const pool = globalForDb.mysqlPool ?? createMysqlPool();
export const db: Database =
  globalForDb.drizzleDb ?? drizzle(pool, { schema, mode: "default" });

if (process.env.NODE_ENV !== "production") {
  globalForDb.mysqlPool = pool;
  globalForDb.drizzleDb = db;
}

export { schema };
