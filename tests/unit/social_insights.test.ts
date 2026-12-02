import { describe, it, expect, beforeEach } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import app from "../../server/src/app.js";
import { signToken } from "../../server/src/middlewares/auth.js";
import {
  classifyHyderabadCorridor,
  classifySignalType,
  classifySourceChannel,
  computeCorridorMomentum,
  filterSocialTrends,
  isRelevantHyderabadCivilDiscussion,
  parseAiGroundedSocialResponse,
  parseRssXmlItems,
  SocialInsightsService,
  socialInsightsService,
} from "../../server/src/services/social-insights.service.js";
import { GeminiServiceError } from "../../server/src/lib/gemini.js";

const SAMPLE_RSS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <item>
      <title>Telangana CM asks officials to prepare report on metro rail connectivity from airport to Future City - ET Infra</title>
      <link>https://infra.economictimes.indiatimes.com/news/urban-transportation/hyderabad-metro-future-city</link>
      <pubDate>Thu, 26 Nov 2026 09:30:00 GMT</pubDate>
      <source url="https://infra.economictimes.indiatimes.com">ET Infra</source>
      <description><![CDATA[HMRL and HMDA engineers discussing DPR milestones for Shamshabad Airport to Future City metro corridor.]]></description>
    </item>
    <item>
      <title>Specialist Manager - Security Infrastructure Monitoring - Deloitte SOC Hyderabad - Deloitte</title>
      <link>https://www.linkedin.com/jobs/view/999999</link>
      <pubDate>Thu, 26 Nov 2026 08:00:00 GMT</pubDate>
      <source url="https://www.linkedin.com">LinkedIn</source>
      <description>Cybersecurity SOC monitoring role in Hyderabad.</description>
    </item>
    <item>
      <title>Traffic Diversions in Gachibowli, Hyderabad for Flyover Construction Until January 2027 - LinkedIn</title>
      <link>https://www.linkedin.com/posts/hyderabad-civil-infra-gachibowli-flyover</link>
      <pubDate>Wed, 25 Nov 2026 14:15:00 GMT</pubDate>
      <source url="https://www.linkedin.com">LinkedIn</source>
      <description>Local civil engineering managers highlight girder launching and utility shifting bottlenecks at Gachibowli junction.</description>
    </item>
    <item>
      <title>HMDA land e-auctions and Neopolis Kokapet storm water drainage tender watch - Telangana Today</title>
      <link>https://telanganatoday.com/hmda-neopolis-kokapet-drainage-tender</link>
      <pubDate>Tue, 24 Nov 2026 11:00:00 GMT</pubDate>
      <source url="https://telanganatoday.com">Telangana Today</source>
      <description>Civil contractors in Hyderabad debate EPC bid packages for Kokapet Neopolis trunk drainage.</description>
    </item>
    <item>
      <title>Unsafe javascript link should be ignored</title>
      <link>javascript:alert(1)</link>
      <pubDate>Tue, 24 Nov 2026 10:00:00 GMT</pubDate>
      <source>BadSource</source>
      <description>Hyderabad metro flyover</description>
    </item>
  </channel>
