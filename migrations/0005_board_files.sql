-- ボードの画像（R2）の後片付け用
--
-- board_uploads: ボードから R2 にアップロードした画像。消してよいのはここにある画像だけ
--   （ドキュメントやデータベースの添付ファイル、この仕組みより前にアップロードした画像は消さない）
-- board_files: 各ボードが使っている画像（版の履歴の分も含む）。複製したボードは同じ画像を指すので、
--   使われなくなった画像を消す前に、ほかのボードがまだ使っていないかをここで確かめる
CREATE TABLE board_uploads (
  url TEXT PRIMARY KEY,
  page_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE board_files (
  url TEXT NOT NULL,
  page_id TEXT NOT NULL,
  PRIMARY KEY (url, page_id)
);
CREATE INDEX board_files_page ON board_files(page_id);
