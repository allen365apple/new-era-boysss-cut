// 最後更新：2027-01-02 15:14（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：合併 next-cut2 和共用的 Gemini 付費 API
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArchiveRestore, Bot, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, ListOrdered, MessagesSquare, Paintbrush, Pencil, Play, RefreshCw, Scissors, WandSparkles } from "lucide-react";
import { coverage, type Cut, type CutRange } from "../analysis/cuts";
import { joinedSentences, joinSpot } from "../analysis/join";
import { basisOf, chapterSpans, cutRangeOf, sentenceText, spanOf, type OutlinePoint, type ShownPart } from "../analysis/outline";
import type { Transcript } from "../analysis/types";
import { menuOf } from "../commands/menuModel";
import { pause, playRange, seek, seekSrc, togglePlayback } from "../engine/player";
import { t, useT } from "../i18n";
import { chapterize } from "../pipeline/chapterize";
import { runJoin } from "../pipeline/join";
import { openChapters, useChapterFold } from "../store/chapterFold";
import { chapterRows, GONE, type ChapterRow } from "../store/chapterRows";
import { useChapters } from "../store/chapters";
import { useDialogs } from "../store/dialogs";
import { useJobs } from "../store/jobs";
import { useOutline } from "../store/outline";
import { usePlayback } from "../store/playback";
import { selectActiveMedia, useProject } from "../store/project";
import { aiState, agentBackend, useSettings } from "../store/settings";
import { useTimeline } from "../store/timeline";
import { useUi } from "../store/ui";
import { formatDuration, formatLen } from "../time";
import { cutOut, cutRanges, restoreRange, revertJoin } from "../timeline/actions";
import ChapterChip from "../timeline/ChapterChip";
import { canDrop, canLift, dropChapter, slotAt, slotName } from "../timeline/chapterDrop";
import { edgePull, hold, type Point } from "../timeline/hold";
import WaveContextMenu, { type MenuItem } from "../timeline/WaveContextMenu";
import { colorOf } from "../tracks/colors";
import { derivedOf, useDerived } from "../tracks/current";
import { outRuns, outStart, toOut, type Derived } from "../tracks/derive";
import { namedParts, originsOf, type NamedPart } from "../tracks/parts";
import { heardIn } from "../tracks/sections";
import { Button, EmptyState, IconButton, Segmented, Spinner } from "../ui/index";
import Icon from "../ui/Icon";
import { useRightClick } from "../ui/rightClick";
import { DockFrame, DockHeader } from "./DockPanel";
import { toast, uiConfirm } from "../ui";
import { withOrigin } from "../journal/store";

const NO_JOINS: ReadonlyMap<string, Cut> = new Map();

type Block = Pick<OutlinePoint, "from" | "to">;

/** 選著的這一段從頭播。 */
const playFrom = (ms: number) => {
  pause();
  seek(ms);
  togglePlayback();
};

/** 滑鼠離清單左右這麼遠就不算要放在這裡。 */
const AWAY_PX = 48;

/** 正在拖第幾列、放開會放到第幾格（null：放在這裡沒有差）。 */
interface Lifted {
  who: number;
  g: number | null;
  at: Point;
}

