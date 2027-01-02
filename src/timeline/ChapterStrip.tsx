// 最後更新：2027-01-02 14:51（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：章節長度跟章節清單用同一個數字
// 章節的名條：在字幕下面、片段上面。滑鼠指著看名字與剪完的長度，點一下改名換色，拉兩端改邊界。
import { useEffect, useMemo, useRef, useState } from "react";
import { CornerDownRight, SquareDashed } from "lucide-react";
import { chapterSpans, type ShownPart } from "../analysis/outline";
import { seek } from "../engine/player";
import { useT } from "../i18n";
import { chapterRows } from "../store/chapterRows";
import { usePlayback } from "../store/playback";
import { pxPerSecOf, useTimeline } from "../store/timeline";
import { useTranscript } from "../store/transcript";
import { formatDuration, formatLen } from "../time";
import { colorOf } from "../tracks/colors";
import { toSrc, type Derived } from "../tracks/derive";
import { namedParts, originsOf, withoutParts } from "../tracks/parts";
import { heardIn, sectionRuns, type Run, type Section } from "../tracks/sections";
import { Icon, IconButton } from "../ui/index";
import { withOrigin } from "../journal/store";
import ChapterChip from "./ChapterChip";
import { canDrop, canLift, dropChapter, slotAt, slotMs, slotName } from "./chapterDrop";
import { edgePull, hold, type Point } from "./hold";
import { colorPart, dragSectionEdge, namePart, removeSection, selectSection, setSection } from "./actions";
import { snapBy, snapPoints, STRIP_H } from "./geometry";
import TagPanel, { TAG_PANEL_W } from "./TagPanel";

const SNAP_PX = 7;
/** 夠寬才寫字、寫長度、放拉邊界的把手。 */
const TEXT_PX = 26;
const LENGTH_PX = 96;
const GRIP_PX = 18;
/** 滑鼠離時間軸上下這麼遠就不算要放在這裡。 */
const AWAY_PX = 60;
/** 名條這麼寬才寫是從哪裡複製來的。 */
const FROM_PX = 130;

