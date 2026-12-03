/**
 * 通知音。Kumo を開いているときに、届いた知らせ（lib/notify.ts の handleNotice）を画面のほうで鳴らす。
 *   - 音は Web Audio でその場で作る（音のファイルは使わない）
 *   - 種類と音量は、このブラウザに保存する（端末ごとに変えられる）
 *   - Kumo を閉じているとき・裏で端末の通知を受け取るときは、端末の通知の音になる（ブラウザからは変えられない）
 */
import { m } from "./i18n";

export type SoundId = "off" | "chime" | "pop" | "bell" | "knock" | "blip";
export interface SoundSettings {
  sound: SoundId;
  /** 0〜100 */
  volume: number;
}

/** 選べる音（名前は表示するときに t() で訳す） */
export const SOUNDS: { id: Exclude<SoundId, "off">; name: string }[] = [
  { id: "chime", name: m("チャイム") },
  { id: "pop", name: m("ポン") },
  { id: "bell", name: m("ベル") },
  { id: "knock", name: m("ノック") },
  { id: "blip", name: m("ピコン") },
];

const KEY = "kumo.notify.sound";
const LAST_KEY = "kumo.notify.sound.last";
const DEFAULT: SoundSettings = { sound: "chime", volume: 60 };

export function soundSettings(): SoundSettings {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<SoundSettings> | null;
    const sound = v?.sound === "off" || SOUNDS.some((s) => s.id === v?.sound) ? (v!.sound as SoundId) : DEFAULT.sound;
    const volume = typeof v?.volume === "number" ? Math.min(100, Math.max(0, Math.round(v.volume))) : DEFAULT.volume;
    return { sound, volume };
  } catch {
    return DEFAULT;
  }
}

export function saveSoundSettings(s: SoundSettings): void {
  localStorage.setItem(KEY, JSON.stringify(s));
  if (s.sound !== "off") prepareSound();
}

// ---------- 鳴らす ----------
let ctx: AudioContext | null = null;

function context(): AudioContext | null {
  if (!ctx) {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    ctx = new Ctor();
  }
  return ctx;
}

let prepared = false;
/**
 * ブラウザは、画面を操作したあとでないと音を出させない。最初に操作したときに音の準備をしておく
 * （Safari は、操作の中で音を出せる状態にしないと、あとで鳴らせない）
 */
export function prepareSound(): void {
  if (prepared || soundSettings().sound === "off") return;
  prepared = true;
  const events = ["pointerdown", "keydown", "touchend"] as const;
  const remove = () => events.forEach((e) => window.removeEventListener(e, unlock, true));
  function unlock() {
    const c = context();
    if (!c) return remove();
    // 無音を 1 つ鳴らしておく（古い iOS は、これで音を出せるようになる）
    const silence = c.createBufferSource();
    silence.buffer = c.createBuffer(1, 1, 22050);
    silence.connect(c.destination);
    silence.start(0);
    void c.resume().then(() => c.state === "running" && remove(), () => {});
  }
  events.forEach((e) => window.addEventListener(e, unlock, true));
}

/** 音を鳴らす（種類と音量を渡すと、それで鳴らす。設定の画面の「試しに鳴らす」でも使う）。鳴らせたら true */
export async function playSound(sound: SoundId, volume: number): Promise<boolean> {
  if (sound === "off" || volume <= 0) return false;
  const c = context();
  if (!c) return false;
  const running = () => c.state === "running";
  if (!running()) {
    // 鳴らせない状態なら、あとでまとめて鳴らないよう、ここでやめる
    await Promise.race([c.resume().catch(() => {}), new Promise((r) => setTimeout(r, 300))]);
    if (!running()) return false;
  }
  const out = c.createGain();
  out.gain.value = (volume / 100) ** 2;
  out.connect(c.destination);
  SYNTH[sound](c, out, c.currentTime + 0.02);
  setTimeout(() => out.disconnect(), 3000);
  return true;
}

/**
 * 届いた知らせの音（設定の音と音量）。開いているタブがいくつあっても 1 回だけ鳴らし、続けて届いたときは間をあける
 */
export async function playNoticeSound(): Promise<void> {
  const s = soundSettings();
  if (s.sound === "off" || s.volume <= 0) return;
  // まだ一度も操作していない画面では鳴らせない（ブラウザが止める）
  if (!ctx && navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
  const claim = async () => {
    if (Date.now() - Number(localStorage.getItem(LAST_KEY) ?? 0) < 1500) return;
    if (await playSound(s.sound, s.volume)) localStorage.setItem(LAST_KEY, String(Date.now()));
  };
  if ("locks" in navigator) await navigator.locks.request("kumo-notice-sound", claim);
  else await claim();
}

// ---------- 音の作り方 ----------
type Synth = (c: AudioContext, out: AudioNode, at: number) => void;

/** 1 つの音（立ち上がってから消えていく）。to を渡すと、音の高さがそこへ下がる */
function tone(c: AudioContext, out: AudioNode, o: { freq: number; at: number; dur: number; peak: number; type?: OscillatorType; attack?: number; to?: number }) {
  const osc = c.createOscillator();
  const gain = c.createGain();
  osc.type = o.type ?? "sine";
  osc.frequency.setValueAtTime(o.freq, o.at);
  if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, o.at + o.dur * 0.5);
  gain.gain.setValueAtTime(0.0001, o.at);
  gain.gain.exponentialRampToValueAtTime(o.peak, o.at + (o.attack ?? 0.005));
  gain.gain.exponentialRampToValueAtTime(0.0001, o.at + o.dur);
  osc.connect(gain);
  gain.connect(out);
  osc.start(o.at);
  osc.stop(o.at + o.dur + 0.05);
}

const SYNTH: Record<Exclude<SoundId, "off">, Synth> = {
  // ピン・ポーン（高い音から、少し低い音へ）
  chime: (c, out, at) => {
    for (const [freq, delay] of [
      [1318.5, 0],
      [1046.5, 0.17],
    ]) {
      tone(c, out, { freq, at: at + delay, dur: 0.9, peak: 0.5, attack: 0.01 });
      tone(c, out, { freq: freq * 2, at: at + delay, dur: 0.4, peak: 0.08, attack: 0.01 });
    }
  },
  // ポン（短く、音の高さが下がる）
  pop: (c, out, at) => tone(c, out, { freq: 880, to: 440, at, dur: 0.16, peak: 0.8, attack: 0.004 }),
  // ベル（倍音が少しずれた、余韻の長い音）
  bell: (c, out, at) => {
    for (const [ratio, peak, dur] of [
      [1, 0.45, 1.6],
      [2, 0.18, 1.1],
      [3, 0.1, 0.8],
      [4.2, 0.07, 0.55],
      [5.4, 0.04, 0.4],
    ]) {
      tone(c, out, { freq: 987.77 * ratio, at, dur, peak, attack: 0.002 });
    }
  },
  // コン・コン（木を叩くような 2 回）
  knock: (c, out, at) => {
    for (const delay of [0, 0.14]) {
      tone(c, out, { freq: 520, to: 360, at: at + delay, dur: 0.12, peak: 0.8, type: "triangle", attack: 0.002 });
      tone(c, out, { freq: 1600, at: at + delay, dur: 0.035, peak: 0.12, attack: 0.001 });
    }
  },
  // ピコン（低い音から高い音へ）
  blip: (c, out, at) => {
    tone(c, out, { freq: 660, at, dur: 0.09, peak: 0.6, type: "triangle" });
    tone(c, out, { freq: 990, at: at + 0.09, dur: 0.22, peak: 0.6, type: "triangle" });
  },
};