/** 按住一章上下拖。只負責畫面上的位置，搬動交給 chapterDrop。 */
function useChapterDrag(mediaId: string | null, rows: readonly ChapterRow[]) {
  const box = useRef<HTMLDivElement>(null);
  const [lifted, setLifted] = useState<Lifted | null>(null);
  const latest = useRef(rows);
  latest.current = rows;
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  const press = (e: React.PointerEvent, who: number) => {
    // Mac 的 Ctrl＋點是右鍵；旁邊的展開、改名、剪刀照舊
    if (!mediaId || e.button !== 0 || e.ctrlKey || (e.target as Element).closest("button:not([data-grab])")) return;
    // 拖到一半清單變了（AI 剛好剪了別的）：第幾列已經不是同一章，這次不搬
    let base = latest.current;
    const slot = (p: Point): number | null => {
      if (latest.current !== base) return null;
      const el = box.current;
      if (!el) return null;
      const r = el.getBoundingClientRect();
      if (p.clientX < r.left - AWAY_PX || p.clientX > r.right + AWAY_PX) return null;
      const mids = [...el.querySelectorAll("[data-slot]")].map((x) => {
        const s = x.getBoundingClientRect();
        return (s.top + s.bottom) / 2;
      });
      const g = slotAt(mids, Math.max(r.top, Math.min(r.bottom, p.clientY)));
      return canDrop(latest.current, who, g) ? g : null;
    };
    stop.current = hold(e, {
      start: () => {
        base = latest.current;
        return canLift(mediaId, base[who]);
      },
      move: (at) => {
        const g = slot(at);
        setLifted((was) => (was && was.g === g ? was : { who, g, at: was?.at ?? at }));
      },
      scroll: (p) => {
        const el = box.current;
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const was = el.scrollTop;
        el.scrollTop += edgePull(p.clientY, r.top, r.bottom);
        return el.scrollTop !== was;
      },
      end: (ok, p) => {
        const g = ok ? slot(p) : null;
        setLifted(null);
        if (g !== null) withOrigin("chapter", () => dropChapter(mediaId, latest.current, who, g));
      },
    });
  };
  return { box, lifted, press };
}

/** 放開會放在這裡。不佔高度，清單不會跟著跳。 */
const DropLine = () => (
  <div className="relative z-20 h-0" data-testid="chapter-drop">
    <div className="absolute inset-x-2 -top-px h-[3px] rounded-full bg-accent" />
  </div>
);

/** 在哪裡按了右鍵、那一列有什麼。items 是打開的時候才算的。 */
type OpenMenu = (e: React.MouseEvent, items: () => MenuItem[]) => void;

/** 一列的動作：左鍵、右鍵、旁邊的剪刀共用。 */
function rowActions({ block, part, at, title, gone, head, mediaId, transcript, section }: { block: Block; part: CutRange | null; at: number; title: string; gone: boolean; head: boolean; mediaId: string; transcript: Transcript; section?: { id: string; startMs: number } }) {
  const all = cutRangeOf(transcript, block.from, block.to);
  const pick = () => {
    seek(at);
    useTimeline.getState().setWords(all);
  };
  const go = () => {
    // 一起選起來：波形與逐字稿看得到這一塊有多長，也可以直接按 Delete
    if (!part) return pick();
    seek(at);
    useTimeline.getState().setRange(part);
  };
  const cut = () => {
    const label = t("剪掉「{title}」", { title });
    withOrigin("chapter", () => (part ? cutOut(mediaId, part, label) : cutRanges(mediaId, [all], label)));
    useTimeline.getState().clearSelection();
  };
  const back = () => void withOrigin("chapter", () => restoreRange(mediaId, all, { asBefore: true }));
  const name = () => {
    seekSrc(section!.startMs);
    useTimeline.getState().setNaming(section!.id);
  };
  const cutLabel = head && !part ? t("剪掉整段") : t("剪掉");
  const items = (): MenuItem[] => {
    if (gone) return [{ label: t("放回來"), icon: ArchiveRestore, onClick: back }];
    return [
      { label: t("從這裡播放"), icon: Play, onClick: () => playFrom(at) },
      // 分成好幾段的一章：搬是整章一起，剪只剪這一段，兩個都寫清楚
      ...menuOf("edit.moveTo").map((x) => ("label" in x && part ? { ...x, label: t("整章搬移") } : x)),
      { label: part ? t("剪掉這一段") : cutLabel, icon: Scissors, onClick: cut },
      ...(section ? [{ label: t("改名字、換顏色"), icon: Pencil, onClick: name }] : []),
    ];
  };
  return { go, pick, cut, back, name, cutLabel, items };
}

const close = () => useUi.getState().setRailOpen(false);

