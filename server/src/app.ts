import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import router from "./routes";
import seoRouter from "./routes/seo.js";
import { handleHealthCheck } from "./routes/health.js";
import { logger } from "./lib/logger";
import { httpCompression } from "./middlewares/compression.js";
import { isAllowedCorsOrigin } from "./lib/security.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app: Express = express();

app.disable("x-powered-by");

// Baseline security headers (intentionally omitting X-Frame-Options to preserve embedded preview support)
app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-DNS-Prefetch-Control", "off");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(self)");
  next();
});

app.use(httpCompression);

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  })
);

const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(",")
  : [
      "http://localhost:3000",
      "http://localhost:5173",
      "https://omnibid-client.vercel.app",
      "capacitor://localhost",
      process.env.CLIENT_URL || "",
      process.env.APP_URL || "",
      process.env.APP_BASE_URL || "",
    ].filter(Boolean);

app.use((req, res, next) => {
  const requestHost =
    (req.headers["x-forwarded-host"] as string | undefined) || req.headers.host;
  cors({
    origin: (origin, callback) => {
      if (isAllowedCorsOrigin(origin, allowedOrigins, requestHost)) {
        callback(null, true);
      } else {
        callback(new Error("Origin not allowed by CORS"));
      }
    },
    credentials: true,
  })(req, res, next);
});

// Route-scoped 6 MB JSON body limit strictly for multimodal AI photo/PDF routes (4 MB decoded file cap)
app.use(
  ["/api/ai/boq-draft", "/api/ai/document-analyze"],
  express.json({
    limit: "6mb",
  })
);

app.use(
  express.json({
    limit: "1mb",
    verify: (req: any, _res, buf) => {
      req.rawBody = buf;
    },
  })
);
app.use(express.urlencoded({ extended: true, limit: "1mb" }));

// 0. Live readiness checks (fail closed with HTTP 503 when database/dependencies are unavailable)
app.get(["/healthz", "/health"], handleHealthCheck);

// 1. Mount /sitemap.xml and /robots.txt before router or static assets
app.use(seoRouter);

// 2. Mount API router
app.use("/api", router);

// 3. Single-Origin Static Asset Serving & SPA Fallback
function getClientDistPath(): string | null {
  const candidates = [
    path.resolve(process.cwd(), "client/dist"),
    path.resolve(__dirname, "../../client/dist"),
    path.resolve(__dirname, "../client/dist"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) {
      return c;
    }
  }
  return null;
}

const clientDistPath = getClientDistPath();

if (clientDistPath) {
  const indexPath = path.join(clientDistPath, "index.html");

  // Specific service worker route with strict no-cache
  app.get("/sw.js", (_req, res, next) => {
    const swPath = path.join(clientDistPath, "sw.js");
    if (fs.existsSync(swPath)) {
      res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      res.setHeader("Content-Type", "application/javascript");
      return res.sendFile(swPath);
    }
    next();
  });

  // Serve static assets with proper cache headers
  app.use(
    express.static(clientDistPath, {
      index: false,
      setHeaders: (res, filePath) => {
        const normalized = filePath.replace(/\\/g, "/");
        if (normalized.includes("/assets/")) {
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        } else if (normalized.endsWith("sw.js") || normalized.endsWith("index.html")) {
          res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
        }
      },
    })
  );

  // Fallback for all other non-API GET requests to client index.html
  app.get(/^(?!\/api).*/, (req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      return next();
    }
    if (req.path.startsWith("/api")) {
      return next();
    }
    if (fs.existsSync(indexPath)) {
      res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      return res.sendFile(indexPath);
    }
    next();
  });
}

// 4. Resilient API error handler (never expose internal stack traces or DB error messages)
app.use((err: any, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  logger.error({ err, path: req.path }, "Unhandled request error");
  if (req.path.startsWith("/api")) {
    const msg = String(err?.message || "");
    if (err?.code === "DATABASE_UNAVAILABLE" || err?.statusCode === 503) {
      return res.status(503).json({ error: "Service temporarily unavailable: database offline" });
    }
    if (msg.includes("CORS")) {
      return res.status(403).json({ error: "Cross-origin request blocked" });
    }
    if (msg.includes("ECONNREFUSED") || msg.includes("connect") || msg.includes("timeout")) {
      return res.status(503).json({ error: "Service temporarily unavailable" });
    }
    const status = typeof err?.status === "number" && err.status >= 400 && err.status < 500 ? err.status : 500;
    return res.status(status).json({
      error: status >= 500 ? "Internal server error" : (err?.message || "Request failed"),
    });
  }
  res.status(500).send("Internal Server Error");
});

export default app;
