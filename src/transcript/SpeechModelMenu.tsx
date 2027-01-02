// 最後更新：2027-01-02 16:05（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：語音模型選單最上面多一句白話：這是什麼、不確定選哪個
// 選語音模型的小選單：放在「語音辨識」旁邊，設定裡也是同一個。
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowDownToLine, ChevronDown, Search } from "lucide-react";
import type { SpeechModel, SpeechModels } from "../api";
import { useT } from "../i18n";
import { openDialog } from "../store/dialogs";
import { selectActiveMedia, useProject } from "../store/project";
import { activeModel, byAdvice, HOUR_MS, MODEL_NAME, needsRoom, sizeText, useSpeech, waitFor, waitText, type Wait } from "../store/speech";
import Badge from "../ui/Badge";
import Icon from "../ui/Icon";
import { Button } from "../ui/index";
import MenuPanel, { type MenuItem } from "../ui/MenuPanel";

/** 選之前要知道的缺點。時間看得出來的（最準的最慢）不用再寫。 */
const CATCH: Record<string, string> = { small: "比較會聽錯" };

/** 時間怎麼來的。 */
function source(wait: Wait | null, device: SpeechModels["device"]): string {
  if (!wait) return "還沒跑過，不知道要多久";
  if (wait.basis === "here") return "時間照這台電腦之前跑的速度算";
  if (wait.basis === "measured") return "時間照 Mac 的 GPU 實測推算，跑過一次就改用這台電腦的速度";
  return device === "cpu" ? "時間是粗估：這台電腦只能用處理器，會慢很多。跑過一次就改用它的速度" : "時間是粗估，跑過一次就改用這台電腦的速度";
}

export default function SpeechModelMenu({ variant = "ghost" }: { variant?: "ghost" | "secondary" }) {
  const t = useT();
  const models = useSpeech((s) => s.models);
  const refresh = useSpeech((s) => s.refresh);
  const choose = useSpeech((s) => s.choose);
  const [at, setAt] = useState<DOMRect | null>(null);
  useEffect(() => void refresh(), [refresh]);

  const active = activeModel(models);
  const dur = useProject((s) => selectActiveMedia(s)?.probe?.duration_ms ?? 0);
  const name = (m: SpeechModel) => (MODEL_NAME[m.name] ? t(MODEL_NAME[m.name]) : m.name);
  const space = (m: SpeechModel) => sizeText(m.disk_mb ?? m.size_mb);
  /** 粗估的前面加 ~。 */
  const time = (w: Wait) => `${w.basis === "rough" ? "~" : ""}${waitText(w.ms)}`;
  /** 這個模型在哪裡、還要不要下載。 */
  const where = (m: SpeechModel) => {
    if (m.from) return t("直接用 {app} 的，不多佔空間", { app: m.from });
    if (m.path) return t("已經在這台電腦裡");
    return m.partial_mb ? t("下載到一半，還剩 {size}。按下辨識時接著下載", { size: sizeText(m.size_mb - m.partial_mb) }) : t("還沒下載，按下辨識時才下載");
  };
  const tip = (m: SpeechModel, wait: Wait | null) => [m.known ? "" : t("你自己的模型"), where(m), t(source(wait, models?.device))].filter(Boolean).join("\n");
  const row = (m: SpeechModel): MenuItem => {
    const wait = waitFor(dur || HOUR_MS, m, models?.device);
    const room = needsRoom(m, models?.free_mb);
    return {
      label: (
        <>
          <span className="text-[14px] font-medium text-fg">{name(m)}</span>
          {m.name === models?.suggested && (
            <Badge tone="accent" className="ml-1.5 align-[1px]">
              {t("推薦")}
            </Badge>
          )}
          {CATCH[m.name] && <span className="ml-1.5 text-[11px] text-fg/45">{t(CATCH[m.name])}</span>}
        </>
      ),
      detail: room ? (
        <span className="text-warning">{t("硬碟要空出 {size}，現在剩 {free}", { size: sizeText(room), free: sizeText(models?.free_mb ?? 0) })}</span>
      ) : (
        <span className="tabular-nums">
          {m.known && `${m.name} · `}
          {space(m)}
          {!m.path && <Icon icon={ArrowDownToLine} size={11} className="ml-1 inline align-[-1px]" />}
        </span>
      ),
      trailing: <span className="tabular-nums text-fg">{wait ? time(wait) : "—"}</span>,
      checked: m === active || undefined,
      dataId: `speech.${m.name}`,
      title: tip(m, wait),
      onClick: () => void choose(m),
    };
  };
  const items = (): MenuItem[] => {
    if (!models) return [];
    return [
      { note: t("把聲音聽寫成字的 AI。不確定就用推薦的那個。") },
      { note: dur ? t("這一集要多久") : t("一小時的錄音要多久") },
      ...byAdvice(models).map(row),
      { separator: true },
      {
        label: t("電腦裡有模型了，幫我找"),
        icon: Search,
        title: t("像是 Memo AI、MacWhisper 下載過的，也可以自己選資料夾"),
        dataId: "speech.find",
        onClick: () => openDialog("speechModels"),
      },
    ];
  };
  // 沒放錄音就不寫時間：按鈕上沒地方說那是一小時的
  const now = active && waitFor(dur, active, models?.device);

  return (
    <>
      <Button
        size="sm"
        variant={variant}
        iconRight={ChevronDown}
        full={variant === "secondary"}
        className={variant === "secondary" ? "justify-between" : ""}
        aria-haspopup="menu"
        aria-expanded={!!at}
        data-testid="speech-model"
        title={`${t("辨識模型")}${active ? `\n${tip(active, waitFor(dur || HOUR_MS, active, models?.device))}` : ""}`}
        onClick={(e) => {
          if (at) return setAt(null);
          setAt(e.currentTarget.getBoundingClientRect());
          void refresh();
        }}
      >
        {active ? [name(active), now && time(now)].filter(Boolean).join(" · ") : "…"}
      </Button>
      {/* 掛到最外層：設定視窗有進場動畫的 transform，放在裡面的話 fixed 會從視窗的左上角算起 */}
      {at &&
        models &&
        createPortal(
          <div className="relative z-[120]">
            <MenuPanel anchor={{ rect: at, side: "bottom" }} items={items()} minWidthClass="w-[248px]" onClose={() => setAt(null)} />
          </div>,
          document.body,
        )}
    </>
  );
}