/** AI 分好的章節。點一下跳過去聽，垃圾桶整塊剪掉。預設在逐字稿右邊，可以拖到最右邊變成直的一整條，或浮著。 */
export default function ChaptersPanel() {
  const t = useT();
  const media = useProject(selectActiveMedia);
  const mediaId = media?.id ?? null;
  const { transcript, outline, sections, parts, byColor, view } = useChapters(mediaId);
  const d = useDerived(mediaId);
  const cuts = d.cuts;
  const job = useJobs((s) => s.jobs.filter((j) => j.kind === "outline" && j.mediaId === mediaId).pop() ?? null);
  const busy = job?.status === "running";
  const noAi = useSettings((x) => ["missing", "login", "unset", "blocked"].includes(aiState(agentBackend(), x)));
  const joins = useMemo(() => (transcript ? joinsAfter(parts, transcript, cuts) : NO_JOINS), [parts, transcript, cuts]);
  // 塗的範圍跟上次分析時不一樣了
  const stale = useMemo(() => view === "color" && !!transcript && sections.length > 0 && basisOf(sections, transcript) !== outline?.basis, [view, transcript, sections, outline]);
  const rows = useMemo(() => (transcript ? chapterRows(parts, d, transcript, view === "color" ? sections : []) : []), [parts, d, transcript, view, sections]);
  const { box, lifted, press } = useChapterDrag(mediaId, rows);
  const isLifted = (r: ChapterRow) => !!lifted && (rows[lifted.who]?.part ?? rows[lifted.who]?.named) === (r.part ?? r.named);
  // 預設全部收著：一集十幾段全展開太長，先看大段再點開要看的
  const opened = useChapterFold((s) => openChapters(s, mediaId));
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const openMenu = useCallback<OpenMenu>((e, items) => {
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, items: items() });
  }, []);
  const first = rows.find((r) => r.part && r.at)?.part;
  useRightClick(
    "chapter",
    mediaId && transcript && first
      ? {
          where: t("章節清單的一章上"),
          items: () => rowActions({ block: first, part: null, at: 0, title: first.title, gone: false, head: true, mediaId, transcript, section: first.section }).items(),
          el: () => document.querySelector(`[data-block="part-${first.from}"]`),
        }
      : null,
  );

  const frame = { label: t("章節"), testid: "chapters" } as const;
  if (!mediaId || !transcript)
    return (
      <DockFrame {...frame}>
        <DockHeader id="chapters" title={t("章節")} onClose={close} />
      </DockFrame>
    );

  // 看哪一種就重分哪一種，另一種留著。每次都先讓他確認用哪個 AI，按了開始才跑
  const run = () => useDialogs.getState().open("aiPick", { free: view === "free" });
  const foldable = parts.filter((p) => p.points.length > 0).map((p) => p.id);
  const anyOpen = foldable.some((id) => opened.has(id));
  // 另外取過名字的段落（例如開頭精華），還沒分章節也列得出來
  const chapters = chapterSpans(byColor, transcript);
  const pickNamed = (p: NamedPart) => {
    seek(p.startMs);
    useTimeline.getState().setRange({ startMs: p.startMs, endMs: p.endMs });
  };
  const named = (p: NamedPart, slot?: number) => {
    const from = originsOf(d, p, chapters).map((o) => [o.atMs === null ? "" : formatDuration(o.atMs), o.title].filter(Boolean).join(" ")).filter(Boolean).join("、");
    return (
    <button
      key={p.ids[0]}
      type="button"
      data-named={p.ids[0]}
      data-slot={slot}
      data-grab
      title={[from ? t("複製自 {from}", { from }) : "", slot === undefined ? "" : t("按住拖可以搬到別處")].filter(Boolean).join("\n") || undefined}
      className={`flex w-full items-baseline gap-2 py-1.5 pl-[29px] pr-[34px] text-left hover:bg-fg/5 focus-visible:outline-2 focus-visible:outline-accent/60 ${slot !== undefined && lifted?.who === slot ? "opacity-40" : ""}`}
      onPointerDown={slot === undefined ? undefined : (e) => press(e, slot)}
      onClick={() => pickNamed(p)}
      onContextMenu={(e) => {
        pickNamed(p);
        openMenu(e, () => [{ label: t("從這裡播放"), icon: Play, onClick: () => playFrom(p.startMs) }, ...menuOf("edit.moveTo"), ...menuOf("edit.cut")]);
      }}
    >
      <span className="mono w-[46px] shrink-0 text-right text-[11px] text-fg/40">{formatDuration(p.startMs)}</span>
      <span className="min-w-0 flex-1 text-[13px] font-medium leading-snug">
        <span className="flex items-center gap-1.5">
          {p.color !== undefined && <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: colorOf(p.color) }} />}
          <span className="min-w-0 truncate">{p.name}</span>
        </span>
        {from && <span className="block truncate text-[11px] font-normal text-fg/45">{t("複製自 {from}", { from })}</span>}
      </span>
      <span className="mono shrink-0 text-[11px] text-fg/35">{formatLen(p.endMs - p.startMs)}</span>
    </button>
    );
  };

  return (
    <DockFrame {...frame}>
      <DockHeader id="chapters" title={t("章節")} onClose={close}>
        {foldable.length > 0 && (
          <IconButton
            icon={anyOpen ? ChevronsDownUp : ChevronsUpDown}
            label={anyOpen ? t("全部收合") : t("全部展開")}
            iconSize={14}
            data-testid="chapters-fold-all"
            onClick={() => useChapterFold.getState().setAll(mediaId, anyOpen ? [] : foldable)}
          />
        )}
        {view === "free" && outline && !busy && (
          <IconButton
            icon={Paintbrush}
            label={sections.length ? t("照這份切開、上色\n會換掉現在的章節顏色") : t("照這份切開、上色")}
            iconSize={14}
            data-testid="chapters-apply"
            onClick={async () => {
              // 「照顏色」分析的那一份會一起被換掉（按復原拿得回來），先問一聲
              if (sections.length && !(await uiConfirm(t("照 AI 分的這一份重新切開、上色？\n現在的章節顏色，還有照顏色分析出來的名字和小重點，都會換成這一份。"), { confirmText: t("換掉") }))) return;
              const n = chapterize(mediaId, outline);
              if (n) toast.success(t("照章節切成 {n} 段、上好顏色了", { n }));
            }}
          />
        )}
        {busy ? <Spinner size={14} className="mx-1.5 text-accent" /> : outline && !stale && <IconButton icon={RefreshCw} label={t("重新分析章節")} iconSize={14} onClick={run} />}
      </DockHeader>
      {sections.length > 0 && (
        <div className="shrink-0 border-b border-fg/8 px-3 py-1.5" data-testid="chapters-view">
          <Segmented
            size="sm"
            full
            ariaLabel={t("章節怎麼分")}
            value={view}
            onChange={(v) => useOutline.getState().setView(mediaId, v)}
            options={[
              { value: "color", label: t("照顏色"), title: t("自己分好段落時用\n塗的每一段就是一章，AI 補名字和小重點") },
              { value: "free", label: t("AI 自己分"), title: t("想參考 AI 怎麼分時用\n不看顏色從頭分；兩種都留著") },
            ]}
          />
        </div>
      )}
      {parts.length ? (
        <div ref={box} className={`min-h-0 flex-1 overflow-y-auto pb-4 ${lifted ? "cursor-grabbing select-none [&_*]:cursor-grabbing" : ""}`}>
          {stale && !busy && (
            <div className="px-3 pb-1 pt-2">
              <Button variant="accent" className="w-full" onClick={noAi ? () => setTimeout(() => useUi.getState().setAiMenu(true)) : run}>
                <Icon icon={noAi ? Bot : WandSparkles} size={14} />
                {noAi ? t("接上 AI") : t("照顏色分析章節")}
              </Button>
            </div>
          )}
          {/* 開頭精華這類另外取過名字的段落，跟正片的章節是同一段錄音，所以自己一行 */}
          {rows.map((r, i) => (
            <Fragment key={r.part ? `${r.part.id}:${r.nth}` : r.named!.ids[0]}>
            {lifted?.g === i && <DropLine />}
            {r.part ? (
              <Part slot={i} lifted={isLifted(r)} onPress={press} part={r.part} row={r} mediaId={mediaId} transcript={transcript} d={d} joins={joins} open={opened.has(r.part.id)} onMenu={openMenu} onToggle={() => useChapterFold.getState().toggle(mediaId, r.part!.id)} />
            ) : (
              named(r.named!, i)
            )}
            </Fragment>
          ))}
          {lifted?.g === rows.length && <DropLine />}
        </div>
      ) : (
        <>
          {namedParts(d.tl).map((p) => named(p))}
          <EmptyState
            compact
            className="flex-1"
            icon={noAi ? Bot : ListOrdered}
            title={busy ? t("AI 正在讀逐字稿") : noAi ? t("分析章節要先接上 AI") : job?.status === "error" ? <span className="break-words text-danger-ink">{job.error}</span> : t("還沒有章節")}
            hint={busy ? t("一集大約一分鐘，推理越強越久") : undefined}
            action={
              busy ? undefined : noAi ? (
                // 選單是「點外面就關」，等這一下放開再打開
                <Button variant="accent" onClick={() => setTimeout(() => useUi.getState().setAiMenu(true))}>
                  {t("接上 AI")}
                </Button>
              ) : (
                <span className="flex gap-2">
                  <Button variant="accent" onClick={run}>
                    {t("分析章節")}
                  </Button>
                  {job?.status === "error" && <Button onClick={() => setTimeout(() => useUi.getState().setAiMenu(true))}>{t("換 AI")}</Button>}
                </span>
              )
            }
          />
        </>
      )}
      {lifted && rows[lifted.who] && (
        <ChapterChip
          at={lifted.at}
          color={rows[lifted.who].part?.section?.color ?? rows[lifted.who].named?.color}
          title={(rows[lifted.who].named?.name ?? rows[lifted.who].part?.title) || t("未命名")}
          to={lifted.g === null ? "" : slotName(rows, lifted.g)}
        />
      )}
      {menu && <WaveContextMenu {...menu} onClose={() => setMenu(null)} />}
    </DockFrame>
  );
}

