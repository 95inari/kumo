export const now = () => Date.now();

export function newId(): string {
  // 時系列でだいたい並ぶ短めのID
  const t = Date.now().toString(36).padStart(9, "0");
  const r = crypto.getRandomValues(new Uint8Array(8));
  return t + Array.from(r, (b) => (b % 36).toString(36)).join("");
}

export function randomToken(bytes = 32): string {
  const arr = crypto.getRandomValues(new Uint8Array(bytes));
  return base64url(arr);
}

export function base64url(arr: Uint8Array | ArrayBuffer): string {
  const u8 = arr instanceof Uint8Array ? arr : new Uint8Array(arr);
  let s = "";
  for (const b of u8) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function sha256(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return base64url(buf);
}

export function parseJson<T>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

export const normEmail = (e: string) => e.trim().toLowerCase();

const COLORS = ["#e11d48", "#db2777", "#9333ea", "#4f46e5", "#2563eb", "#0891b2", "#059669", "#65a30d", "#ca8a04", "#ea580c"];
export function colorFor(seed: string): string {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
}

export function isLocalHost(url: URL): boolean {
  const h = url.hostname;
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h.endsWith(".localhost");
}

/** HTTP ヘッダーに入れても安全な JSON（ASCII 以外は \uXXXX にエスケープ。JSON.parse でそのまま戻る） */
export function headerJson(v: unknown): string {
  return JSON.stringify(v).replace(/[\u007f-\uffff]/g, (ch) => "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0"));
}
