/**
 * ボード（Excalidraw）の共有定義。サーバー（旧データの変換・検索インデックス）とブラウザの両方で使う。
 *
 * Yjs のドキュメント構成:
 *   elements: Y.Map<要素ID, Excalidraw の要素（JSON）>  … 要素は version が大きい方が新しい
 *   files:    Y.Map<ファイルID, BoardFile>               … 画像は R2 に置き、URL だけ持つ
 */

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
  { id: "system", label: "機能・システム", short: "機能", description: "ゲームの機能やシステムのまとまり", example: "バトル、ショップ、ガチャ", type: "rectangle", bg: "#1971c2", stroke: "#1864ab", text: "#ffffff", strokeStyle: "solid", rounded: true, w: 200, h: 96 },
  { id: "process", label: "処理", short: "処理", description: "1つの処理・手順", example: "ダメージ計算、スポーン", type: "rectangle", bg: "#f1f3f5", stroke: "#495057", text: "#1e1e1e", strokeStyle: "solid", rounded: false, w: 180, h: 80 },
  { id: "decision", label: "分岐・条件", short: "分岐", description: "条件で流れが分かれる（はい／いいえ）", example: "HP が 0？、所持金が足りる？", type: "diamond", bg: "#ffec99", stroke: "#f08c00", text: "#1e1e1e", strokeStyle: "solid", rounded: false, w: 200, h: 120, next: "process" },
  { id: "state", label: "状態", short: "状態", description: "キャラクターやゲームの状態", example: "待機、移動、ジャンプ", type: "rectangle", bg: "#e5dbff", stroke: "#6741d9", text: "#1e1e1e", strokeStyle: "solid", rounded: true, w: 180, h: 80 },
  { id: "start", label: "開始", short: "開始", description: "フローの入口", example: "ゲーム起動、クエスト受注", type: "ellipse", bg: "#b2f2bb", stroke: "#2f9e44", text: "#1e1e1e", strokeStyle: "solid", rounded: false, w: 150, h: 76, next: "process" },
  { id: "end", label: "終了", short: "終了", description: "フローの出口", example: "ゲームオーバー、クエスト完了", type: "ellipse", bg: "#ffc9c9", stroke: "#e03131", text: "#1e1e1e", strokeStyle: "solid", rounded: false, w: 150, h: 76 },
  { id: "input", label: "入力・操作", short: "入力", description: "プレイヤーの入力・操作", example: "ジャンプボタン、タップ、スワイプ", type: "rectangle", bg: "#ffd8a8", stroke: "#e8590c", text: "#1e1e1e", strokeStyle: "solid", rounded: true, w: 190, h: 84 },
  { id: "data", label: "データ・パラメータ", short: "データ", description: "数値・データ・設定値", example: "HP、スコア、セーブデータ", type: "rectangle", bg: "#e9ecef", stroke: "#868e96", text: "#1e1e1e", strokeStyle: "dashed", rounded: false, w: 200, h: 80 },
  { id: "ui", label: "UI・画面", short: "UI", description: "画面・UI 要素", example: "タイトル画面、HUD、リザルト", type: "rectangle", bg: "#d0ebff", stroke: "#1c7ed6", text: "#1e1e1e", strokeStyle: "solid", rounded: false, w: 180, h: 108 },
  { id: "event", label: "イベント", short: "イベント", description: "発生するイベント・トリガー", example: "敵を倒した、時間切れ、報酬獲得", type: "rectangle", bg: "#eebefa", stroke: "#ae3ec9", text: "#1e1e1e", strokeStyle: "dashed", rounded: true, w: 180, h: 92 },
  { id: "memo", label: "メモ", short: "メモ", description: "補足・注意書き（付箋）", example: "仕様の補足、TODO", type: "rectangle", bg: "#fff3bf", stroke: "#fab005", text: "#1e1e1e", strokeStyle: "solid", rounded: false, w: 200, h: 160, align: "left", valign: "top" },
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