/**
 * 刪掉的小重點 → 它下面要不要放接點。連著刪好幾塊只有一個接點，放在最後那一塊下面。
 */
function joinsAfter(parts: readonly ShownPart[], t: Transcript, cuts: Cut[]): ReadonlyMap<string, Cut> {
  const out = new Map<string, Cut>();
  if (!cuts.length) return out;
  const points = parts.flatMap((p) => p.points);
  const gone = points.map((x) => isGone(t, cuts, x));
  points.forEach((x, i) => {
    if (!gone[i] || gone[i + 1] || i === points.length - 1) return;
    const cut = cuts.find((c) => coverage([c], spanOf(t, x.to, x.to), true) >= 0.5);
    if (cut && joinSpot(t, cuts, cut)) out.set(x.id, cut);
  });
  return out;
}

/** 小重點列在它講的那一處底下；剪掉的跟著前一個。 */
function pointsAt(part: ShownPart, row: ChapterRow, t: Transcript, d: Derived): OutlinePoint[] {
  if (row.of < 2) return part.points;
  let here = row.nth === 1;
  return part.points.filter((x) => {
    const span = spanOf(t, x.from, x.to);
    if (outRuns(d, span).length) {
      const at = outStart(d, span);
      here = at >= row.at!.startMs && at < row.at!.endMs;
    }
    return here;
  });
}

