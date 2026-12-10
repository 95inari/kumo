-- チャンネル共有のブックマーク。スレッド番号がない項目はフォルダ。
CREATE TABLE chat_bookmarks (
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  folder_id TEXT,
  root_seq INTEGER,
  reply_seq INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (page_id, id),
  FOREIGN KEY (page_id, folder_id) REFERENCES chat_bookmarks(page_id, id),
  CHECK (root_seq IS NOT NULL OR (folder_id IS NULL AND reply_seq IS NULL))
);
CREATE INDEX chat_bookmarks_folder ON chat_bookmarks(page_id, folder_id);
