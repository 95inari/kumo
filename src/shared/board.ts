/**
 * ボード（Excalidraw）の共有定義。サーバー（旧データの変換・検索インデックス）とブラウザの両方で使う。
 *
 * Yjs のドキュメント構成:
 *   elements: Y.Map<要素ID, Excalidraw の要素（JSON）>  … 要素は version が大きい方が新しい
 *   files:    Y.Map<ファイルID, BoardFile>               … 画像は R2 に置き、URL だけ持つ
 */

import { m } from "./i18n";

/** サーバーで扱う範囲の Excalidraw 要素（中身はほぼそのまま保存する） */
export interface BoardElement {
  id: string;
  type: string;
  version: number;
  isDeleted?: boolean;
  text?: string;
  originalText?: string;
  name?: string | null;
  customData?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface BoardFile {
  id: string;
  mimeType: string;
  url: string;
  created: number;
}

export const BOARD_ELEMENTS = "elements";
export const BOARD_FILES = "files";

// ---------- ゲーム仕様図のノード種別 ----------
export type NodeKindId = "system" | "process" | "decision" | "state" | "start" | "end" | "input" | "data" | "ui" | "event" | "memo";

/** label・short・description・example は日本語の文言（m() で印を付けてある）。表示するときに t() で訳す */
export interface NodeKind {
  id: NodeKindId;
  /** 凡例・ツールチップ用の名前 */
  label: string;
  /** パレットのタイル用の短い名前（新規ノードの仮ラベルにも使う） */
  short: string;
  description: string;
  example: string;
  type: "rectangle" | "diamond" | "ellipse";
  /** 塗り・線・文字の色 */
  bg: string;
  stroke: string;
  text: string;
  strokeStyle: "solid" | "dashed";
  rounded: boolean;
  w: number;
  h: number;
  /** 文字の配置（付箋は左上） */
  align?: "left" | "center";
  valign?: "top" | "middle";
  /** ＋ハンドル／Tab で次に作るノードの種別（省略時は同じ種別） */
  next?: NodeKindId;
}

export const NODE_KINDS: NodeKind[] = [
  { id: "system", label: m("機能・システム"), short: m("機能"), description: m("ゲームの機能やシステムのまとまり"), example: m("バトル、ショップ、ガチャ"), type: "rectangle", bg: "#1971c2", stroke: "#1864ab", text: "#ffffff", strokeStyle: "solid", rounded: true, w: 200, h: 96 },
  { id: "process", label: m("処理"), short: m("処理"), description: m("1つの処理・手順"), example: m("ダメージ計算、スポーン"), type: "rectangle", bg: "#f1f3f5", stroke: "#495057", text: "#1e1e1e", strokeStyle: "solid", rounded: false, w: 180, h: 80 },
  { id: "decision", label: m("分岐・条件"), short: m("分岐"), description: m("条件で流れが分かれる（はい／いいえ）"), example: m("HP が 0？、所持金が足りる？"), type: "diamond", bg: "#ffec99", stroke: "#f08c00", text: "#1e1e1e", strokeStyle: "solid", rounded: false, w: 200, h: 120, next: "process" },
  { id: "state", label: m("状態"), short: m("状態"), description: m("キャラクターやゲームの状態"), example: m("待機、移動、ジャンプ"), type: "rectangle", bg: "#e5dbff", stroke: "#6741d9", text: "#1e1e1e", strokeStyle: "solid", rounded: true, w: 180, h: 80 },
  { id: "start", label: m("開始"), short: m("開始"), description: m("フローの入口"), example: m("ゲーム起動、クエスト受注"), type: "ellipse", bg: "#b2f2bb", stroke: "#2f9e44", text: "#1e1e1e", strokeStyle: "solid", rounded: false, w: 150, h: 76, next: "process" },
  { id: "end", label: m("終了"), short: m("終了"), description: m("フローの出口"), example: m("ゲームオーバー、クエスト完了"), type: "ellipse", bg: "#ffc9c9", stroke: "#e03131", text: "#1e1e1e", strokeStyle: "solid", rounded: false, w: 150, h: 76 },
  { id: "input", label: m("入力・操作"), short: m("入力"), description: m("プレイヤーの入力・操作"), example: m("ジャンプボタン、タップ、スワイプ"), type: "rectangle", bg: "#ffd8a8", stroke: "#e8590c", text: "#1e1e1e", strokeStyle: "solid", rounded: true, w: 190, h: 84 },
  { id: "data", label: m("データ・パラメータ"), short: m("データ"), description: m("数値・データ・設定値"), example: m("HP、スコア、セーブデータ"), type: "rectangle", bg: "#e9ecef", stroke: "#868e96", text: "#1e1e1e", strokeStyle: "dashed", rounded: false, w: 200, h: 80 },
  { id: "ui", label: m("UI・画面"), short: m("UI"), description: m("画面・UI 要素"), example: m("タイトル画面、HUD、リザルト"), type: "rectangle", bg: "#d0ebff", stroke: "#1c7ed6", text: "#1e1e1e", strokeStyle: "solid", rounded: false, w: 180, h: 108 },
  { id: "event", label: m("イベント"), short: m("イベント"), description: m("発生するイベント・トリガー"), example: m("敵を倒した、時間切れ、報酬獲得"), type: "rectangle", bg: "#eebefa", stroke: "#ae3ec9", text: "#1e1e1e", strokeStyle: "dashed", rounded: true, w: 180, h: 92 },
  { id: "memo", label: m("メモ"), short: m("メモ"), description: m("補足・注意書き（付箋）"), example: m("仕様の補足、TODO"), type: "rectangle", bg: "#fff3bf", stroke: "#fab005", text: "#1e1e1e", strokeStyle: "solid", rounded: false, w: 200, h: 160, align: "left", valign: "top" },
];

export const NODE_KIND_BY_ID = Object.fromEntries(NODE_KINDS.map((k) => [k.id, k])) as Record<NodeKindId, NodeKind>;

export function isNodeKindId(v: unknown): v is NodeKindId {
  return typeof v === "string" && v in NODE_KIND_BY_ID;
}

/** パレットのタイル順（2列で並ぶ） */
export const PALETTE_ORDER: NodeKindId[] = ["system", "process", "decision", "state", "start", "end", "input", "data", "ui", "event", "memo"];

/** 検索インデックス用：ボード上の文字（テキスト・フレーム名）を集める */
export function boardText(elements: Iterable<BoardElement>): string {
  const out: string[] = [];
  for (const el of elements) {
    if (el.isDeleted) continue;
    if (el.type === "text") {
      const t = typeof el.originalText === "string" ? el.originalText : typeof el.text === "string" ? el.text : "";
      if (t.trim()) out.push(t);
    } else if ((el.type === "frame" || el.type === "magicframe") && typeof el.name === "string" && el.name.trim()) {
      out.push(el.name);
    }
  }
  return out.join("\n");
}
