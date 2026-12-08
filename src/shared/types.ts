/** guest = 外部ゲスト（招待されたチャンネルだけ。許可リストではなく招待で決まる） */
export type Role = "admin" | "member" | "guest";
/** chat = チャンネル（Slack 風のチャット。本文は ChatRoom に保存） */
export type PageType = "doc" | "board" | "database" | "chat";
/** none < view < edit < full（full = 共有設定を変更できる） */
export type Access = "none" | "view" | "edit" | "full";

export const ACCESS_RANK: Record<Access, number> = { none: 0, view: 1, edit: 2, full: 3 };
export const atLeast = (a: Access, b: Access) => ACCESS_RANK[a] >= ACCESS_RANK[b];

export interface User {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  role: Role;
  color: string;
  /** 画面の言語（未設定なら null） */
  locale?: string | null;
  /** タイムゾーン（IANA 名。未設定なら null） */
  timezone?: string | null;
}

export const USER_GROUP_NAME_LIMIT = 60;

export interface UserGroup {
  id: string;
  name: string;
  memberIds: string[];
}

export interface PageSummary {
  id: string;
  parentId: string | null;
  databaseId: string | null;
  type: PageType;
  title: string;
  icon: string | null;
  sortKey: string;
  isTemplate: boolean;
  access: Access;
  updatedAt: number;
}

export interface Page extends PageSummary {
  /** ダイレクトメッセージ */
  dm?: boolean;
  cover: string | null;
  properties: Record<string, unknown>;
  fullWidth: boolean;
  restricted: boolean;
  defaultAccess: Access;
  shareToken: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: number;
  archivedAt: number | null;
}

export interface PagePermission {
  email: string;
  access: Access;
}

export interface AllowedEmail {
  email: string;
  role: Role;
  addedBy: string | null;
  createdAt: number;
  user: User | null;
  lastLoginAt: number | null;
}

export interface AllowedDomain {
  domain: string;
  role: Role;
  createdAt: number;
}

export interface SearchResult {
  id: string;
  title: string;
  icon: string | null;
  type: PageType;
  snippet: string;
  /** ページの中の場所（チャンネルのメッセージ番号など） */
  anchor?: string;
  /** ダイレクトメッセージ */
  dm?: boolean;
}

export interface Notification {
  id: string;
  kind: "mention" | "comment" | "share" | "due" | "security" | "reply" | "knowledge";
  pageId: string | null;
  /** ページの中の場所（チャンネルのメッセージ番号など） */
  anchor: string | null;
  pageTitle: string | null;
  actor: User | null;
  body: string;
  readAt: number | null;
  createdAt: number;
}

/** WorkspaceHub から配信されるイベント */
export type HubEvent =
  | { type: "pages"; ids?: string[] }
  | { type: "database"; databaseId: string }
  | { type: "notifications"; userId?: string }
  | { type: "presence"; viewers: Record<string, string[]> } // pageId -> userIds
  /** チャンネルに新しいメッセージ（サイドバーの未読表示用。本文は含めない。parent はスレッドの返信） */
  | { type: "chat"; pageId: string; seq: number; userId: string; parent?: number | null }
  /** 自分のチャットの一覧が変わった（ほかの端末で読んだ・招待された・外された など） */
  | { type: "chat-sync"; pageId: string; membershipChanged?: boolean }
  /** 自分あての通知（メンション・DM・スレッドの返信。画面が端末の通知やトーストで知らせる） */
  | { type: "notice"; title: string; body: string; url: string; tag: string }
  | { type: "users" };

// ===== データベース =====
export type PropertyType =
  | "title"
  | "text"
  | "number"
  | "select"
  | "multi_select"
  | "status"
  | "date"
  | "checkbox"
  | "url"
  | "email"
  | "phone"
  | "person"
  | "files"
  | "relation"
  | "rollup"
  | "formula"
  | "created_time"
  | "created_by"
  | "last_edited_time"
  | "last_edited_by"
  /** シナリオ等の本文の文字数（自動計算） */
  | "char_count";

export interface SelectOption {
  id: string;
  name: string;
  color: string;
  /** status 型のグループ */
  group?: "todo" | "in_progress" | "done";
}

export interface PropertyConfig {
  options?: SelectOption[];
  numberFormat?: "number" | "comma" | "percent" | "yen" | "dollar";
  dateIncludeTime?: boolean;
  /** relation: 関連先データベース */
  relationDatabaseId?: string;
  /** rollup */
  rollupRelationPropertyId?: string;
  rollupTargetPropertyId?: string;
  rollupFunction?:
    | "show_original"
    | "count"
    | "count_values"
    | "count_unique"
    | "count_empty"
    | "count_not_empty"
    | "percent_empty"
    | "percent_not_empty"
    | "sum"
    | "average"
    | "median"
    | "min"
    | "max"
    | "range"
    | "earliest_date"
    | "latest_date"
    | "checked"
    | "unchecked"
    | "percent_checked";
  /** formula */
  expression?: string;
}

