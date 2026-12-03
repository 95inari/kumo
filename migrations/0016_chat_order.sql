-- ===== チャットの一覧の並び順（人ごと） =====
-- position: チャット画面のサイドバーで、ドラッグで並べた順（NULL なら名前順）
ALTER TABLE chat_members ADD COLUMN position INTEGER;
