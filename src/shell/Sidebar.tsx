// 最後更新：2027-01-02 06:51（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：錯誤訊息的紅字讀得清楚
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeftToLine, ArrowRightToLine, AudioLines, Check, ListX, Mic, Music, Play, Plus, ScanText, Trash, TriangleAlert, X } from "lucide-react";
import Icon from "../ui/Icon";
import { IconButton, Spinner } from "../ui/index";
import MenuPanel, { type MenuItem } from "../ui/MenuPanel";
import { useRightClick } from "../ui/rightClick";
import { useT } from "../i18n";
import { cancelLocalAnalysis } from "../pipeline/waveform";
import { pause, seek, togglePlayback } from "../engine/player";
import { useEdits } from "../store/edits";
import { useJobs, type JobKind } from "../store/jobs";
import { useProject, type MediaItem } from "../store/project";
import { useTranscript } from "../store/transcript";
import { formatDuration } from "../time";
import * as A from "../commands/appActions";
import { endMediaDrag, MEDIA_DRAG, startMediaDrag } from "../timeline/mediaDrag";
import { useTakeStatus } from "../takes/status";
import { dragHandle, Grip } from "./DockPanel";

/** 雙擊主要錄音：從頭播。 */
function playFromStart() {
  pause();
  seek(0);
  togglePlayback();
}

/** 做好的工作再留這麼久就收掉：要看的是媒體清單。失敗的留著，讓他自己關。 */
const DONE_MS = 8000;

const KIND_LABEL: Record<JobKind, string> = {
  prepare: "前處理",
  waveform: "波形",
  analyze: "語音辨識",
  render: "輸出",
  separate: "去人聲",
  verify: "驗收",
  convert: "轉檔",
  merge: "合併",
  align: "對齊",
  outline: "分析章節",
  join: "接順",
  stems: "分軌",
  proof: "AI 校對",
  shownotes: "上架文案",
};

