/**
 * awareness（カーソル・選択の共有）のメッセージで、名前・アイコンをサーバーが知っている本人の情報に差し替える。
 * そのままだと各ブラウザの自己申告がそのまま全員に配られ、他人の名前を名乗ったり、
 * 外部の画像をアイコンにして編集中の人のブラウザに読み込ませたり（＝アクセス元を知られる）できてしまう。
 *
 * 形式（y-protocols）: [1(awareness)] [長さ付きバイト列: 件数, (clientID, clock, 状態のJSON) × 件数]
 */

export interface PresenceUser {
  id: string;
  name: string;
  color: string;
  avatarUrl: string | null;
}

const MESSAGE_AWARENESS = 1;

class Reader {
  pos = 0;
  constructor(private readonly buf: Uint8Array) {}
  uint(): number {
    let num = 0;
    let mult = 1;
    for (;;) {
      if (this.pos >= this.buf.length) throw new Error("unexpected end of message");
      const r = this.buf[this.pos++];
      num += (r & 0x7f) * mult;
      if (r < 0x80) return num;
      mult *= 128;
      if (mult > Number.MAX_SAFE_INTEGER) throw new Error("number too large");
    }
  }
  bytes(): Uint8Array {
    const len = this.uint();
    if (this.pos + len > this.buf.length) throw new Error("unexpected end of message");
    const out = this.buf.subarray(this.pos, this.pos + len);
    this.pos += len;
    return out;
  }
  string(): string {
    return new TextDecoder().decode(this.bytes());
  }
}

class Writer {
  private parts: number[] = [];
  private chunks: Uint8Array[] = [];
  uint(num: number) {
    while (num > 0x7f) {
      this.parts.push(0x80 | num % 128);
      num = Math.floor(num / 128);
    }
    this.parts.push(num);
  }
  bytes(b: Uint8Array) {
    this.uint(b.length);
    this.flush();
    this.chunks.push(b);
  }
  string(s: string) {
    this.bytes(new TextEncoder().encode(s));
  }
  private flush() {
    if (this.parts.length) this.chunks.push(Uint8Array.from(this.parts));
    this.parts = [];
  }
  done(): Uint8Array {
    this.flush();
    const out = new Uint8Array(this.chunks.reduce((n, c) => n + c.length, 0));
    let at = 0;
    for (const c of this.chunks) {
      out.set(c, at);
      at += c.length;
    }
    return out;
  }
}

/**
 * awareness のメッセージなら名前・アイコンを差し替えたものを返す。
 * awareness 以外はそのまま返し、読めない awareness のメッセージは null（捨てる。差し替えずに通すと偽装できてしまう）
 */
export function withTrustedPresence(message: Uint8Array, user: PresenceUser): Uint8Array | null {
  if (message[0] !== MESSAGE_AWARENESS) return message;
  try {
    const msg = new Reader(message);
    msg.uint();
    const update = new Reader(msg.bytes());
    const out = new Writer();
    const count = update.uint();
    out.uint(count);
    for (let i = 0; i < count; i++) {
      out.uint(update.uint()); // clientID
      out.uint(update.uint()); // clock
      let state: unknown = null;
      try {
        state = JSON.parse(update.string());
      } catch {
        state = null;
      }
      if (state && typeof state === "object" && !Array.isArray(state)) (state as Record<string, unknown>).user = user;
      out.string(JSON.stringify(state));
    }
    const wrapped = new Writer();
    wrapped.uint(MESSAGE_AWARENESS);
    wrapped.bytes(out.done());
    return wrapped.done();
  } catch {
    return null;
  }
}
