import { Router, type IRouter } from "express";
import { and, eq, desc, inArray } from "drizzle-orm";
import { z } from "zod";
import { db, notificationsTable } from "@omnibid/db";
import { MarkNotificationsReadBody } from "@omnibid/api-zod";
import { requireAuth } from "../middlewares/auth";

const router: IRouter = Router();
const UuidListSchema = z.array(z.string().uuid()).max(200);

router.get("/notifications", requireAuth, async (req, res): Promise<void> => {
  const notifs = await db.select().from(notificationsTable).where(eq(notificationsTable.userId, req.user!.userId)).orderBy(desc(notificationsTable.createdAt)).limit(50);
  res.json(notifs.map((n) => ({
    id: n.id,
    userId: n.userId,
    type: n.type,
    message: n.message,
    isRead: n.isRead,
    metadata: n.metadata,
    createdAt: n.createdAt.toISOString(),
  })));
});

router.post("/notifications/mark-read", requireAuth, async (req, res): Promise<void> => {
  const parsed = MarkNotificationsReadBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const uuidCheck = UuidListSchema.safeParse(parsed.data.ids);
  if (!uuidCheck.success) {
    res.status(400).json({ error: "Notification IDs must be valid UUIDs" });
    return;
  }

  let updatedCount = 0;
  if (uuidCheck.data.length > 0) {
    const updated = await db
      .update(notificationsTable)
      .set({ isRead: true })
      .where(
        and(
          eq(notificationsTable.userId, req.user!.userId),
          inArray(notificationsTable.id, uuidCheck.data)
        )
      )
      .returning({ id: notificationsTable.id });
    updatedCount = updated.length;
  }
  res.json({ message: "Marked as read", updatedCount });
});

export default router;
