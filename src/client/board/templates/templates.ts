import { NODE_KINDS, type NodeKindId } from "../nodes/kinds";
import { t } from "../../lib/i18n";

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
    name: t("コアループ"),
    description: t("行動 → 報酬 → 成長 → 行動 の循環"),
    layout: { type: "grid", dx: 290, dy: 230 },
    nodes: [
      { key: "act", kind: "input", label: t("行動\n敵を倒す・探索する"), at: [1, 0], w: 210, h: 96 },
      { key: "reward", kind: "event", label: t("報酬\n経験値・ゴールド"), at: [2, 1], w: 210, h: 100 },
      { key: "growth", kind: "system", label: t("成長\nレベル・装備の強化"), at: [0, 1], w: 210, h: 100 },
      { key: "memo", kind: "memo", label: t("1周の目安時間や\nプレイヤーの動機を\nここに書く"), at: [3.25, 0.2] },
    ],
    edges: [
      { from: "act", to: "reward", label: t("成果"), curve: "out" },
      { from: "reward", to: "growth", label: t("使う"), curve: "out" },
      { from: "growth", to: "act", label: t("より強い敵へ"), curve: "out" },
    ],
    texts: [{ text: t("くり返し"), at: [1, 0.72] }],
  },
  {
    id: "state-machine",
    name: t("ステートマシン"),
    description: t("キャラクターの状態遷移（待機・移動・ジャンプ・攻撃…）"),
    layout: { type: "grid", dx: 350, dy: 190 },
    nodes: [
      { key: "start", kind: "start", label: t("開始"), at: [0, 1], w: 120, h: 64 },
      { key: "idle", kind: "state", label: t("待機"), at: [1, 1] },
      { key: "move", kind: "state", label: t("移動"), at: [2, 1] },
      { key: "jump", kind: "state", label: t("ジャンプ"), at: [3, 1] },
      { key: "fall", kind: "state", label: t("落下"), at: [3, 2] },
      { key: "land", kind: "state", label: t("着地"), at: [2, 2] },
      { key: "attack", kind: "state", label: t("攻撃"), at: [1, 0] },
      { key: "damage", kind: "state", label: t("被ダメージ"), at: [0, 0] },
      { key: "memo", kind: "memo", label: t("被ダメージは\nどの状態からも遷移\n（図では待機のみ）"), at: [2.55, -0.05] },
    ],
    edges: [
      { from: "start", to: "idle" },
      { from: "idle", to: "move", label: t("入力あり") },
      { from: "move", to: "idle", label: t("入力なし") },
      { from: "move", to: "jump", label: t("ジャンプ") },
      { from: "idle", to: "jump", label: t("ジャンプ") },
      { from: "jump", to: "fall", label: t("頂点") },
      { from: "fall", to: "land", label: t("接地") },
      { from: "land", to: "idle", label: t("終了") },
      { from: "idle", to: "attack", label: t("攻撃") },
      { from: "attack", to: "idle", label: t("終了") },
      { from: "idle", to: "damage", label: t("被弾") },
      { from: "damage", to: "idle", label: t("復帰") },
    ],
  },
  {
    id: "screen-flow",
    name: t("画面遷移"),
    description: t("タイトル → メニュー → ステージ選択 → ゲーム → リザルト／ポーズ"),
    layout: { type: "grid", dx: 340, dy: 200 },
    nodes: [
      { key: "boot", kind: "start", label: t("起動"), at: [0, 1], w: 120, h: 64 },
      { key: "title", kind: "ui", label: t("タイトル"), at: [1, 1] },
      { key: "menu", kind: "ui", label: t("メインメニュー"), at: [2, 1] },
      { key: "settings", kind: "ui", label: t("設定"), at: [2, 2] },
      { key: "select", kind: "ui", label: t("ステージ選択"), at: [3, 1] },
      { key: "game", kind: "ui", label: t("ゲーム画面"), at: [4, 1] },
      { key: "pause", kind: "ui", label: t("ポーズ"), at: [4, 0] },
      { key: "result", kind: "ui", label: t("リザルト"), at: [5, 1] },
    ],
    edges: [
      { from: "boot", to: "title" },
      { from: "title", to: "menu", label: t("タップ") },
      { from: "menu", to: "settings", label: t("設定") },
      { from: "settings", to: "menu", label: t("戻る") },
      { from: "menu", to: "select", label: t("プレイ") },
      { from: "select", to: "game", label: t("決定") },
      { from: "game", to: "pause", label: t("一時停止") },
      { from: "pause", to: "game", label: t("再開") },
      { from: "pause", to: "menu", label: t("やめる") },
      { from: "game", to: "result", label: t("終了") },
      { from: "result", to: "game", label: t("リトライ") },
      { from: "result", to: "select", label: t("次へ") },
    ],
  },
  {
    id: "system-map",
    name: t("ゲームシステム相関図"),
    description: t("プレイヤー・敵・アイテム・スコア・セーブの関係"),
    layout: { type: "grid", dx: 340, dy: 200 },
    nodes: [
      { key: "stage", kind: "system", label: t("ステージ"), at: [0, 0] },
      { key: "input", kind: "input", label: t("入力"), at: [0, 1] },
      { key: "player", kind: "system", label: t("プレイヤー"), at: [1, 1] },
      { key: "enemy", kind: "system", label: t("敵"), at: [1, 0] },
      { key: "item", kind: "system", label: t("アイテム"), at: [1, 2] },
      { key: "score", kind: "data", label: t("スコア"), at: [2, 1] },
      { key: "hud", kind: "ui", label: "HUD", at: [2, 2] },
      { key: "save", kind: "data", label: t("セーブデータ"), at: [3, 1] },
    ],
    edges: [
      { from: "input", to: "player", label: t("操作") },
      { from: "stage", to: "enemy", label: t("出現") },
      { from: "player", to: "enemy", label: t("攻撃") },
      { from: "enemy", to: "player", label: t("ダメージ") },
      { from: "player", to: "item", label: t("取得") },
      { from: "item", to: "player", label: t("効果") },
      { from: "enemy", to: "score", label: t("撃破") },
      { from: "score", to: "hud", label: t("表示") },
      { from: "player", to: "hud", label: "HP" },
      { from: "score", to: "save", label: t("保存") },
      { from: "player", to: "save", label: t("進行状況"), dashed: true },
    ],
  },
  {
    id: "feature-breakdown",
    name: t("機能分解"),
    description: t("機能 → サブ機能 → 処理 のツリー"),
    layout: { type: "auto-lr", rankGap: 90, nodeGap: 22 },
    arrowKind: "elbow",
    nodes: [
      { key: "root", kind: "system", label: t("バトル機能") },
      { key: "cmd", kind: "process", label: t("行動コマンド") },
      { key: "dmg", kind: "process", label: t("ダメージ計算") },
      { key: "ai", kind: "process", label: t("敵AI") },
      { key: "rew", kind: "process", label: t("報酬処理") },
      { key: "cmd1", kind: "process", label: t("通常攻撃"), w: 160, h: 56 },
      { key: "cmd2", kind: "process", label: t("スキル"), w: 160, h: 56 },
      { key: "cmd3", kind: "process", label: t("アイテム使用"), w: 160, h: 56 },
      { key: "dmg1", kind: "data", label: t("命中率・回避率"), w: 180, h: 56 },
      { key: "dmg2", kind: "data", label: t("属性相性"), w: 180, h: 56 },
      { key: "ai1", kind: "decision", label: t("HPが半分以下？"), w: 180, h: 90 },
      { key: "ai2", kind: "process", label: t("ターゲット選択"), w: 160, h: 56 },
      { key: "rew1", kind: "process", label: t("経験値付与"), w: 160, h: 56 },
      { key: "rew2", kind: "process", label: t("ドロップ抽選"), w: 160, h: 56 },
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
    name: t("イベント／クエストフロー"),
    description: t("開始 → 条件分岐 → 報酬 → 終了"),
    layout: { type: "grid", dx: 340, dy: 200 },
    nodes: [
      { key: "start", kind: "start", label: t("クエスト受注"), at: [0, 0], w: 180, h: 76 },
      { key: "go", kind: "process", label: t("森へ向かう"), at: [1, 0] },
      { key: "fight", kind: "process", label: t("魔物を討伐"), at: [2, 0] },
      { key: "check", kind: "decision", label: t("5体倒した？"), at: [3, 0] },
      { key: "report", kind: "process", label: t("村長に報告"), at: [3, 1] },
      { key: "bonus", kind: "decision", label: t("ノーダメージ？"), at: [2, 1] },
      { key: "extra", kind: "event", label: t("追加報酬"), at: [2, 2] },
      { key: "reward", kind: "event", label: t("報酬獲得"), at: [1, 1] },
      { key: "end", kind: "end", label: t("クエスト完了"), at: [0, 1], w: 180, h: 76 },
    ],
    edges: [
      { from: "start", to: "go" },
      { from: "go", to: "fight" },
      { from: "fight", to: "check" },
      { from: "check", to: "fight", label: t("いいえ") },
      { from: "check", to: "report", label: t("はい") },
      { from: "report", to: "bonus" },
      { from: "bonus", to: "extra", label: t("はい") },
      { from: "bonus", to: "reward", label: t("いいえ") },
      { from: "extra", to: "reward" },
      { from: "reward", to: "end" },
    ],
  },
];

/** 凡例：ノードの種類と意味をボードに貼る（パレットの凡例と同じ内容）。左にノード、右に説明 */
const LEGEND_ROWS = Math.ceil(NODE_KINDS.length / 2);
export const LEGEND_TEMPLATE: BoardTemplate = {
  id: "legend",
  name: t("凡例（ノードの種類）"),
  description: t("ノードの形と色の意味をボードに貼る"),
  layout: { type: "grid", dx: 1, dy: 1 },
  nodes: NODE_KINDS.map((k, i) => {
    const col = Math.floor(i / LEGEND_ROWS);
    const row = i % LEGEND_ROWS;
    const at: [number, number] = [col * 640 + 100, row * 104];
    return { key: k.id, kind: k.id, label: t(k.label), at, w: 200, h: 72 };
  }),
  edges: [],
  texts: NODE_KINDS.map((k, i) => ({
    text: t("{0}\n例：{1}", t(k.description), t(k.example)),
    at: [Math.floor(i / LEGEND_ROWS) * 640 + 226, (i % LEGEND_ROWS) * 104] as [number, number],
    align: "start" as const,
    size: "s" as const,
  })),
};
