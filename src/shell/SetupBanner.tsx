// 最後更新：2027-01-02 06:51（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：錯誤訊息的紅字讀得清楚
import { AlertTriangle } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Button } from "../ui/index";
import Icon from "../ui/Icon";
import { useT } from "../i18n";
import { useSettings } from "../store/settings";
import { openSettings } from "../commands/appActions";

type Tone = "danger" | "warning" | "info";

const TONE: Record<Tone, string> = {
  danger: "bg-danger/10 text-danger-ink border-danger/20",
  warning: "bg-warning/10 text-warning border-warning/20",
  info: "bg-info/10 text-info border-info/20",
};

/** 找不到 ffmpeg 時擋在上面說清楚：沒有它不能讀音檔也不能輸出。 */
export default function SetupBanner() {
  const t = useT();
  const onOpenSettings = (focus?: "ffmpeg") => openSettings(focus ?? null);
  const loaded = useSettings((s) => s.loaded);
  const ffmpeg = useSettings((s) => s.ffmpeg);

  if (!loaded) return null;

  let tone: Tone;
  let icon: LucideIcon;
  let text: string;
  let action: React.ReactNode;

  if (ffmpeg && !ffmpeg.found) {
    tone = "danger";
    icon = AlertTriangle;
    text = t("找不到 ffmpeg，不能讀音檔也不能輸出");
    action = (
      <Button size="sm" variant="primary" onClick={() => onOpenSettings("ffmpeg")}>
        {t("指定 ffmpeg 路徑")}
      </Button>
    );
  } else return null;

  return (
    <div role="status" className={`shrink-0 px-3 py-1.5 text-xs flex items-center gap-3 border-b ${TONE[tone]}`}>
      <Icon icon={icon} size={14} />
      <span className="flex-1 min-w-0 truncate" title={text}>
        {text}
      </span>
      <span className="flex items-center gap-1 shrink-0">{action}</span>
    </div>
  );
}
