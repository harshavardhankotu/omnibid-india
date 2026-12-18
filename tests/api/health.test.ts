import { describe, it, expect } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import app from "../../server/src/app.js";

async function startHealthServer(): Promise<{ server: http.Server; baseUrl: string }> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

describe("Health & Core Read API", () => {
  it("returns healthy readiness on /health and /healthz plus category list", async () => {
    const { server, baseUrl } = await startHealthServer();
    try {
      const [h1, h2, cats] = await Promise.all([
        fetch(`${baseUrl}/health`),
        fetch(`${baseUrl}/healthz`),
        fetch(`${baseUrl}/api/categories`),
      ]);

      expect(h1.status).toBe(200);
      const b1 = await h1.json();
      expect(b1.status).toBe("ok");

      expect(h2.status).toBe(200);
      const b2 = await h2.json();
      expect(b2.status).toBe("ok");

      expect(cats.status).toBe(200);
      const catsBody = await cats.json();
      expect(Array.isArray(catsBody)).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