export default function ChapterStrip({ mediaId, d, sections, parts, top }: { mediaId: string; d: Derived; sections: Section[]; parts: ShownPart[]; top: number }) {
  const t = useT();
  const px = useTimeline(pxPerSecOf);
  const viewStartMs = useTimeline((s) => s.viewStartMs);
  const width = useTimeline((s) => s.viewWidth);
  const naming = useTimeline((s) => s.naming);
  const mates = useTimeline((s) => s.mates);
  const setNaming = useTimeline((s) => s.setNaming);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  // 另外取過名字的一段（開頭精華）蓋過章節：它跟正片是同一段來源，照章節顯示會變成同一個名字
  const transcript = useTranscript((s) => s.byMedia[mediaId] ?? null);
  const own = useMemo(() => {
    const chapters = chapterSpans(parts, transcript);
    return namedParts(d.tl).map((p) => ({ ...p, from: originsOf(d, p, chapters) }));
  }, [d, parts, transcript]);
  const fromText = (o: { title: string; atMs: number | null }) => [o.atMs === null ? "" : formatDuration(o.atMs), o.title].filter(Boolean).join(" ");
  const all = useMemo(() => sectionRuns(d, sections), [d, sections]);
  const runs = useMemo(() => withoutParts(all, own), [all, own]);
  const [renaming, setRenaming] = useState<string | null>(null);
  const mineOwn = own.find((p) => p.ids[0] === renaming);
  const info = useMemo(() => new Map(sections.map((s) => [s.id, { s, ai: s.title ? "" : (parts.find((p) => p.section?.id === s.id)?.title ?? "") }])), [sections, parts]);

  const xOf = (ms: number) => ((ms - viewStartMs) / 1000) * px;
  const drag = (e: React.PointerEvent, r: Run, side: "start" | "end") => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const from = side === "start" ? r.startMs : r.endMs;
    const merge = `chapter:${r.id}:${side}:${Date.now()}`;
    const snaps = useTimeline.getState().snap ? snapPoints(d.tl, () => false, [usePlayback.getState().outMs]) : [];
    let moved = false;
    const move = (ev: PointerEvent) => {
      moved ||= Math.abs(ev.clientX - e.clientX) >= 2;
      if (!moved) return;
      const out = Math.min(d.outMs, Math.max(0, from + ((ev.clientX - e.clientX) / px) * 1000));
      dragSectionEdge(mediaId, r.id, side, toSrc(d, out + (snapBy(snaps, [out], (SNAP_PX / px) * 1000)?.by ?? 0)), merge);
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      stop.current = null;
    };
    stop.current = end;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };

  // 拖：跟章節清單排的是同一份，放在哪一格、搬哪幾段都一樣
  const root = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => (transcript ? chapterRows(parts, d, transcript, sections) : []), [parts, d, transcript, sections]);
  const latest = useRef(rows);
  latest.current = rows;
  const [lifted, setLifted] = useState<{ who: number; g: number | null; at: Point } | null>(null);
  const press = (e: React.PointerEvent, who: number) => {
    if (who < 0 || e.button !== 0 || e.ctrlKey) return;
    const stage = () => root.current!.parentElement!.getBoundingClientRect();
    // 拖到一半清單變了（AI 剛好剪了別的）：第幾列已經不是同一章，這次不搬
    let base = latest.current;
    const slot = (p: Point): number | null => {
      if (latest.current !== base) return null;
      const [r, s, list] = [stage(), useTimeline.getState(), latest.current];
      if (p.clientY < r.top - AWAY_PX || p.clientY > r.bottom + AWAY_PX) return null;
      const out = s.viewStartMs + ((Math.max(r.left, Math.min(r.right, p.clientX)) - r.left) / pxPerSecOf(s)) * 1000;
      // 剪掉的章節在時間軸上沒有地方，跟著它後面那一章
      const g = slotAt(list.map((x) => (x.at ? (x.at.startMs + x.at.endMs) / 2 : -Infinity)), out);
      return canDrop(list, who, g) ? g : null;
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
        const [r, s] = [stage(), useTimeline.getState()];
        s.setViewStart(s.viewStartMs + (edgePull(p.clientX, r.left, r.right) / pxPerSecOf(s)) * 1000);
        return useTimeline.getState().viewStartMs !== s.viewStartMs;
      },
      end: (ok, p) => {
        const g = ok ? slot(p) : null;
        setLifted(null);
        if (g !== null) withOrigin("chapter", () => dropChapter(mediaId, latest.current, who, g));
      },
    });
  };
  const up = lifted ? rows[lifted.who] : undefined;

  const open = naming ? info.get(naming) : undefined;
  const mine = open ? runs.filter((r) => r.id === naming) : [];
  const anchor = mine.find((r) => xOf(r.endMs) > 0 && xOf(r.startMs) < width) ?? mine[0];
  const last = new Map(runs.map((r, i) => [r.id, i]));
  const first = new Map(runs.map((r, i) => [r.id, i] as const).reverse());

  return (
    <div ref={root} data-testid="chapter-strip" className="pointer-events-none absolute inset-x-0 z-[5]" style={{ top, height: STRIP_H }}>
      {runs.map((r, i) => {
        const [x0, x1] = [xOf(r.startMs), xOf(r.endMs)];
        if (x1 < 0 || x0 > width) return null;
        const { s, ai } = info.get(r.id)!;
        // 跟章節清單同一個數字；還沒有逐字稿就自己算
        const row = rows.find((x) => x.part?.section?.id === r.id && x.at && r.startMs < x.at.endMs && r.endMs > x.at.startMs);
        const len = formatLen(row?.heardMs ?? heardIn(d, sections.find((x) => x.id === r.id)!));
        const name = s.title || ai || t("未命名");
        const left = Math.max(-4, x0);
        const w = Math.max(1, Math.min(width + 4, x1) - left - 1);
        return (
          <div key={`${r.id}:${i}`} className="absolute inset-y-px" style={{ left, width: w }}>
            <button
              type="button"
              data-section={r.id}
            data-row-name={name}
              title={`${name}\n${len}\n${t("按住拖可以搬到別處")}`}
              onPointerDown={(e) => press(e, rows.findIndex((x) => x.at && x.part?.section?.id === r.id))}
              onClick={() => setNaming(r.id)}
              style={up?.part?.section?.id === r.id ? { opacity: 0.4 } : undefined}
              className="pointer-events-auto flex h-full w-full cursor-pointer items-center gap-1.5 overflow-hidden rounded-[3px] bg-fg/[0.07] px-1.5 text-left text-[11px] leading-none text-fg/85 hover:bg-fg/[0.13]"
            >
              {/* 名條本身是中性的，顏色只用一個小點；下面的片段已經整塊是那個顏色了 */}
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: colorOf(r.color) }} />
              {w > TEXT_PX && <span className={`min-w-0 truncate ${s.title ? "" : "text-fg/55"}`}>{name}</span>}
              {w > LENGTH_PX && <span className="mono ml-auto shrink-0 text-[10px] text-fg/60">{len}</span>}
            </button>
            {w > GRIP_PX && first.get(r.id) === i && x0 > -4 && <span data-edge="start" onPointerDown={(e) => drag(e, r, "start")} className="pointer-events-auto absolute inset-y-0 -left-[3px] w-[6px] cursor-col-resize" />}
            {w > GRIP_PX && last.get(r.id) === i && x1 < width + 4 && <span data-edge="end" onPointerDown={(e) => drag(e, r, "end")} className="pointer-events-auto absolute inset-y-0 -right-[3px] w-[6px] cursor-col-resize" />}
          </div>
        );
      })}
      {own.map((p) => {
        const [x0, x1] = [xOf(p.startMs), xOf(p.endMs)];
        if (x1 < 0 || x0 > width) return null;
        const left = Math.max(-4, x0);
        const w = Math.max(1, Math.min(width + 4, x1) - left - 1);
        const len = formatLen(p.endMs - p.startMs);
        const color = p.color ?? all.find((r) => r.startMs < p.endMs && r.endMs > p.startMs)?.color;
        const from = p.from.map(fromText).filter(Boolean);
        return (
          <button
            key={p.ids[0]}
            type="button"
            data-part={p.ids[0]}
            data-row-name={p.name}
            title={[p.name, len, ...(from.length ? [t("複製自 {from}", { from: from.join("、") })] : []), t("按住拖可以搬到別處")].join("\n")}
            onPointerDown={(e) => press(e, rows.findIndex((x) => x.named?.ids[0] === p.ids[0]))}
            onClick={() => {
              setNaming(null);
              setRenaming(p.ids[0]);
            }}
            className="pointer-events-auto absolute inset-y-px flex cursor-pointer items-center gap-1.5 overflow-hidden rounded-[3px] bg-fg/[0.07] px-1.5 text-left text-[11px] leading-none text-fg/85 hover:bg-fg/[0.13]"
            style={{ left, width: w, opacity: up?.named?.ids[0] === p.ids[0] ? 0.4 : undefined }}
          >
            {color !== undefined && <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: colorOf(color) }} />}
            {w > TEXT_PX && <span className="min-w-0 truncate">{p.name}</span>}
            {w > FROM_PX && from.length > 0 && <span data-from className="min-w-0 shrink-[99] truncate text-fg/50">{t("複製自 {from}", { from: from.join("、") })}</span>}
            {w > LENGTH_PX && <span className="mono ml-auto shrink-0 text-[10px] text-fg/60">{len}</span>}
          </button>
        );
      })}
      {/* 放開會放在這裡：一路畫到時間軸最下面，看得到是哪兩段中間 */}
      {lifted && lifted.g !== null && <span data-testid="chapter-drop-line" className="absolute top-0 z-10 h-[2000px] w-[3px] -translate-x-1/2 bg-accent" style={{ left: Math.max(2, Math.min(width - 2, xOf(slotMs(rows, lifted.g)))) }} />}
      {lifted && up && <ChapterChip at={lifted.at} color={up.part?.section?.color ?? up.named?.color} title={(up.named?.name ?? up.part?.title) || t("未命名")} to={lifted.g === null ? "" : slotName(rows, lifted.g)} />}
      {mineOwn && (
        <TagPanel
          key={mineOwn.ids[0]}
          label={t("這一段的名字")}
          title={mineOwn.name}
          placeholder={t("名字")}
          color={mineOwn.color}
          onColor={(color) => void colorPart(mediaId, mineOwn.ids, color)}
          left={Math.min(Math.max(4, xOf(mineOwn.startMs)), Math.max(4, width - TAG_PANEL_W - 4))}
          top={STRIP_H + 2}
          removeLabel={t("拿掉名字")}
          onTitle={(name) => void namePart(mediaId, mineOwn.ids, name)}
          onRemove={() => void namePart(mediaId, mineOwn.ids, "")}
          onClose={() => setRenaming(null)}
          below={
            mineOwn.from.length > 0 && (
              <div className="mt-2 border-t border-fg/10 pt-1">
                {mineOwn.from.map((o, i) => (
                  <button
                    key={i}
                    type="button"
                    data-origin={i}
                    disabled={o.atMs === null}
                    title={o.atMs === null ? t("正片裡這一段剪掉了") : t("跳到原本那一段")}
                    onClick={() => o.atMs !== null && seek(o.atMs)}
                    className="flex w-full items-center gap-1.5 rounded px-1 py-1 text-left text-[11px] text-fg/70 enabled:hover:bg-fg/8 enabled:hover:text-fg disabled:text-fg/40"
                  >
                    <Icon icon={CornerDownRight} size={12} />
                    <span className="mono shrink-0">{o.atMs === null ? "—" : formatDuration(o.atMs)}</span>
                    <span className="min-w-0 truncate">{o.title}</span>
                  </button>
                ))}
              </div>
            )
          }
        />
      )}
      {open && anchor && (
        <TagPanel
          key={open.s.id}
          label={t("章節")}
          title={open.s.title}
          placeholder={open.ai || t("章節名稱")}
          color={open.s.color}
          left={Math.min(Math.max(4, xOf(anchor.startMs)), Math.max(4, width - TAG_PANEL_W - 4))}
          top={STRIP_H + 2}
          removeLabel={t("拿掉章節顏色")}
          onTitle={(title) => setSection(mediaId, [open.s.id, ...mates], { title })}
          onColor={(color) => setSection(mediaId, [open.s.id, ...mates], { color })}
          onRemove={() => removeSection(mediaId, open.s.id)}
          onClose={() => setNaming(null)}
        >
          <IconButton icon={SquareDashed} label={t("選取整個章節")} iconSize={14} box="h-6 w-6" onClick={() => selectSection(mediaId, open.s.id)} />
        </TagPanel>
      )}
    </div>
  );
}
