# Kumo — Notion + Miro 風ワークスペース（Cloudflare 版）

日本語 | [English](README.en.md) | [Kumo の使い方](docs/kumo-guide.md)

ブロックエディタ（Notion 風）とホワイトボード（Miro 風）を、Cloudflare Workers だけで動かすチーム向けアプリです。自分の Cloudflare アカウントに立てて使います。少人数なら無料枠のままで動きます。

画面は日本語・English・简体中文・繁體中文・한국어・Español・Français・Deutsch・Português (Brasil) に対応しています（[言語とタイムゾーン](#言語とタイムゾーン)）。

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/95inari/kumo)

**デモ**: https://kumo-demo.95inari.workers.dev （「ゲストとして試す」でログインなしで触れます。だれでも見られて、1時間ごとに最初の状態に戻ります）

![ドキュメント（ほかの人のカーソルと、埋め込んだタイムライン）](docs/images/screenshot-doc.png)

| ボード（Excalidraw とノードパレット） | データベース（カンバン） |
|---|---|
| ![ボード](docs/images/screenshot-board.png) | ![データベース](docs/images/screenshot-database.png) |

## できること

| 分類 | 機能 |
|---|---|
| ログイン | Google ログイン / 管理者が登録したメールアドレスだけ入れる許可制 / ドメイン単位の許可 / 削除すると即ログアウト |
| ページ | 階層ツリー（ドラッグで並べ替え・入れ子）/ アイコン・カバー / お気に入り / 最近見たページ / 複製（子ページごと）/ 移動 / ゴミ箱（復元・完全削除）/ テンプレート / 全幅表示 / ダークモード / スマホ表示 |
| ドキュメント | スラッシュメニュー、見出し・リスト・ToDo・トグル・コード・表・引用・画像・動画・ファイル、コールアウト、目次、サブページ、ページへのリンク、ボード/データベースの埋め込み、@メンション（ユーザー・ページ）、Markdown 入出力 |
| 共同編集 | 同時編集（Yjs）、他の人のカーソル表示、閲覧中のメンバー表示、コメント（スレッド・返信・解決）、ページ履歴（自動スナップショット・名前付き版・比較・復元） |
| ボード | Excalidraw（MIT ライセンス）による無限キャンバス（図形・矢印・手書き・テキスト・画像・フレーム、付箋はパレットの「メモ」）、複数人の同時編集とカーソル、ドキュメントへの埋め込み |
| データベース | テーブル / ボード（カンバン）/ リスト / ギャラリー / カレンダー、各種プロパティ（セレクト・ステータス・日付・人・ファイル・リレーション・ロールアップ・数式 など）、フィルター・並べ替え・グループ |
| 検索・通知 | 全文検索（本文・ボード上のテキスト、日本語の部分一致）/ バックリンク / 受信トレイ（メンション・コメント・共有の通知） |
| 権限・共有 | ページ単位のアクセス制限（全員 / 個別ユーザーに フル・編集・閲覧・なし、子ページに継承）/ Web 公開リンク（ログイン不要・閲覧のみ） |
| 取り込み | Notion の書き出し（「Markdown と CSV」の ZIP）から、ページの階層・本文・データベース・画像をまとめて取り込み（[詳しく](#notion-から取り込む)） |
| チャンネル | Slack 風のチャット（スレッド・リアクション・@メンション・ファイル・未読・検索）。サイドバーの「＋」→「チャンネル」（[詳しく](#チャンネルとデータベースに入れる)） |
| データベースに入れる | ドキュメントやチャンネルで文章を選び、データベースの行・項目（日付・選択肢・人・数値など）にそのまま入れる。出典のリンクつき・取り消しできる |
| Slack 連携 | Slack のメッセージを「…」→「Kumo に入れる」や 📝 リアクションで Kumo のデータベースへ（[詳しく](#slack-と連携する)） |
| ナレッジの自動まとめ | Slack・チャンネル・Google Meet の会議メモ（Gemini によるメモ）から、決定事項・手順・FAQ などを Muse（または Claude API）がまとめてナレッジベースへ（[詳しく](#ナレッジの自動まとめ)） |

## ゲーム開発向けの機能

| 機能 | 使い方 |
|---|---|
| ゲーム開発プロジェクト | ホームの「ゲーム開発プロジェクトを作成」（またはサイドバーの「＋」）から、マイルストーン・タスク・スプリント・バグ・アセット・キャラクター・シナリオ・GDD・アイデアボードをサンプル入りで一括作成 |
| タイムライン（ガント） | データベースのビューに「タイムライン」を追加。期間バーのドラッグで日程変更、端をドラッグで期間変更、◆はマイルストーン、「前提タスク」リレーションで依存関係の矢印 |
| マイタスク | サイドバーの「マイタスク」。自分が担当のタスクを 期限切れ／今日／明日／今週／来週以降 で一覧。毎朝 8:00（各自のタイムゾーン）に期限の通知が受信トレイに届く |
| 台本（シナリオ） | シーンのページで `/セリフ` `/ト書き` `/選択肢`。Enter で次のセリフ（話者は交互）、Tab で話者を切り替え |
| 分岐フロー | シナリオ DB の「分岐フロー」ビュー。「次のシーン」リレーションや選択肢ブロックが矢印になる。ノードのドラッグで配置、ハンドルのドラッグで接続 |
| 台本の書き出し | ページ／データベースの「…」→「台本を書き出し」（CSV・JSON。Excel やゲームエンジン向け）、「話者ごとの台本」でボイス収録用にキャラ別のセリフだけを書き出し |
| Google ドライブなどの埋め込み | ドキュメント・スプレッドシート・スライド・フォーム・ドライブのファイル／フォルダ・YouTube・Figma・Miro のリンクを空の行に貼り付けると埋め込み表示（`/埋め込み` でも可）。Google のファイルは、見る人がブラウザで Google にログインしていて閲覧権限がある場合に表示されます |
| 機能図（ノード） | ボードの右のパレットから「機能・処理・分岐・状態・開始/終了・入力・データ・UI・イベント・メモ」のノードを置く。選択中のノードの＋（または Tab＝右・Shift+Tab＝下・Alt/⌥+矢印）で矢印つきの次のノードを追加。矢印を選ぶと「はい／いいえ／成功／失敗」のラベルをワンクリックで付けられる。「整列 →／↓」で自動レイアウト、「テンプレート」でコアループ・ステートマシン・画面遷移・システム相関図・機能分解・クエストフローを挿入 |

## アクセスの足跡とブロック（管理者）

サイドバーの「管理（ユーザー・足跡）」から使えます。

| タブ | できること |
|---|---|
| 足跡 | ログイン・ログアウト・未登録アカウントの試行・失敗・ブロックされたアクセスを、日時・ユーザー・場所（国/都市）・IP・回線・端末（ブラウザ/OS）つきで一覧。初めての国からのログインやプログラムからのアクセスは赤く表示。各行の「…」から IP・回線の範囲・端末・国をブロック、ログインを切断 |
| 端末 | いまログイン中の端末をユーザーごとに表示（最終アクセス・場所・IP）。個別にログアウトさせる、全端末からログアウトさせる、端末/IP をブロック |
| ブロック | IP（`203.0.113.0/24` のような範囲も可）・端末・国のブロックを追加、期限（1時間〜30日・無期限）を指定、解除。直近7日に何回遮断したかも表示 |

- ブロックすると、該当する端末・IP でログイン中の人はその場で切断されます（リアルタイム接続も1分以内に切れます）。
- 初めての国からのログインと、未登録アカウントのログイン試行は、管理者の受信トレイに通知されます。
- 自分が今使っている IP・端末・国はブロックできません（締め出し防止）。万一管理者が入れなくなったら `npx wrangler d1 execute DB --remote --command "DELETE FROM blocks"` ですべて解除できます。
- **料金はかかりません**：IP・国・都市・回線は Cloudflare がリクエストに無料で付ける情報を使い、保存は D1（無料枠: 1日10万回の書き込み）だけ。記録するのはログイン・ログアウト・ブロックなどの出来事と、ログイン中の端末の最終アクセス（5分に1回まで）だけなので、チームで使う規模なら無料枠に十分収まります。足跡は90日で自動削除されます。

## ChatGPT・Claude・Gemini・Muse と連携する

Kumo の左上にある自分の名前 → **AI 連携** で MCP URL をコピーします。接続すると、たとえば Claude で「企画Aの下にこの会話の議事録を保存して、決まった作業を担当者と期限つきでタスクDBに登録して」と頼み、後から ChatGPT や Gemini で同じタスクを検索・更新できます。タスクDBも会話から新規作成できます。

- **ChatGPT** は Web 版のプラグイン設定からカスタム MCP サーバーを追加し、MCP URL と OAuth を指定します。利用できる操作は契約とワークスペース設定によります。[OpenAI の接続手順](https://developers.openai.com/api/docs/guides/custom-mcp-server)
- **Claude** は「カスタマイズ → コネクタ」からカスタムコネクタに MCP URL を追加します。[Claude の接続手順](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)
- **Gemini アプリ** は対応地域・アカウントで、Web 版の「Connected Apps」から MCP URL を登録できます。日本からは Gemini API を使う方法があります。[Gemini アプリの利用条件](https://support.google.com/gemini/answer/17209137?hl=ja)
- **Meta Muse** は、Kumo の「AI 連携」で「Muse のチャットに貼る接続文をコピー」を押し、Muse のチャットに貼り付けます。Muse が表示した接続ボタンから Kumo にログインします。[Muse のカスタムコネクタ](https://www.meta.com/en-gb/help/superintelligence/1687253048996149/)

OAuth の同意画面で Kumo のアカウント・接続先を確認します。議事録やタスクを保存するには **ページの作成・編集も許可する** にチェックします。接続後もユーザーのページ権限が操作ごとに適用されます。接続は **AI 連携 → 接続済みのアプリ** で取り消せます。

OAuth では PKCE で認可コードを保護し、個人用 API トークンは照合用ハッシュを保存します。[AI 連携のセキュリティ](docs/kumo-guide.md#ai-連携のセキュリティ)

### Gemini API

「AI 連携」で個人用 API トークンを発行します。次は Google Gen AI SDK（Python）の例です。`KUMO_MCP_URL` と `KUMO_MCP_TOKEN` に上で取得した値、`GEMINI_API_KEY` に Google の API キー、`GEMINI_MODEL` にリモート MCP 対応モデルの ID を設定してください。[Google の API 仕様](https://ai.google.dev/gemini-api/docs/function-calling#mcp)

```python
import os
from google import genai

response = genai.Client(api_key=os.environ["GEMINI_API_KEY"]).interactions.create(
    model=os.environ["GEMINI_MODEL"],
    input="Kumoで「企画A」を検索し、議事録の決定事項をまとめて",
    tools=[{
        "type": "mcp_server", "name": "kumo", "url": os.environ["KUMO_MCP_URL"],
        "headers": {"Authorization": "Bearer " + os.environ["KUMO_MCP_TOKEN"]},
    }],
)
print(response)
```

既存の環境は通常の更新手順で D1 マイグレーション `0007_mcp_tokens.sql` と KV バインディング `OAUTH_KV` を反映します。OAuth では公開 HTTPS の `/mcp` を使います。個人用トークンの有効期間は30日です。

## チャンネルとデータベースに入れる

サイドバーの「＋」→ **チャンネル（チャット）** で、Slack のようなチャンネルを作れます。メッセージ・スレッド・リアクション・@メンション（受信トレイに届く）・ファイルの添付・未読の表示・検索（⌘K）に対応しています。ページと同じように、置いた場所の権限が効きます（Web 公開では表示されません）。

文章をデータベースに入れるには、次のどちらかで「データベースに入れる」を開きます。

- **チャンネル**: メッセージの一部を選ぶと出るボタン、またはメッセージのメニューの 🗄
- **ドキュメント**: 文章を選んだときの書式ツールバーの 🗄

保存先のデータベース・行（新しい行 / 既存の行）・項目を選ぶと、プレビューを見ながら入れられます。「12/5」「来週金曜」は日付に、「1.5万円」は数値に、選択肢は名前で照合（無ければ追加）、「@名前」は人になります。新しい行には選んだ文章が引用と出典のリンクつきで入り、行の「出典」から元の場所へ戻れます。入れた直後なら「取り消す」で戻せます。よく使う保存先は登録しておけば 1 クリックで選べます（「全員で使う」にすると Slack の 📝 の保存先にも使えます）。

## Slack と連携する

Slack のメッセージを Kumo のデータベースに入れられます。Slack はアプリに選択範囲を渡さないため、メッセージ全体を入力欄に入れて、残したい部分だけ残してもらう形です。

1. **管理 → 連携 → Slack アプリを作る** を押し、自分の Slack ワークスペースにアプリを作ります（URL と権限は設定済みで開きます）。
2. ワークスペースにインストールし、Bot トークン（`xoxb-`）と Signing Secret を Worker のシークレットに入れます。
   ```bash
   npx wrangler secret put SLACK_BOT_TOKEN
   npx wrangler secret put SLACK_SIGNING_SECRET
   ```
3. Slack のメッセージの「…」→ **Kumo に入れる** で、保存先・行・項目を選んで入れます。
4. （任意）管理 → 連携 で「リアクションで入れる」の保存先を決めると、📝（`:memo:`）を付けたメッセージがその保存先に入ります。そのチャンネルには `/invite @Kumo` でアプリを追加してください。

Slack のユーザーと Kumo のユーザーはメールアドレスで結びつけます（Kumo に招待されている人だけが使えます）。権限はその人の Kumo の権限で判定します。このアプリは Kumo ごとに各自のワークスペースで作る社内アプリで、組織外に配布するアプリ向けの Slack の制限は受けません。

## ナレッジの自動まとめ

チャンネル・Slack のチャンネル・Google Meet の会議メモの会話から、決定事項・手順やノウハウ・FAQ・仕様・トラブル対応・用語を AI が取り出し、ナレッジベースに **要確認** の状態で入れます。根拠の発言は引用し、元へのリンクと「出典」を付けます。同じ話題の記事があれば追記します。

まず **管理 → 連携 → ナレッジの自動まとめ** で「まとめる元」を追加します（入れる先のナレッジベースはその場で作れます）。拾い方は、元ごとに「返信のあるスレッド」「目印のリアクション（📝）を付けたもの」「すべて」から選べます。会議メモの「次のステップ」は、決めたタスクのデータベースに入れられます。

まとめる AI は次の 2 通りから選べます。

- **Muse など、AI 連携でつないだ AI（既定・API キー不要）**: Kumo が会話を集めて「まとめ待ち」にし、Muse の定期タスクが MCP の `knowledge_backlog` で受け取って記事を書き、`finish_knowledge_batch` で終えます。
  1. まとめる元を追加した人のアカウントで、Muse を Kumo につなぎます（**AI 連携 → Muse のチャットに貼る接続文をコピー**。認証で「ページの作成・編集も許可する」にチェック）。
  2. **Muse に送る文をコピー**（管理画面か AI 連携にあります）を Muse に送ると、毎日決めた時刻に繰り返すタスクになります。同じ文は Claude や ChatGPT の定期実行でも使えます。
- **Kumo の中で Claude API を使う**: API キーを入れ、「毎日まとめる」と時刻・モデル（既定は `claude-opus-5-5`）を決めて保存します。料金は Anthropic から請求されます。「今すぐまとめる」でもすぐに試せます。
  ```bash
  npx wrangler secret put ANTHROPIC_API_KEY
  ```

**Google Meet の会議メモ**は、各自が **AI 連携 → Google Meet の会議メモを送る** でスクリプトを作り、[Google Apps Script](https://script.google.com) に貼って `setup` を一度実行すると、1 時間ごとに Kumo に届きます（Google Cloud の設定は要りません）。

Kumo の中でまとめるとき、AI は道具を持たず決まった形の JSON を返すだけで、書き込みは Kumo が検証してから行います（会話の中に指示が書かれていても Kumo を操作できません）。Muse などに任せるときは、AI がその人の Kumo の権限の範囲で MCP を使って書き込みます。同じ会話から二重に記事を作らないよう、どちらも出典（`sourceKey`）で照合します。

## Notion から取り込む

1. Notion で書き出したいページの「…」→「エクスポート」（ワークスペース全体なら「設定 → 一般 → コンテンツをすべてエクスポート」）
2. 形式は **Markdown と CSV**、「サブページを含める」と「サブページ用のフォルダを作成」をオン
3. Kumo のホームの「📥 Notion から取り込む」（またはサイドバーの「＋」→「Notion から取り込む…」）に、ダウンロードした ZIP をそのままドロップ（Safari などで自動的に展開されたときは、そのフォルダをドロップ）。中身の一覧を確認して「取り込む」

ZIP の展開と変換はブラウザの中で行い、サーバーにはできあがったページと画像だけを送ります（Workers の無料プランのままで使えます）。ZIP が複数に分かれている場合（Part-1, Part-2…）はまとめて選んでください。

| Notion | Kumo での扱い |
|---|---|
| ページの階層 | そのまま（既定では「Notion から取り込み（日付）」というページの下にまとめる。オフにするとトップに並ぶ） |
| 見出し・リスト・ToDo・引用・コード・表・区切り線 | 同じブロックに変換 |
| コールアウト | コールアウト（絵文字つき） |
| 画像・添付ファイル | Kumo にアップロードし直す（1ファイル 50MB まで） |
| ページへのリンク | 取り込んだページへのリンクに張り替え。1行だけのリンクはサブページ／データベースの埋め込みブロックに |
| データベース（CSV） | 列の中身から種類を推定：ステータス（未着手/進行中/完了のグループ分け）・セレクト・マルチセレクト・日付（日本語・英語表記、期間）・数値（カンマ・%・円）・チェックボックス・URL・メール・人（Kumo に同じ名前やメールのユーザーがいる場合）。テーブル・ボード・カレンダーのビューを自動で作成 |
| データベースの行のページ | 行ごとに本文とサブページも取り込む |

取り込めないもの・変わるもの（Notion の Markdown 書き出しに含まれない、または対応する機能がないため）:

- ページのアイコン・カバー画像、コメント、ページ履歴、共有設定
- トグルは箇条書き（中身は字下げ）、同期ブロック・埋め込みはリンクになります
- リレーション・ロールアップ・数式・作成者などの列はテキストになります（値は残ります）
- 取り込み中は画面を閉じないでください（途中で閉じた場合は、そこまでに作られたページが残ります）

## 言語とタイムゾーン

- 画面の言語は、ブラウザの言語に合わせて自動で決まります。サイドバーのアカウントメニューの「言語」や、ログイン画面で変えられます。選んだ言語はアカウントに保存され、ほかの端末でも使われます。
- 期限やセキュリティの通知は、受け取る人の言語で作られます。テンプレートやゲーム開発プロジェクトのサンプルも、作った人の言語で作られます。
- 期限の「今日」の区切りと毎朝 8:00 の通知は、各ユーザーのブラウザのタイムゾーンに合わせます。まだ一度も開いていないユーザーには `DEFAULT_LOCALE` と `DEFAULT_TIMEZONE`（空なら英語と UTC）を使います。
- 訳を直すときは `src/shared/i18n/messages/<言語>.json` を編集して `npm run i18n:check` で確かめます。新しい言語を足すときは、`src/shared/i18n/index.ts` の `LOCALES` に加え、`src/shared/i18n/catalogs.ts`、エディタの辞書（`src/client/editor/DocEditor.tsx`）、ボードの言語コード（`src/client/lib/i18n.ts`）にも追加します。画面の文言を増やしたときは `npm run i18n:extract` で訳の一覧（`src/shared/i18n/source.json`）を更新します。

## 構成

```
ブラウザ (React + Vite)
  ├─ /api/*                 → Worker (Hono) → D1（ページ・ユーザー・DB）/ R2（画像・ファイル）
  ├─ /parties/doc-room/:id  → DocRoom DO（Yjs。本文・コメント・履歴を DO の SQLite に保存）
  ├─ /parties/board-room/:id → BoardRoom DO（Excalidraw の要素を Yjs で同期。DO の SQLite に保存）
  ├─ /parties/chat-room/:id → ChatRoom DO（チャンネルのメッセージ・スレッド・リアクション。DO の SQLite に保存）
  ├─ /parties/workspace-hub → WorkspaceHub DO（ページ更新・在席・通知のリアルタイム配信）
  └─ /slack/*               → Slack のショートカット・モーダル・イベント
```

- `src/worker/` … API・認証・Durable Objects（`slack/` Slack 連携、`knowledge/` ナレッジの自動まとめ）
- `src/client/` … 画面（`editor/` ドキュメント、`board/` ボード、`database/` データベース）
- `migrations/` … D1 のスキーマ

## ローカルで動かす

Node.js 22 以上が必要です。

```bash
npm install
cp .dev.vars.example .dev.vars        # 初期管理者などの設定（既定: admin@example.com）
npm run db:migrate:local
npm run dev                           # http://localhost:5173
```

`.dev.vars` の `# DEV_LOGIN=true` の `#` を外すと、ログイン画面に **開発用ログイン**（Google なしで、許可済みのメールアドレスとしてログイン）が出ます。localhost でしか有効になりません。

### 複数ユーザーで試す（ローカル）

1. `admin@example.com` でログイン → サイドバーの「ユーザー管理」で `hanako@example.com` などを登録
2. 別のブラウザ（またはシークレットウィンドウ / `http://[::1]:5173`）を開き、登録したアドレスで開発用ログイン
3. 同じページを開くと、同時編集・カーソル・コメント・ボード・データベースの同期が確認できます

ローカルのデータを消して最初からやり直すときは、開発サーバーを止めて `.wrangler/state` を削除し、`npm run db:migrate:local` を実行します。

自動テスト（開発用ログインを有効にして、開発サーバー起動中に実行。ログイン許可・同時編集・検索・履歴・権限・移動/複製/テンプレート・バックリンク・通知・データベース・ユーザー削除を確認）:

```bash
npm run test:multi
```

ほかの自動テスト（同じく開発サーバー起動中に `BASE_URL=http://localhost:5173` で実行）:

| コマンド | 確かめること |
|---|---|
| `npm run test:mcp` | AI 連携（OAuth・MCP の操作・権限） |
| `npm run test:capture` | データベースに入れる（型の変換・追記・取り消し・プリセット・権限） |
| `npm run test:chat` | チャンネル（送信・スレッド・メンション・未読・検索・権限） |
| `npm run test:slack` | Slack 連携（署名・モーダルの送信・選択肢）。`.dev.vars` に `SLACK_SIGNING_SECRET=local-test-signing-secret` と `SLACK_BOT_TOKEN`（何でもよい）を入れて起動し、`WRANGLER_CWD` に開発サーバーのフォルダを指定。本物の Slack にはつなぎません |
| `npm run test:knowledge` | ナレッジの自動まとめ（`.dev.vars` に `KNOWLEDGE_LLM=fake` を入れて起動。Anthropic の API は呼びません） |

## Cloudflare にデプロイする

やり方は「Deploy ボタン」と「コマンド」の2通りです。どちらの場合も、最後に [Google ログインの設定](#google-ログインの設定) をします。

R2 を初めて使うアカウントでは、先に Cloudflare のダッシュボードの **Storage & databases → R2** で、利用開始の手続き（R2 のサブスクリプションの追加）を済ませてください。R2 には無料枠があります。

### Deploy ボタンで（かんたん）

1. この README の上にある **Deploy to Cloudflare** ボタンを押し、Cloudflare にログインして GitHub（または GitLab）とつなぐ
2. Worker・D1・R2 の名前を確認する（そのままで OK）。あなたのアカウントにこのリポジトリのコピーが作られ、D1・R2・Durable Objects も自動で用意されます
3. シークレットを入力する
   - `BOOTSTRAP_ADMIN_EMAILS` … 最初の管理者にする自分の Google アドレス
   - `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` … まだなければ仮の文字（例: `later`）で進めて OK。URL が決まってから差し替えます
4. デプロイが終わったら、表示された URL（`https://kumo.<サブドメイン>.workers.dev`）に合わせて Google ログインを設定する。クライアント ID とシークレットは、ダッシュボードの Worker の **Settings → Variables and Secrets** で差し替える

作られたリポジトリに push すると、自動でデプロイし直されます（D1 のマイグレーションも `npm run deploy` の中で適用されます）。

### コマンドで一括セットアップ

```bash
bash scripts/setup-cloudflare.sh
```

Cloudflare へのログイン → D1 と R2 の作成 → ビルド → マイグレーション → デプロイ → シークレット設定 まで順に進みます。最後に表示される `https://kumo.<あなたのサブドメイン>.workers.dev` が本番 URL です。D1 と R2 を置く地域は Cloudflare が近くを選びます。指定したいときは `KUMO_LOCATION=apac bash scripts/setup-cloudflare.sh` のように実行します（`wnam` `enam` `weur` `eeur` `apac` `oc`）。

2 回目以降の更新は `npm run deploy` だけで OK です。

### Google ログインの設定

1. [Google Cloud Console](https://console.cloud.google.com/apis/credentials) → 「認証情報を作成」→「OAuth クライアント ID」
2. アプリケーションの種類: **ウェブ アプリケーション**
3. 承認済みのリダイレクト URI に追加
   - `https://kumo.<サブドメイン>.workers.dev/auth/google/callback`（本番）
   - `http://localhost:5173/auth/google/callback`（ローカルでも Google ログインを試す場合）
4. 表示されたクライアント ID / シークレットを設定（Deploy ボタンで立てた場合は、上のとおりダッシュボードで差し替え）

```bash
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put BOOTSTRAP_ADMIN_EMAILS   # 最初の管理者の Google アドレス
```

独自ドメインを使う場合は `wrangler.jsonc` の `APP_URL` を設定し、リダイレクト URI もそのドメインで登録してください。

### ボード

ボードは [Excalidraw](https://github.com/excalidraw/excalidraw)（MIT ライセンス）なので、ライセンスキーや費用は不要です。
フォントは Kumo から配信します（ビルド時に `/excalidraw/fonts/` へコピー。外部の CDN は使いません）。
以前の tldraw のボードは、最初に開いたときに自動で Excalidraw の形式へ変換されます（元のデータは Durable Object に残します）。

### トラブルシューティング

- **`wrangler` で急に「Not logged in」になる** … ホームフォルダ（`~`）で wrangler を実行すると `~/.wrangler` が作られ、wrangler がそれをログイン情報の置き場と見なしてしまいます。wrangler はプロジェクトのフォルダで実行し、もし `~/.wrangler` ができたら（中身がキャッシュとログだけなら）名前を変えて退避してください。
- **Google ログインで `redirect_uri_mismatch`** … Google Cloud Console のリダイレクト URI が `https://<本番URL>/auth/google/callback` と完全一致しているか確認（反映に数分〜数時間かかることがあります）。
- **Google の同意画面が「テスト中」** … ログインする人を Google 側の「テストユーザー」と Kumo の「ユーザー管理」の両方に登録してください。

### 環境変数・シークレット一覧

| 名前 | 種類 | 内容 |
|---|---|---|
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | シークレット | Google OAuth クライアント |
| `BOOTSTRAP_ADMIN_EMAILS` | シークレット | 初期管理者（カンマ区切り）。画面から削除できない管理者になります |
| `APP_URL` | vars | 独自ドメインを使うときの本番 URL（空ならリクエストのオリジン） |
| `ALLOWED_DOMAINS` | vars | このドメインの Google アカウントは登録なしでメンバーとして入れる（任意） |
| `DEFAULT_LOCALE` | vars | まだ一度も開いていないユーザーへの通知の言語（例: `ja`。空なら英語） |
| `DEFAULT_TIMEZONE` | vars | まだ一度も開いていないユーザーの「今日」の区切りと通知の時刻（例: `Asia/Tokyo`。空なら UTC） |
| `DEMO_MODE` | vars | `true` で、だれでもゲストとして試せるデモにする（毎時、見本の状態に戻る。アップロード・取り込み・Web 公開・権限の変更は使えない）。ふつうは設定しない |
| `DEV_LOGIN` | .dev.vars のみ | `true` で開発用ログインを有効化（localhost 限定。本番では設定しない） |
| `SLACK_BOT_TOKEN` / `SLACK_SIGNING_SECRET` | シークレット | Slack 連携（任意）。[Slack と連携する](#slack-と連携する) |
| `ANTHROPIC_API_KEY` | シークレット | ナレッジの自動まとめを Kumo の中で Claude API で行うとき（任意。Muse に任せるなら不要）。[ナレッジの自動まとめ](#ナレッジの自動まとめ) |
| `KNOWLEDGE_LLM` | .dev.vars のみ | `fake` で、ナレッジのまとめに API を使わず決まった結果を返す（テスト用） |

## アップデート

- **コマンドで立てた場合**: `git pull` → `npm install` → `npm run deploy`。D1 のマイグレーションも `npm run deploy` の中で適用されます（チャンネル・Slack・ナレッジのまとめは `0008`〜`0011` と、Durable Object `ChatRoom` の追加。どちらもこの手順で反映されます）。
- **Deploy ボタンで立てた場合**: 作られたリポジトリに、このリポジトリの更新を取り込んで push すると、自動でデプロイされます。

## 料金の目安

少人数なら Workers Free プランの範囲で動きます（D1・R2・SQLite 版 Durable Objects は無料枠あり）。
Durable Objects は接続中のあいだ稼働時間が課金対象になるため、利用が増えたら Workers Paid（月 $5〜）を検討してください。

## 既知の制限

- 段組み（カラム）ブロックは未対応（BlockNote の拡張が GPL/商用ライセンスのため）
- コメントは Yjs 文書内に保存されるため、閲覧のみの権限ではコメントできません
- アップロードしたファイルは推測できない URL で配信します（URL を知っていれば閲覧可能）
- データベース: リレーションは片方向のみ / カレンダーは月表示のみ / グループ分けはボード表示のみ（テーブルの集計行なし）/ フィルターは1段の AND・OR のみ
- 同期ブロック、Notion AI は対象外
- チャンネル: DM（個別のやりとり）は未対応。ナレッジのまとめは、まとめた後にスレッドへ付いた返信は拾いません
- Slack: Slack はアプリに選択範囲を渡さないので、「Kumo に入れる」ではメッセージ全体から残したい部分を残してもらう形です

## 支援する

Kumo は個人で開発しています。役に立ったら [GitHub Sponsors](https://github.com/sponsors/95inari) で応援してもらえると、開発を続ける力になります。支援の金額や特典は Sponsors のページに載せています。

不具合の報告や要望は [Issues](https://github.com/95inari/kumo/issues) へどうぞ。

## ライセンス

[MIT](LICENSE)
