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
import { t } from "../lib/i18n";

export interface PropTypeMeta {
  type: PropertyType;
  label: string;
  icon: LucideIcon;
  /** 値を直接編集できない（計算・自動） */
  computed?: boolean;
}

export const PROP_TYPES: PropTypeMeta[] = [
  { type: "text", label: t("テキスト"), icon: TextAlignStart },
  { type: "number", label: t("数値"), icon: Hash },
  { type: "select", label: t("セレクト"), icon: CircleChevronDown },
  { type: "multi_select", label: t("マルチセレクト"), icon: Tags },
  { type: "status", label: t("ステータス"), icon: CircleDot },
  { type: "date", label: t("日付"), icon: Calendar },
  { type: "person", label: t("ユーザー::プロパティ"), icon: Users },
  { type: "files", label: t("ファイル&メディア"), icon: Paperclip },
  { type: "checkbox", label: t("チェックボックス"), icon: SquareCheckBig },
  { type: "url", label: "URL", icon: Link },
  { type: "email", label: t("メール"), icon: AtSign },
  { type: "phone", label: t("電話"), icon: Phone },
  { type: "formula", label: t("数式"), icon: SquareFunction, computed: true },
  { type: "relation", label: t("リレーション"), icon: ArrowUpRight },
  { type: "rollup", label: t("ロールアップ"), icon: Search, computed: true },
  { type: "created_time", label: t("作成日時"), icon: Clock, computed: true },
  { type: "created_by", label: t("作成者"), icon: User, computed: true },
  { type: "last_edited_time", label: t("最終更新日時"), icon: Clock, computed: true },
  { type: "last_edited_by", label: t("最終更新者"), icon: UserPen, computed: true },
  { type: "char_count", label: t("文字数"), icon: Hash, computed: true },
];

const TITLE_META: PropTypeMeta = { type: "title", label: t("タイトル"), icon: Type };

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
  { type: "table", label: t("テーブル"), icon: Table, description: t("行と列でデータを一覧") },
  { type: "board", label: t("ボード::ビュー"), icon: Columns3, description: t("カンバン形式でグループ分け") },
  { type: "list", label: t("リスト"), icon: List, description: t("シンプルな一覧") },
  { type: "gallery", label: t("ギャラリー"), icon: LayoutGrid, description: t("画像付きのカード") },
  { type: "calendar", label: t("カレンダー"), icon: CalendarDays, description: t("日付ごとに月表示") },
  { type: "timeline", label: t("タイムライン"), icon: ChartGantt, description: t("期間・マイルストーンをガントチャートで") },
  { type: "flow", label: t("フロー"), icon: GitFork, description: t("リレーションをつないで分岐図に") },
];

export const viewMeta = (type: ViewType) => VIEW_TYPES.find((v) => v.type === type) ?? VIEW_TYPES[0];

export function ViewIcon({ type, size = 14, className }: { type: ViewType; size?: number; className?: string }) {
  const Icon = viewMeta(type).icon;
  return <Icon size={size} className={className ?? "shrink-0"} strokeWidth={1.8} />;
}

export const NUMBER_FORMATS: { value: NonNullable<PropertyConfig["numberFormat"]>; label: string }[] = [
  { value: "number", label: t("数値") },
  { value: "comma", label: t("カンマ区切り") },
  { value: "percent", label: t("パーセント") },
  { value: "yen", label: t("円 (¥)") },
  { value: "dollar", label: t("ドル ($)") },
];

export const ROLLUP_FUNCTIONS: { value: NonNullable<PropertyConfig["rollupFunction"]>; label: string; group: string }[] = [
  { value: "show_original", label: t("元の値を表示"), group: t("表示") },
  { value: "count", label: t("すべてカウント"), group: t("カウント") },
  { value: "count_values", label: t("値の数"), group: t("カウント") },
  { value: "count_unique", label: t("一意の値の数"), group: t("カウント") },
  { value: "count_empty", label: t("空の数"), group: t("カウント") },
  { value: "count_not_empty", label: t("空でない数"), group: t("カウント") },
  { value: "percent_empty", label: t("空の割合"), group: t("割合") },
  { value: "percent_not_empty", label: t("空でない割合"), group: t("割合") },
  { value: "sum", label: t("合計"), group: t("数値") },
  { value: "average", label: t("平均"), group: t("数値") },
  { value: "median", label: t("中央値"), group: t("数値") },
  { value: "min", label: t("最小"), group: t("数値") },
  { value: "max", label: t("最大"), group: t("数値") },
  { value: "range", label: t("範囲"), group: t("数値") },
  { value: "earliest_date", label: t("最も早い日付"), group: t("日付") },
  { value: "latest_date", label: t("最も遅い日付"), group: t("日付") },
  { value: "checked", label: t("チェック済みの数"), group: t("チェックボックス") },
  { value: "unchecked", label: t("未チェックの数"), group: t("チェックボックス") },
  { value: "percent_checked", label: t("チェック済みの割合"), group: t("チェックボックス") },
];

export const STATUS_GROUPS: { value: "todo" | "in_progress" | "done"; label: string }[] = [
  { value: "todo", label: t("未着手") },
  { value: "in_progress", label: t("進行中") },
  { value: "done", label: t("完了") },
];

export const COLOR_LABELS: Record<string, string> = {
  default: t("デフォルト"),
  gray: t("グレー"),
  brown: t("ブラウン"),
  orange: t("オレンジ"),
  yellow: t("イエロー"),
  green: t("グリーン"),
  blue: t("ブルー"),
  purple: t("パープル"),
  pink: t("ピンク"),
  red: t("レッド"),
};

/** 新規プロパティのデフォルト名 */
export function defaultPropName(type: PropertyType, existing: DbProperty[]): string {
  const base = propMeta(type).label;
  const names = new Set(existing.map((p) => p.name));
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
}
