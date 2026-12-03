/** ナレッジの自動まとめの設定と、まとめる元（knowledge_sources） */
export interface KnowledgeSource {
  id: string;
  kind: "chat" | "slack" | "meet";
  ref: string;
  label: string;
  database_id: string;
  task_database_id: string | null;
  mode: "threads" | "flagged" | "all";
  owner_id: string;
  cursor: string | null;
  enabled: number;
  last_run_at: number | null;
  last_error: string | null;
  created_at: number;
}

export interface KnowledgeSettings {
  /** まとめる AI: external = Muse など AI 連携（MCP）でつないだ AI が knowledge_backlog を読んで書く / builtin = Kumo が Claude API でまとめる */
  summarizer: "external" | "builtin";
  /** builtin のとき、毎日決まった時刻にまとめる */
  enabled: boolean;
  /** Claude のモデル */
  model: string;
  /** 毎日この時刻（timezone での時）にまとめる */
  hour: number;
  timezone: string;
  /** flagged のときの目印のリアクション（Kumo のチャンネルは絵文字、Slack は絵文字の名前を settings.slack.reaction から） */
  emoji: string;
  /** Kumo の URL（定期実行ではリクエストが無いので、設定したときの URL を覚えておく） */
  origin: string;
}

export const KNOWLEDGE_MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"] as const;
