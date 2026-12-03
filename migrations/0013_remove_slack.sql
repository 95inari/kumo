-- ===== Slack 連携をやめる（Kumo の中のチャットに置き換えた） =====
-- Slack をまとめる元にした設定（もう読めない）・Slack の設定・Slack のユーザーの対応を消す。
-- Slack から入れたデータベースの行とその出典（captures の source_kind = 'slack'）、まとめの実行の記録はそのまま残す。
DELETE FROM knowledge_sources WHERE kind = 'slack';
DELETE FROM app_settings WHERE key = 'slack';
DROP TABLE IF EXISTS slack_users;
