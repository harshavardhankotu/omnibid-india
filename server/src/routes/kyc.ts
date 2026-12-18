import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { db, usersTable, complianceVaultTable } from "@omnibid/db";
import { requireAuth } from "../middlewares/auth";
import { z } from "zod";

const router: IRouter = Router();

// ── Zod validation ────────────────────────────────────────────────────────────
const VerifyKycBody = z.object({
  aadhaarNumber: z
    .string()
    .regex(/^\d{12}$/, "Aadhaar number must be exactly 12 digits"),
  panNumber: z
    .string()
    .regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/, "PAN must match format: ABCDE1234F"),
});

// ── POST /api/kyc/verify ───────────────────────────────────────────────────────
/**
 * DigiLocker-inspired KYC verification endpoint.
 *
 * In production this would:
 *   1. Call the DigiLocker OAuth2 API to pull the Aadhaar e-document
 *   2. Verify PAN via NSDL/UTIITSL API
 *   3. Create a Razorpay Linked Account for the contractor
 *
 * For now, we simulate a successful government check and update the user record.
 */
router.post("/kyc/verify", requireAuth, async (req, res): Promise<void> => {
  const parsed = VerifyKycBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten().fieldErrors });
    return;
  }

  const userId = req.user!.userId;

  // 1. Fetch the current user to check state
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  if (!user) { res.status(404).json({ error: "User not found" }); return; }

  // Idempotency: already verified
  if (user.kycStatus === "verified") {
    res.json({
      success: true,
      kycStatus: "verified",
      kycVerifiedAt: user.kycVerifiedAt?.toISOString(),
      razorpayLinkedAccountId: user.razorpayLinkedAccountId,
      message: "KYC already verified (idempotent response).",
    });
    return;
  }

  // 2. Format validation only — never auto-verify government identity or mint fake Razorpay linked accounts
  //    without an authoritative DigiLocker/NSDL/Razorpay API verification or manual compliance review.
  const cleanPan = parsed.data.panNumber.trim().toUpperCase();
  const [updatedUser] = await db
    .update(usersTable)
    .set({
      kycStatus: "pending",
      panNumber: cleanPan,
    })
    .where(eq(usersTable.id, userId))
    .returning();

  const [existingVault] = await db
    .select()
    .from(complianceVaultTable)
    .where(eq(complianceVaultTable.userId, userId));

  if (existingVault) {
    await db
      .update(complianceVaultTable)
      .set({ panNumber: cleanPan, aadhaarStatus: "pending", updatedAt: new Date() })
      .where(eq(complianceVaultTable.userId, userId));
  } else {
    await db.insert(complianceVaultTable).values({
      userId,
      panNumber: cleanPan,
      aadhaarStatus: "pending",
    });
  }

  res.status(202).json({
    success: true,
    kycStatus: updatedUser.kycStatus,
    kycVerifiedAt: updatedUser.kycVerifiedAt?.toISOString() ?? null,
    razorpayLinkedAccountId: updatedUser.razorpayLinkedAccountId,
    isVerified: updatedUser.isVerified,
    aadhaarVerified: updatedUser.aadhaarVerified,
    message:
      "KYC details passed format validation and have been queued for manual/official verification. Verified badges are granted only after authoritative confirmation.",
  });
});

// ── GET /api/kyc/status ────────────────────────────────────────────────────────
// Lightweight status check used by the frontend banner.
router.get("/kyc/status", requireAuth, async (req, res): Promise<void> => {
  const [user] = await db
    .select({
      kycStatus: usersTable.kycStatus,
      kycVerifiedAt: usersTable.kycVerifiedAt,
      aadhaarVerified: usersTable.aadhaarVerified,
      isVerified: usersTable.isVerified,
      razorpayLinkedAccountId: usersTable.razorpayLinkedAccountId,
    })
    .from(usersTable)
    .where(eq(usersTable.id, req.user!.userId));

  if (!user) { res.status(404).json({ error: "User not found" }); return; }

  res.json(user);
});

export default router;
