import { GoogleGenAI, type GenerateContentResponse } from "@google/genai";

export const GEMINI_COPILOT_MODEL = "gemini-4-hydrogen";
export const GEMINI_BID_SUGGESTION_MODEL = GEMINI_COPILOT_MODEL;

const SAFETY_FINISH_REASONS = new Set([
  "SAFETY",
  "PROHIBITED_CONTENT",
  "BLOCKLIST",
  "SPII",
  "IMAGE_SAFETY",
]);

export class GeminiServiceError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(message: string, statusCode: number, code: string) {
    super(message);
    this.name = "GeminiServiceError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function createGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new GeminiServiceError(
      "AI features require GEMINI_API_KEY to be configured in Settings > Secrets.",
      503,
      "GEMINI_API_KEY_MISSING"
    );
  }

  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

export function classifyGeminiError(err: unknown): GeminiServiceError {
  if (err instanceof GeminiServiceError) return err;

  const rawStatus =
    typeof (err as { status?: unknown })?.status === "number"
      ? (err as { status: number }).status
      : typeof (err as { statusCode?: unknown })?.statusCode === "number"
        ? (err as { statusCode: number }).statusCode
        : undefined;
  const rawMessage = err instanceof Error ? err.message : String(err ?? "");
  const upper = rawMessage.toUpperCase();

  const isExplicitAuthMessage =
    upper.includes("API_KEY_INVALID") ||
    upper.includes("API KEY NOT VALID") ||
    upper.includes("PERMISSION_DENIED") ||
    upper.includes("UNAUTHENTICATED");

  if (rawStatus === 401 || rawStatus === 403 || isExplicitAuthMessage) {
    return new GeminiServiceError(
      "Gemini API key was rejected or lacks permission. Please verify GEMINI_API_KEY in Settings > Secrets.",
      rawStatus === 400 ? 400 : rawStatus === 401 ? 401 : 403,
      "GEMINI_AUTH_ERROR"
    );
  }

  if (rawStatus === 400 || upper.includes("INVALID_ARGUMENT")) {
    return new GeminiServiceError(
      "Gemini request parameters were rejected by the upstream API. Please retry.",
      400,
      "GEMINI_INVALID_REQUEST"
    );
  }

  if (rawStatus === 429 || upper.includes("RESOURCE_EXHAUSTED")) {
    return new GeminiServiceError(
      "Gemini API rate limit or quota reached. Please retry in a moment or check your billing quota in Settings > Secrets.",
      429,
      "GEMINI_QUOTA_EXHAUSTED"
    );
  }

  if (rawStatus === 404 || upper.includes("NOT_FOUND")) {
    return new GeminiServiceError(
      `Requested Gemini model (${GEMINI_COPILOT_MODEL}) was not found.`,
      502,
      "GEMINI_MODEL_NOT_FOUND"
    );
  }

  return new GeminiServiceError(
    "AI copilot is temporarily unavailable. Please try again shortly.",
    502,
    "GEMINI_UPSTREAM_ERROR"
  );
}

/**
 * Safely parses structured JSON output from a @google/genai GenerateContentResponse.
 * Inspects finishReason (SAFETY, RECITATION, MAX_TOKENS) before parsing so callers
 * receive accurate diagnostics rather than opaque JSON syntax failures.
 */
export function parseGeminiJson<T>(
  response: Pick<GenerateContentResponse, "text" | "candidates">,
  contextLabel = "AI copilot"
): T {
  const finishReason = String(response.candidates?.[0]?.finishReason ?? "").toUpperCase();

  if (SAFETY_FINISH_REASONS.has(finishReason)) {
    throw new GeminiServiceError(
      `${contextLabel} could not complete because the input or output triggered safety filters. Please remove sensitive personal content and retry.`,
      422,
      "GEMINI_SAFETY_BLOCKED"
    );
  }

  if (finishReason === "RECITATION") {
    throw new GeminiServiceError(
      `${contextLabel} stopped due to recitation restrictions. Please rephrase or summarize the input and retry.`,
      422,
      "GEMINI_RECITATION_BLOCKED"
    );
  }

  const cleaned = String(response.text ?? "")
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/, "");

  if (!cleaned) {
    throw new GeminiServiceError(
      `${contextLabel} returned an empty response. Please try again.`,
      502,
      "GEMINI_EMPTY_RESPONSE"
    );
  }

  try {
    return JSON.parse(cleaned) as T;
  } catch {
    if (finishReason === "MAX_TOKENS") {
      throw new GeminiServiceError(
        `${contextLabel} output was truncated before finishing structured JSON. Please shorten the input or retry.`,
        502,
        "GEMINI_TRUNCATED_RESPONSE"
      );
    }
    throw new GeminiServiceError(
      `${contextLabel} returned malformed structured data. Please retry.`,
      502,
      "GEMINI_PARSE_ERROR"
    );
  }
}

export async function withGeminiRetry<T>(
  operation: () => Promise<T>,
  maxRetries = 2
): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await operation();
    } catch (err) {
      const classified = classifyGeminiError(err);
      const isRetryable =
        classified.code === "GEMINI_UPSTREAM_ERROR" ||
        classified.code === "GEMINI_QUOTA_EXHAUSTED";
      if (!isRetryable || attempt >= maxRetries) {
        throw classified;
      }
      const baseDelayMs = 350 * Math.pow(2, attempt);
      const jitterMs = Math.floor(Math.random() * 150);
      await new Promise((resolve) => setTimeout(resolve, baseDelayMs + jitterMs));
      attempt += 1;
    }
  }
}