export default function Sidebar() {
  const t = useT();
  const onOpen = () => void A.openMedia();
  const onAnalyze = (mediaId: string) => A.analyzeWithPreflight(mediaId);
  const all = useProject((s) => s.media);
  // 分軌拆出來的檔案跟著主錄音走，不用自己佔一格
  const stems = useEdits((s) => s.stems);
  const media = useMemo(() => {
    const hide = new Set(Object.values(stems).flatMap((x) => x.list.flatMap((y) => (y.mediaId ? [y.mediaId] : []))));
    return hide.size ? all.filter((m) => !hide.has(m.id)) : all;
  }, [all, stems]);
  const activeId = useProject((s) => s.activeMediaId);
  // 主要錄音整段都剪掉了：可以從這裡再拖回時間軸
  const gone = useEdits((s) => !!activeId && !!s.timelines[activeId] && !s.timelines[activeId]!.tracks.some((x) => x.clips.some((c) => c.mediaId === activeId)));
  const takes = useTakeStatus();
  const joining = useJobs((s) => s.jobs.find((j) => j.kind === "merge" && j.mediaId === activeId && j.status === "running")?.pct);
  const pending = useProject((s) => !!activeId && !!(s.analysis[activeId]?.pending as unknown[] | undefined)?.length);
  const removeMedia = useProject((s) => s.removeMedia);
  const local = useTranscript((s) => s.local);
  const everyJob = useJobs((s) => s.jobs);
  const [now, setNow] = useState(Date.now());
  const jobs = everyJob.filter((j) => j.status === "running" || j.status === "queued" || j.status === "error" || now - (j.endedAt ?? j.startedAt) < DONE_MS);
  const fading = jobs.some((j) => j.status === "done" || j.status === "canceled");
  useEffect(() => {
    setNow(Date.now());
    if (!fading) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [everyJob, fading]);
  const cancelJob = useJobs((s) => s.cancel);
  const removeJob = useJobs((s) => s.remove);
  const clearFinished = useJobs((s) => s.clearFinished);

  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const remove = (id: string) => {
    cancelLocalAnalysis(id);
    removeMedia(id);
  };
  const itemsOf = (m: MediaItem): MenuItem[] => {
    const main = m.id === activeId;
    return [
      ...(main
        ? [{ label: t("從頭播放"), icon: Play, onClick: playFromStart }]
        : [
            { label: t("當成主要錄音"), icon: Mic, onClick: () => void A.makeMain(m.id) },
            ...(activeId
              ? [
                  { label: t("接在主要錄音後面"), icon: ArrowRightToLine, onClick: () => void A.joinMedia(m.id, "after") },
                  { label: t("接在主要錄音前面"), icon: ArrowLeftToLine, onClick: () => void A.joinMedia(m.id, "before") },
                  { label: t("放到播放線：錄音"), icon: Mic, onClick: () => void A.addTo("voice", [m.path]) },
                  { label: t("放到播放線：音效配樂"), icon: Music, onClick: () => void A.addTo("audio", [m.path]) },
                ]
              : []),
          ]),
      ...(main && m.analysis !== "ready" && m.analysis !== "analyzing" ? [{ label: t("語音辨識"), icon: ScanText, onClick: () => onAnalyze(m.id) }] : []),
      { separator: true },
      { label: t("從專案移除"), title: t("檔案還在電腦上"), icon: Trash, danger: true, onClick: () => remove(m.id) },
    ];
  };
  const sample = media.find((m) => m.id !== activeId) ?? media[0];
  useRightClick("media", sample ? { where: t("媒體清單的檔案上"), items: () => itemsOf(sample), el: () => list.current?.querySelector(`[data-media="${sample.id}"]`) ?? null } : null);
  // 剛加進來的捲到看得到的地方
  const count = useRef(media.length);
  useEffect(() => {
    if (media.length > count.current) list.current?.lastElementChild?.scrollIntoView({ block: "nearest" });
    count.current = media.length;
  }, [media.length]);

  /** 每列右側一顆圖示：有沒有逐字稿；還沒有就是「語音辨識」按鈕。 */
  const rowStatus = (m: MediaItem, active: boolean) => {
    const wave = jobs.some((j) => j.kind === "waveform" && j.mediaId === m.id && j.status === "running");
    if (m.analysis === "analyzing" || wave) return <Spinner size={14} className="text-fg/60" />;
    if (active && pending) return <IconButton icon={ScanText} label={`${t("語音辨識")}\n${t("接上的那一段還沒有逐字稿")}`} box="w-6 h-6" onClick={() => void A.recognizeRest()} />;
    if (m.analysis === "ready") {
      return (
        <span title={t("有逐字稿")} className="text-success">
          <Icon icon={Check} size={16} />
        </span>
      );
    }
    if (m.analysis === "error" && !active) {
      return (
        <span title={`${t("辨識失敗")}\n${m.error ?? ""}`} className="text-danger">
          <Icon icon={TriangleAlert} size={16} />
        </span>
      );
    }
    if (active) {
      return (
        <IconButton
          icon={ScanText}
          label={m.analysis === "error" ? `${t("重試")}\n${m.error ?? ""}` : t("語音辨識")}
          box="w-6 h-6"
          className={m.analysis === "error" ? "text-danger" : ""}
          onClick={(e) => {
            e.stopPropagation();
            onAnalyze(m.id);
          }}
        />
      );
    }
    return local[m.id] ? (
      <span title={t("波形就緒")} className="text-fg/40">
        <Icon icon={AudioLines} size={16} />
      </span>
    ) : null;
  };
  /** 拖的時候跟著滑鼠的小圖示。瀏覽器要它真的在頁面上才畫得出來，所以放在畫面外。 */
  const chip = useRef<HTMLDivElement>(null);
  const finished = jobs.some((j) => j.status !== "running" && j.status !== "queued");

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col bg-panel text-sm" data-testid="media" data-takes={takes.kind} data-parts={takes.parts} data-missing={takes.missing.join(",") || undefined} data-busy={takes.busy || undefined}>
      <div {...dragHandle("media")} className="flex h-9 shrink-0 cursor-grab select-none items-center gap-1 border-b border-fg/8 pl-1 pr-1.5 active:cursor-grabbing">
        <Grip />
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium leading-normal text-fg/80">{t("媒體")}</span>
        <IconButton icon={Plus} label={t("開啟音檔")} iconSize={15} onClick={onOpen} />
      </div>
      <div ref={list} className="min-h-[6.5rem] flex-1 overflow-auto">
        {media.map((m) => {
            const active = m.id === activeId;
            return (
              <div
                key={m.id}
                data-media={m.id}
                data-row-name={m.name}
                draggable={!active || gone}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ id: m.id, x: e.clientX, y: e.clientY });
                }}
                onDragStart={(e) => {
                  e.dataTransfer.setData(MEDIA_DRAG, m.id);
                  e.dataTransfer.effectAllowed = "copy";
                  // 圖示放在滑鼠的左上方：預覽的片段從滑鼠往右長，才不會被蓋住
                  const c = chip.current;
                  if (c) e.dataTransfer.setDragImage(c, c.offsetWidth, c.offsetHeight);
                  startMediaDrag(m.id);
                }}
                onDragEnd={endMediaDrag}
                onDoubleClick={active ? playFromStart : undefined}
                title={[m.name, m.probe?.audio && `${m.probe.audio.codec} · ${Math.round(m.probe.audio.sample_rate / 1000)}k · ${m.probe.audio.channels}ch`, active && !gone ? t("主要錄音") : t("拖到時間軸的「錄音」或「音效配樂」"), active && t("雙擊從頭播放")].filter(Boolean).join("\n")}
                className={`group relative flex items-center gap-2 px-3 py-2 border-b border-fg/5 ${active ? "bg-fg/8" : "hover:bg-fg/5"} ${!active || gone ? "cursor-grab active:cursor-grabbing" : ""}`}
              >
                <span className={`shrink-0 ${active ? "text-fg" : "text-fg/50"}`}>
                  <Icon icon={active ? Mic : Music} size={16} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="line-clamp-2 break-all leading-snug text-fg/90">{m.name}</div>
                  <div className="text-[11px] text-fg/55 mono truncate">{m.probe ? formatDuration(m.probe.duration_ms) : "—"}</div>
                </div>
                {rowStatus(m, active)}
                {/* 滑鼠移上去才蓋在右邊：平常把寬度留給檔名 */}
                <span className="absolute inset-y-px right-1 flex items-center gap-0.5 rounded bg-elevated px-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 has-[[data-point]]:opacity-100" onDoubleClick={(e) => e.stopPropagation()}>
                  {!active && <IconButton icon={Mic} label={`${t("當成主要錄音")}\n${t("逐字稿和章節跟著它")}`} iconSize={14} box="w-6 h-6" onClick={() => void A.makeMain(m.id)} />}
                  <IconButton icon={Trash} label={`${t("從專案移除")}\n${t("檔案還在電腦上")}`} iconSize={14} box="w-6 h-6" onClick={() => remove(m.id)} />
                </span>
              </div>
            );
          })}
        {activeId && (
          <button
            type="button"
            data-testid="add-take"
            disabled={takes.busy}
            onClick={() => void A.addNextTake()}
            title={takes.kind === "missing" ? t("是同一場錄音，但中間少了第 {n} 段", { n: takes.missing.join(t("、")) }) : t("同一場錄音切成好幾檔的，接成一份")}
            className="m-2 flex h-8 w-[calc(100%-1rem)] items-center justify-center gap-1.5 rounded-md border border-dashed border-fg/20 text-xs text-fg/60 hover:border-fg/40 hover:text-fg disabled:opacity-60"
          >
            {takes.busy ? <Spinner size={13} /> : <Icon icon={takes.kind === "missing" ? TriangleAlert : ArrowRightToLine} size={13} className={takes.kind === "missing" ? "text-warning" : ""} />}
            {takes.busy ? `${t("正在接…")}${joining ? ` ${Math.round(joining)}%` : ""}` : takes.kind === "missing" ? t("少了第 {n} 段", { n: takes.missing.join(t("、")) }) : t("接下一段錄音")}
          </button>
        )}
      </div>
      {createPortal(
        <div ref={chip} aria-hidden data-testid="media-drag-chip" className="pointer-events-none fixed -left-24 top-0 grid h-7 w-7 place-items-center rounded-md border border-fg/20 bg-elevated text-fg">
          <Icon icon={Music} size={16} />
        </div>,
        document.body,
      )}
      {jobs.length > 0 && (
        <div className="max-h-[38%] min-h-0 shrink overflow-auto border-t border-fg/10" data-testid="jobs">
          {finished && (
            <div className="flex justify-end px-2 pt-1">
              <IconButton icon={ListX} label={t("清除已完成")} box="w-6 h-6" onClick={clearFinished} />
            </div>
          )}
          {jobs
            .slice()
            .reverse()
            .map((j) => {
              const live = j.status === "running" || j.status === "queued";
              return (
                <div key={j.id} className="px-3 py-1.5 text-xs" title={[j.step, j.message].filter(Boolean).join("\n") || undefined}>
                  <div className="flex items-center gap-2">
                    {!live && <Icon icon={j.status === "done" ? Check : j.status === "error" ? TriangleAlert : X} size={14} className={j.status === "done" ? "text-success" : j.status === "error" ? "text-danger" : "text-fg/40"} />}
                    <span className="min-w-0 flex-1 truncate text-fg/75">{t(KIND_LABEL[j.kind])}</span>
                    {live && j.pct != null && <span className="mono text-fg/50">{Math.round(j.pct)}%</span>}
                    <IconButton icon={X} label={live ? t("取消") : t("移除")} iconSize={14} box="w-5 h-5" onClick={() => (live ? cancelJob(j.id) : removeJob(j.id))} />
                  </div>
                  {live && (
                    <div className="mt-1 h-1 overflow-hidden rounded-full bg-fg/10">
                      {j.pct == null ? (
                        <div className="progress-track h-full">
                          <div className="progress-thumb" />
                        </div>
                      ) : (
                        <div className="h-full bg-accent" style={{ width: `${Math.max(2, Math.min(100, j.pct))}%` }} />
                      )}
                    </div>
                  )}
                  {j.error && <div className="mt-1 break-all text-[11px] text-danger-ink">{j.error}</div>}
                </div>
              );
            })}
        </div>
      )}
      {menu && media.some((m) => m.id === menu.id) && <MenuPanel anchor={menu} items={itemsOf(media.find((m) => m.id === menu.id)!)} onClose={() => setMenu(null)} />}
    </div>
  );
}
