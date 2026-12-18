import { Router, type IRouter, type Request, type Response } from "express";
import { sql } from "drizzle-orm";
import {
  db as wsDb,
  ensureDbReady,
  getWorkspaceDbUnavailableReason,
  isExplicitMockDbAllowed,
  isProductionEnvironment,
  isUsingMockDb,
} from "@omnibid/db";
import {
  db as srvDb,
  ensureServerDbReady,
  getServerDbUnavailableReason,
  isServerUsingMockDb,
} from "../db/connection.js";
import { isVapidReady } from "../services/auto-bootstrap.js";

const router: IRouter = Router();

export interface ReadinessResult {
  httpStatus: 200 | 503;
  body: {
    status: "ok" | "unhealthy";
    database: "connected" | "in-memory-mock" | "disconnected" | "unconfigured";
    vapid?: string;
    reason?: string;
    timestamp: string;
  };
}

export async function evaluateReadiness(): Promise<ReadinessResult> {
  const timestamp = new Date().toISOString();
  const isProd = isProductionEnvironment();
  const hasDbUrl = Boolean((process.env.DATABASE_URL || "").trim());
  const mockActive = isUsingMockDb() || isServerUsingMockDb();

  if (isProd) {
    if (process.env.ALLOW_MOCK_DB === "true" || mockActive) {
      return {
        httpStatus: 503,
        body: {
          status: "unhealthy",
          database: "unconfigured",
          reason: "Mock database mode is forbidden in production",
          timestamp,
        },
      };
    }

    if (!hasDbUrl) {
      return {
        httpStatus: 503,
        body: {
          status: "unhealthy",
          database: "unconfigured",
          reason: "DATABASE_URL is not configured",
          timestamp,
        },
      };
    }

    const vapid = isVapidReady();
    if (!vapid.ok) {
      return {
        httpStatus: 503,
        body: {
          status: "unhealthy",
          database: "connected",
          vapid: "invalid",
          reason: vapid.reason || "VAPID keys missing or invalid in production",
          timestamp,
        },
      };
    }
  }

  if (mockActive) {
    if (isExplicitMockDbAllowed()) {
      return {
        httpStatus: 200,
        body: {
          status: "ok",
          database: "in-memory-mock",
          timestamp,
        },
      };
    }
    return {
      httpStatus: 503,
      body: {
        status: "unhealthy",
        database: "unconfigured",
        reason: getWorkspaceDbUnavailableReason() || getServerDbUnavailableReason() || "Database not configured",
        timestamp,
      },
    };
  }

  if (!hasDbUrl) {
    return {
      httpStatus: 503,
      body: {
        status: "unhealthy",
        database: "unconfigured",
        reason: "DATABASE_URL is not configured",
        timestamp,
      },
    };
  }

  try {
    const [wsOk, srvOk] = await Promise.all([ensureDbReady(), ensureServerDbReady()]);
    if (!wsOk || !srvOk) {
      return {
        httpStatus: 503,
        body: {
          status: "unhealthy",
          database: "disconnected",
          reason: getWorkspaceDbUnavailableReason() || getServerDbUnavailableReason() || "Database probe failed",
          timestamp,
        },
      };
    }
    await Promise.all([wsDb.execute(sql`SELECT 1`), srvDb.execute(sql`SELECT 1`)]);
    return {
      httpStatus: 200,
      body: {
        status: "ok",
        database: "connected",
        timestamp,
      },
    };
  } catch {
    return {
      httpStatus: 503,
      body: {
        status: "unhealthy",
        database: "disconnected",
        reason: "Database connectivity check failed",
        timestamp,
      },
    };
  }
}

export async function handleHealthCheck(_req: Request, res: Response): Promise<void> {
  const result = await evaluateReadiness();
  res.status(result.httpStatus).json(result.body);
}

router.get(["/health", "/healthz"], handleHealthCheck);

export default router;
