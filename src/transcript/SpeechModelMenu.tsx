// 最後更新：2027-01-02 14:19（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：選單直接看得到快慢、準度、大約要幾分鐘和推薦
// 選語音模型的小選單：放在「語音辨識」旁邊，設定裡也是同一個。
import { useEffect, useState } from "react";
import { ChevronDown, Download, FolderOpen } from "lucide-react";
import type { SpeechModel, SpeechModels } from "../api";
import { useT } from "../i18n";
import { selectActiveMedia, useProject } from "../store/project";
import { activeModel, HOUR_MS, sizeText, useSpeech, waitFor, waitText } from "../store/speech";
import { formatDuration } from "../time";
import Badge from "../ui/Badge";
import { Button } from "../ui/index";
import MenuPanel, { type MenuItem } from "../ui/MenuPanel";

/** 白話的快慢和準度。模型的原名放小字。 */
const WORDS: Record<string, string> = {
  "large-v3": "最準，最慢",
  "large-v3-turbo": "快，也準",
  medium: "中等準，不算快",
  small: "最快，比較會聽錯",
};

/** 這些時間怎麼來的。 */
const SOURCE: Record<NonNullable<SpeechModels["device"]>, string> = {
  apple: "時間照 Mac 的 GPU 實測推算。這台電腦跑過一次，就改用它自己的速度。",
  nvidia: "時間是粗估，還沒在這台電腦上量過。跑過一次，就改用它自己的速度。",
  cpu: "這台電腦只能用處理器辨識，會慢很多。時間是粗估，跑過一次就改用它自己的速度。",
};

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
  const words = (m: SpeechModel) => (WORDS[m.name] ? t(WORDS[m.name]) : m.name);
  const row = (m: SpeechModel): MenuItem => {
    const wait = waitFor(dur || HOUR_MS, m, models?.device);
    const basis = wait?.basis === "here" ? t("這台電腦量過") : wait?.basis === "rough" ? t("粗估") : "";
    const left = sizeText(m.size_mb - m.partial_mb);
    return {
      label: (
        <span className="flex items-center gap-1.5">
          <span className="truncate">{words(m)}</span>
          {m.name === models?.suggested && <Badge>{t("推薦")}</Badge>}
        </span>
      ),
      detail: [WORDS[m.name] ? m.name : t("你自己的模型"), m.path ? t("在這台電腦裡") : m.partial_mb ? t("還要下載 {size}", { size: left }) : t("要先下載 {size}", { size: left })].join(" · "),
      trailing: (
        <>
          <span className="block tabular-nums text-fg/85">{wait ? t("約 {est}", { est: waitText(wait.ms) }) : t("跑過才知道")}</span>
          {basis && <span className="block text-[11px] leading-4 text-fg/50">{basis}</span>}
        </>
      ),
      icon: m.path ? undefined : Download,
      checked: m === active || undefined,
      dataId: `speech.${m.name}`,
      title: m.path ?? t("按下辨識時才下載"),
      onClick: () => void choose(m),
    };
  };
  const items = (): MenuItem[] => {
    if (!models) return [];
    const here = models.rows.filter((m) => m.path);
    const there = models.rows.filter((m) => !m.path);
    return [
      { note: dur ? t("辨識這一集（{dur}）要多久", { dur: formatDuration(dur) }) : t("辨識一小時的錄音要多久") },
      ...here.map(row),
      ...(here.length && there.length ? [{ separator: true }] : []),
      ...there.map(row),
      ...(models.rows.every((m) => m.pace) ? [] : [{ note: t(SOURCE[models.device ?? "nvidia"]) }]),
      { separator: true },
      { label: t("選擇資料夾…"), icon: FolderOpen, title: t("已經有 faster-whisper 格式的模型，直接用那個資料夾"), onClick: () => void pickFolder() },
      ...(models.foreign.length ? [{ label: t("另外 {n} 個格式不同，用不到", { n: models.foreign.length }), muted: true, title: models.foreign.join("\n") } as MenuItem] : []),
    ];
  };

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
        title={`${t("辨識模型")}${active ? `\n${active.name}\n${active.path ? t("在這台電腦裡") : t("還沒下載（{size}）", { size: sizeText(active.size_mb) })}` : ""}`}
        onClick={(e) => {
          if (at) return setAt(null);
          setAt(e.currentTarget.getBoundingClientRect());
          void refresh();
        }}
      >
        {active ? words(active) : "…"}
        {active && variant === "secondary" && WORDS[active.name] && <span className="ml-1.5 text-[11px] text-fg/50">{active.name}</span>}
      </Button>
      {at && models && <MenuPanel anchor={{ rect: at, side: "bottom" }} items={items()} minWidthClass="w-[320px]" onClose={() => setAt(null)} />}
    </>
  );
}
