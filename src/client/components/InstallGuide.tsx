import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import clsx from "clsx";
import { CircleCheck, Ellipsis, EllipsisVertical, Laptop, MonitorDown, Share, Smartphone, SquarePlus, type LucideIcon } from "lucide-react";
import { t } from "../lib/i18n";
import { deviceKind, installState, onInstallChange, promptInstall, type DeviceKind } from "../lib/pwa";
import { Modal, toast } from "./ui";

let openGuide: () => void = () => {};
/** 「アプリとして使う」（ホーム画面・パソコンへの追加のしかた）の案内を開く。どの画面からでも呼べる */
export const openInstallGuide = () => openGuide();

/** 案内のダイアログの置き場所（boot.tsx に 1 つだけ置く。ログインの画面からも開けるように） */
export function InstallGuide() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    openGuide = () => setOpen(true);
  }, []);
  return open ? <InstallDialog onClose={() => setOpen(false)} /> : null;
}

function InstallDialog({ onClose }: { onClose: () => void }) {
  const state = useSyncExternalStore(onInstallChange, installState);
  // 最初は、いま使っている端末の手順を出す
  const [tab, setTab] = useState<DeviceKind>(deviceKind);
  const tabs: { id: DeviceKind; label: string; icon: LucideIcon }[] = [
    { id: "ios", label: t("iPhone・iPad"), icon: Smartphone },
    { id: "android", label: "Android", icon: Smartphone },
    { id: "desktop", label: t("パソコン"), icon: Laptop },
  ];
  const install = async () => {
    if (await promptInstall()) toast(t("Kumo を追加しました"));
  };

  return (
    <Modal open onClose={onClose} title={t("アプリとして使う")} width={520}>
      <div className="p-4 space-y-4 text-[14px]">
        <p className="text-[13px] text-soft leading-relaxed">
          {t("スマホのホーム画面やパソコンに Kumo を追加すると、ほかのアプリと同じようにアイコンからすぐ開けます。アドレスバーのない広い画面で使えて、チャットの通知も受け取れます。")}
        </p>
        {state === "standalone" || state === "installed" ? (
          <div className="flex items-start gap-2 rounded-lg border border-emerald-300 bg-emerald-50 dark:bg-emerald-950/30 dark:border-emerald-900 px-3 py-2.5 text-[13px]">
            <CircleCheck size={16} className="mt-0.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <span>
              {state === "standalone"
                ? t("いま、アプリとして開いています。ほかの端末に追加するときは、下の手順で。")
                : t("追加しました。ホーム画面やデスクトップの Kumo から開けます。")}
            </span>
          </div>
        ) : state === "prompt" ? (
          <div className="flex items-center gap-3 rounded-lg border border-c p-3">
            <img src="/icons/icon-192.png" alt="" className="h-10 w-10 shrink-0 rounded-[10px]" />
            <div className="flex-1 min-w-0">
              <div className="font-medium">{t("このブラウザから、すぐに追加できます")}</div>
              <div className="text-[12px] text-soft">{t("ボタンを押して、出てきた画面で「インストール」を選びます。")}</div>
            </div>
            <button className="btn btn-primary shrink-0" onClick={() => void install()}>
              {t("インストール")}
            </button>
          </div>
        ) : null}

        <div role="tablist" aria-label={t("端末")} className="flex gap-1 rounded-lg bg-soft p-1">
          {tabs.map((x) => (
            <button
              key={x.id}
              role="tab"
              aria-selected={tab === x.id}
              onClick={() => setTab(x.id)}
              className={clsx(
                "flex-1 inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-1 sm:px-2 py-1.5 text-[13px]",
                tab === x.id ? "bg-[var(--bg)] dark:bg-white/10 font-medium shadow-sm" : "text-soft hover-bg",
              )}
            >
              {/* スマホの幅では、名前が折り返さないよう絵を出さない */}
              <x.icon size={14} className="hidden sm:block" /> {x.label}
            </button>
          ))}
        </div>
        <div role="tabpanel">{tab === "ios" ? <IosSteps /> : tab === "android" ? <AndroidSteps /> : <DesktopSteps />}</div>
      </div>
    </Modal>
  );
}