export interface DbProperty {
  id: string;
  databaseId: string;
  name: string;
  type: PropertyType;
  config: PropertyConfig;
  sortKey: string;
}

export type FilterOperator =
  | "equals"
  | "not_equals"
  | "contains"
  | "not_contains"
  | "starts_with"
  | "ends_with"
  | "is_empty"
  | "is_not_empty"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "before"
  | "after"
  | "on_or_before"
  | "on_or_after"
  | "is_checked"
  | "is_not_checked";

export interface ViewFilter {
  id: string;
  propertyId: string;
  operator: FilterOperator;
  value?: unknown;
}

export interface ViewSort {
  propertyId: string;
  direction: "asc" | "desc";
}

export type ViewType = "table" | "board" | "list" | "gallery" | "calendar" | "timeline" | "flow";

export interface ViewConfig {
  filters?: ViewFilter[];
  filterMode?: "and" | "or";
  sorts?: ViewSort[];
  groupBy?: string | null;
  /** 表示するプロパティ（未指定なら全部） */
  visibleProperties?: string[];
  hiddenProperties?: string[];
  propertyOrder?: string[];
  columnWidths?: Record<string, number>;
  /** gallery のカード画像: 'cover' | 'none' | files プロパティID */
  cardPreview?: string;
  cardSize?: "small" | "medium" | "large";
  /** calendar の日付プロパティ */
  calendarBy?: string;
  hideEmptyGroups?: boolean;
  wrapCells?: boolean;
  // ---- タイムライン（ガント） ----
  /** 期間に使う日付プロパティ（開始〜終了） */
  timelineBy?: string | null;
  timelineZoom?: "day" | "week" | "month" | "quarter";
  /** 依存関係（前提タスク）に使うリレーションプロパティ */
  timelineDependency?: string | null;
  /** 左側に表示するプロパティ */
  timelineColumns?: string[];
  // ---- フロー（分岐図） ----
  /** 矢印に使うリレーション（自分自身のDBへのリレーション） */
  flowEdgeProperty?: string | null;
  /** ノードの手動配置 */
  nodePositions?: Record<string, { x: number; y: number }>;
  /** ノードに表示するプロパティ */
  flowCardProperties?: string[];
}

export interface DbView {
  id: string;
  databaseId: string;
  name: string;
  type: ViewType;
  config: ViewConfig;
  sortKey: string;
}

export interface DbRow {
  id: string;
  title: string;
  icon: string | null;
  cover: string | null;
  sortKey: string;
  properties: Record<string, unknown>;
  createdAt: number;
  createdBy: string | null;
  updatedAt: number;
  updatedBy: string | null;
  /** 本文の文字数（DocRoom が保存時に更新） */
  charCount?: number;
}

export interface DatabaseData {
  database: Page;
  properties: DbProperty[];
  views: DbView[];
  rows: DbRow[];
}

// ===== アクセスの足跡・ブロック =====
export type AccessEvent =
  | "login"
  | "login_denied"
  | "login_failed"
  | "logout"
  | "blocked"
  | "session_revoked"
  | "block_added"
  | "block_removed"
  | "guest_invited"
  | "guest_joined"
  | "guest_removed"
  | "invite_revoked";

export interface AccessLog {
  id: string;
  userId: string | null;
  email: string | null;
  user: User | null;
  sessionId: string | null;
  deviceId: string | null;
  event: AccessEvent;
  ip: string | null;
  country: string | null;
  region: string | null;
  city: string | null;
  asn: number | null;
  asOrg: string | null;
  userAgent: string | null;
  detail: string | null;
  createdAt: number;
  /** 管理画面で目立たせる理由（新しい国・失敗の多発など） */
  flags?: string[];
}

export interface ActiveSession {
  id: string;
  user: User | null;
  ip: string | null;
  country: string | null;
  city: string | null;
  deviceId: string | null;
  userAgent: string | null;
  createdAt: number;
  lastSeenAt: number | null;
  expiresAt: number;
  current: boolean;
}

export type BlockKind = "ip" | "device" | "country";

export interface BlockRule {
  id: string;
  kind: BlockKind;
  value: string;
  reason: string;
  createdBy: User | null;
  createdAt: number;
  expiresAt: number | null;
  /** 直近のブロック回数 */
  hits?: number;
}

export interface SecuritySummary {
  activeSessions: number;
  logins24h: number;
  denied24h: number;
  blocked24h: number;
  activeBlocks: number;
}
