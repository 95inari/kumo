import type { Env } from "../env";

/** 管理画面で変える設定（app_settings）。値は JSON */
export async function getSetting<T>(env: Env, key: string, fallback: T): Promise<T> {
  const raw = await env.DB.prepare("SELECT value FROM app_settings WHERE key = ?").bind(key).first<string>("value");
  if (raw == null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function setSetting(env: Env, key: string, value: unknown, userId: string | null): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO app_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at",
  )
    .bind(key, JSON.stringify(value), userId, Date.now())
    .run();
}