function Part({
  slot,
  lifted,
  onPress,
  part,
  row,
  mediaId,
  transcript,
  d,
  joins,
  open,
  onMenu,
  onToggle,
}: {
  /** 清單的第幾列。 */
  slot: number;
  /** 正在拖它。 */
  lifted: boolean;
  onPress: (e: React.PointerEvent, slot: number) => void;
  part: ShownPart;
  row: ChapterRow;
  mediaId: string;
  transcript: Transcript;
  d: Derived;
  joins: ReadonlyMap<string, Cut>;
  open: boolean;
  onMenu: OpenMenu;
  onToggle: () => void;
}) {
  const t = useT();
  const join = (id: string) => {
    const cut = joins.get(id);
    return cut && <JoinRow cut={cut} mediaId={mediaId} transcript={transcript} />;
  };
  const gone = isGone(transcript, d.cuts, part);
  const { section } = part;
  const points = pointsAt(part, row, transcript, d);
  return (
    <section data-slot={slot} className={lifted ? "opacity-40" : undefined}>
      <Row onPress={row.at ? (e) => onPress(e, slot) : undefined} block={part} range={section} row={row} title={part.title || t("未命名")} tip={part.summary} gone={gone} mediaId={mediaId} transcript={transcript} d={d} head folded={!open} onMenu={onMenu}>
        {points.length ? <IconButton icon={open ? ChevronDown : ChevronRight} label={open ? t("收合") : t("展開")} iconSize={14} box="h-6 w-6" onClick={onToggle} /> : <span className="w-6 shrink-0" />}
        {section && (
          <button
            type="button"
            title={t("改名字、換顏色")}
            aria-label={t("改名字、換顏色")}
            className="mt-1.5 grid h-4 w-4 shrink-0 place-items-center rounded-full hover:bg-fg/10"
            onClick={() => {
              seekSrc(section.startMs);
              useTimeline.getState().setNaming(section.id);
            }}
          >
            <span className="h-2.5 w-2.5 rounded-full" style={{ background: colorOf(section.color) }} />
          </button>
        )}
      </Row>
      {open
        ? points.map((x) => (
            <Fragment key={x.id}>
              <Row block={x} title={x.title} chat={x.chat} gone={gone || isGone(transcript, d.cuts, x)} mediaId={mediaId} transcript={transcript} d={d} onMenu={onMenu} />
              {join(x.id)}
            </Fragment>
          ))
        : points.length > 0 && join(points[points.length - 1].id)}
    </section>
  );
}

