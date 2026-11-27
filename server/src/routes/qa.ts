import { Router, type IRouter } from "express";
import { execFile } from "child_process";
import path from "path";
import { logger } from "../lib/logger";
import { requireAuth, requireAdmin } from "../middlewares/auth";

const router: IRouter = Router();

router.post("/seed", requireAuth, requireAdmin, (_req, res) => {
  if (process.env.NODE_ENV === "production") {
    res.status(403).json({ error: "Database seeding is disabled in production" });
    return;
  }

  logger.info("Triggering database seed via QA route");

  const projectRoot = path.resolve(process.cwd(), "..");
  execFile(
    "pnpm",
    ["--filter", "@omnibid/db", "run", "seed-demo"],
    { cwd: projectRoot, timeout: 60000 },
    (error, stdout, stderr) => {
      if (error) {
        logger.error({ error, stderr }, "Seed command failed");
        res.status(500).json({ error: "Seed failed" });
        return;
      }
      logger.info({ stdout }, "Seed command succeeded");
      res.json({ message: "Database seeded successfully" });
    }
  );
});

router.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    timestamp: new Date().toISOString(),
  });
});

export default router;
