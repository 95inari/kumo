/**
 * Slack の「Kumo に入れる」モーダル（Block Kit）。
 * Slack はアプリに選択範囲を渡さないので、メッセージ全体を入力欄に入れ、残したい部分だけ残してもらう。
 */
import { BODY, CAPTURE_TYPES, TITLE, type CaptureDatabase, type CapturePreset } from "../../shared/capture";
import type { Translate } from "../i18n";

export const CALLBACK_SHORTCUT = "kumo_capture";
export const CALLBACK_MODAL = "kumo_capture_modal";

/** モーダルに持たせる情報（private_metadata。3000 文字まで） */
export interface ModalMeta {
  team: string;
  channel: string;
  ts: string;
  /** Kumo のユーザー ID */
  u: string;
  /** 出典の表示（#チャンネル · 投稿者） */
  label: string;
  /** メッセージへのリンク */
  link: string | null;
  /** ショートカットの返信先 */
  r: string | null;
}

type Option = { text: { type: "plain_text"; text: string }; value: string };
const cut = (s: string, n: number) => ([...s].length > n ? [...s].slice(0, n - 1).join("") + "…" : s) || " ";
export const option = (text: string, value: string): Option => ({ text: { type: "plain_text", text: cut(text, 75) }, value });

export function propertyOptions(db: CaptureDatabase, t: Translate): Option[] {
  return [
    option(t("タイトル"), TITLE),
    option(t("本文に追記"), BODY),
    ...db.properties.filter((p) => p.type !== "title" && CAPTURE_TYPES.has(p.type)).map((p) => option(p.name, p.id)),
  ];
}

/** dest: 選んでいる保存先（preset:<ID> / db:<ID>）と、そのデータベース */
export function captureView(
  t: Translate,
  meta: ModalMeta,
  opts: { text: string; dest?: { value: string; label: string } | null; db?: CaptureDatabase | null; preset?: CapturePreset | null; propertyId?: string },
) {
  const blocks: unknown[] = [
    {
      type: "input",
      block_id: "text",
      label: { type: "plain_text", text: t("入れる文章") },
      hint: { type: "plain_text", text: t("残したい部分だけ残して編集できます") },
      element: { type: "plain_text_input", action_id: "text", multiline: true, max_length: 3000, initial_value: opts.text.slice(0, 3000) },
    },
    {
      type: "input",
      block_id: "dest",
      dispatch_action: true,
      label: { type: "plain_text", text: t("保存先") },
      element: {
        type: "external_select",
        action_id: "dest",
        min_query_length: 0,
        placeholder: { type: "plain_text", text: t("データベースやよく使う保存先を選ぶ") },
        ...(opts.dest ? { initial_option: option(opts.dest.label, opts.dest.value) } : {}),
      },
    },
  ];
  if (opts.db) {
    const props = propertyOptions(opts.db, t);
    const initial = props.find((p) => p.value === (opts.propertyId ?? opts.preset?.propertyId ?? TITLE)) ?? props[0];
    blocks.push(
      {
        type: "input",
        block_id: "prop",
        label: { type: "plain_text", text: t("項目") },
        element: { type: "static_select", action_id: "prop", options: props.slice(0, 100), initial_option: initial },
      },
      {
        type: "input",
        block_id: "row",
        optional: true,
        label: { type: "plain_text", text: t("行") },
        hint: { type: "plain_text", text: t("選ばなければ新しい行を作ります") },
        element: {
          type: "external_select",
          action_id: "row",
          min_query_length: 0,
          placeholder: { type: "plain_text", text: t("既存の行に入れるときは選ぶ") },
          ...(opts.preset?.rowId ? { initial_option: option(opts.preset.rowTitle || t("無題"), opts.preset.rowId) } : {}),
        },
      },
      {
        type: "input",
        block_id: "mode",
        optional: true,
        label: { type: "plain_text", text: t("書き方") },
        element: {
          type: "checkboxes",
          action_id: "mode",
          options: [option(t("今の値に追記する（テキスト・複数選択・人）"), "append")],
          ...(opts.preset?.mode === "append" ? { initial_options: [option(t("今の値に追記する（テキスト・複数選択・人）"), "append")] } : {}),
        },
      },
    );
  }
  blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: `${t("出典")}: ${escapeMrkdwn(meta.label)}` }] });
  return {
    type: "modal",
    callback_id: CALLBACK_MODAL,
    private_metadata: JSON.stringify(meta),
    title: { type: "plain_text", text: cut(t("Kumo に入れる"), 24) },
    submit: { type: "plain_text", text: cut(t("入れる"), 24) },
    close: { type: "plain_text", text: cut(t("キャンセル"), 24) },
    blocks,
  };
}

export const escapeMrkdwn = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
