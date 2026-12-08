# Kumo — an open-source Notion + Miro + Slack style workspace for Cloudflare

[日本語](README.md) | English

Kumo is an open-source team workspace that combines a block editor (like Notion), a whiteboard (like Miro), and team chat (like Slack), running entirely on Cloudflare Workers. You deploy it to your own Cloudflare account, and small teams can stay within the free tier.

The UI is available in 日本語, English, 简体中文, 繁體中文, 한국어, Español, Français, Deutsch, and Português (Brasil) (see [Languages and time zones](#languages-and-time-zones)).

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/95inari/kumo)

**Live demo**: https://kumo-demo.95inari.workers.dev (click "Try as a guest", no sign-in needed. Everything is public and resets every hour.)

![A document with a teammate's live cursor and an embedded timeline](docs/images/en/doc.png)

| Board (Excalidraw with the node palette) | Database (kanban) |
|---|---|
| ![Board](docs/images/en/board.png) | ![Database](docs/images/en/kanban.png) |
| **Timeline (Gantt)** | **9 UI languages** |
| ![Timeline](docs/images/en/timeline.png) | ![Language picker](docs/images/en/languages.png) |
| **Chat (channels, threads, DMs)** | **Add to database (straight from a message)** |
| ![Chat with the channel and DM list, a thread, and a typing indicator](docs/images/en/chat.png) | ![Putting "12/20" from a reply into a task's Period](docs/images/en/capture.png) |
| **Notifications (desktop and phone)** | **Use as an app (PWA)** |
| ![Notification settings: this browser, message contents, sound, and quiet hours](docs/images/en/notify.png) | ![Use as an app: adding Kumo to an iPhone or iPad home screen](docs/images/en/install.png) |

## Features

| Area | Features |
|---|---|
| Sign-in | Google sign-in / invite-only access for email addresses registered by an admin / allow whole domains / removing a user signs them out immediately / create and switch between teams with the same email |
| Pages | Nested page tree (drag to reorder and nest) / icons and covers / favorites / recently viewed / duplicate (with subpages) / move / trash (restore, delete permanently) / templates / full-width layout / dark mode / mobile layout / install as an app on your phone's home screen or computer (PWA, [details](#use-as-an-app-pwa)) |
| Documents | Slash menu; headings, lists, to-dos, toggles, code, tables, quotes, images, video, files; callouts; table of contents; subpages; page links; embedded boards and databases; @mentions (users and pages); Markdown import and export |
| Collaboration | Real-time co-editing (Yjs), live cursors, who's viewing, comments (threads, replies, resolve), page history (automatic snapshots, named versions, compare, restore) |
| Boards | Infinite canvas powered by Excalidraw (MIT): shapes, arrows, freehand, text, images, frames, and sticky notes ("メモ" in the palette); real-time co-editing with cursors; embed boards in documents |
| Databases | Table / board (kanban) / list / gallery / calendar views; properties such as select, status, date, person, file, relation, rollup, and formula; filters, sorting, and grouping |
| Search and notifications | Full-text search (document text and text on boards, with Japanese substring matching) / backlinks / inbox (mentions, comments, shares) |
| Permissions and sharing | Per-page access (everyone, or per user: full, edit, view, none; inherited by subpages) / public web links (view-only, no sign-in) |
| Import | Import a Notion export ("Markdown & CSV" ZIP) with page hierarchy, content, databases, and images |
| Chat | Public and private channels plus direct messages, with threads, reactions, @mentions, pins, save for later, typing indicators, unread markers, and search. Sidebar → "Chat" ([details](#chat-and-add-to-database)) |
| External guests | Invite people outside the workspace (partners, clients) to chosen private channels only, with an invite link ([details](#external-guests)) |
| Notifications | Desktop and phone notifications for chat mentions, DMs, and replies in your threads (or every message, per channel), even when Kumo is closed (Web Push, no paid services) ([details](#notifications)) |
| Add to database | Select text in a document or channel and put it straight into a database row or field (date, select, person, number, …), with a link back to the source and undo |
| Knowledge summaries | Muse (or the Claude API) turns decisions, how-tos, FAQs and more from channels and Google Meet notes ("Notes by Gemini") into a knowledge base ([details](#knowledge-summaries)) |

### For game development

- **Game project template:** one click creates milestones, tasks, sprints, bugs, assets, characters, scenarios, a GDD, and an idea board, filled with sample data.
- **Timeline (Gantt) view:** drag bars to reschedule or resize them, ◆ marks milestones, and a "prerequisite" relation draws dependency arrows.
- **My tasks:** your assigned tasks grouped by overdue / today / tomorrow / this week / later, with a daily due-date reminder in the inbox at 8:00 in each user's time zone.
- **Scripts (scenarios):** `/セリフ` (line), `/ト書き` (stage direction), and `/選択肢` (choice) blocks. Enter starts the next line and Tab switches the speaker.
- **Branching flow:** a flow view of the scenario database, where "next scene" relations and choice blocks become arrows.
- **Script export:** CSV and JSON for spreadsheets and game engines, plus per-speaker scripts for voice recording.
- **Embeds:** paste a link to Google Docs, Sheets, Slides, Forms, Drive, YouTube, Figma, or Miro to embed it.
- **Flow diagrams (nodes):** a node palette on boards (function, process, branch, state, start/end, input, data, UI, event, note), quick "add the next node" with an arrow, one-click arrow labels (yes/no, success/failure), auto-layout, and templates (core loop, state machine, screen flow, system map, feature breakdown, quest flow).

### Admin: access log and blocking

The admin page lists sign-ins, sign-outs, attempts by unregistered accounts, failures, and blocked requests, with time, user, location (country and city), IP, network, and device. Admins can see active devices, sign them out, and block IPs (including ranges such as `203.0.113.0/24`), devices, or countries, with an optional expiry. Sign-ins from a new country and attempts by unregistered accounts are reported to admins' inboxes. This uses request metadata that Cloudflare provides for free and stores events in D1, so it adds no cost. The log is deleted after 90 days.

## Connect ChatGPT, Claude, Gemini or Muse

Open **your name → AI connections** and copy the MCP URL. You can ask one assistant to file meeting minutes under a project and create tasks with assignees and due dates, then use another to find or update the same records. The tools can also create a task database with table and board views.

- **ChatGPT** accepts a custom MCP server in its web plugin settings. Enter the URL and choose OAuth. Availability depends on your account and workspace permissions. [OpenAI connection guide](https://developers.openai.com/api/docs/guides/custom-mcp-server)
- **Claude** accepts the URL as a custom connector under Customize → Connectors. [Claude connection guide](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)
- **Gemini** accepts the URL in the web app’s Connected Apps settings for eligible accounts and regions. The Gemini API also supports remote MCP. [Gemini app requirements](https://support.google.com/gemini/answer/17209137)
- **Meta Muse** can create a custom connector from a chat. In Kumo, select **Copy setup message for Muse chat**, paste it into Muse, and use the connection button to sign in to Kumo. [Muse custom connectors](https://www.meta.com/en-gb/help/superintelligence/1687253048996149/)

Sign in to Kumo and review the OAuth consent screen. Select **Also allow creating and editing pages** to save notes and tasks. Every request uses your current Kumo page permissions. Revoke access at any time under **AI connections → Connected apps**.

OAuth uses PKCE to protect authorization codes. Kumo stores only a hash of each personal API token and expires the token after 30 days. Removing a member invalidates their existing connections even if they are invited again.

For the **Gemini API**, create a personal API token under AI connections. Set `KUMO_MCP_URL` and `KUMO_MCP_TOKEN` to the values from Kumo, `GEMINI_API_KEY` to your Google API key, and `GEMINI_MODEL` to a model that supports remote MCP. With the Google Gen AI Python SDK you can then search your workspace. [Gemini API documentation](https://ai.google.dev/gemini-api/docs/function-calling#mcp)

```python
import os
from google import genai

response = genai.Client(api_key=os.environ["GEMINI_API_KEY"]).interactions.create(
    model=os.environ["GEMINI_MODEL"],
    input="Find the Project A meeting minutes in Kumo and summarize the decisions.",
    tools=[{
        "type": "mcp_server", "name": "kumo", "url": os.environ["KUMO_MCP_URL"],
        "headers": {"Authorization": "Bearer " + os.environ["KUMO_MCP_TOKEN"]},
    }],
)
print(response)
```

For an existing installation, the normal update applies the D1 migration `0007_mcp_tokens.sql` and the `OAUTH_KV` binding. Use the public HTTPS `/mcp` URL for hosted clients. Personal tokens expire after 30 days.

## Chat and "Add to database"

Open **Chat** in the sidebar for team chat: the list of channels and direct messages on the left, the conversation on the right (on phones you switch between them).

- **Channels**: create, browse, and join them from "Add channel". Anyone in the workspace can join public channels. Private channel names also appear in "Channels you haven't joined". You need an invitation to join and read their messages. Turning on "Everyone channel" puts a channel in everyone's list and stops people from leaving it (for announcements, only the creator and admins can change this). Open a channel's details to see its topic, members, and pinned messages
- **Direct messages**: one-to-one, groups of up to 8, or a note-to-self. Only the participants can read them (not even admins), and they are never available to AI connections or knowledge summaries
- **Messages**: threads, reactions, @mentions (delivered to the inbox), #channel links, attachments, formatting (bold, italic, strikethrough, code, links, lists, quotes), emoji, typing indicators, pins, and save for later. Press ↑ in an empty composer to edit your last message, and ⌥↑/↓ to move between conversations
- **Lists**: "Threads" collects new replies in threads you're part of, "Activity" collects mentions and replies, and "Saved for later" collects saved messages. Press ☆ on a thread to add it to Favorites in "Threads"; you then get its new replies even if you never replied. Drag channels into your own order (per person; "Sort by name" under "Add channel" restores it). Unread and mention counts appear in the sidebar
- Search (⌘K) also finds messages in channels and in your own DMs. Channels are never shown through public web links

To put text into a database, open **Add to database** from:

- **Chat**: the button that appears when you select part of a message, or 🗄 in the toolbar that appears when you hover a message
- **Documents**: 🗄 in the formatting toolbar that appears when you select text

Pick the database, the row (a new row or an existing one), and the field, and check the preview. "12/5" or "next Friday" become dates, "15k" becomes a number, select options are matched by name (or added), and "@name" becomes a person. A new row gets the selected text as a quote with a link to the source, and the row's **Sources** section links back. Right after sending you can **Undo**. Save frequent destinations as presets for one-click use.

### External guests

Invite people from outside the workspace, such as partners or clients, to specific private channels only.

1. An admin turns it on in **Admin → External guests** (off by default) and chooses who can invite (admins and channel creators, or admins only), the maximum number of guests, and allowed or blocked email domains.
2. The channel's creator or an admin turns on **Allow inviting external guests** in the private channel's details, then creates an invite link in the **External guests** tab with the person's email address and an access period (7, 30, or 90 days, or no expiry). Kumo doesn't send email, so you send the link yourself.
3. The guest opens the link and signs in with the Google account of the invited email address.

How it's protected:

- Guests can only use the chat in the channels they were invited to. Pages, databases, other channels, DMs, search, AI connections, and admin pages are closed to them, and they can't see members' email addresses. The server allowlists the APIs a guest may call and refuses everything else, so new APIs stay closed to guests by default.
- An invite link works once and expires after 7 days. It can only be accepted with a Google-verified email address that matches the invitation, so a forwarded link is useless to anyone else. Kumo stores only a hash of the link.
- Guests sign in again every 7 days. Removing a guest, an expired access period, turning off external guests in the channel, or an admin turning the feature off takes effect immediately, including open connections.
- Members see an "external guests" banner in channels that allow guests, and chat attachments are served only to people who can see the channel.
- Creating, accepting, and revoking invites and removing guests are recorded in **Admin → Access log**.

### Notifications

Get desktop and phone notifications for chat mentions, direct messages, and replies in your threads (ones you replied to or added to Favorites). Turn them on per browser from **your name → Notifications** at the top left (external guests use their avatar at the top of the chat list).

To turn them on:

1. Open Kumo on the device that should get notifications. On a phone, open Kumo from the home screen after [adding it](#use-as-an-app-pwa).
2. Open **your name → Notifications** at the top left and turn on **Get notifications in this browser**.
3. When the browser asks for permission, choose **Allow**.
4. Use **Send a test notification** to check that it arrives.

Notifications are turned on per browser (device). To get them on both your computer and your phone, turn them on in each. The **Notifications** dialog shows how many devices receive them.

- They arrive even when Kumo is closed (Web Push). On phones, use Kumo added to the home screen (iPhone and iPad need iOS 16.4 or later). Browsers without push support are notified only while Kumo is open.
- Choose per channel under **Notifications** in the channel's details: **All messages** (every new message; thread replies only for your threads), **Mentions and replies** (the default), or **Off** (mentions only, and unread messages aren't highlighted). In a DM, **Turn off notifications** leaves only mentions. Nothing is sent for a conversation you have open.
- Turn off **Show message contents in notifications** to show only "You have a new message" (for example, to keep contents off your lock screen). You can also set **Quiet hours** (in your time zone).
- **Notification sound**: while Kumo is open, Kumo plays the sound you pick (Chime, Pop, Bell, Knock, Blip, or **None**). You can set the volume and check it with **Preview**. It's saved per browser (device), and it doesn't play for the conversation you're viewing. When Kumo is closed, your device's notification sound is used (change it in the OS settings).
- It costs nothing. The Worker sends directly to the browser vendors' free push services (Google, Mozilla, Apple, Microsoft). Contents are encrypted with the device's keys, so the push services can't read them. The key that identifies the sender (VAPID) is generated on first use and stored in D1, so there's no secret to set up.
- Before sending, Kumo checks that the person can still sign in and can still see the conversation. Devices that signed out or whose sign-in expired, and removed guests, get nothing. When someone else signs in on a shared computer, the previous person's notifications stop there.

If notifications don't arrive:

- If you see "Notifications are blocked in your browser", allow notifications for Kumo in the browser's site settings, then turn them on again (in Chrome and Edge, the icon at the left of the address bar → Notifications; in Safari on a Mac, Settings → Websites → Notifications).
- iPhone and iPad don't get notifications in a Safari tab. Open Kumo from the home screen and turn them on there, and check that Kumo is allowed under Settings → Notifications on the device.
- If even the test notification doesn't show up, check the OS's Focus or Do Not Disturb mode, and that notifications for your browser (or Kumo) aren't turned off in the OS settings.
- If the test notification arrives but messages don't, check whether you turned off notifications for that conversation (then only mentions notify you; ordinary channel messages notify you only with **All messages**), whether you have that conversation open, and whether you're in **Quiet hours**.
- If there's no sound, check that **Notification sound** isn't set to **None** or volume 0, and check your device's volume and silent mode. Browsers block sound until you've interacted with the page, so click anywhere in Kumo once after opening it.

## Use as an app (PWA)

You can add Kumo to your phone's home screen or your computer as an app. It opens from its icon like any other app and uses the whole window, without the address bar. To get chat [notifications](#notifications) on a phone, use Kumo added to the home screen.

| Device | How to add |
|---|---|
| iPhone and iPad (Safari) | Share button → **Add to Home Screen** → (leave "Open as Web App" on) **Add**. Open Kumo from the home screen and sign in once more (it's separate from Safari; only the first time) |
| Android (Chrome) | The menu at the top right → **Install app** (or **Add to Home screen**) → **Install** |
| Computer (Chrome and Edge) | The install icon at the right of the address bar → **Install**. If there's no icon: in Chrome, menu → **Cast, save, and share → Install page as app**; in Edge, menu → **Apps → Install this site as an app** |
| Mac (Safari) | Menu bar → **File → Add to Dock** → **Add** |

The same steps are in Kumo itself (**your name → Use as an app** at the top left, or **Use as an app** at the bottom of the sign-in page). In Chrome and Edge you can install right from the **Install** button there. In browsers without an add option, such as Firefox, use Chrome, Edge, or Safari instead.

- Kumo added as an app is the same Kumo you open in the browser. After you deploy a new version, the new screens appear the next time it opens (only the app's files are cached on the device; pages and messages always come from the server).
- Without an internet connection, Kumo shows an "offline" notice. You can't read or edit offline.
- Your own instance needs no extra setup; the Cloudflare https URL works as is. The development server (`npm run dev`) doesn't register the service worker, so try the offline notice and notifications while Kumo is closed with a production build.

## Knowledge summaries

AI reads conversations from Kumo channels and Google Meet notes, and turns decisions, how-tos, FAQs, specifications, troubleshooting, and terms into knowledge-base articles marked **Needs review**. It quotes the messages it relied on and links to the source; articles on a topic that already exists get an addition instead.

First, add sources in **Admin → Auto-summarize knowledge** (you can create the knowledge base right there). For each source, choose whether to pick up threads with replies, messages flagged with a reaction (📝), or everything. A meeting's next steps can go into a task database of your choice.

Then choose who summarizes:

- **An AI connected through AI connections, such as Muse (default, no API key):** Kumo collects the conversations into a backlog. A recurring Muse task fetches it with the MCP tool `knowledge_backlog`, writes the articles, and closes each batch with `finish_knowledge_batch`.
  1. Connect Muse to Kumo with the account of the person who added the sources (**AI connections → Copy setup message for Muse chat**, and check "Also allow creating and editing pages" when you sign in).
  2. Send Muse the message from **Copy message for Muse** (in the admin page or in AI connections). Muse turns it into a task that repeats every day at the chosen hour. The same message works with scheduled tasks in Claude or ChatGPT.
- **Summarize inside Kumo with the Claude API:** store an API key, turn on **Summarize daily**, choose the hour and model (default `claude-opus-5-5`), and save. Usage is billed by Anthropic. **Summarize now** runs it immediately.
  ```bash
  npx wrangler secret put ANTHROPIC_API_KEY
  ```

**Google Meet notes:** each person opens **AI connections → Send Google Meet meeting notes**, pastes the generated script into [Google Apps Script](https://script.google.com), and runs `setup` once. Notes then arrive in Kumo every hour; no Google Cloud setup is needed.

When Kumo summarizes with the Claude API, the AI has no tools and only returns JSON in a fixed shape that Kumo validates before writing, so instructions written in a message can't make it change Kumo. When Muse or another connected AI summarizes, it writes through MCP within that person's Kumo permissions. Both use the source key (`sourceKey`) so the same conversation never creates two articles.

## Import from Notion

1. In Notion, export a page (or the whole workspace from Settings → General → Export all workspace content).
2. Choose **Markdown & CSV**, and turn on "Include subpages" and "Create folders for subpages".
3. In Kumo, drop the downloaded ZIP onto 「📥 Notion から取り込む」 (Import from Notion) on the home page, review the contents, and import.

The ZIP is unpacked and converted in your browser, and only the resulting pages and images are sent to the server, so this works on the Workers Free plan. For databases (CSV), Kumo infers column types (status, select, date, number, checkbox, URL, email, person) and creates table, board, and calendar views. Notion's Markdown export does not include page icons and covers, comments, page history, or sharing settings, so those are not imported. Relation, rollup, formula, and similar columns become text.

## Languages and time zones

- The UI language follows the browser language. You can change it from 「言語」 (Language) in the account menu at the top of the sidebar, or on the sign-in page. The chosen language is saved to your account and used on your other devices too.
- Due-date and security notifications are written in the recipient's language. Templates and the game project sample content are created in the language of the person who creates them.
- "Today" for due dates and the daily 8:00 reminder follow each user's browser time zone. For users who have never opened Kumo, `DEFAULT_LOCALE` and `DEFAULT_TIMEZONE` are used (English and UTC when empty).
- To fix a translation, edit `src/shared/i18n/messages/<locale>.json` and run `npm run i18n:check`. To add a language, add it to `LOCALES` in `src/shared/i18n/index.ts`, and to `src/shared/i18n/catalogs.ts`, the editor dictionary map (`src/client/editor/DocEditor.tsx`), and the board language map (`src/client/lib/i18n.ts`). When you add UI text, run `npm run i18n:extract` to update the source list (`src/shared/i18n/source.json`).

## Architecture

```
Browser (React + Vite)
  ├─ /api/*                  → Worker (Hono) → D1 (pages, users, databases) / R2 (images, files)
  ├─ /parties/doc-room/:id   → DocRoom DO (Yjs: content, comments, and history in the DO's SQLite)
  ├─ /parties/board-room/:id → BoardRoom DO (Excalidraw elements synced with Yjs, in the DO's SQLite)
  ├─ /parties/chat-room/:id  → ChatRoom DO (channel and DM messages, threads, reactions, pins, typing, in the DO's SQLite)
  └─ /parties/workspace-hub  → WorkspaceHub DO (real-time page updates, presence, notifications)
```

- `src/worker/` … API, authentication, Durable Objects (`knowledge/` knowledge summaries)
- `src/client/` … UI (`editor/` documents, `board/` boards, `database/` databases)
- `migrations/` … D1 schema

## Run locally

Requires Node.js 22 or later.

```bash
npm install
cp .dev.vars.example .dev.vars        # first admin and other settings (default: admin@example.com)
npm run db:migrate:local
npm run dev                           # http://localhost:5173
```

To sign in without Google, remove the `#` from `# DEV_LOGIN=true` in `.dev.vars`. The sign-in page then shows a **developer login** that signs you in as any allowed email address. It only works on localhost.

To try several users, sign in as `admin@example.com`, register another address (such as `hanako@example.com`) under 「ユーザー管理」 (user management) in the sidebar, and sign in with it in another browser or a private window.

## Deploy to Cloudflare

You can deploy with the Deploy button or with a setup script. Either way, finish by [setting up Google sign-in](#set-up-google-sign-in).

If your account has never used R2, first open **Storage & databases → R2** in the Cloudflare dashboard and add an R2 subscription. R2 has a free tier.

### With the Deploy button

1. Click **Deploy to Cloudflare** above, sign in to Cloudflare, and connect GitHub (or GitLab).
2. Check the names of the Worker, the D1 database, and the R2 bucket (the defaults are fine). A copy of this repository is created in your account, and D1, R2, and Durable Objects are set up automatically.
3. Enter the secrets:
   - `BOOTSTRAP_ADMIN_EMAILS` … your Google address, which becomes the first admin
   - `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` … if you don't have them yet, enter placeholder text (such as `later`) and replace it once you know your URL
4. After the deploy, set up Google sign-in for the URL shown (`https://kumo.<your-subdomain>.workers.dev`), and replace the client ID and secret under the Worker's **Settings → Variables and Secrets** in the dashboard.

Pushing to the created repository deploys again automatically, and D1 migrations are applied inside `npm run deploy`.

### With the setup script

```bash
bash scripts/setup-cloudflare.sh
```

The script walks through Cloudflare sign-in, creating D1 and R2, build, migrations, deploy, and secrets. The `https://kumo.<your-subdomain>.workers.dev` URL shown at the end is your app. Cloudflare places D1 and R2 near you; to choose a region, run `KUMO_LOCATION=weur bash scripts/setup-cloudflare.sh` (`wnam`, `enam`, `weur`, `eeur`, `apac`, `oc`). For later updates, run `npm run deploy`.

### Set up Google sign-in

1. In the [Google Cloud Console](https://console.cloud.google.com/apis/credentials), choose "Create credentials" → "OAuth client ID".
2. Application type: **Web application**.
3. Add these authorized redirect URIs:
   - `https://kumo.<your-subdomain>.workers.dev/auth/google/callback` (production)
   - `http://localhost:5173/auth/google/callback` (to try Google sign-in locally)
4. Set the client ID and secret. If you used the Deploy button, replace them in the dashboard as described above.

```bash
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put BOOTSTRAP_ADMIN_EMAILS   # Google address of the first admin
```

For a custom domain, set `APP_URL` in `wrangler.jsonc` and register the redirect URI with that domain.

### Troubleshooting

- **`redirect_uri_mismatch` on Google sign-in** … make sure the redirect URI in the Google Cloud Console exactly matches `https://<your URL>/auth/google/callback`. Changes can take a few minutes to a few hours to apply.
- **The Google consent screen is in "Testing"** … add each person both as a test user in Google and in Kumo's user management.
- **`wrangler` suddenly says "Not logged in"** … running wrangler in your home folder creates `~/.wrangler`, which wrangler then treats as its login location. Run wrangler in the project folder, and if `~/.wrangler` appears (with only caches and logs inside), rename it.

### Environment variables and secrets

| Name | Type | Description |
|---|---|---|
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | secret | Google OAuth client |
| `BOOTSTRAP_ADMIN_EMAILS` | secret | First admins (comma-separated). They can't be removed from the UI |
| `APP_URL` | vars | Production URL when you use a custom domain (empty: the request's origin) |
| `ALLOWED_DOMAINS` | vars | Google accounts in these domains can join as members without being registered (optional) |
| `DEFAULT_LOCALE` | vars | Notification language for users who have never opened Kumo (e.g. `en`; empty: English) |
| `DEFAULT_TIMEZONE` | vars | Day boundary and reminder time for users who have never opened Kumo (e.g. `America/New_York`; empty: UTC) |
| `DEMO_MODE` | vars | `true` turns the instance into a public demo: anyone can try it as a guest, it resets to sample content every hour, and uploads, imports, public links, and permission changes are disabled. Leave it unset normally |
| `DEV_LOGIN` | `.dev.vars` only | `true` enables the developer login (localhost only; never set it in production) |
| `ANTHROPIC_API_KEY` | secret | Only when Kumo summarizes knowledge with the Claude API (optional; not needed with Muse). See [Knowledge summaries](#knowledge-summaries) |
| `KNOWLEDGE_LLM` | `.dev.vars` only | `fake` makes knowledge summaries return fixed results without calling the API (for tests) |

## Updating

- **Deployed with the setup script:** `git pull`, `npm install`, then `npm run deploy`. D1 migrations are applied inside `npm run deploy` (chat, external guests, knowledge summaries, and notifications add migrations `0008`–`0018` and the `ChatRoom` Durable Object; both are applied by this step. `0013` removes the Slack integration's settings).
- **Deployed with the Deploy button:** bring this repository's changes into the repository that was created for you and push; it deploys automatically.

## Cost

Small teams can run Kumo within the Workers Free plan (D1, R2, and SQLite-backed Durable Objects all have free tiers). Durable Objects are billed for duration while clients are connected, so consider Workers Paid (from $5/month) as usage grows. Notifications (Web Push) use the browser vendors' free push services, so they add no cost.

## Known limitations

- No multi-column layout blocks (BlockNote's extension is GPL or commercially licensed)
- Comments are stored in the Yjs document, so view-only users can't comment
- Uploaded files are served from unguessable URLs (anyone with the URL can view them)
- Databases: one-way relations only / month view only for calendars / grouping only in the board view (no summary row in tables) / single-level AND/OR filters
- Synced blocks and Notion AI are out of scope
- Chat: no email notifications. Knowledge summaries don't revisit replies added to a thread after it was summarized
- Notifications: on iPhone and iPad they arrive only in Kumo added to the home screen (not in a Safari tab). The development server (`npm run dev`) has no service worker, so it notifies only while Kumo is open
- External guests: sign-in is Google only. Nothing can stop a guest from copying what they saw or keeping files they downloaded. Files attached before external guests were enabled keep working as unguessable links

## Support

Kumo is developed by one person. If it helps you, please consider supporting it through [GitHub Sponsors](https://github.com/sponsors/95inari); it keeps development going. Tiers and perks are listed on the Sponsors page.

Bug reports and feature requests are welcome in [Issues](https://github.com/95inari/kumo/issues).

## License

[MIT](LICENSE)
