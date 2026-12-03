import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BellRing, Play, Volume1, Volume2, VolumeX } from "lucide-react";
import { t } from "../lib/i18n";
import { NotifyApi, disableNotifications, enableNotifications, notifyOn, notifySupported, type NotifySettings } from "../lib/notify";
import { SOUNDS, playSound, saveSoundSettings, soundSettings, type SoundId, type SoundSettings } from "../lib/sound";
import { Modal, Spinner, Toggle, toast } from "./ui";
import { openInstallGuide } from "./InstallGuide";

const HOURS = Array.from({ length: 24 }, (_, h) => h);

/** 通知音: 種類・音量・試しに鳴らす（このブラウザに保存。lib/sound.ts） */
function SoundSetting() {
  const [s, setS] = useState<SoundSettings>(soundSettings);
  const update = (next: SoundSettings, preview: boolean) => {
    setS(next);
    saveSoundSettings(next);
    if (preview) void playSound(next.sound, next.volume);
  };
  const off = s.sound === "off";
  const VolumeIcon = off || s.volume === 0 ? VolumeX : s.volume < 50 ? Volume1 : Volume2;
  return (
    <div className="px-3 py-2.5 space-y-2">
      <div className="font-medium">{t("通知音")}</div>
      <div className="flex items-center gap-2 text-[13px]">
        <select className="input w-auto py-1" value={s.sound} aria-label={t("通知音")} onChange={(e) => update({ ...s, sound: e.target.value as SoundId }, true)}>
          {SOUNDS.map((x) => (
            <option key={x.id} value={x.id}>
              {t(x.name)}
            </option>
          ))}
          <option value="off">{t("鳴らさない")}</option>
        </select>
        <button type="button" className="btn py-1" disabled={off || s.volume === 0} onClick={() => void playSound(s.sound, s.volume)}>
          <Play size={13} /> {t("試しに鳴らす")}
        </button>
      </div>
      <div className="flex items-center gap-2 text-[13px]">
        <VolumeIcon size={16} className="shrink-0 text-soft" />
        <input
          type="range"
          min={0}
          max={100}
          step={5}
          value={s.volume}
          disabled={off}
          aria-label={t("音量")}
          className="flex-1 accent-[var(--accent)] disabled:opacity-50"
          onChange={(e) => update({ ...s, volume: Number(e.target.value) }, false)}
          // 動かし終わったときに、その音量で鳴らす
          onPointerUp={(e) => void playSound(s.sound, Number(e.currentTarget.value))}
          onKeyUp={(e) => e.key.startsWith("Arrow") && void playSound(s.sound, Number(e.currentTarget.value))}
        />
        <span className="w-10 shrink-0 text-right tabular-nums text-soft">{s.volume}%</span>
      </div>
      <div className="text-[12px] text-faint">{t("Kumo を開いているときに、この音で知らせます（見ている会話では鳴らしません）。Kumo を閉じているときは、端末の通知の音になります。")}</div>
    </div>
  );
}

