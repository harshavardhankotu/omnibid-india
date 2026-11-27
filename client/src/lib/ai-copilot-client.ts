const TOKEN_KEY = "omnibid_token";

export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
export const ALLOWED_FILE_MIMES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
] as const;

export interface Base64AttachmentPayload {
  mimeType: string;
  base64Data: string;
  fileName: string;
}

export async function fileToBase64Attachment(
  file: File
): Promise<Base64AttachmentPayload> {
  if (!ALLOWED_FILE_MIMES.includes(file.type as (typeof ALLOWED_FILE_MIMES)[number])) {
    throw new Error("Upload a JPEG, PNG, WebP image, or PDF document.");
  }
  if (file.size <= 0) {
    throw new Error("Selected file is empty.");
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error("File is larger than 4 MB. Please compress or crop it first.");
  }

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("Could not read selected file."));
    reader.readAsDataURL(file);
  });

  const commaIdx = dataUrl.indexOf(",");
  const base64Data = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  return {
    mimeType: file.type,
    base64Data,
    fileName: file.name,
  };
}

export async function aiCopilotPost<T>(path: string, body: unknown = {}): Promise<T> {
  const token = localStorage.getItem(TOKEN_KEY);
  if (!token) {
    throw new Error("Please sign in to use AI copilots.");
  }

  const res = await fetch(`/api${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload.error || "AI copilot request failed. Please try again.");
  }
  return payload as T;
}

export async function aiCopilotGet<T>(path: string): Promise<T> {
  const token = localStorage.getItem(TOKEN_KEY);
  if (!token) {
    throw new Error("Please sign in to access this data.");
  }

  const res = await fetch(`/api${path}`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload.error || "Request failed.");
  }
  return payload as T;
}