const isGone = (t: Transcript, cuts: Cut[], b: Block) => coverage(cuts, spanOf(t, b.from, b.to), true) >= GONE;

function Row({
  block,
  range,
  row,
  title,
  tip,
  chat = false,
  gone,
  head = false,
  folded = false,
  mediaId,
  transcript,
  d,
  onMenu,
  onPress,
  children,
}: {
  block: Block;
  /** 使用者塗的範圍；沒有就照句子算。 */
  range?: CutRange & { id?: string };
  /** 大段：在成品的哪一處。 */
  row?: ChapterRow;
  title: string;
  tip?: string;
  chat?: boolean;
  gone: boolean;
  head?: boolean;
  /** 大段收著的時候，播到裡面就亮大段自己。 */
  folded?: boolean;
  mediaId: string;
  transcript: Transcript;
  d: Derived;
  onMenu: OpenMenu;
  /** 大段：按住可以拖。 */
  onPress?: (e: React.PointerEvent) => void;
  children?: React.ReactNode;
}) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const span = range ?? spanOf(transcript, block.from, block.to);
  // 塗了顏色的照顏色的範圍算，不然播放線停在交界上會前後兩段一起亮
  const until = range ? range.endMs : (transcript.sentences[block.to + 1]?.startMs ?? Infinity);
  const spot = row?.at;
  const here = usePlayback((s) => (spot ? s.outMs >= spot.startMs - 1 && s.outMs < spot.endMs : s.currentMs >= span.startMs - 1 && s.currentMs < until));
  const playing = usePlayback((s) => s.playing);
  // 寫內容開始的地方，跟時間軸的名條一樣：前面的配樂不算這一章的
  const at = row?.own?.startMs ?? outStart(d, span);
  // 剪掉的顯示原本多長，其他的是剪完之後的長度
  const len = row?.own ? row.heardMs : gone ? span.endMs - span.startMs : heardIn(d, span);
  const part = row && row.of > 1 ? row.own : null;
  const now = here && (!head || folded);
  useEffect(() => {
    if (now && playing) ref.current?.scrollIntoView({ block: "nearest" });
  }, [now, playing]);

  const act = rowActions({ block, part: part ?? null, at, title, gone, head, mediaId, transcript, section: range?.id ? { id: range.id, startMs: range.startMs } : undefined });

  return (
    <div
      ref={ref}
      data-row-name={title}
      data-block={`${head ? "part" : "point"}-${block.from}`}
      data-gone={gone || undefined}
      className={`group flex items-start gap-1 pr-1.5 ${head ? "sticky top-0 z-10 mt-1 border-t border-fg/8 bg-panel pl-1 pt-1" : "pl-8"} ${now ? (head ? "before:pointer-events-none before:absolute before:inset-0 before:bg-accent/10" : "bg-accent/10") : "hover:bg-fg/5"}`}
      data-now={now || undefined}
      onPointerDown={onPress}
      onContextMenu={(e) => {
        // 選起整章（分成好幾段的也是全部）：看得到「搬移」會搬哪些
        act.pick();
        onMenu(e, act.items);
      }}
    >
      {children}
      <button type="button" data-grab={onPress ? "" : undefined} onClick={act.go} title={[tip, onPress ? t("按住拖可以搬到別處") : ""].filter(Boolean).join("\n") || undefined} className="flex min-w-0 flex-1 items-baseline gap-2 py-1 text-left focus-visible:outline-2 focus-visible:outline-accent/60">
        <span className="mono w-[46px] shrink-0 text-right text-[11px] text-fg/40">{formatDuration(at)}</span>
        <span className={`min-w-0 flex-1 text-[13px] leading-snug ${head ? "font-medium" : ""} ${gone ? "text-fg/35 line-through" : head ? "text-fg" : "text-fg/75"}`}>
          {title}
          {/* 接在字後面，跟著換行：自己佔一欄的話，窄的時候章名會被擠成一字一行 */}
          {part && (
            <span title={t("這一章被隔成 {n} 段，這是第 {i} 段", { n: row!.of, i: row!.nth })} className="mono ml-1.5 whitespace-nowrap rounded-xs bg-fg/8 px-1 text-[11px] font-normal text-fg/60" data-testid="chapter-split">
              {row!.nth}/{row!.of}
            </span>
          )}
        </span>
        {chat && (
          <span title={t("閒聊或試音")} className="shrink-0 self-center text-warning">
            <Icon icon={MessagesSquare} size={13} />
          </span>
        )}
        <span title={t("長度")} className="mono shrink-0 text-[11px] text-fg/35">
          {formatLen(Math.max(0, len))}
        </span>
      </button>
      {gone ? (
        <IconButton icon={ArchiveRestore} label={t("放回來")} iconSize={14} box="mt-0.5 h-6 w-6" onClick={act.back} />
      ) : (
        <IconButton icon={Scissors} label={act.cutLabel} iconSize={14} box="mt-0.5 h-6 w-6" className="opacity-45 group-hover:opacity-100" onClick={act.cut} />
      )}
    </div>
  );
}

