// 最後更新：2027-01-02 15:42（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：拉這一段的音量時不再每一格都寫進專案
import { useMemo } from "react";
import { ArchiveRestore, VolumeX, X } from "lucide-react";
import { useT } from "../i18n";
import { useProject } from "../store/project";
import { activeRange, selectedClips, useTimeline } from "../store/timeline";
import { formatMs } from "../time";
import { useDerived } from "../tracks/current";
import { lenOf } from "../tracks/model";
import { useEdits } from "../store/edits";
import { useTriedDb } from "../store/trial";
import { clearSelectedLane, laneState, patchSelectedLane, trySelectedLane } from "../stems/actions";
import { GAIN, lanesOf } from "../stems/model";
import { IconButton } from "../ui/index";
import { muteSelected } from "./actions";
import GainSlider, { signed } from "./GainSlider";
import { laneLabel } from "./TrackHeaders";

export const Line = () => <span className="mx-1.5 h-4 w-px shrink-0 bg-fg/10" aria-hidden />;

/**
 * 接在工具列左邊那排後面，選了東西才出現。上色、播放旁邊本來就有，剪掉（Delete）、放回來（R）在右鍵選單，這裡不重複
 * （只播選的這段：右鍵選單或 ⌥/）。淡入淡出拉片段角落的圓點、縮放到選取按 Z，也不放在這裡。
 * 長度放最後面：它的寬度會變，放前面會把按鈕推來推去。
 * `compact`：位置不夠寬的時候先把字收掉（名字、起訖時間），按鈕和長度留著。
 */
export default function SelectionBar({ compact = false }: { compact?: boolean }) {
  const t = useT();
  const mediaId = useProject((s) => s.activeMediaId);
  const d = useDerived(mediaId);
  const clips = useTimeline((s) => s.clips);
  const range = useTimeline((s) => s.range);
  const words = useTimeline((s) => s.words);
  const clearSelection = useTimeline((s) => s.clearSelection);
  // d 也是「剪輯變了」的訊號
  const sel = useMemo(() => {
    const picked = selectedClips(clips);
    const r = activeRange({ clips, range, words, gap: null, seam: null, lane: null });
    return { r, picked, muted: picked.length > 0 && picked.every((c) => c.muted), len: picked.length ? picked.reduce((sum, c) => sum + lenOf(c), 0) : r ? r.endMs - r.startMs : 0 };
  }, [clips, range, words, d]); // eslint-disable-line react-hooks/exhaustive-deps
  const { r, picked, len } = sel;
  const lane = useTimeline((s) => s.lane);
  const stems = useEdits((s) => (mediaId ? s.stems[mediaId] : undefined));
  if (mediaId && lane) {
    // 分軌拆開來修：選的是其中一條上的一段。靜音、音量都只改那一條，片段本身不動
    const lanes = lanesOf(mediaId, stems);
    const which = lanes.find((l) => l.id === lane.lane);
    const st = laneState(mediaId, lane);
    const span = lane.endMs - lane.startMs;
    const db = st.muted ? 0 : st.gainDb;
    return (
      <div className="flex min-w-0 items-center gap-0.5 overflow-hidden text-xs whitespace-nowrap" data-testid="selection-bar" data-lane={lane.lane}>
        <Line />
        {!compact && (
          <span className="mr-1 max-w-28 truncate text-fg/80" title={t("只改這一條，其他條和片段本身不動")}>
            {which ? laneLabel(t, lanes, which) : ""}
          </span>
        )}
        <IconButton icon={VolumeX} label={st.muted ? t("這一段取消靜音") : `${t("只有這一條的這一段靜音")}（Delete）`} active={st.muted} onClick={() => void patchSelectedLane(st.muted ? "clear" : null, st.muted ? "還原這一條的這一段" : "靜音這一條的這一段")} data-testid="lane-mute" />
        <GainSlider mediaId={mediaId} name="part" what={t("只有這一條的這一段音量")} db={db} range={GAIN} preview={(v) => trySelectedLane(mediaId, lane, v)} onSet={(v, merge) => void patchSelectedLane(v, "這一條這一段的音量", merge)} className="w-20" />
        <PartDb saved={st.muted ? null : db} />
        {st.any && <IconButton icon={ArchiveRestore} label={`${t("這一段回到沒改過")}（R）`} onClick={() => void clearSelectedLane()} data-testid="lane-clear" />}
        <span className="mono ml-2 text-fg/70 tabular-nums" title={t("選取範圍 · 長度")}>
          {!compact && `${formatMs(lane.startMs, { millis: false })}–${formatMs(lane.endMs, { millis: false })}`}
          <span className="ml-1.5 text-accent">{span < 60_000 ? `${(span / 1000).toFixed(2)}s` : formatMs(span, { millis: false })}</span>
        </span>
        <IconButton icon={X} label={t("清除選取（Esc）")} onClick={clearSelection} />
      </div>
    );
  }
  if (!mediaId || !(picked.length || range || words)) return null;

  return (
    <div className="flex min-w-0 items-center gap-0.5 overflow-hidden text-xs whitespace-nowrap" data-testid="selection-bar">
      <Line />
      {r && (
        <IconButton icon={VolumeX} label={sel.muted ? t("取消靜音") : t("靜音這段")} active={sel.muted} onClick={() => void muteSelected()} />
      )}
      <span className="mono ml-2 text-fg/70 tabular-nums" title={t("選取範圍 · 長度")}>
        {picked.length ? t("{n} 段", { n: picked.length }) : r ? (compact ? "" : `${formatMs(r.startMs, { millis: false })}–${formatMs(r.endMs, { millis: false })}`) : t("已剪掉")}
        {len > 0 && <span className="ml-1.5 text-accent">{len < 60_000 ? `${(len / 1000).toFixed(2)}s` : formatMs(len, { millis: false })}</span>}
      </span>
      <IconButton icon={X} label={t("清除選取（Esc）")} onClick={clearSelection} />
    </div>
  );
}

/** 拉桿旁邊的數字：拉的時候跟著手。null = 這一段是靜音的。 */
function PartDb({ saved }: { saved: number | null }) {
  const db = useTriedDb("part", saved ?? NaN);
  return <span className="mono w-16 shrink-0 text-right text-fg/70 tabular-nums">{Number.isNaN(db) ? "−∞" : signed(db)} dB</span>;
}
