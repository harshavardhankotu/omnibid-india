import crypto from "crypto";
import path from "path";
import type { Request, Response, NextFunction } from "express";

const PLACEHOLDER_SECRET_MARKERS = ["mock", "placeholder", "changeme", "default_secret", "omnibid-secret-key"];

const ALLOWED_UPLOAD_EXTENSIONS = new Set([
  ".pdf",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
]);

/**
 * Checks whether an authenticated user identity has explicit administrative privileges.
 * Never grants admin access based on self-registerable email domains (e.g. @omnibid.admin)
 * or mutable reputation metrics (e.g. trustScore >= 100).
 */
export function isAdminIdentity(
  user: { role?: string | null; email?: string | null } | null | undefined,
  envAdminEmails: string | undefined = process.env.ADMIN_EMAILS
): boolean {
  if (!user) return false;
  if (user.role === "admin") return true;

  const normalizedEmail = typeof user.email === "string" ? user.email.trim().toLowerCase() : "";
  if (!normalizedEmail) return false;

  const configuredAdmins = (envAdminEmails || "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);

  return configuredAdmins.includes(normalizedEmail);
}

/**
 * Returns true if a secret is non-empty and not an obvious mock/placeholder value.
 */
export function isConfiguredSecret(secret: string | undefined | null): secret is string {
  if (!secret || typeof secret !== "string") return false;
  const trimmed = secret.trim();
  if (trimmed.length < 8) return false;
  const lower = trimmed.toLowerCase();
  return !PLACEHOLDER_SECRET_MARKERS.some((marker) => lower.includes(marker));
}

/**
 * Constant-time HMAC-SHA256 hex digest verification. Fails closed if the secret is missing/placeholder
 * or the provided signature is absent or malformed.
 */
export function verifyHmacSha256TimingSafe(
  payload: string | Buffer,
  providedSignature: string | undefined | null,
  secret: string | undefined | null
): boolean {
  if (!isConfiguredSecret(secret)) return false;
  if (!providedSignature || typeof providedSignature !== "string") return false;

  const cleanProvided = providedSignature.trim().replace(/^sha256=/i, "");
  if (!/^[a-f0-9]+$/i.test(cleanProvided)) return false;

  const expectedHex = crypto.createHmac("sha256", secret).update(payload).digest("hex");
  const expectedBuf = Buffer.from(expectedHex, "utf8");
  const providedBuf = Buffer.from(cleanProvided.toLowerCase(), "utf8");

  if (expectedBuf.length !== providedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Constant-time comparison for shared bearer/webhook secrets.
 */
export function verifySharedSecretTimingSafe(
  provided: string | undefined | null,
  expected: string | undefined | null
): boolean {
  if (!isConfiguredSecret(expected)) return false;
  if (!provided || typeof provided !== "string") return false;

  const providedHash = crypto.createHash("sha256").update(provided.trim()).digest();
  const expectedHash = crypto.createHash("sha256").update(expected.trim()).digest();
  return crypto.timingSafeEqual(providedHash, expectedHash);
}

/**
 * Validates that a URL uses http/https, contains no embedded credentials, and does not point to
 * private/loopback/link-local network ranges.
 */
export function isSafeHttpUrl(rawUrl: string | undefined | null): boolean {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) return false;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return false;
  }
  if (parsed.username || parsed.password) {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "[::1]" ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return false;
  }

  // Block private / link-local IPv4 ranges
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 192 && b === 168) ||
      (a === 172 && b >= 16 && b <= 31)
    ) {
      return false;
    }
  }

  return true;
}

/**
 * Escapes HTML special characters to prevent markup or script injection in HTML documents.
 */
export function escapeHtml(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Sanitizes an uploaded filename to prevent path traversal and enforce allowed document/image extensions.
 */
export function sanitizeUploadFileName(rawFileName: string | undefined | null): string | null {
  if (!rawFileName || typeof rawFileName !== "string") return null;
  const normalized = rawFileName.replace(/\\/g, "/");
  const base = path.posix.basename(normalized).trim();
  if (!base || base === "." || base === "..") return null;

  const ext = path.posix.extname(base).toLowerCase();
  if (!ALLOWED_UPLOAD_EXTENSIONS.has(ext)) return null;

  const stem = base.slice(0, base.length - ext.length).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80);
  if (!stem) return null;

  return `${stem}${ext}`;
}

/**
 * Checks if a CORS request Origin is explicitly permitted or matches the server's own Host header
 * (supporting single-origin deployments without trusting unrelated third-party subdomains).
 */
export function isAllowedCorsOrigin(
  origin: string | undefined,
  allowedOrigins: string[],
  requestHost?: string
): boolean {
  if (!origin) return true;

  const cleanOrigin = origin.trim().replace(/\/$/, "");
  const cleanAllowed = allowedOrigins
    .map((o) => o.trim().replace(/\/$/, ""))
    .filter((o) => o && o !== "*");

  if (cleanAllowed.includes(cleanOrigin)) {
    return true;
  }

  if (requestHost) {
    try {
      const originHost = new URL(cleanOrigin).host.toLowerCase();
      const normalizedReqHost = requestHost.split(",")[0].trim().toLowerCase();
      if (originHost && normalizedReqHost && originHost === normalizedReqHost) {
        return true;
      }
    } catch {
      return false;
    }
  }

  return false;
}

export interface RateLimitConfig {
  windowMs: number;
  maxRequests: number;
  keyPrefix?: string;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export class SlidingWindowRateLimiter {
  private buckets = new Map<string, number[]>();
  private readonly windowMs: number;
  private readonly maxRequests: number;
  private readonly keyPrefix: string;

  constructor(config: RateLimitConfig) {
    this.windowMs = config.windowMs;
    this.maxRequests = config.maxRequests;
    this.keyPrefix = config.keyPrefix || "rl";
  }

  check(key: string, now: number = Date.now()): RateLimitResult {
    const fullKey = `${this.keyPrefix}:${key}`;
    const cutoff = now - this.windowMs;
    const timestamps = (this.buckets.get(fullKey) || []).filter((ts) => ts > cutoff);

    if (timestamps.length >= this.maxRequests) {
      const oldest = timestamps[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      this.buckets.set(fullKey, timestamps);
      return { allowed: false, remaining: 0, retryAfterSeconds };
    }

    timestamps.push(now);
    this.buckets.set(fullKey, timestamps);

    // Opportunistic cleanup to keep memory bounded
    if (this.buckets.size > 5000) {
      for (const [bucketKey, entries] of this.buckets.entries()) {
        const active = entries.filter((ts) => ts > cutoff);
        if (active.length === 0) this.buckets.delete(bucketKey);
        else this.buckets.set(bucketKey, active);
      }
    }

    return {
      allowed: true,
      remaining: Math.max(0, this.maxRequests - timestamps.length),
      retryAfterSeconds: 0,
    };
  }

  middleware() {
    return (req: Request, res: Response, next: NextFunction): void => {
      const ip =
        (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() ||
        req.ip ||
        req.socket.remoteAddress ||
        "unknown";
      const result = this.check(ip);
      res.setHeader("X-RateLimit-Remaining", String(result.remaining));
      if (!result.allowed) {
        res.setHeader("Retry-After", String(result.retryAfterSeconds));
        res.status(429).json({
          error: "Too many requests. Please wait before trying again.",
        });
        return;
      }
      next();
    };
  }
}
