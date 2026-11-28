import {
  ArrowUpRight,
  AtSign,
  Calendar,
  CalendarDays,
  CircleChevronDown,
  CircleDot,
  Clock,
  Columns3,
  Hash,
  ChartGantt,
  GitFork,
  LayoutGrid,
  Link,
  List,
  Paperclip,
  Phone,
  Search,
  Sigma,
  SquareCheckBig,
  SquareFunction,
  Table,
  Tags,
  TextAlignStart,
  Type,
  User,
  UserPen,
  Users,
  type LucideIcon,
} from "lucide-react";
import type { DbProperty, PropertyConfig, PropertyType, ViewType } from "../../shared/types";

export interface PropTypeMeta {
  type: PropertyType;
  label: string;
  icon: LucideIcon;
  /** 値を直接編集できない（計算・自動） */
  computed?: boolean;
}

export const PROP_TYPES: PropTypeMeta[] = [
  { type: "text", label: "テキスト", icon: TextAlignStart },
  { type: "number", label: "数値", icon: Hash },
  { type: "select", label: "セレクト", icon: CircleChevronDown },
  { type: "multi_select", label: "マルチセレクト", icon: Tags },
  { type: "status", label: "ステータス", icon: CircleDot },
  { type: "date", label: "日付", icon: Calendar },
  { type: "person", label: "ユーザー", icon: Users },
  { type: "files", label: "ファイル&メディア", icon: Paperclip },
  { type: "checkbox", label: "チェックボックス", icon: SquareCheckBig },
  { type: "url", label: "URL", icon: Link },
  { type: "email", label: "メール", icon: AtSign },
  { type: "phone", label: "電話", icon: Phone },
  { type: "formula", label: "数式", icon: SquareFunction, computed: true },
  { type: "relation", label: "リレーション", icon: ArrowUpRight },
  { type: "rollup", label: "ロールアップ", icon: Search, computed: true },
  { type: "created_time", label: "作成日時", icon: Clock, computed: true },
  { type: "created_by", label: "作成者", icon: User, computed: true },
  { type: "last_edited_time", label: "最終更新日時", icon: Clock, computed: true },
  { type: "last_edited_by", label: "最終更新者", icon: UserPen, computed: true },
  { type: "char_count", label: "文字数", icon: Hash, computed: true },
];

const TITLE_META: PropTypeMeta = { type: "title", label: "タイトル", icon: Type };

export const propMeta = (type: PropertyType): PropTypeMeta => (type === "title" ? TITLE_META : (PROP_TYPES.find((m) => m.type === type) ?? PROP_TYPES[0]));

export const isComputed = (type: PropertyType) =>
  type === "formula" ||
  type === "rollup" ||
  type === "created_time" ||
  type === "created_by" ||
  type === "last_edited_time" ||
  type === "last_edited_by" ||
  type === "char_count";

export function PropIcon({ type, size = 14, className }: { type: PropertyType; size?: number; className?: string }) {
  const Icon = propMeta(type).icon;
  return <Icon size={size} className={className ?? "shrink-0 text-faint"} strokeWidth={1.8} />;
}

export const ROLLUP_ICON = Sigma;

export interface ViewTypeMeta {
  type: ViewType;
  label: string;
  icon: LucideIcon;
  description: string;
}

export const VIEW_TYPES: ViewTypeMeta[] = [
  { type: "table", label: "テーブル", icon: Table, description: "行と列でデータを一覧" },
  { type: "board", label: "ボード", icon: Columns3, description: "カンバン形式でグループ分け" },
  { type: "list", label: "リスト", icon: List, description: "シンプルな一覧" },
  { type: "gallery", label: "ギャラリー", icon: LayoutGrid, description: "画像付きのカード" },
  { type: "calendar", label: "カレンダー", icon: CalendarDays, description: "日付ごとに月表示" },
  { type: "timeline", label: "タイムライン", icon: ChartGantt, description: "期間・マイルストーンをガントチャートで" },
  { type: "flow", label: "フロー", icon: GitFork, description: "リレーションをつないで分岐図に" },
];

export const viewMeta = (type: ViewType) => VIEW_TYPES.find((v) => v.type === type) ?? VIEW_TYPES[0];

export function ViewIcon({ type, size = 14, className }: { type: ViewType; size?: number; className?: string }) {
  const Icon = viewMeta(type).icon;
  return <Icon size={size} className={className ?? "shrink-0"} strokeWidth={1.8} />;
}

export const NUMBER_FORMATS: { value: NonNullable<PropertyConfig["numberFormat"]>; label: string }[] = [
  { value: "number", label: "数値" },
  { value: "comma", label: "カンマ区切り" },
  { value: "percent", label: "パーセント" },
  { value: "yen", label: "円 (¥)" },
  { value: "dollar", label: "ドル ($)" },
];

export const ROLLUP_FUNCTIONS: { value: NonNullable<PropertyConfig["rollupFunction"]>; label: string; group: string }[] = [
  { value: "show_original", label: "元の値を表示", group: "表示" },
  { value: "count", label: "すべてカウント", group: "カウント" },
  { value: "count_values", label: "値の数", group: "カウント" },
  { value: "count_unique", label: "一意の値の数", group: "カウント" },
  { value: "count_empty", label: "空の数", group: "カウント" },
  { value: "count_not_empty", label: "空でない数", group: "カウント" },
  { value: "percent_empty", label: "空の割合", group: "割合" },
  { value: "percent_not_empty", label: "空でない割合", group: "割合" },
  { value: "sum", label: "合計", group: "数値" },
  { value: "average", label: "平均", group: "数値" },
  { value: "median", label: "中央値", group: "数値" },
  { value: "min", label: "最小", group: "数値" },
  { value: "max", label: "最大", group: "数値" },
  { value: "range", label: "範囲", group: "数値" },
  { value: "earliest_date", label: "最も早い日付", group: "日付" },
  { value: "latest_date", label: "最も遅い日付", group: "日付" },
  { value: "checked", label: "チェック済みの数", group: "チェックボックス" },
  { value: "unchecked", label: "未チェックの数", group: "チェックボックス" },
  { value: "percent_checked", label: "チェック済みの割合", group: "チェックボックス" },
];

export const STATUS_GROUPS: { value: "todo" | "in_progress" | "done"; label: string }[] = [
  { value: "todo", label: "未着手" },
  { value: "in_progress", label: "進行中" },
  { value: "done", label: "完了" },
];

export const COLOR_LABELS: Record<string, string> = {
  default: "デフォルト",
  gray: "グレー",
  brown: "ブラウン",
  orange: "オレンジ",
  yellow: "イエロー",
  green: "グリーン",
  blue: "ブルー",
  purple: "パープル",
  pink: "ピンク",
  red: "レッド",
};

/** 新規プロパティのデフォルト名 */
export function defaultPropName(type: PropertyType, existing: DbProperty[]): string {
  const base = propMeta(type).label;
  const names = new Set(existing.map((p) => p.name));
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
}
