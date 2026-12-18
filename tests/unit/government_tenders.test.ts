import { describe, it, expect, beforeEach } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import app from "../../server/src/app.js";
import { signToken } from "../../server/src/middlewares/auth.js";
import {
  extractGroundingSources,
  filterGovernmentTenders,
  formatInrCompact,
  GovernmentTendersService,
  governmentTendersService,
  normalizePortal,
  normalizeWorkCategory,
  parseGroundedTenderResponse,
  sanitizeOfficialUrl,
  type GovernmentTenderNotice,
} from "../../server/src/services/government-tenders.service.js";
import { classifyGeminiError, GeminiServiceError } from "../../server/src/lib/gemini.js";

function futureIsoDate(daysFromNow: number): string {
  return new Date(Date.now() + daysFromNow * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function makeSampleGroundedResponse() {
  const closingSoonDate = futureIsoDate(5);
  const closingMidDate = futureIsoDate(12);
  const closingLaterDate = futureIsoDate(20);
  return {
    text: [
      "```json",
      JSON.stringify({
        tenders: [
          {
            tenderRefId: "GHMC/SE/2026/CW-412",
            title: "Construction of CC Storm Water Drain and Box Culvert at Kondapur Circle",
            authority: "Greater Hyderabad Municipal Corporation (GHMC)",
            portal: "Telangana eProcurement",
            state: "Telangana",
            city: "Hyderabad",
            workCategory: "Water & Drainage",
            estimatedValueInr: 42500000,
            estimatedValueLabel: "₹4.25 Cr",
            emdLabel: "₹4.25 Lakh",
            closingDate: closingMidDate,
            summary:
              "RCC box culvert and storm water drainage rehabilitation covering 1.8 km in Serilingampally zone.",
            officialUrl: "https://tender.telangana.gov.in/notice/412",
          },
          {
            tenderRefId: "CPWD/HYD/2026/089",
            title: "Terrace Waterproofing and Structural Repair of Central Govt Quarters",
            authority: "CPWD Hyderabad Division",
            portal: "NHAI / CPWD",
            state: "Telangana",
            city: "Hyderabad",
            workCategory: "Buildings & RCC",
            estimatedValueInr: null,
            estimatedValueLabel: "As per NIT",
            emdLabel: "Check Official NIT",
            closingDate: closingSoonDate,
            summary:
              "APP membrane waterproofing, plastering, and RCC spalling repairs for residential blocks.",
            officialUrl: null,
          },
          {
            tenderRefId: "NHAI/RO-BLR/2026/114",
            title: "Four-Laning Bituminous Overlay and Flyover Expansion on NH-44",
            authority: "National Highways Authority of India",
            portal: "CPPP (eProcure)",
            state: "Karnataka",
            city: "Bengaluru",
            workCategory: "Roads & Bridges",
            estimatedValueInr: 185000000,
            estimatedValueLabel: "₹18.50 Cr",
            emdLabel: "₹18.50 Lakh",
            closingDate: closingLaterDate,
            summary:
              "Bituminous macadam strengthening, crash barriers, and expansion joint replacement.",
            officialUrl: "https://eprocure.gov.in/eprocure/app?tender=114",
          },
        ],
      }),
      "```",
    ].join("\n"),
    candidates: [
      {
        finishReason: "STOP" as any,
        groundingMetadata: {
          webSearchQueries: [
            "site:tender.telangana.gov.in GHMC civil tender 2026",
            "site:eprocure.gov.in active civil work tender",
          ],
          groundingChunks: [
            {
              web: {
                uri: "https://tender.telangana.gov.in/notice/412",
                title: "Telangana eProcurement - GHMC Storm Water Drain NIT",
              },
            },
            {
              web: {
                uri: "https://eprocure.gov.in/eprocure/app?tender=114",
                title: "CPPP eProcure - NHAI Highway Civil Works",
              },
            },
            {
              web: {
                uri: "javascript:alert(1)",
                title: "Unsafe link should be rejected",
              },
            },
          ],
        },
      },
    ],
  };
}

describe("Government Tenders Grounded Integration Service", () => {
  beforeEach(() => {
    governmentTendersService.resetForTests();
  });

  it("validates official URLs and blocks unsafe schemes", () => {
    expect(sanitizeOfficialUrl("https://tender.telangana.gov.in/")).toBe(
      "https://tender.telangana.gov.in/"
    );
    expect(sanitizeOfficialUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeOfficialUrl("data:text/html,boom")).toBeNull();
    expect(sanitizeOfficialUrl("not-a-url")).toBeNull();
  });

  it("normalizes portals, civil work categories, and INR labels accurately", () => {
    expect(normalizePortal("GHMC Telangana", null)).toBe("Telangana eProcurement");
    expect(normalizePortal("Government e-Marketplace", "https://gem.gov.in/bid/1")).toBe("GeM");
    expect(normalizePortal("CPWD Civil", null)).toBe("NHAI / CPWD");

    expect(normalizeWorkCategory("", "Bituminous road widening and bridge approach")).toBe(
      "Roads & Bridges"
    );
    expect(normalizeWorkCategory("", "RCC compound wall and terrace waterproofing")).toBe(
      "Buildings & RCC"
    );
    expect(normalizeWorkCategory("", "Storm water drain and STP pipeline")).toBe(
      "Water & Drainage"
    );

    expect(formatInrCompact(42500000)).toBe("₹4.25 Cr");
    expect(formatInrCompact(850000)).toBe("₹8.50 Lakh");
    expect(formatInrCompact(null)).toBe("As per NIT");
  });

  it("extracts grounded sources while rejecting unsafe URIs", () => {
    const sample = makeSampleGroundedResponse();
    const { sources, searchQueries } = extractGroundingSources(sample);
    expect(sources).toHaveLength(2);
    expect(sources[0].hostname).toBe("tender.telangana.gov.in");
    expect(sources[1].hostname).toBe("eprocure.gov.in");
    expect(searchQueries).toHaveLength(2);
  });

  it("parses fenced JSON Search Grounding output and keeps undisclosed values honest", () => {
    const sample = makeSampleGroundedResponse();
    const result = parseGroundedTenderResponse(sample, "all", new Date().toISOString());

    expect(result.tenders).toHaveLength(3);
    const ghmc = result.tenders[0];
    expect(ghmc.portal).toBe("Telangana eProcurement");
    expect(ghmc.estimatedValueInr).toBe(42500000);
    expect(ghmc.estimatedValueLabel).toBe("₹4.25 Cr");
    expect(ghmc.hasDirectNoticeLink).toBe(true);

    const cpwd = result.tenders[1];
    expect(cpwd.estimatedValueInr).toBeNull();
    expect(cpwd.estimatedValueLabel).toBe("As per NIT");
    expect(cpwd.officialUrl).toBe("https://etender.cpwd.gov.in/");
    expect(cpwd.hasDirectNoticeLink).toBe(false);
  });

  it("throws typed GeminiServiceError on safety-blocked or malformed grounding responses", () => {
    expect(() =>
      parseGroundedTenderResponse(
        {
          text: "",
          candidates: [{ finishReason: "SAFETY" as any }],
        },
        "all"
      )
    ).toThrow(GeminiServiceError);

    expect(() =>
      parseGroundedTenderResponse(
        {
          text: "No valid json object here",
          candidates: [{ finishReason: "STOP" as any }],
        },
        "all"
      )
    ).toThrow(GeminiServiceError);
  });

  it("filters by search, portal, state, work category, value range, and sorts cleanly", () => {
    const { tenders } = parseGroundedTenderResponse(
      makeSampleGroundedResponse(),
      "all",
      new Date().toISOString()
    );

    const telanganaOnly = filterGovernmentTenders(tenders, { state: "Telangana" });
    expect(telanganaOnly).toHaveLength(2);

    const searchDrain = filterGovernmentTenders(tenders, { search: "kondapur" });
    expect(searchDrain).toHaveLength(1);
    expect(searchDrain[0].tenderRefId).toBe("GHMC/SE/2026/CW-412");

    const portalFiltered = filterGovernmentTenders(tenders, { portal: "CPPP (eProcure)" });
    expect(portalFiltered).toHaveLength(1);
    expect(portalFiltered[0].city).toBe("Bengaluru");

    const highValue = filterGovernmentTenders(tenders, { minValueInr: 100000000 });
    expect(highValue).toHaveLength(1);
    expect(highValue[0].estimatedValueInr).toBe(185000000);

    const sortedByValue: GovernmentTenderNotice[] = filterGovernmentTenders(tenders, {
      sortBy: "value_desc",
    });
    expect(sortedByValue[0].estimatedValueInr).toBe(185000000);
    expect(sortedByValue[2].estimatedValueInr).toBeNull();

    const sortedClosing = filterGovernmentTenders(tenders, { sortBy: "closing_soon" });
    expect(sortedClosing[0].tenderRefId).toBe("CPWD/HYD/2026/089");
  });

  it("deduplicates concurrent refreshes and surfaces genuine Gemini errors without faking data", async () => {
    let calls = 0;
    const service = new GovernmentTendersService(async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return makeSampleGroundedResponse();
    });

    const [snapA, snapB] = await Promise.all([
      service.refreshNow({ regionFocus: "telangana" }),
      service.refreshNow({ regionFocus: "telangana" }),
    ]);

    expect(calls).toBe(1);
    expect(snapA.totalCount).toBe(3);
    expect(snapB.totalCount).toBe(3);
    expect(snapA.syncStatus.state).toBe("ready");
    expect(snapA.syncStatus.lastError).toBeNull();

    const failingService = new GovernmentTendersService(async () => {
      throw new GeminiServiceError("Missing key", 503, "GEMINI_API_KEY_MISSING");
    });

    await expect(failingService.refreshNow()).rejects.toThrow("Missing key");
    const errSnapshot = failingService.getSnapshot();
    expect(errSnapshot.totalCount).toBe(0);
    expect(errSnapshot.syncStatus.state).toBe("error");
    expect(errSnapshot.syncStatus.lastErrorCode).toBe("GEMINI_API_KEY_MISSING");
    expect(failingService.isInBackgroundCooldown()).toBe(true);
  });

  it("backs off automatic background syncs during quota cooldown and recovers on manual refresh", async () => {
    let attempts = 0;
    let shouldFail = true;
    const service = new GovernmentTendersService(async () => {
      attempts += 1;
      if (shouldFail) {
        throw new GeminiServiceError("Quota reached", 429, "GEMINI_QUOTA_EXHAUSTED");
      }
      return makeSampleGroundedResponse();
    });

    // First background attempt hits quota -> enters cooldown
    service.triggerBackgroundSync();
    await new Promise((r) => setTimeout(r, 25));
    expect(attempts).toBe(1);
    expect(service.isInBackgroundCooldown()).toBe(true);

    // Subsequent automatic background trigger during cooldown is skipped
    service.triggerBackgroundSync();
    await new Promise((r) => setTimeout(r, 25));
    expect(attempts).toBe(1);

    // Manual refresh bypasses cooldown and clears cooldown on success
    shouldFail = false;
    const recovered = await service.refreshNow();
    expect(attempts).toBe(2);
    expect(recovered.totalCount).toBe(3);
    expect(recovered.syncStatus.state).toBe("ready");
    expect(service.isInBackgroundCooldown()).toBe(false);
  });

  it("enforces authentication and validates parameters on /api/market/government-tenders routes", async () => {
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const unauthRes = await fetch(`${baseUrl}/api/market/government-tenders`);
      expect(unauthRes.status).toBe(401);

      const token = signToken({
        userId: "test-contractor-1",
        email: "contractor@omnibid.in",
        role: "provider",
      });

      const badSortRes = await fetch(
        `${baseUrl}/api/market/government-tenders?sortBy=invalid_sort`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      expect(badSortRes.status).toBe(400);

      const badRefreshRes = await fetch(`${baseUrl}/api/market/government-tenders/refresh`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ regionFocus: "mars" }),
      });
      expect(badRefreshRes.status).toBe(400);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("distinguishes 400 invalid-argument responses from genuine API key auth failures", () => {
    const invalidArg = classifyGeminiError(
      Object.assign(new Error("INVALID_ARGUMENT: unsupported thinking level with tool"), { status: 400 })
    );
    expect(invalidArg.code).toBe("GEMINI_INVALID_REQUEST");
    expect(invalidArg.statusCode).toBe(400);

    const badKey400 = classifyGeminiError(
      Object.assign(new Error("API_KEY_INVALID: API key not valid"), { status: 400 })
    );
    expect(badKey400.code).toBe("GEMINI_AUTH_ERROR");

    const forbidden403 = classifyGeminiError(
      Object.assign(new Error("PERMISSION_DENIED"), { status: 403 })
    );
    expect(forbidden403.code).toBe("GEMINI_AUTH_ERROR");
  });
});
