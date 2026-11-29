-- ユーザーごとの画面の言語とタイムゾーン（ブラウザから送られる）。
-- 通知の文面の言語と、期限の「今日」の区切り・毎朝の通知の時刻に使う。未設定のユーザーは DEFAULT_LOCALE / DEFAULT_TIMEZONE。
ALTER TABLE users ADD COLUMN locale TEXT;
ALTER TABLE users ADD COLUMN timezone TEXT;
