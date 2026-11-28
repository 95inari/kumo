/** User-Agent を「Chrome / macOS」のような表示用に簡易解析する（外部サービスは使わない） */
export interface UaInfo {
  browser: string;
  os: string;
  device: "desktop" | "mobile" | "tablet" | "bot" | "unknown";
  label: string;
}

export function parseUserAgent(ua: string | null | undefined): UaInfo {
  const s = ua ?? "";
  if (!s) return { browser: "不明", os: "不明", device: "unknown", label: "不明な端末" };
  if (/bot|crawler|spider|curl|wget|python-requests|node-fetch|undici|axios|postman/i.test(s)) {
    const name = s.match(/(curl|wget|python-requests|node-fetch|undici|axios|PostmanRuntime|[\w-]*bot)/i)?.[1] ?? "ボット";
    return { browser: name, os: "-", device: "bot", label: `プログラム（${name}）` };
  }
  let os = "不明";
  if (/iPad/.test(s) || (/Macintosh/.test(s) && /Mobile\//.test(s))) os = "iPadOS";
  else if (/iPhone|iPod/.test(s)) os = "iOS";
  else if (/Android/.test(s)) os = "Android";
  else if (/Windows NT/.test(s)) os = "Windows";
  else if (/CrOS/.test(s)) os = "ChromeOS";
  else if (/Mac OS X|Macintosh/.test(s)) os = "macOS";
  else if (/Linux/.test(s)) os = "Linux";

  let browser = "不明";
  if (/Edg\//.test(s)) browser = "Edge";
  else if (/OPR\/|Opera/.test(s)) browser = "Opera";
  else if (/SamsungBrowser/.test(s)) browser = "Samsung Internet";
  else if (/Firefox\/|FxiOS/.test(s)) browser = "Firefox";
  else if (/CriOS|Chrome\//.test(s)) browser = "Chrome";
  else if (/Safari\//.test(s)) browser = "Safari";
  if (/Electron\//.test(s)) browser = "デスクトップアプリ";

  const device: UaInfo["device"] = os === "iPadOS" || (/Android/.test(s) && !/Mobile/.test(s)) ? "tablet" : /Mobile|iPhone|Android/.test(s) ? "mobile" : "desktop";
  return { browser, os, device, label: `${browser} / ${os}` };
}

/** 国コード → 旗の絵文字 */
export function countryFlag(code: string | null | undefined): string {
  if (!code || !/^[A-Za-z]{2}$/.test(code) || code.toUpperCase() === "XX" || code.toUpperCase() === "T1") return "🏳️";
  return String.fromCodePoint(...[...code.toUpperCase()].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}
