import crypto from "crypto";
import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { isAdminIdentity, isConfiguredSecret } from "../lib/security.js";

const configuredSessionSecret = process.env.SESSION_SECRET || process.env.JWT_SECRET;
const JWT_SECRET = isConfiguredSecret(configuredSessionSecret)
  ? configuredSessionSecret
  : crypto.randomBytes(32).toString("hex");

export interface AuthPayload {
  userId: string;
  email: string;
  role: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthPayload;
    }
  }
}

export function verifyAuthToken(token: string): AuthPayload | null {
  try {
    return jwt.verify(token, JWT_SECRET, { algorithms: ["HS256"] }) as AuthPayload;
  } catch {
    return null;
  }
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith("Bearer ")) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const token = auth.slice(7);
  const payload = verifyAuthToken(token);
  if (!payload) {
    res.status(401).json({ error: "Invalid token" });
    return;
  }
  req.user = payload;
  next();
}

export function optionalAuth(req: Request, _res: Response, next: NextFunction): void {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith("Bearer ")) {
    const token = auth.slice(7);
    const payload = verifyAuthToken(token);
    if (payload) {
      req.user = payload;
    }
  }
  next();
}

export function signToken(payload: AuthPayload): string {
  return jwt.sign(payload, JWT_SECRET, { algorithm: "HS256", expiresIn: "30d" });
}

export async function requireAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (!req.user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  try {
    const { db, usersTable } = await import("@omnibid/db");
    const { eq } = await import("drizzle-orm");
    const [dbUser] = await db
      .select({ id: usersTable.id, email: usersTable.email, role: usersTable.role })
      .from(usersTable)
      .where(eq(usersTable.id, req.user.userId));

    if (!dbUser || !isAdminIdentity(dbUser)) {
      res.status(403).json({ error: "Admin access required" });
      return;
    }
    next();
  } catch {
    res.status(500).json({ error: "Authorization verification failed" });
  }
}

const CRON_MAX_SKEW_MS = 5 * 60 * 1000;

export async function requireAdminOrCronSecret(req: Request, res: Response, next: NextFunction): Promise<void> {
  const { verifyHmacSha256TimingSafe, verifySharedSecretTimingSafe } = await import("../lib/security.js");
  const cronSecret = process.env.AFFILIATE_CRON_SECRET;

  const rawSig = req.headers["x-cron-signature"];
  const rawTs = req.headers["x-cron-timestamp"];

  // Path 1: Scoped HMAC-SHA256 timestamped cron signature
  if (rawSig !== undefined || rawTs !== undefined) {
    if (!isConfiguredSecret(cronSecret) || cronSecret.trim().length < 24) {
      res.status(503).json({ error: "Scheduled job secret is not configured" });
      return;
    }
    const sig = Array.isArray(rawSig) ? rawSig[0] : rawSig;
    const tsHeader = Array.isArray(rawTs) ? rawTs[0] : rawTs;
    if (!sig || !tsHeader) {
      res.status(401).json({ error: "Missing cron signature or timestamp" });
      return;
    }
    const numericTs = Number(tsHeader);
    const tsMs = Number.isFinite(numericTs)
      ? numericTs < 1e12
        ? numericTs * 1000
        : numericTs
      : Date.parse(tsHeader);
    if (!Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > CRON_MAX_SKEW_MS) {
      res.status(401).json({ error: "Cron request timestamp is expired or invalid" });
      return;
    }
    const requestPath = req.originalUrl.split("?")[0];
    const signingPayload = `${tsHeader}:${req.method.toUpperCase()}:${requestPath}`;
    if (!verifyHmacSha256TimingSafe(signingPayload, sig, cronSecret)) {
      res.status(401).json({ error: "Invalid cron HMAC signature" });
      return;
    }
    next();
    return;
  }

  // Path 2: Scoped Bearer AFFILIATE_CRON_SECRET or standard admin JWT
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  if (isConfiguredSecret(cronSecret) && cronSecret.trim().length >= 24) {
    if (verifySharedSecretTimingSafe(token, cronSecret)) {
      next();
      return;
    }
  }

  const payload = verifyAuthToken(token);
  if (!payload) {
    res.status(401).json({ error: "Invalid credentials" });
    return;
  }
  req.user = payload;
  await requireAdmin(req, res, next);
}

export async function requireCompliance(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (!req.user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  try {
    const { db, complianceVaultTable, usersTable } = await import("@omnibid/db");
    const { eq } = await import("drizzle-orm");

    const [user] = await db.select().from(usersTable).where(eq(usersTable.id, req.user.userId));
    if (!user) {
      res.status(404).json({ error: "User not found" });
      return;
    }

    if (!["solo_provider", "agency_provider"].includes(user.role)) {
      next();
      return;
    }

    const [vault] = await db.select().from(complianceVaultTable).where(eq(complianceVaultTable.userId, user.id));

    if (!vault || (vault.aadhaarStatus !== "verified" && !user.aadhaarVerified)) {
      res.status(403).json({
        error: "Compliance Gate Blocked",
        details: "You must verify your Aadhaar in the Compliance Vault before bidding.",
        code: "COMPLIANCE_GATE_BLOCKED"
      });
      return;
    }

    next();
  } catch {
    res.status(500).json({ error: "Compliance check failed" });
  }
}
