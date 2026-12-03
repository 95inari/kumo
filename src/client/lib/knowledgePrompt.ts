import { t } from "./i18n";

/**
 * Muse などの AI に送る、ナレッジのまとめの定期タスクの文。
 * 手順の細かいところは、AI が呼ぶ knowledge_backlog の返事（guidance）に入っている。
 */
export function knowledgeTaskPrompt(hour: number): string {
  return t(
    "Kumo のナレッジのまとめを、毎日 {0} 時に繰り返すタスクとして登録してください。\n毎回、Kumo の knowledge_backlog を呼び、返ってくる手順（guidance）に従って、まとめ待ちの会話をナレッジベースの記事にしてください。batch を書き終えるたびに finish_knowledge_batch を呼んでください。\nまとめ待ちが無いときは何もしなくてかまいません。終わったら、作った記事と追記した記事を Kumo のリンク付きで短く報告してください。",
    hour,
  );
}
