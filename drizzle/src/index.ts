import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";
import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";
import { createMockDb } from "./mock-db";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../.env") });
dotenv.config();

const { Pool } = pg;

export class DatabaseUnavailableError extends Error {
  statusCode = 503;
  code = "DATABASE_UNAVAILABLE";
  constructor(message = "Primary database is unavailable; request rejected to fail closed.") {
    super(message);
    this.name = "DatabaseUnavailableError";
  }
}

export function isProductionEnvironment(): boolean {
  return process.env.NODE_ENV === "production";
}

export function isExplicitMockDbAllowed(): boolean {
  if (isProductionEnvironment()) {
    return false;
  }
  if (process.env.ALLOW_MOCK_DB === "false") {
    return false;
  }
  if (process.env.ALLOW_MOCK_DB === "true") {
    return true;
  }
  // Vitest runs isolated unit tests unless explicitly testing fail-closed behavior
  if (process.env.VITEST === "true" && process.env.DISABLE_VITEST_MOCK_DB !== "true") {
    return true;
  }
  return false;
}

function createFailClosedDb(reason: string): any {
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
let activeDb: any;
let mockFallbackActive = false;
let unavailableReason: string | null = null;

function initializeDbConnection(): void {
  pool = undefined;
  mockFallbackActive = false;
  unavailableReason = null;

  if (isProductionEnvironment() && process.env.ALLOW_MOCK_DB === "true") {
    unavailableReason = "ALLOW_MOCK_DB=true is forbidden when NODE_ENV=production";
    activeDb = createFailClosedDb(unavailableReason);
    throw new DatabaseUnavailableError(unavailableReason);
  }

  const dbUrl = (process.env.DATABASE_URL || "").trim();
  if (!dbUrl) {
    if (isExplicitMockDbAllowed()) {
      activeDb = createMockDb();
      mockFallbackActive = true;
    } else {
      unavailableReason = "DATABASE_URL is not configured";
      activeDb = createFailClosedDb(unavailableReason);
    }
    return;
  }

  try {
    pool = new Pool({
      connectionString: dbUrl,
      connectionTimeoutMillis: 2500,
      idleTimeoutMillis: 30000,
    });
    pool.on("error", () => {
      // Pool errors are handled per-query and in health probes
    });
    activeDb = drizzle(pool as any, { schema });
  } catch (err: any) {
    pool = undefined;
    if (isExplicitMockDbAllowed()) {
      activeDb = createMockDb();
      mockFallbackActive = true;
    } else {
      const reason = String(err?.message || "Failed to initialize database pool");
      unavailableReason = reason;
      activeDb = createFailClosedDb(reason);
    }
  }
}

initializeDbConnection();

export function resetWorkspaceDbForTests(): void {
  if (isProductionEnvironment()) {
    throw new Error("resetWorkspaceDbForTests is forbidden in production");
  }
  if (pool) {
    pool.end().catch(() => {});
  }
  initializeDbConnection();
}

export async function ensureDbReady(): Promise<boolean> {
  if (isProductionEnvironment() && process.env.ALLOW_MOCK_DB === "true") {
    throw new DatabaseUnavailableError("ALLOW_MOCK_DB=true is forbidden in production");
  }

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
    unavailableReason = null;
    return true;
  } catch (err: any) {
    unavailableReason = err?.message || "Configured DATABASE_URL is unreachable";
    if (isExplicitMockDbAllowed()) {
      console.warn("[OmniBid DB] Configured DATABASE_URL is unreachable in explicit dev/test mock mode — using in-memory mock.");
      mockFallbackActive = true;
      activeDb = createMockDb();
      try {
        await pool.end();
      } catch {
        // ignore
      }
      pool = undefined;
      return false;
    }

    // Fail closed: never substitute an in-memory mock database when mock mode is disabled or in production
    console.error(`[OmniBid DB] Primary database readiness check failed (failing closed): ${unavailableReason}`);
    return false;
  }
}

export function isUsingMockDb(): boolean {
  return mockFallbackActive;
}

export function getWorkspaceDbUnavailableReason(): string | null {
  return unavailableReason;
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

export { pool, db };
export * from "./schema";
export { createMockDb };
