import { Router, type IRouter, type Request, type Response } from "express";
import {
  savePushSubscription,
  getUserSubscriptions,
  sendWebPush,
  type PushSubscriptionData,
} from "../services/push-notification.service.js";
import { getVapidPublicKey } from "../services/auto-bootstrap.js";
import { requireAuth } from "../middlewares/auth";
import { isAdminIdentity, isSafeHttpUrl } from "../lib/security.js";

const router: IRouter = Router();

/**
 * GET /api/push/vapid-public-key
 * Returns active VAPID public key for Web Push client subscription.
 */
router.get("/push/vapid-public-key", async (_req: Request, res: Response): Promise<void> => {
  res.json({
    success: true,
    publicKey: getVapidPublicKey(),
  });
});

/**
 * POST /api/push/subscribe
 * Registers or updates a client VAPID Web Push subscription for the authenticated user.
 */
router.post("/push/subscribe", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId;
    const { subscription } = req.body;

    if (!subscription?.endpoint || !isSafeHttpUrl(subscription.endpoint)) {
      res.status(400).json({
        error: "A valid https subscription endpoint is required",
      });
      return;
    }

    const userAgent = req.headers["user-agent"] || "unknown";
    const saved = savePushSubscription(
      userId,
      subscription as PushSubscriptionData,
      userAgent
    );

    res.status(201).json({
      success: true,
      subscriptionId: saved.id,
      userId: saved.userId,
      registeredAt: saved.createdAt,
      message: "Web Push subscription registered successfully",
    });
  } catch (error: any) {
    console.error("Error saving push subscription:", error);
    res.status(500).json({ error: "Failed to register push subscription" });
  }
});

/**
 * GET /api/push/subscriptions/:userId
 * Returns registered push subscriptions for the authenticated user (or admin).
 */
router.get("/push/subscriptions/:userId", requireAuth, async (req: Request, res: Response): Promise<void> => {
  const userId = Array.isArray(req.params.userId) ? req.params.userId[0] : req.params.userId;
  if (req.user!.userId !== userId && !isAdminIdentity(req.user)) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  const subscriptions = getUserSubscriptions(userId);
  res.json({ userId, count: subscriptions.length, subscriptions });
});

/**
 * POST /api/push/test
 * Sends a test push alert strictly to the authenticated caller.
 */
router.post("/push/test", requireAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.userId;
    const { title, body } = req.body;

    const result = await sendWebPush(userId, {
      title: typeof title === "string" && title.trim() ? title.trim().slice(0, 100) : "OmniBid India Push Test",
      body:
        typeof body === "string" && body.trim()
          ? body.trim().slice(0, 240)
          : "Real-time reverse auction alerts are configured and active.",
      url: "/",
    });

    res.json(result);
  } catch {
    res.status(500).json({ error: "Failed to send push test notification" });
  }
});

export default router;