</rss>`;

function makeAiGroundedSocialResponse() {
  return {
    text: JSON.stringify({
      discussions: [
        {
          title: "LinkedIn Civil Directors discuss Musi Riverfront retaining wall & STP packages",
          summary:
            "Senior infrastructure leads in Hyderabad highlight upcoming geotechnical and RCC retaining wall subcontract demand along the Musi corridor.",
          channel: "LinkedIn",
          communityName: "LinkedIn · Hyderabad Civil & Infra Network",
          corridor: "Musi Riverfront & Water",
          signalType: "Tender Watch",
          publishedAt: "2026-11-27T08:00:00.000Z",
          sourceUrl: "https://www.linkedin.com/posts/hyderabad-musi-riverfront-civil",
        },
        {
          title: "r/hyderabad & SkyscraperCity thread on Regional Ring Road northern alignment",
          summary:
            "Local civil engineers debate land acquisition progress and aggregate supply readiness along the northern RRR stretch.",
          channel: "Civil Engineering Groups",
          communityName: "SkyscraperCity · Hyderabad Infrastructure",
          corridor: "Regional Ring Road (RRR)",
          signalType: "Policy & Approval",
          publishedAt: "2026-11-26T18:00:00.000Z",
          sourceUrl: "https://www.skyscrapercity.com/threads/hyderabad-rrr",
        },
      ],
    }),
    candidates: [
      {
        finishReason: "STOP" as any,
        groundingMetadata: {
          groundingChunks: [
            {
              web: {
                uri: "https://www.linkedin.com/posts/hyderabad-musi-riverfront-civil",
                title: "LinkedIn - Musi Riverfront Civil Works Discussion",
              },
            },
            {
              web: {
                uri: "https://www.skyscrapercity.com/threads/hyderabad-rrr",
                title: "SkyscraperCity - Hyderabad Regional Ring Road Thread",
              },
            },
          ],
        },
      },
    ],
  };
}

describe("Social Media Insights — Hyderabad Infrastructure Service", () => {
  beforeEach(() => {
    socialInsightsService.resetForTests();
  });

  it("parses RSS XML items safely and rejects non-http links", () => {
    const items = parseRssXmlItems(SAMPLE_RSS_XML);
    expect(items).toHaveLength(4);
    expect(items[0].title).toBe(
      "Telangana CM asks officials to prepare report on metro rail connectivity from airport to Future City"
    );
    expect(items.some((i) => i.link.startsWith("javascript:"))).toBe(false);
  });

  it("filters out IT/SOC cybersecurity noise while retaining Hyderabad civil infrastructure", () => {
    expect(
      isRelevantHyderabadCivilDiscussion(
        "Specialist Manager - Security Infrastructure Monitoring - Deloitte SOC Hyderabad",
        "Cybersecurity SOC monitoring role in Hyderabad."
      )
    ).toBe(false);

    expect(
      isRelevantHyderabadCivilDiscussion(
        "Traffic Diversions in Gachibowli, Hyderabad for Flyover Construction",
        "Civil engineers discuss girder launching and utility shifting."
      )
    ).toBe(true);
  });

  it("classifies Hyderabad corridors, signal types, and source channels accurately", () => {
    expect(classifyHyderabadCorridor("Metro Phase 2 airport corridor Shamshabad")).toBe(
      "Metro Phase 2 & Airport"
    );
    expect(classifyHyderabadCorridor("Musi Riverfront retaining wall and STP")).toBe(
      "Musi Riverfront & Water"
    );
    expect(classifyHyderabadCorridor("Gachibowli flyover and Neopolis Kokapet")).toBe(
      "Kokapet / Gachibowli / HITEC"
    );

    expect(classifySignalType("GHMC floats EPC tender bid for culvert")).toBe("Tender Watch");
    expect(classifySignalType("Traffic diversion and utility bottleneck delays flyover")).toBe(
      "Execution Bottleneck"
    );
    expect(classifySignalType("Telangana CM cabinet approves DPR master plan")).toBe(
      "Policy & Approval"
    );

    const li = classifySourceChannel(
      "LinkedIn",
      "https://www.linkedin.com/posts/hyd-infra",
      "Hyderabad civil engineers"
    );
    expect(li.channel).toBe("LinkedIn");
  });

  it("parses AI Search Grounding social discussions and aggregates corridor momentum", async () => {
    const service = new SocialInsightsService(
      async () => SAMPLE_RSS_XML,
      async () => makeAiGroundedSocialResponse()
    );

    const feedSnap = await service.getInsights();
    // 3 relevant Hyderabad civil items (Deloitte SOC & javascript link excluded)
    expect(feedSnap.totalCount).toBe(3);
    expect(feedSnap.topCorridors.length).toBeGreaterThan(0);
    expect(feedSnap.trendingHashtags.length).toBeGreaterThan(0);

    const enrichedSnap = await service.runAiGroundedScan();
    expect(enrichedSnap.totalCount).toBe(5);
    expect(enrichedSnap.groundingSources).toHaveLength(2);

    const linkedinOnly = filterSocialTrends(enrichedSnap.trends, { channel: "LinkedIn" });
    expect(linkedinOnly.length).toBeGreaterThanOrEqual(2);

    const musiFiltered = filterSocialTrends(enrichedSnap.trends, {
      corridor: "Musi Riverfront & Water",
    });
    expect(musiFiltered).toHaveLength(1);
    expect(musiFiltered[0].isAiGrounded).toBe(true);

    const momentum = computeCorridorMomentum(enrichedSnap.trends);
    expect(momentum.channelBreakdown.find((c) => c.channel === "LinkedIn")?.count).toBeGreaterThanOrEqual(2);
  });

  it("preserves live feed trends when AI Search Grounding encounters quota limits", async () => {
    const service = new SocialInsightsService(
      async () => SAMPLE_RSS_XML,
      async () => {
        throw new GeminiServiceError("Quota reached", 429, "GEMINI_QUOTA_EXHAUSTED");
      }
    );

    const initial = await service.getInsights();
    expect(initial.totalCount).toBe(3);

    await expect(service.runAiGroundedScan()).rejects.toThrow("Quota reached");

    const afterError = service.getSnapshot();
    expect(afterError.totalCount).toBe(3);
    expect(afterError.aiScanStatus.lastErrorCode).toBe("GEMINI_QUOTA_EXHAUSTED");
  });

  it("parses AI grounded response error states cleanly", () => {
    expect(() =>
      parseAiGroundedSocialResponse({
        text: "",
        candidates: [{ finishReason: "SAFETY" as any }],
      })
    ).toThrow(GeminiServiceError);
  });

  it("enforces authentication and parameter validation on /api/market/social-insights routes", async () => {
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const unauthRes = await fetch(`${baseUrl}/api/market/social-insights`);
      expect(unauthRes.status).toBe(401);

      const token = signToken({
        userId: "test-provider-social-1",
        email: "social@omnibid.in",
        role: "provider",
      });

      const badModeRes = await fetch(`${baseUrl}/api/market/social-insights/refresh`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ mode: "invalid_mode" }),
      });
      expect(badModeRes.status).toBe(400);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
