import type { DocRoom } from "./do/DocRoom";
import type { BoardRoom } from "./do/BoardRoom";
import type { WorkspaceHub } from "./do/WorkspaceHub";
import type { User, Access } from "../shared/types";

export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  DocRoom: DurableObjectNamespace<DocRoom>;
  BoardRoom: DurableObjectNamespace<BoardRoom>;
  WorkspaceHub: DurableObjectNamespace<WorkspaceHub>;
  APP_URL?: string;
  ALLOWED_DOMAINS?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  BOOTSTRAP_ADMIN_EMAILS?: string;
  DEV_LOGIN?: string;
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
  };
};

/** Worker から Durable Object に渡すヘッダー */
export const H_USER = "x-kumo-user";
export const H_ACCESS = "x-kumo-access";
export const H_SESSION = "x-kumo-session";
/** 公開リンク経由の接続のとき、そのリンクのトークン（公開が止められたら接続を切るため） */
export const H_SHARE = "x-kumo-share";
export type { Access };
