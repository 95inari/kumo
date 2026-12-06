import type { DocRoom } from "./do/DocRoom";
import type { BoardRoom } from "./do/BoardRoom";
import type { WorkspaceHub } from "./do/WorkspaceHub";
import type { ChatRoom } from "./do/ChatRoom";
import type { WorkspaceData } from "./do/WorkspaceData";
import type { User, Access } from "../shared/types";
import type { Locale, Translate } from "../shared/i18n";

export interface Env {
  DB: Pick<D1Database, "prepare" | "batch">;
  WorkspaceData: DurableObjectNamespace<WorkspaceData>;
  ASSETS?: Fetcher;
  OAUTH_KV: KVNamespace;
  FILES: R2Bucket;
  DocRoom: DurableObjectNamespace<DocRoom>;
  BoardRoom: DurableObjectNamespace<BoardRoom>;
  WorkspaceHub: DurableObjectNamespace<WorkspaceHub>;
  ChatRoom: DurableObjectNamespace<ChatRoom>;
  workspaceId?: string;
  root?: Env;
  APP_URL?: string;
  TEAM_NAME?: string;
  ALLOWED_DOMAINS?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  BOOTSTRAP_ADMIN_EMAILS?: string;
  DEV_LOGIN?: string;
  /** 言語がまだ分からないユーザーへの通知の言語（例: ja。空なら英語） */
  DEFAULT_LOCALE?: string;
  /** タイムゾーンがまだ分からないユーザーの「今日」の区切り・通知の時刻（例: Asia/Tokyo。空なら UTC） */
  DEFAULT_TIMEZONE?: string;
  /** "true" でデモモード（ゲストで入れて、毎時見本に戻る。src/worker/demo.ts） */
  DEMO_MODE?: string;
  /** ナレッジの自動まとめ（任意）: Anthropic の API キー（src/worker/knowledge） */
  ANTHROPIC_API_KEY?: string;
  /** "fake" にすると API を呼ばずに決まった結果を返す（ローカルのテスト用） */
  KNOWLEDGE_LLM?: string;
}

export interface SessionInfo {
  user: User;
  sessionId: string;
}

export type AppEnv = {
  Bindings: Env;
  Variables: {
    session: SessionInfo;
    user: User;
    /** このリクエストの画面の言語 */
    locale: Locale;
    /** このリクエストの言語に訳す関数（src/worker/i18n.ts） */
    t: Translate;
  };
};

/** Worker から Durable Object に渡すヘッダー */
export const H_USER = "x-kumo-user";
export const H_ACCESS = "x-kumo-access";
export const H_SESSION = "x-kumo-session";
/** 公開リンク経由の接続のとき、そのリンクのトークン（公開が止められたら接続を切るため） */
export const H_SHARE = "x-kumo-share";
export type { Access };
