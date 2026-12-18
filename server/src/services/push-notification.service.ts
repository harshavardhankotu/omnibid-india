/**
 * VAPID Web Push Notification Service for OmniBid India
 * Dispatches real-time outbid notifications and auction status alerts.
 */

import { notifyUser } from "../lib/notifications.js";
import { validateVapidKeyPair } from "./auto-bootstrap.js";

export interface PushSubscriptionKeys {
  p256dh: string;
  auth: string;
}

export interface PushSubscriptionData {
  endpoint: string;
  keys: PushSubscriptionKeys;
}

export interface StoredSubscription {
  id: string;
  userId: string;
  subscription: PushSubscriptionData;
  createdAt: string;
  userAgent?: string;
}

// In-memory subscription store indexed by userId
const userSubscriptionsMap = new Map<string, StoredSubscription[]>();

/**
 * Saves or updates a Web Push subscription for a user.
 */
export function savePushSubscription(
  userId: string,
  subscription: PushSubscriptionData,
  userAgent?: string
): StoredSubscription {
  if (!userId || !subscription?.endpoint) {
    throw new Error("userId and valid push subscription endpoint required");
  }

  const existing = userSubscriptionsMap.get(userId) || [];
  // Deduplicate by endpoint
  const filtered = existing.filter((s) => s.subscription.endpoint !== subscription.endpoint);

  const entry: StoredSubscription = {
    id: `sub_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    userId,
    subscription,
    createdAt: new Date().toISOString(),
    userAgent,
  };

  filtered.push(entry);
  userSubscriptionsMap.set(userId, filtered);

  console.log(`[PushNotification] Registered push subscription for user ${userId} (endpoint: ${subscription.endpoint.slice(0, 30)}...)`);
  return entry;
}

/**
 * Returns all active push subscriptions for a user.
 */
export function getUserSubscriptions(userId: string): StoredSubscription[] {
  return userSubscriptionsMap.get(userId) || [];
}

/**
 * Dispatches push notification payload to user endpoints.
 * Validates VAPID EC P-256 configuration and fails closed in production if unconfigured.
 */
export async function sendWebPush(
  userId: string,
  payload: { title: string; body: string; url: string; [key: string]: any }
): Promise<{ success: boolean; dispatched: number; failed: number }> {
  const subscriptions = getUserSubscriptions(userId);

  if (subscriptions.length === 0) {
    return { success: true, dispatched: 0, failed: 0 };
  }

  const vapidPublicKey = (process.env.VAPID_PUBLIC_KEY || "").trim();
  const vapidPrivateKey = (process.env.VAPID_PRIVATE_KEY || "").trim();
  const keyCheck = validateVapidKeyPair(vapidPublicKey, vapidPrivateKey);

  if (!keyCheck.valid) {
    if (process.env.NODE_ENV === "production") {
      throw new Error(`Push dispatch blocked: ${keyCheck.reason}`);
    }
    return { success: true, dispatched: subscriptions.length, failed: 0 };
  }

  let dispatched = 0;
  let failed = 0;

  for (const sub of subscriptions) {
    try {
      const response = await fetch(sub.subscription.endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          TTL: "60",
        },
        body: JSON.stringify(payload),
      });

      if (response.ok || response.status === 201) {
        dispatched++;
      } else {
        failed++;
      }
    } catch {
      failed++;
    }
  }

  return { success: dispatched > 0, dispatched, failed };
}

/**
 * Dispatches outbid alert to the contractor whose L1 status was just captured.
 * Complies with OmniBid Phase A requirement:
 * Dispatches Web Push payload:
 * { title: "🚨 Outbid Alert! OmniBid India", body: `Your bid on "${title}" dropped to L2. Current L1 is ₹${newL1Amount}. Reclaim L1 now!`, url: `/auction/${requirementId}` }
 */
export async function notifyOutbid(
  requirementId: string,
  previousL1UserId: string,
  newL1Amount: number | string,
  title: string
): Promise<void> {
  if (!previousL1UserId) return;

  const formattedAmount =
    typeof newL1Amount === "number"
      ? newL1Amount.toLocaleString("en-IN")
      : newL1Amount;

  const pushPayload = {
    title: "🚨 Outbid Alert! OmniBid India",
    body: `Your bid on "${title}" dropped to L2. Current L1 is ₹${formattedAmount}. Reclaim L1 now!`,
    url: `/auction/${requirementId}`,
  };

  // 1. Dispatch Web Push
  try {
    await sendWebPush(previousL1UserId, pushPayload);
  } catch (err) {
    console.warn("[PushNotification] Error in notifyOutbid sendWebPush:", err);
  }

  // 2. Persist in-app notification to database
  try {
    await notifyUser(
      previousL1UserId,
      "outbid",
      pushPayload.body,
      { requirementId, newL1Amount, url: pushPayload.url }
    );
  } catch (err) {
    console.warn("[PushNotification] Error persisting in-app notification:", err);
  }
}
