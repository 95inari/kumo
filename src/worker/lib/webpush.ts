/**
 * Web Push（RFC 8030）を、外部のサービスやライブラリを使わずに送る。
 *   - VAPID（RFC 8292）: ES256 の署名付き JWT で、送り元（この Kumo）を証明する
 *   - 中身の暗号化（RFC 8291 / RFC 8188 の aes128gcm）: 端末の鍵で暗号化する。プッシュの配信元（Google・Mozilla・Apple）には読めない
 * WebCrypto だけを使う（Worker と Node の両方で動く。テストは scripts/push-test.mjs）。ほかのファイルを import しない。
 */
const enc = new TextEncoder();

export function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (const b of u) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64url(s: string): Uint8Array {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}

/** HKDF-SHA-256（取り出すのは 32 バイトまで） */
async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const prk = await hmac(salt, ikm);
  return (await hmac(prk, concat(info, new Uint8Array([1])))).slice(0, length);
}

export interface VapidKeys {
  /** 公開鍵（P-256 の点を base64url。ブラウザの applicationServerKey に渡す） */
  publicKey: string;
  privateJwk: JsonWebKey;
}

export async function generateVapidKeys(): Promise<VapidKeys> {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  return {
    publicKey: b64url((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer),
    privateJwk: (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey,
  };
}

/** VAPID の Authorization ヘッダー（宛先のオリジンあての、12 時間で切れる JWT） */
export async function vapidAuthorization(endpoint: string, keys: VapidKeys, subject: string, now = Date.now()): Promise<string> {
  const header = b64url(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64url(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })));
  const jwk = { ...keys.privateJwk, key_ops: ["sign"] };
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(`${header}.${claims}`));
  return `vapid t=${header}.${claims}.${b64url(sig)}, k=${keys.publicKey}`;
}

/**
 * 中身を端末の鍵（p256dh・auth）で暗号化する（aes128gcm。レコードは 1 つ）。
 * fixed はテスト用（salt と送り側の鍵を決める）。
 */
export async function encryptPayload(p256dh: string, auth: string, plaintext: Uint8Array, fixed?: { salt: Uint8Array; serverKeys: CryptoKeyPair }): Promise<Uint8Array> {
  const uaPublic = fromB64url(p256dh);
  const authSecret = fromB64url(auth);
  if (uaPublic.length !== 65 || authSecret.length < 16) throw new Error("invalid subscription keys");
  if (plaintext.length > 3800) throw new Error("payload too large");
  const serverKeys = fixed?.serverKeys ?? ((await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair);
  const asPublic = new Uint8Array((await crypto.subtle.exportKey("raw", serverKeys.publicKey)) as ArrayBuffer);
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  // ECDH の相手の鍵は標準どおり public（Workers の型定義では $public と書かれているが、実行時は public）
  const ecdh = { name: "ECDH", public: uaKey } as unknown as Parameters<typeof crypto.subtle.deriveBits>[0];
  const shared = new Uint8Array(await crypto.subtle.deriveBits(ecdh, serverKeys.privateKey, 256));
  // RFC 8291: 端末の auth と共有の秘密から鍵の材料を作り、salt からこのメッセージの鍵と nonce を作る
  const ikm = await hkdf(authSecret, shared, concat(enc.encode("WebPush: info\u0000"), uaPublic, asPublic), 32);
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\u0000"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\u0000"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  // 最後のレコードの区切り（0x02）を付けて暗号化
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, concat(plaintext, new Uint8Array([2]))));
  // 見出し: salt（16）・レコードの大きさ（4）・鍵の長さ（1）・送り側の公開鍵
  const header = new Uint8Array(21 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = asPublic.length;
  header.set(asPublic, 21);
  return concat(header, cipher);
}

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** 1 つの端末に送る（返ってきた応答をそのまま返す。404・410 なら、その端末の登録はもう使えない） */
export async function sendPush(target: PushTarget, payload: unknown, keys: VapidKeys, subject: string, opts: { ttl?: number; urgency?: "high" | "normal" | "low" } = {}): Promise<Response> {
  const body = await encryptPayload(target.p256dh, target.auth, enc.encode(JSON.stringify(payload)));
  return fetch(target.endpoint, {
    method: "POST",
    headers: {
      authorization: await vapidAuthorization(target.endpoint, keys, subject),
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      ttl: String(opts.ttl ?? 24 * 3600),
      urgency: opts.urgency ?? "high",
    },
    body,
  });
}
