import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema.js";
import dotenv from "dotenv";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import {
  createMockDb,
  DatabaseUnavailableError,
  ensureDbReady as ensureWorkspaceDbReady,
  isExplicitMockDbAllowed,
  isProductionEnvironment,
  resetWorkspaceDbForTests,
} from "@omnibid/db";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../../.env") });
dotenv.config();

const { Pool } = pg;

const caCertPath = path.resolve(__dirname, "../../certs/supabase-prod-ca.crt");
const caCert = fs.existsSync(caCertPath) ? fs.readFileSync(caCertPath, "utf-8") : undefined;

const getSSLConfig = (connStr: string) => {
  const isLocal = connStr.includes("localhost") || connStr.includes("127.0.0.1");
  if (isLocal) return false;
  return {
    ca: caCert,
    rejectUnauthorized: true,
  };
};

function createFailClosedDbProxy(reason: string): any {
  const rejectOp = () => {
    throw new DatabaseUnavailableError(reason);
  };
  const rejectedChain: any = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "then") {
          return (onFulfilled: any, onRejected: any) =>
            Promise.reject(new DatabaseUnavailableError(reason)).then(onFulfilled, onRejected);
        }
        if (prop === "catch") {
          return (onRejected: any) => Promise.reject(new DatabaseUnavailableError(reason)).catch(onRejected);
        }
        if (prop === "finally") {
          return (onFinally: any) => Promise.reject(new DatabaseUnavailableError(reason)).finally(onFinally);
        }
        return () => rejectedChain;
      },
    }
  );
  return {
    select: () => rejectedChain,
    insert: () => rejectedChain,
    update: () => rejectedChain,
    delete: () => rejectedChain,
    execute: () => Promise.reject(new DatabaseUnavailableError(reason)),
    transaction: () => Promise.reject(new DatabaseUnavailableError(reason)),
    query: new Proxy({}, { get: () => ({ findMany: rejectOp, findFirst: rejectOp }) }),
  };
}

let pool: pg.Pool | undefined;
let directPool: pg.Pool | undefined;
let activeDb: any;
let activeMigrationDb: any;
let mockFallbackActive = false;
let serverDbUnavailableReason: string | null = null;

function initializeServerConnection(): void {
  pool = undefined;
  directPool = undefined;
  mockFallbackActive = false;
  serverDbUnavailableReason = null;

  if (isProductionEnvironment() && process.env.ALLOW_MOCK_DB === "true") {
    serverDbUnavailableReason = "ALLOW_MOCK_DB=true is forbidden when NODE_ENV=production";
    activeDb = createFailClosedDbProxy(serverDbUnavailableReason);
    activeMigrationDb = createFailClosedDbProxy(serverDbUnavailableReason);
    throw new DatabaseUnavailableError(serverDbUnavailableReason);
  }

  const runtimeUrl = (process.env.DATABASE_URL || "").trim();
  const directUrl = (process.env.DIRECT_URL || runtimeUrl).trim();

  if (!runtimeUrl) {
    if (isExplicitMockDbAllowed()) {
      const mock = createMockDb();
      activeDb = mock;
      activeMigrationDb = mock;
      mockFallbackActive = true;
    } else {
      serverDbUnavailableReason = "DATABASE_URL is not configured";
      activeDb = createFailClosedDbProxy(serverDbUnavailableReason);
      activeMigrationDb = createFailClosedDbProxy(serverDbUnavailableReason);
    }
    return;
  }

  try {
    pool = new Pool({
      connectionString: runtimeUrl,
      ssl: getSSLConfig(runtimeUrl),
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 2500,
    });
    pool.on("error", () => {});

    directPool = new Pool({
      connectionString: directUrl,
      ssl: getSSLConfig(directUrl),
      max: 5,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 2500,
    });
    directPool.on("error", () => {});

    activeDb = drizzle(pool, { schema });
    activeMigrationDb = drizzle(directPool, { schema });
  } catch (err: any) {
    pool = undefined;
    directPool = undefined;
    if (isExplicitMockDbAllowed()) {
      const mock = createMockDb();
      activeDb = mock;
      activeMigrationDb = mock;
      mockFallbackActive = true;
    } else {
      const reason = String(err?.message || "Database pool initialization failed");
      serverDbUnavailableReason = reason;
      activeDb = createFailClosedDbProxy(reason);
      activeMigrationDb = createFailClosedDbProxy(reason);
    }
  }
}

initializeServerConnection();

export function resetServerDbForTests(): void {
  if (isProductionEnvironment()) {
    throw new Error("resetServerDbForTests is forbidden in production");
  }
  pool?.end().catch(() => {});
  directPool?.end().catch(() => {});
  resetWorkspaceDbForTests();
  initializeServerConnection();
}

export async function ensureServerDbReady(): Promise<boolean> {
  if (isProductionEnvironment() && process.env.ALLOW_MOCK_DB === "true") {
    throw new DatabaseUnavailableError("ALLOW_MOCK_DB=true is forbidden in production");
  }

  const wsReady = await ensureWorkspaceDbReady();

  if (mockFallbackActive) {
    return isExplicitMockDbAllowed();
  }

  if (!pool) {
    return false;
  }

  try {
    await Promise.race([
      pool.query("SELECT 1"),
      new Promise((_, reject) => setTimeout(() => reject(new Error("DB probe timeout")), 2500)),
    ]);
    serverDbUnavailableReason = null;
    return wsReady;
  } catch (err: any) {
    serverDbUnavailableReason = err?.message || "Server DATABASE_URL is unreachable";
    if (isExplicitMockDbAllowed()) {
      console.warn("[OmniBid Server DB] DATABASE_URL unreachable in explicit dev/test mock mode — using in-memory mock.");
      mockFallbackActive = true;
      const mock = createMockDb();
      activeDb = mock;
      activeMigrationDb = mock;
      try {
        await pool.end();
        await directPool?.end();
      } catch {
        // ignore
      }
      pool = undefined;
      directPool = undefined;
      return false;
    }

    console.error(`[OmniBid Server DB] Database readiness probe failed (failing closed): ${serverDbUnavailableReason}`);
    return false;
  }
}

export function isServerUsingMockDb(): boolean {
  return mockFallbackActive;
}

export function getServerDbUnavailableReason(): string | null {
  return serverDbUnavailableReason;
}

const db: any = new Proxy(
  {},
  {
    get(_target, prop, receiver) {
      const value = Reflect.get(activeDb, prop, receiver);
      return typeof value === "function" ? value.bind(activeDb) : value;
    },
  }
);

const migrationDb: any = new Proxy(
  {},
  {
    get(_target, prop, receiver) {
      const value = Reflect.get(activeMigrationDb, prop, receiver);
      return typeof value === "function" ? value.bind(activeMigrationDb) : value;
    },
  }
);

export { pool, directPool, db, migrationDb, DatabaseUnavailableError };
export default db;
