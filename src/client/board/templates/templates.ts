import { NODE_KINDS, type NodeKindId } from "../nodes/kinds";

/**
 * ボードのテンプレート（データだけ）。追加するときはこの配列に1件足すだけでよい。
 *
 * - nodes[].at: グリッド上の「中心」位置 [列, 行]（小数可）。layout が "auto-*" のときは不要
 * - nodes[].kind: ノード種別（kinds.ts）。w/h で個別にサイズを上書きできる
 * - edges: from → to の矢印（両端バインド）。label は矢印のラベル
 *          curve: "out" で閉路の外側へ膨らませる／数値で tldraw の bend を直接指定。
 *          省略時はほかのノードを貫通しないよう自動で曲げる（往復の矢印も自動で左右に分ける）
 * - texts: ノードではない注記テキスト（at は中心。align: "start" なら左端）
 * - layout: grid（dx, dy 間隔）または auto-lr / auto-tb（layout.ts の自動整列で配置）
 * - arrowKind: "elbow" でカギ線（直角）の矢印にする（ツリー向け）。既定は直線／弧
 */
export interface TemplateNode {
  key: string;
  kind: NodeKindId;
  label: string;
  at?: [number, number];
  w?: number;
  h?: number;
  /** 付箋（memo）の縮尺 */
  scale?: number;
}

export interface TemplateEdge {
  from: string;
  to: string;
  label?: string;
  curve?: "out" | number;
  dashed?: boolean;
}

export interface TemplateText {
  text: string;
  at: [number, number];
  align?: "start" | "middle";
  size?: "s" | "m";
}

export type TemplateLayout = { type: "grid"; dx: number; dy: number } | { type: "auto-lr" | "auto-tb"; rankGap?: number; nodeGap?: number };

export interface BoardTemplate {
  id: string;
  /** メニューとフレームの名前 */
  name: string;
  description: string;
  layout: TemplateLayout;
  nodes: TemplateNode[];
  edges: TemplateEdge[];
  texts?: TemplateText[];
  arrowKind?: "arc" | "elbow";
}

