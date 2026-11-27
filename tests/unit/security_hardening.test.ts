import crypto from "crypto";
import { describe, it, expect } from "vitest";
import {
  escapeHtml,
  isAdminIdentity,
  isAllowedCorsOrigin,
  isConfiguredSecret,
  isSafeHttpUrl,
  sanitizeUploadFileName,
  SlidingWindowRateLimiter,
  verifyHmacSha256TimingSafe,
  verifySharedSecretTimingSafe,
} from "../../server/src/lib/security";

describe("Security Hardening Utilities", () => {
  describe("isAdminIdentity", () => {
    it("rejects spoofed @omnibid.admin self-registered emails and non-admin roles", () => {
      expect(
        isAdminIdentity({ role: "buyer", email: "attacker@omnibid.admin" }, "")
      ).toBe(false);
      expect(
        isAdminIdentity({ role: "provider", email: "root@omnibid.admin" }, "ops@company.in")
      ).toBe(false);
      expect(isAdminIdentity(null, "ops@company.in")).toBe(false);
    });

    it("grants admin only for explicit admin role or configured ADMIN_EMAILS", () => {
      expect(isAdminIdentity({ role: "admin", email: "owner@company.in" }, "")).toBe(true);
      expect(
        isAdminIdentity(
          { role: "buyer", email: "  OPS@Company.IN " },
          "sec@company.in, ops@company.in"
        )
      ).toBe(true);
    });
  });

  describe("isConfiguredSecret & Timing-Safe Verification", () => {
    const realSecret = "prod_whsec_9f8e7d6c5b4a3210fedcba9876543210";

    it("rejects empty, short, and placeholder/mock secrets", () => {
      expect(isConfiguredSecret("")).toBe(false);
      expect(isConfiguredSecret("short")).toBe(false);
      expect(isConfiguredSecret("mock_webhook_secret")).toBe(false);
      expect(isConfiguredSecret("omnibid-secret-key")).toBe(false);
      expect(isConfiguredSecret("changeme_123456")).toBe(false);
      expect(isConfiguredSecret(realSecret)).toBe(true);
    });

    it("verifies valid HMAC-SHA256 signatures and fails closed on tampering or mock bypasses", () => {
      const payload = "order_real_123|pay_real_456";
      const validSig = crypto
        .createHmac("sha256", realSecret)
        .update(payload)
        .digest("hex");

      expect(verifyHmacSha256TimingSafe(payload, validSig, realSecret)).toBe(true);
      expect(verifyHmacSha256TimingSafe(payload, `sha256=${validSig}`, realSecret)).toBe(true);

      // Tampered payload
      expect(verifyHmacSha256TimingSafe("order_real_123|pay_fake_999", validSig, realSecret)).toBe(
        false
      );
      // Legacy mock signature strings must fail
      expect(verifyHmacSha256TimingSafe(payload, "mock_signature_valid", realSecret)).toBe(false);
      expect(verifyHmacSha256TimingSafe(payload, "mock_sig", realSecret)).toBe(false);
      // Wrong length or non-hex
      expect(verifyHmacSha256TimingSafe(payload, "abcd", realSecret)).toBe(false);
      // Missing or placeholder secret fails closed
      expect(verifyHmacSha256TimingSafe(payload, validSig, "mock_secret_12345")).toBe(false);
      expect(verifyHmacSha256TimingSafe(payload, validSig, undefined)).toBe(false);
    });

    it("verifies shared secrets in constant time and fails closed if unconfigured", () => {
      expect(verifySharedSecretTimingSafe(realSecret, realSecret)).toBe(true);
      expect(verifySharedSecretTimingSafe("wrong_secret_value", realSecret)).toBe(false);
      expect(verifySharedSecretTimingSafe("mock_secret_12345", "mock_secret_12345")).toBe(false);
      expect(verifySharedSecretTimingSafe(undefined, realSecret)).toBe(false);
    });
  });

  describe("isSafeHttpUrl", () => {
    it("allows public http and https URLs", () => {
      expect(isSafeHttpUrl("https://cdn.example.com/invoices/po-102.pdf")).toBe(true);
      expect(isSafeHttpUrl("http://partner.example.org/item?id=42")).toBe(true);
    });

    it("blocks script schemes, embedded credentials, loopback, and private IP ranges", () => {
      expect(isSafeHttpUrl("javascript:alert(document.cookie)")).toBe(false);
      expect(isSafeHttpUrl("data:text/html,<script>alert(1)</script>")).toBe(false);
      expect(isSafeHttpUrl("file:///etc/passwd")).toBe(false);
      expect(isSafeHttpUrl("https://user:pass@example.com/secret")).toBe(false);
      expect(isSafeHttpUrl("http://localhost:3000/api/admin")).toBe(false);
      expect(isSafeHttpUrl("http://127.0.0.1:8080/internal")).toBe(false);
      expect(isSafeHttpUrl("http://169.254.169.254/latest/meta-data/")).toBe(false);
      expect(isSafeHttpUrl("http://10.0.0.5/admin")).toBe(false);
      expect(isSafeHttpUrl("http://192.168.1.1/router")).toBe(false);
      expect(isSafeHttpUrl("http://172.16.0.10/service")).toBe(false);
      expect(isSafeHttpUrl("http://service.internal/secret")).toBe(false);
    });
  });

  describe("escapeHtml", () => {
    it("escapes script tags and HTML attribute characters", () => {
      const payload = `<script>alert("xss" & 'cookie')</script>`;
      const escaped = escapeHtml(payload);
      expect(escaped).toBe(
        "&lt;script&gt;alert(&quot;xss&quot; &amp; &#39;cookie&#39;)&lt;/script&gt;"
      );
      expect(escaped).not.toContain("<script>");
    });

    it("handles null and undefined cleanly", () => {
      expect(escapeHtml(null)).toBe("");
      expect(escapeHtml(undefined)).toBe("");
    });
  });

  describe("sanitizeUploadFileName", () => {
    it("strips path traversal segments and normalizes safe document names", () => {
      expect(sanitizeUploadFileName("../../etc/passwd")).toBeNull();
      expect(sanitizeUploadFileName("../../../uploads/../../insurance policy (2026).pdf")).toBe(
        "insurance_policy__2026_.pdf"
      );
      expect(sanitizeUploadFileName("..\\..\\certs\\gst_cert.png")).toBe("gst_cert.png");
    });

    it("blocks executable, HTML, and SVG extensions", () => {
      expect(sanitizeUploadFileName("payload.html")).toBeNull();
      expect(sanitizeUploadFileName("vector.svg")).toBeNull();
      expect(sanitizeUploadFileName("shell.sh")).toBeNull();
      expect(sanitizeUploadFileName("malware.exe")).toBeNull();
      expect(sanitizeUploadFileName(".hidden")).toBeNull();
    });
  });

  describe("isAllowedCorsOrigin", () => {
    const allowed = ["http://localhost:3000", "https://omnibid.in", "*"];

    it("permits explicitly allowlisted origins and exact same-host requests", () => {
      expect(isAllowedCorsOrigin("http://localhost:3000", allowed)).toBe(true);
      expect(isAllowedCorsOrigin("https://omnibid.in/", allowed)).toBe(true);
      expect(
        isAllowedCorsOrigin(
          "https://preview-abc.asia-southeast1.run.app",
          allowed,
          "preview-abc.asia-southeast1.run.app"
        )
      ).toBe(true);
      expect(isAllowedCorsOrigin(undefined, allowed)).toBe(true);
    });

    it("rejects wildcard matches and unrelated third-party hosting subdomains", () => {
      expect(isAllowedCorsOrigin("https://evil.vercel.app", allowed, "omnibid.in")).toBe(false);
      expect(
        isAllowedCorsOrigin(
          "https://attacker.asia-southeast1.run.app",
          allowed,
          "preview-abc.asia-southeast1.run.app"
        )
      ).toBe(false);
      expect(isAllowedCorsOrigin("https://evil.com", allowed, "omnibid.in")).toBe(false);
    });
  });

  describe("SlidingWindowRateLimiter", () => {
    it("enforces request caps within the window and resets once the window expires", () => {
      const limiter = new SlidingWindowRateLimiter({
        windowMs: 60_000,
        maxRequests: 3,
        keyPrefix: "test-auth",
      });

      const t0 = 1_700_000_000_000;
      expect(limiter.check("198.51.100.10", t0).allowed).toBe(true);
      expect(limiter.check("198.51.100.10", t0 + 1_000).allowed).toBe(true);
      expect(limiter.check("198.51.100.10", t0 + 2_000).allowed).toBe(true);

      const blocked = limiter.check("198.51.100.10", t0 + 3_000);
      expect(blocked.allowed).toBe(false);
      expect(blocked.remaining).toBe(0);
      expect(blocked.retryAfterSeconds).toBeGreaterThan(0);

      // Independent IP is unaffected
      expect(limiter.check("198.51.100.11", t0 + 3_000).allowed).toBe(true);

      // Window expires for first IP
      const recovered = limiter.check("198.51.100.10", t0 + 61_000);
      expect(recovered.allowed).toBe(true);
    });
  });
});
