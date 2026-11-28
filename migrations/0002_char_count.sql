-- シナリオなどの文字数（DocRoom が保存時に更新）
ALTER TABLE pages ADD COLUMN char_count INTEGER NOT NULL DEFAULT 0;
