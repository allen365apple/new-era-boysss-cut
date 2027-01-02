// 最後更新：2027-01-02 14:29（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：照推薦順序排，每列只留名稱、時間和必要的一句；其他收進提示
// 選語音模型的小選單：放在「語音辨識」旁邊，設定裡也是同一個。
import { useEffect, useState } from "react";
import { ChevronDown, FolderOpen } from "lucide-react";
import type { SpeechModel, SpeechModels } from "../api";
import { useT } from "../i18n";
import { selectActiveMedia, useProject } from "../store/project";
import { activeModel, byAdvice, HOUR_MS, sizeText, useSpeech, waitFor, waitText, type Wait } from "../store/speech";
import Badge from "../ui/Badge";
import { Button } from "../ui/index";
import MenuPanel, { type MenuItem } from "../ui/MenuPanel";

/** 白話的名稱；原名在游標提示裡。 */
const NAME: Record<string, string> = { "large-v3-turbo": "快又準", "large-v3": "最準", small: "最快", medium: "普通" };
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
  const pickFolder = useSpeech((s) => s.pickFolder);
  const [at, setAt] = useState<DOMRect | null>(null);
  useEffect(() => void refresh(), [refresh]);

  const active = activeModel(models);
  const dur = useProject((s) => selectActiveMedia(s)?.probe?.duration_ms ?? 0);
  const name = (m: SpeechModel) => (NAME[m.name] ? t(NAME[m.name]) : m.name);
  const size = (m: SpeechModel) => sizeText(m.size_mb - m.partial_mb);
  /** 粗估的前面加 ~。 */
  const time = (w: Wait) => `${w.basis === "rough" ? "~" : ""}${waitText(w.ms)}`;
  const tip = (m: SpeechModel, wait: Wait | null) => [NAME[m.name] ? m.name : t("你自己的模型"), m.path ? t("已經在這台電腦裡") : t("按下辨識時才下載（{size}）", { size: size(m) }), t(source(wait, models?.device))].join("\n");
  const row = (m: SpeechModel): MenuItem => {
    const wait = waitFor(dur || HOUR_MS, m, models?.device);
    return {
      label: (
        <span className="text-[14px] font-medium text-fg">
          {name(m)}
          {m.name === models?.suggested && (
            <Badge tone="accent" className="ml-1.5 align-[1px]">
              {t("推薦")}
            </Badge>
          )}
        </span>
      ),
      detail: [CATCH[m.name] && t(CATCH[m.name]), !m.path && `↓ ${size(m)}`].filter(Boolean).join(" · ") || undefined,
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
      { note: dur ? t("這一集要多久") : t("一小時的錄音要多久") },
      ...byAdvice(models).map(row),
      {
        label: <span className="text-xs text-fg/50">{t("選擇資料夾…")}</span>,
        icon: FolderOpen,
        title: [t("已經有 faster-whisper 格式的模型，直接用那個資料夾"), models.foreign.length ? t("電腦裡另外 {n} 個格式不同，用不到", { n: models.foreign.length }) : ""].filter(Boolean).join("\n"),
        onClick: () => void pickFolder(),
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
      {at && models && <MenuPanel anchor={{ rect: at, side: "bottom" }} items={items()} minWidthClass="w-[216px]" onClose={() => setAt(null)} />}
    </>
  );
}