const SNIP = 18;

/** 接點：前面停在哪一句、後面從哪一句接。聽聽看，不順就讓 AI 找更好的位置。 */
function JoinRow({ cut, mediaId, transcript }: { cut: Cut; mediaId: string; transcript: Transcript }) {
  const t = useT();
  const joining = useOutline((s) => s.joining.has(cut.id));
  // 只有手動調過的不算 AI 接順的，照樣可以請 AI 接
  const smooth = cut.join && !(cut.join.hand && !cut.join.reason) ? cut.join : null;
  const ends = useMemo(() => joinedSentences(transcript, cut), [transcript, cut]);
  if (!ends) return null;
  const left = sentenceText(transcript, ends.left);
  const right = sentenceText(transcript, ends.right);
  const hear = () => {
    const d = derivedOf(mediaId);
    const ms = toOut(d, cut.startMs, "prev");
    playRange(Math.max(0, ms - 3000), Math.min(d.outMs, ms + 4000));
  };
  return (
    <div data-join={cut.id} className="my-0.5 ml-[52px] mr-1.5 flex items-center gap-0.5 border-l border-fg/15 pl-2">
      <div className="min-w-0 flex-1 py-0.5 text-[12px] leading-snug text-fg/60">
        <div className="truncate" title={left}>
          {left.length > SNIP ? `…${left.slice(-SNIP)}` : left}
        </div>
        <div className="truncate" title={right}>
          {right}
        </div>
      </div>
      <IconButton icon={Play} label={t("聽接起來的樣子")} iconSize={14} box="h-6 w-6" onClick={hear} />
      {joining ? (
        <span className="grid h-6 w-6 place-items-center">
          <Spinner size={14} className="text-accent" />
        </span>
      ) : (
        <IconButton
          icon={WandSparkles}
          label={smooth ? [smooth.reason, t("按一下還原")].filter(Boolean).join("\n") : t("讓 AI 接順")}
          iconSize={14}
          box="h-6 w-6"
          active={!!smooth}
          onClick={() => (smooth ? revertJoin(mediaId, cut) : void runJoin(mediaId, cut.id))}
        />
      )}
    </div>
  );
}
