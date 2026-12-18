import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { db, complianceVaultTable, usersTable } from "@omnibid/db";
import { requireAuth } from "../middlewares/auth";
import { z } from "zod";
import { supabase } from "../lib/storage";
import { isSafeHttpUrl, sanitizeUploadFileName } from "../lib/security.js";
import { validateGSTIN, validatePAN } from "../lib/gstin-tds.js";

const router: IRouter = Router();

const UpsertComplianceBody = z.object({
  panNumber: z.string().max(20).optional(),
  gstNumber: z.string().max(20).optional(),
  mcaRegistration: z.string().max(64).optional(),
  insuranceUploadUrl: z.string().max(2048).optional(),
  // Clients may only submit or reset to pending; verified status is set server-side by review/official flow
  aadhaarStatus: z.enum(["pending"]).optional(),
});

router.get("/compliance/my", requireAuth, async (req, res): Promise<void> => {
  const userId = req.user!.userId;
  const [vault] = await db
    .select()
    .from(complianceVaultTable)
    .where(eq(complianceVaultTable.userId, userId));

  if (!vault) {
    res.json(null);
    return;
  }

  res.json({
    id: vault.id,
    userId: vault.userId,
    aadhaarStatus: vault.aadhaarStatus,
    panNumber: vault.panNumber,
    gstNumber: vault.gstNumber,
    mcaRegistration: vault.mcaRegistration,
    insuranceUploadUrl: vault.insuranceUploadUrl,
    isEmpanelled: vault.isEmpanelled,
    createdAt: vault.createdAt.toISOString(),
    updatedAt: vault.updatedAt.toISOString(),
  });
});

router.put("/compliance/my", requireAuth, async (req, res): Promise<void> => {
  const userId = req.user!.userId;
  const parsed = UpsertComplianceBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  if (parsed.data.insuranceUploadUrl && !isSafeHttpUrl(parsed.data.insuranceUploadUrl)) {
    res.status(400).json({ error: "Invalid insurance upload URL. Must be a valid http or https URL." });
    return;
  }

  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId));
  if (!user) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  const [existing] = await db
    .select()
    .from(complianceVaultTable)
    .where(eq(complianceVaultTable.userId, userId));

  const cleanPan = parsed.data.panNumber !== undefined ? parsed.data.panNumber.trim().toUpperCase() : undefined;
  if (cleanPan) {
    const panCheck = validatePAN(cleanPan);
    if (!panCheck.isValid) {
      res.status(400).json({ error: panCheck.error || "Invalid PAN format." });
      return;
    }
  }

  const cleanGst = parsed.data.gstNumber !== undefined ? parsed.data.gstNumber.trim().toUpperCase() : undefined;
  let derivedStateCode: string | undefined;
  let derivedPanFromGst: string | undefined;
  if (cleanGst) {
    const gstCheck = validateGSTIN(cleanGst);
    if (!gstCheck.isValid) {
      res.status(400).json({ error: gstCheck.error || "Invalid GSTIN format." });
      return;
    }
    derivedStateCode = gstCheck.stateCode;
    derivedPanFromGst = gstCheck.pan;
  }

  const effectiveGst = cleanGst !== undefined ? cleanGst : (existing?.gstNumber ?? "");
  const requiresGst = user.role === "enterprise_buyer" || user.role === "agency_provider";
  if (requiresGst && !effectiveGst) {
    res.status(400).json({ error: "GST Number is mandatory for Enterprise Buyers and Agency Providers" });
    return;
  }

  const effectivePan = cleanPan || derivedPanFromGst || existing?.panNumber || undefined;
  const updatePayload = {
    panNumber: effectivePan ?? parsed.data.panNumber,
    gstNumber: cleanGst ?? parsed.data.gstNumber,
    mcaRegistration: parsed.data.mcaRegistration,
    insuranceUploadUrl: parsed.data.insuranceUploadUrl,
    updatedAt: new Date(),
  };

  let vault;
  if (existing) {
    [vault] = await db
      .update(complianceVaultTable)
      .set(updatePayload)
      .where(eq(complianceVaultTable.userId, userId))
      .returning();
  } else {
    [vault] = await db
      .insert(complianceVaultTable)
      .values({ userId, ...updatePayload, aadhaarStatus: "pending" })
      .returning();
  }

  // Synchronize authoritative PAN/GSTIN/stateCode back to usersTable for GST invoices, POs & TDS
  const userSync: Partial<typeof usersTable.$inferInsert> = {};
  if (vault.panNumber !== undefined) userSync.panNumber = vault.panNumber;
  if (vault.gstNumber !== undefined) {
    userSync.gstNumber = vault.gstNumber;
    userSync.gstin = vault.gstNumber;
  }
  if (derivedStateCode) {
    userSync.stateCode = derivedStateCode;
  }
  if (Object.keys(userSync).length > 0) {
    await db.update(usersTable).set(userSync).where(eq(usersTable.id, userId));
  }

  res.json({
    id: vault.id,
    userId: vault.userId,
    aadhaarStatus: vault.aadhaarStatus,
    panNumber: vault.panNumber,
    gstNumber: vault.gstNumber,
    mcaRegistration: vault.mcaRegistration,
    insuranceUploadUrl: vault.insuranceUploadUrl,
    isEmpanelled: vault.isEmpanelled,
    createdAt: vault.createdAt.toISOString(),
    updatedAt: vault.updatedAt.toISOString(),
  });
});

router.post("/compliance/signed-upload-url", requireAuth, async (req, res): Promise<void> => {
  const userId = req.user!.userId;
  const { fileName } = req.body;

  const safeFileName = sanitizeUploadFileName(fileName);
  if (!safeFileName) {
    res.status(400).json({
      error: "Invalid fileName. Allowed extensions: .pdf, .png, .jpg, .jpeg, .webp, .doc, .docx, .xls, .xlsx",
    });
    return;
  }

  try {
    const bucket = "omnibid-vault";
    const filePath = `compliance/${userId}/${Date.now()}_${safeFileName}`;

    const { data, error } = await supabase.storage.from(bucket).createSignedUploadUrl(filePath);

    if (error || !data) {
      res.status(503).json({
        error: "Document storage upload service is not configured or temporarily unavailable.",
      });
      return;
    }

    res.json({
      signedUrl: data.signedUrl,
      path: filePath,
      token: data.token,
    });
  } catch {
    res.status(500).json({ error: "Failed to create signed upload URL" });
  }
});

export default router;
