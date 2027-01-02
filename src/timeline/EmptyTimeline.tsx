// 最後更新：2027-01-02 14:49（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：時間軸下面那一區改叫「音效」
import { useState, type DragEvent } from "react";
import { Mic, Music, X, type LucideIcon } from "lucide-react";
import { addTo } from "../commands/appActions";
import { useT } from "../i18n";
import { baseName } from "../project/recent";
import { useProject } from "../store/project";
import { useWaiting } from "../store/waiting";
import type { Zone } from "../tracks/zones";
import Icon from "../ui/Icon";
import { draggedMedia, MEDIA_DRAG } from "./mediaDrag";

/** 還沒有主要錄音：兩區各一個框，點一下選檔，也可以從媒體清單或 Finder 拖進來。 */
export default function EmptyTimeline() {
  const t = useT();
  const waiting = useWaiting((s) => s.paths);
  return (
    <div className="flex min-h-0 w-full flex-1 flex-col gap-2 bg-well p-3" data-testid="timeline-empty">
      <Box zone="voice" icon={Mic} label={t("加入錄音")} grow="flex-[2]" />
      <Box zone="audio" icon={Music} label={t("加入音效")} grow="flex-1" />
      {waiting.length > 0 && (
        <div className="flex shrink-0 flex-wrap gap-1.5">
          {waiting.map((p) => (
            <span key={p} title={p} className="flex h-6 max-w-60 items-center gap-1 rounded-sm border border-fg/10 bg-elevated pl-2 pr-1 text-xs text-fg/80">
              <Icon icon={Music} size={12} className="shrink-0 text-fg/50" />
              <span className="truncate">{baseName(p)}</span>
              <button type="button" aria-label={t("移除")} title={t("移除")} onClick={() => useWaiting.getState().remove(p)} className="shrink-0 text-fg/40 hover:text-fg">
                <Icon icon={X} size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function Box({ zone, icon, label, grow }: { zone: Zone; icon: LucideIcon; label: string; grow: string }) {
  const [over, setOver] = useState(false);
  const mine = (e: DragEvent) => e.dataTransfer.types.includes(MEDIA_DRAG);
  return (
    <button
      type="button"
      data-zone={zone}
      onClick={() => void addTo(zone)}
      onDragOver={(e) => {
        if (mine(e)) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        }
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const item = mine(e) ? useProject.getState().media.find((m) => m.id === draggedMedia()) : undefined;
        if (!item) return;
        e.preventDefault();
        void addTo(zone, [item.path]);
      }}
      className={`flex min-h-0 ${grow} w-full items-center justify-center gap-2 rounded-md border border-dashed text-sm transition-colors hover:border-fg/40 hover:text-fg ${over ? "border-accent bg-accent/10 text-fg" : "border-fg/20 text-fg/60"}`}
    >
      <Icon icon={icon} size={18} />
      {label}
    </button>
  );
}