export const BOARD_TEMPLATES: BoardTemplate[] = [
  {
    id: "core-loop",
    name: "コアループ",
    description: "行動 → 報酬 → 成長 → 行動 の循環",
    layout: { type: "grid", dx: 290, dy: 230 },
    nodes: [
      { key: "act", kind: "input", label: "行動\n敵を倒す・探索する", at: [1, 0], w: 210, h: 96 },
      { key: "reward", kind: "event", label: "報酬\n経験値・ゴールド", at: [2, 1], w: 210, h: 100 },
      { key: "growth", kind: "system", label: "成長\nレベル・装備の強化", at: [0, 1], w: 210, h: 100 },
      { key: "memo", kind: "memo", label: "1周の目安時間や\nプレイヤーの動機を\nここに書く", at: [3.25, 0.2] },
    ],
    edges: [
      { from: "act", to: "reward", label: "成果", curve: "out" },
      { from: "reward", to: "growth", label: "使う", curve: "out" },
      { from: "growth", to: "act", label: "より強い敵へ", curve: "out" },
    ],
    texts: [{ text: "くり返し", at: [1, 0.72] }],
  },
  {
    id: "state-machine",
    name: "ステートマシン",
    description: "キャラクターの状態遷移（待機・移動・ジャンプ・攻撃…）",
    layout: { type: "grid", dx: 350, dy: 190 },
    nodes: [
      { key: "start", kind: "start", label: "開始", at: [0, 1], w: 120, h: 64 },
      { key: "idle", kind: "state", label: "待機", at: [1, 1] },
      { key: "move", kind: "state", label: "移動", at: [2, 1] },
      { key: "jump", kind: "state", label: "ジャンプ", at: [3, 1] },
      { key: "fall", kind: "state", label: "落下", at: [3, 2] },
      { key: "land", kind: "state", label: "着地", at: [2, 2] },
      { key: "attack", kind: "state", label: "攻撃", at: [1, 0] },
      { key: "damage", kind: "state", label: "被ダメージ", at: [0, 0] },
      { key: "memo", kind: "memo", label: "被ダメージは\nどの状態からも遷移\n（図では待機のみ）", at: [2.55, -0.05] },
    ],
    edges: [
      { from: "start", to: "idle" },
      { from: "idle", to: "move", label: "入力あり" },
      { from: "move", to: "idle", label: "入力なし" },
      { from: "move", to: "jump", label: "ジャンプ" },
      { from: "idle", to: "jump", label: "ジャンプ" },
      { from: "jump", to: "fall", label: "頂点" },
      { from: "fall", to: "land", label: "接地" },
      { from: "land", to: "idle", label: "終了" },
      { from: "idle", to: "attack", label: "攻撃" },
      { from: "attack", to: "idle", label: "終了" },
      { from: "idle", to: "damage", label: "被弾" },
      { from: "damage", to: "idle", label: "復帰" },
    ],
  },
  {
    id: "screen-flow",
    name: "画面遷移",
    description: "タイトル → メニュー → ステージ選択 → ゲーム → リザルト／ポーズ",
    layout: { type: "grid", dx: 340, dy: 200 },
    nodes: [
      { key: "boot", kind: "start", label: "起動", at: [0, 1], w: 120, h: 64 },
      { key: "title", kind: "ui", label: "タイトル", at: [1, 1] },
      { key: "menu", kind: "ui", label: "メインメニュー", at: [2, 1] },
      { key: "settings", kind: "ui", label: "設定", at: [2, 2] },
      { key: "select", kind: "ui", label: "ステージ選択", at: [3, 1] },
      { key: "game", kind: "ui", label: "ゲーム画面", at: [4, 1] },
      { key: "pause", kind: "ui", label: "ポーズ", at: [4, 0] },
      { key: "result", kind: "ui", label: "リザルト", at: [5, 1] },
    ],
    edges: [
      { from: "boot", to: "title" },
      { from: "title", to: "menu", label: "タップ" },
      { from: "menu", to: "settings", label: "設定" },
      { from: "settings", to: "menu", label: "戻る" },
      { from: "menu", to: "select", label: "プレイ" },
      { from: "select", to: "game", label: "決定" },
      { from: "game", to: "pause", label: "一時停止" },
      { from: "pause", to: "game", label: "再開" },
      { from: "pause", to: "menu", label: "やめる" },
      { from: "game", to: "result", label: "終了" },
      { from: "result", to: "game", label: "リトライ" },
      { from: "result", to: "select", label: "次へ" },
    ],
  },
  {
    id: "system-map",
    name: "ゲームシステム相関図",
    description: "プレイヤー・敵・アイテム・スコア・セーブの関係",
    layout: { type: "grid", dx: 340, dy: 200 },
    nodes: [
      { key: "stage", kind: "system", label: "ステージ", at: [0, 0] },
      { key: "input", kind: "input", label: "入力", at: [0, 1] },
      { key: "player", kind: "system", label: "プレイヤー", at: [1, 1] },
      { key: "enemy", kind: "system", label: "敵", at: [1, 0] },
      { key: "item", kind: "system", label: "アイテム", at: [1, 2] },
      { key: "score", kind: "data", label: "スコア", at: [2, 1] },
      { key: "hud", kind: "ui", label: "HUD", at: [2, 2] },
      { key: "save", kind: "data", label: "セーブデータ", at: [3, 1] },
    ],
    edges: [
      { from: "input", to: "player", label: "操作" },
      { from: "stage", to: "enemy", label: "出現" },
      { from: "player", to: "enemy", label: "攻撃" },
      { from: "enemy", to: "player", label: "ダメージ" },
      { from: "player", to: "item", label: "取得" },
      { from: "item", to: "player", label: "効果" },
      { from: "enemy", to: "score", label: "撃破" },
      { from: "score", to: "hud", label: "表示" },
      { from: "player", to: "hud", label: "HP" },
      { from: "score", to: "save", label: "保存" },
      { from: "player", to: "save", label: "進行状況", dashed: true },
    ],
  },
  {
    id: "feature-breakdown",
    name: "機能分解",
    description: "機能 → サブ機能 → 処理 のツリー",
    layout: { type: "auto-lr", rankGap: 90, nodeGap: 22 },
    arrowKind: "elbow",
    nodes: [
      { key: "root", kind: "system", label: "バトル機能" },
      { key: "cmd", kind: "process", label: "行動コマンド" },
      { key: "dmg", kind: "process", label: "ダメージ計算" },
      { key: "ai", kind: "process", label: "敵AI" },
      { key: "rew", kind: "process", label: "報酬処理" },
      { key: "cmd1", kind: "process", label: "通常攻撃", w: 160, h: 56 },
      { key: "cmd2", kind: "process", label: "スキル", w: 160, h: 56 },
      { key: "cmd3", kind: "process", label: "アイテム使用", w: 160, h: 56 },
      { key: "dmg1", kind: "data", label: "命中率・回避率", w: 180, h: 56 },
      { key: "dmg2", kind: "data", label: "属性相性", w: 180, h: 56 },
      { key: "ai1", kind: "decision", label: "HPが半分以下？", w: 180, h: 90 },
      { key: "ai2", kind: "process", label: "ターゲット選択", w: 160, h: 56 },
      { key: "rew1", kind: "process", label: "経験値付与", w: 160, h: 56 },
      { key: "rew2", kind: "process", label: "ドロップ抽選", w: 160, h: 56 },
    ],
    edges: [
      { from: "root", to: "cmd" },
      { from: "root", to: "dmg" },
      { from: "root", to: "ai" },
      { from: "root", to: "rew" },
      { from: "cmd", to: "cmd1" },
      { from: "cmd", to: "cmd2" },
      { from: "cmd", to: "cmd3" },
      { from: "dmg", to: "dmg1" },
      { from: "dmg", to: "dmg2" },
      { from: "ai", to: "ai1" },
      { from: "ai", to: "ai2" },
      { from: "rew", to: "rew1" },
      { from: "rew", to: "rew2" },
    ],
  },
  {
    id: "quest-flow",
    name: "イベント／クエストフロー",
    description: "開始 → 条件分岐 → 報酬 → 終了",
    layout: { type: "grid", dx: 340, dy: 200 },
    nodes: [
      { key: "start", kind: "start", label: "クエスト受注", at: [0, 0], w: 180, h: 76 },
      { key: "go", kind: "process", label: "森へ向かう", at: [1, 0] },
      { key: "fight", kind: "process", label: "魔物を討伐", at: [2, 0] },
      { key: "check", kind: "decision", label: "5体倒した？", at: [3, 0] },
      { key: "report", kind: "process", label: "村長に報告", at: [3, 1] },
      { key: "bonus", kind: "decision", label: "ノーダメージ？", at: [2, 1] },
      { key: "extra", kind: "event", label: "追加報酬", at: [2, 2] },
      { key: "reward", kind: "event", label: "報酬獲得", at: [1, 1] },
      { key: "end", kind: "end", label: "クエスト完了", at: [0, 1], w: 180, h: 76 },
    ],
    edges: [
      { from: "start", to: "go" },
      { from: "go", to: "fight" },
      { from: "fight", to: "check" },
      { from: "check", to: "fight", label: "いいえ" },
      { from: "check", to: "report", label: "はい" },
      { from: "report", to: "bonus" },
      { from: "bonus", to: "extra", label: "はい" },
      { from: "bonus", to: "reward", label: "いいえ" },
      { from: "extra", to: "reward" },
      { from: "reward", to: "end" },
    ],
  },
];

/** 凡例：ノードの種類と意味をボードに貼る（パレットの凡例と同じ内容）。左にノード、右に説明 */
const LEGEND_ROWS = Math.ceil(NODE_KINDS.length / 2);
export const LEGEND_TEMPLATE: BoardTemplate = {
  id: "legend",
  name: "凡例（ノードの種類）",
  description: "ノードの形と色の意味をボードに貼る",
  layout: { type: "grid", dx: 1, dy: 1 },
  nodes: NODE_KINDS.map((k, i) => {
    const col = Math.floor(i / LEGEND_ROWS);
    const row = i % LEGEND_ROWS;
    const at: [number, number] = [col * 640 + 100, row * 104];
    return { key: k.id, kind: k.id, label: k.label, at, w: 200, h: 72 };
  }),
  edges: [],
  texts: NODE_KINDS.map((k, i) => ({
    text: `${k.description}\n例：${k.example}`,
    at: [Math.floor(i / LEGEND_ROWS) * 640 + 226, (i % LEGEND_ROWS) * 104] as [number, number],
    align: "start" as const,
    size: "s" as const,
  })),
};
