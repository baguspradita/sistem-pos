import { drizzle, type MySql2Database } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import * as schema from "./schema.mysql";

export type Database = MySql2Database<typeof schema>;

const globalForDb = globalThis as unknown as {
  mysqlPool: mysql.Pool | undefined;
  drizzleDb: Database | undefined;
};

function createMysqlPool(): mysql.Pool {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL environment variable is not set");
  }

  return mysql.createPool({
    uri: databaseUrl,
    waitForConnections: true,
    connectionLimit: 10,
    maxIdle: 10,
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