function IosSteps() {
  return (
    <>
      <Steps
        items={[
          t("Safari で Kumo を開きます。"),
          <Rich text={t("共有ボタン {0} をタップします。見つからないときは、アドレスバーの {1} から「共有」を選びます。")} parts={[<Key icon={Share} />, <Key icon={Ellipsis} />]} />,
          <Rich text={t("「ホーム画面に追加」{0} を選びます（出てこないときは、下へスクロール）。")} parts={[<Key icon={SquarePlus} />]} />,
          t("「Web アプリとして開く」があればオンのままにして、「追加」をタップします。"),
          t("ホーム画面にできた Kumo のアイコンから開いて、ログインします（Safari とは別に、最初の 1 回だけ）。"),
        ]}
      />
      <Note>{t("通知は、ホーム画面に追加した Kumo を開いて、メニューの「通知」でオンにすると届きます（iOS 16.4 以降）。")}</Note>
    </>
  );
}

function AndroidSteps() {
  return (
    <>
      <Steps
        items={[
          t("Chrome で Kumo を開きます。"),
          <Rich text={t("右上のメニュー {0} をタップします。")} parts={[<Key icon={EllipsisVertical} />]} />,
          t("「アプリをインストール」か「ホーム画面に追加」を選びます。"),
          t("「インストール」をタップします。ホーム画面とアプリの一覧に Kumo が出ます。"),
        ]}
      />
      <Note>{t("ほかのブラウザでも、メニューの「ホーム画面に追加」から追加できます。")}</Note>
    </>
  );
}

function DesktopSteps() {
  return (
    <div className="space-y-4">
      <section>
        <h3 className="mb-2 text-[13px] font-semibold">{t("Chrome・Edge")}</h3>
        <Steps
          items={[
            <Rich text={t("アドレスバーの右にある、インストールのアイコン {0} をクリックします。")} parts={[<Key icon={MonitorDown} />]} />,
            t("「インストール」をクリックします。"),
          ]}
        />
        <Note>
          {t("アイコンが無いときは、Chrome はメニューの「キャスト、保存、共有」→「ページをアプリとしてインストール」、Edge はメニューの「アプリ」→「このサイトをアプリとしてインストール」から。")}
        </Note>
      </section>
      <section>
        <h3 className="mb-2 text-[13px] font-semibold">{t("Mac の Safari")}</h3>
        <Steps items={[t("メニューバーの「ファイル」→「Dock に追加」をクリックします。"), t("「追加」をクリックします。")]} />
      </section>
      <Note>
        {t("追加した Kumo は、Dock・タスクバー・スタートメニューから、ほかのアプリと同じように開けます。追加の項目が無いブラウザ（Firefox など）では、Chrome・Edge・Safari で開いてください。")}
      </Note>
    </div>
  );
}

/** 番号つきの手順 */
function Steps({ items }: { items: ReactNode[] }) {
  return (
    <ol className="space-y-2.5">
      {items.map((s, i) => (
        <li key={i} className="flex gap-3">
          <span className="mt-px flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-[12px] font-semibold text-white">{i + 1}</span>
          <div className="min-w-0 pt-0.5 leading-relaxed">{s}</div>
        </li>
      ))}
    </ol>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <p className="mt-3 text-[12px] text-faint leading-relaxed">{children}</p>;
}

/** 手順の文の {0} {1} … に、画面にあるボタンの絵を入れる（訳した文でも位置はそのまま） */
function Rich({ text, parts }: { text: string; parts: ReactNode[] }) {
  return <>{text.split(/\{(\d+)\}/).map((s, i) => (i % 2 ? <span key={i}>{parts[Number(s)]}</span> : s))}</>;
}

/** 画面のボタンの見た目（「このアイコンを押す」の目印） */
function Key({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <span className="mx-0.5 inline-flex h-[22px] min-w-[22px] items-center justify-center rounded-md border border-c bg-soft px-1 align-middle">
      <Icon size={14} />
    </span>
  );
}