/** 通知の設定: このブラウザで受け取るか・内容を出すか・通知音・通知しない時間帯・テスト */
export function NotifyDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["notify"], queryFn: NotifyApi.get, enabled: open });
  const [on, setOn] = useState(notifyOn);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<NotifySettings | null>(null);
  useEffect(() => {
    if (q.data && !form) setForm(q.data.settings);
  }, [q.data, form]);
  useEffect(() => {
    if (open) setOn(notifyOn());
  }, [open]);
  if (!open) return null;
  const supported = notifySupported();
  const denied = supported && Notification.permission === "denied";

  const toggle = async (v: boolean) => {
    setBusy(true);
    try {
      if (v) {
        const r = await enableNotifications(q.data!.vapidPublicKey);
        if (r === "denied") toast(t("ブラウザで通知が許可されていません。ブラウザの設定で、このサイトの通知を許可してください。"), "error");
        else toast(r === "push" ? t("このブラウザで通知を受け取ります") : t("Kumo を開いている間だけ通知します（この環境ではプッシュを使えません）"));
      } else {
        await disableNotifications();
        toast(t("このブラウザの通知をオフにしました"));
      }
      setOn(notifyOn());
      await qc.invalidateQueries({ queryKey: ["notify"] });
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };
  const save = async (next: NotifySettings) => {
    setForm(next);
    try {
      await NotifyApi.saveSettings(next);
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };

  return (
    <Modal open onClose={onClose} title={t("通知")} width={480}>
      <div className="p-4 space-y-4 text-[14px]">
        <p className="text-[12.5px] text-soft">
          {t("メンション・ダイレクトメッセージ・自分のスレッド（返信した・お気に入り）への返信を知らせます。通知をオフにした会話は、メンションだけ知らせます。その会話を開いているときは送りません。")}{" "}
          {t("チャンネルの詳細の「通知」を「すべてのメッセージ」にすると、そのチャンネルの新しいメッセージをすべて知らせます。")}
        </p>
        {q.isLoading || !form ? (
          <div className="py-6 flex justify-center">
            <Spinner />
          </div>
        ) : (
          <>
            <div className="rounded-lg border border-c divide-y divide-[var(--border)]">
              <div className="flex items-start gap-3 px-3 py-2.5">
                <div className="flex-1">
                  <div className="font-medium">{t("このブラウザで通知を受け取る")}</div>
                  <div className="text-[12px] text-soft">
                    {!supported
                      ? t("このブラウザは通知に対応していません。")
                      : denied
                        ? t("ブラウザで通知がブロックされています。ブラウザの設定で、このサイトの通知を許可してください。")
                        : t("Kumo を閉じていても届きます（スマホは、ホーム画面に追加した Kumo から）。")}
                  </div>
                </div>
                <Toggle checked={on} label={t("このブラウザで通知を受け取る")} disabled={busy || !supported || (denied && !on)} onChange={(v) => void toggle(v)} />
              </div>
              <div className="flex items-start gap-3 px-3 py-2.5">
                <div className="flex-1">
                  <div className="font-medium">{t("通知に内容を出す")}</div>
                  <div className="text-[12px] text-soft">{t("オフにすると「新しいメッセージがあります」とだけ出します（ロック画面に内容を出したくないとき）。")}</div>
                </div>
                <Toggle checked={form.preview} label={t("通知に内容を出す")} onChange={(v) => void save({ ...form, preview: v })} />
              </div>
              <SoundSetting />
              <div className="px-3 py-2.5 space-y-1.5">
                <div className="font-medium">{t("通知しない時間帯")}</div>
                <div className="flex items-center gap-2 text-[13px]">
                  <select
                    className="input w-auto py-1"
                    value={form.quietStart ?? ""}
                    aria-label={t("通知しない時間帯の始まり")}
                    onChange={(e) => {
                      const v = e.target.value === "" ? null : Number(e.target.value);
                      void save({ ...form, quietStart: v, quietEnd: v === null ? null : (form.quietEnd ?? 7) });
                    }}
                  >
                    <option value="">{t("なし")}</option>
                    {HOURS.map((h) => (
                      <option key={h} value={h}>
                        {t("{0} 時", h)}
                      </option>
                    ))}
                  </select>
                  {form.quietStart !== null && (
                    <>
                      <span className="text-soft">–</span>
                      <select className="input w-auto py-1" value={form.quietEnd ?? 7} aria-label={t("通知しない時間帯の終わり")} onChange={(e) => void save({ ...form, quietEnd: Number(e.target.value) })}>
                        {HOURS.map((h) => (
                          <option key={h} value={h}>
                            {t("{0} 時", h)}
                          </option>
                        ))}
                      </select>
                    </>
                  )}
                </div>
                <div className="text-[12px] text-faint">{t("自分のタイムゾーンの時刻です。")}</div>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <button
                className="btn"
                disabled={busy}
                onClick={() =>
                  void NotifyApi.test()
                    .then((r) => toast(r.devices ? t("テストの通知を送りました（{0} 台）", r.devices) : t("テストの通知を送りました")))
                    .catch((e: Error) => toast(e.message, "error"))
                }
              >
                <BellRing size={14} /> {t("テストの通知を送る")}
              </button>
              <span className="text-[12px] text-faint">{t("通知を受け取る端末: {0} 台", q.data?.devices ?? 0)}</span>
            </div>
            <p className="text-[12px] text-faint">
              {t("iPhone・iPad は、Safari の共有メニューから「ホーム画面に追加」した Kumo を開き、そこで通知をオンにしてください（iOS 16.4 以降）。")}{" "}
              <button
                type="button"
                className="text-[var(--accent)] hover:underline"
                onClick={() => {
                  onClose();
                  openInstallGuide();
                }}
              >
                {t("追加のしかた")}
              </button>
            </p>
          </>
        )}
      </div>
    </Modal>
  );
}
