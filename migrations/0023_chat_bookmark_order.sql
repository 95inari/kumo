ALTER TABLE chat_bookmarks ADD COLUMN position INTEGER NOT NULL DEFAULT 0;

WITH ordered AS MATERIALIZED (
  SELECT page_id, id, row_number() OVER (PARTITION BY page_id, folder_id ORDER BY created_at, id) AS position
  FROM chat_bookmarks
)
UPDATE chat_bookmarks AS bookmark SET position = ordered.position
FROM ordered WHERE ordered.page_id = bookmark.page_id AND ordered.id = bookmark.id;

DROP INDEX chat_bookmarks_folder;
CREATE INDEX chat_bookmarks_order ON chat_bookmarks(page_id, folder_id, position, id);
