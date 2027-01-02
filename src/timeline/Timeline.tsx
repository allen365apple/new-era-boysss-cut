// 最後更新：2027-01-02 15:41（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：拉音量時手停一下波形才跟上
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Mic, Music } from "lucide-react";
import type { CutRange } from "../analysis/cuts";
import type { AudioEffect } from "../analysis/effects";
import type { Marker, Transcript } from "../analysis/types";
import { addTo, makeMain } from "../commands/appActions";
import { joinsNear, seamOf, xfadeFit, xfadeRoom } from "../engine/mix";
import { scrub, seek } from "../engine/player";
import { useT } from "../i18n";
import { useChapters } from "../store/chapters";
import { useEdits } from "../store/edits";
import { useSolo } from "../store/solo";
import { useTrial } from "../store/trial";
import { audible, lanesOf, type Stems } from "../stems/model";
import { useCuePlace } from "../store/cuePlace";
import { usePlayback } from "../store/playback";
import { useProject } from "../store/project";
import { pxPerSecOf, useTimeline } from "../store/timeline";
import { useTranscript } from "../store/transcript";
import { useTheme } from "../theme";
import { formatMs } from "../time";
import { sourceMs, timelineOf } from "../tracks/current";
import { outSpan, toOut, toSrc, type Derived } from "../tracks/derive";
import { endOf, findClip, lenOf, trackId, type Clip, type Timeline as Tracks } from "../tracks/model";
import * as ops from "../tracks/ops";
import { zoneOf, type Zone } from "../tracks/zones";
import { addXfadeAt, applyDraft, commitMedia, dropClips, dropGroup, moveGroup, sayLocked, selectFromClip, whyNoXfade } from "./actions";
import { cancelPlace, pickPlaceAt } from "./cueActions";
import CutFlash from "./CutFlash";
import { drawTimeline, lengthText, sentenceAt, type Scene } from "./draw";
import ChapterStrip from "./ChapterStrip";
import { follow } from "./follow";
import { CAPTION_H, clipsIn, dividerAt, hitAt, joinNear, laneAt, laneSizes, layoutRows, mainMinH, MIN_ROW_H, pullDivider, rowAt, RULER_H, seamYields, snapBy, snapPoints, STRIP_H, type Grip, type Hit, type SeamHit } from "./geometry";
import MarkerOverlay from "./MarkerOverlay";
import { draggedMedia, MEDIA_DRAG, onMediaDragEnd, onMediaDragStart } from "./mediaDrag";
import { aimMedia, NEW_VOICE, planBack, planMedia, type Placed } from "./mediaPlan";
import PlayheadOverlay from "./PlayheadOverlay";
import TimelinePlaceholder from "./TimelinePlaceholder";
import TrackHeaders from "./TrackHeaders";
import { onXfadeDrag, type XfadeDragTarget } from "./xfadeDrag";
import { COPY_AT, shownOf } from "../transcript/copies";
import { addTake } from "../takes/add";
import { toast } from "../ui";
import Icon from "../ui/Icon";
import { waveOf } from "./wave";

/** 按住移動超過這麼多才算拖曳，不然是點一下。 */
const DRAG_PX = 4;
/** 磁吸的距離。 */
const SNAP_PX = 7;
/** 拉音量時手停這麼久，波形才跟上。 */
const CALM_MS = 120;
/** 拖到離左右邊這麼近就自動捲過去。 */
const EDGE_PX = 28;
/** 交叉淡化拖到離接點這麼近就算放在它上面。 */
const DROP_PX = 48;

/** 右鍵選單需要的位置資訊（選單內容由 Workspace 決定）。 */
export interface WaveMenuInfo {
  x: number;
  y: number;
  /** 游標在剪完之後的第幾毫秒。 */
  ms: number;
  clip: Clip | null;
  /** 點在跟下一段的接縫上。 */
  seam: Clip | null;
  gap: (CutRange & { track: string }) | null;
  /** 分軌拆開來修，而且點在其中一條上（那一段已經選起來了）。 */
  lane: boolean;
  effectId: string | null;
}

export interface TimelineProps {
  mediaId: string;
  d: Derived;
  height: number;
  transcript: Transcript | null;
  effects: AudioEffect[];
  markers: Marker[];
  onContextMenu: (info: WaveMenuInfo) => void;
  onRetry: () => void;
  onOpenSettings: (focus?: "ffmpeg") => void;
}

interface Point {
  clientX: number;
  clientY: number;
  altKey: boolean;
}

/** 滑鼠正在做的事。每一格都在變，不經過 React。 */
interface Live {
  dragging: boolean;
  /** 拖的時候看到的樣子，放開才算數。 */
  draft: Tracks | null;
  picked: string[] | null;
  grip: Scene["grip"];
  divider: number | null;
  ghosts: Scene["ghosts"];
  faint: string | null;
  snapMs: number | null;
  marquee: Scene["marquee"];
  tip: Scene["tip"];
  seamHot: Scene["seamHot"];
  seamDrop: ReadonlySet<string> | null;
  /** 正拖著交叉淡化的圖示。 */
  seamOpen: boolean;
}

const IDLE: Live = { dragging: false, draft: null, picked: null, grip: null, divider: null, ghosts: [], faint: null, snapMs: null, marquee: null, tip: null, seamHot: null, seamDrop: null, seamOpen: false };
/** 交叉淡化用拉的最短拉到這麼短；要整個拿掉是選起來按 Delete。 */
const XFADE_MIN_MS = 20;
const CURSOR: Record<Grip, string> = { head: "ew-resize", tail: "ew-resize", roll: "col-resize", fadeIn: "ew-resize", fadeOut: "ew-resize" };
const seconds = (ms: number) => `${ms > 0 ? "+" : "−"}${(Math.abs(ms) / 1000).toFixed(2)}s`;

/**
 * 時間軸：每條軌上面放片段。
 *
 * 上面是錄音區、下面是音效區，名字在左邊的直欄。
 * 點片段 = 選起來並把播放線移過去；點兩段的接點 = 選那個接點（T 或工具列的交叉淡化就加在那裡）；按住拖曳 = 換位置、換軌（⌥ 複製一份），疊到隔壁就交叉淡化；
 * ⇧⌘ 點片段 = 從這一段往後全選，⌥⌘ 點 = 往前全選，按著拖 = 整群左右搬；片段邊緣 = 修剪；兩條軌中間的分隔線 = 改高度；兩段的接縫 = 一起移；選著的片段上面的圓點 = 淡入淡出；空的地方拖曳 = 框選。
 * 時間尺按住拖曳 = 找位置。滾輪左右捲，⌘ 或 ⌥ 加滾輪、觸控板兩指開合縮放：播放線留在原位，跟按鈕、快捷鍵一樣。
 */
/** 分軌換成還沒放開的音量。 */
const triedLanes = (lanes: Scene["lanes"], mediaId: string, stems: Stems): Scene["lanes"] => {
  const all = lanesOf(mediaId, stems);
  return lanes.map((l) => {
    const x = all.find((y) => y.id === l.id);
    return x ? { ...l, gainDb: x.gainDb, patches: x.patches } : l;
  });
};

export default function Timeline(props: TimelineProps) {
  const { mediaId, height } = props;
  /** 正在挑配樂放哪裡：先照放下去的樣子畫，還沒真的放。 */
  const placing = useCuePlace((s) => (s.now?.mediaId === mediaId ? s.now : null));
  const d = placing?.d ?? props.d;
  const { tl } = d;
  const t = useT();
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const themeId = useTheme((s) => s.themeId);
  const local = useTranscript((s) => s.local);
  const media = useProject((s) => s.media);
  const heights = useTimeline((s) => s.rowH);
  const ready = !!local[mediaId];
  const stageH = height - 16;
  const { sections, byColor: parts } = useChapters(mediaId);
  const stripTop = RULER_H + CAPTION_H;
  const strip = sections.length > 0 || tl.tracks[0].clips.some((c) => c.name);
  const top = stripTop + (strip ? STRIP_H : 0);

  /** 拖出一條新軌道時，畫面要先長出那一列。 */
  const [extra, setExtra] = useState<Tracks | null>(null);
  const shown = extra ?? tl;
  const stems = useEdits((s) => s.stems[mediaId]);
  const solo = useSolo((s) => s.ids[mediaId]);
  /** 主錄音的分軌（混音加每支麥克風），畫波形用。 */
  const laneH = useTimeline((s) => s.laneH[mediaId]);
  const laneFold = useTimeline((s) => s.laneFold.includes(mediaId));
  const mainLocked = !!tl.tracks[0].locked;
  const lanes = useMemo(() => {
    const all = lanesOf(mediaId, stems);
    const on = new Set(audible(all, solo).map((l) => l.id));
    const sizes = laneSizes(all.map((l) => l.id), laneH, laneFold);
    return all.map((l, i) => ({ id: l.id, mediaId: l.mediaId, gainDb: l.gainDb, on: on.has(l.id), locked: l.locked || mainLocked, patches: l.patches, size: sizes[i] }));
  }, [mediaId, stems, solo, laneH, laneFold, mainLocked]);
  /** 每條分軌想佔多高（0 = 收起來）；左邊的名字那一欄用同一份。 */
  const sizes = useMemo(() => lanes.map((l) => l.size), [lanes]);
  const mainMin = mainMinH(sizes);
  /** 正從媒體清單拖東西：多開一軌的話用這個編號。這時每一區下面會空出一格。 */
  const [fresh, setFresh] = useState<string | null>(null);
  /** 放開會落在哪一區。 */
  const [hot, setHot] = useState<Zone | null>(null);
  const { rows, zones, slots, height: rowsH } = useMemo(() => layoutRows(shown.tracks, stageH - top, heights, mainMin, fresh ?? undefined), [shown.tracks, stageH, top, heights, mainMin, fresh]);
  const maxTop = Math.max(0, rowsH - (stageH - top));
  useEffect(() => {
    const s = useTimeline.getState();
    if (s.viewTop > maxTop) s.setViewTop(maxTop);
  }, [maxTop]);

  /** 音效區還沒有東西：在第一條空的軌上放一顆「加入音效」。 */
  const viewTop = useTimeline((s) => s.viewTop);
  const bare = !extra && !fresh && shown.tracks.every((x) => x.kind !== "audio" || !x.clips.length) ? (rows.find((_, i) => shown.tracks[i]?.kind === "audio") ?? { top: zones.audio.top, h: MIN_ROW_H }) : undefined;

  /** 主要錄音整段剪掉了、主軌是空的：中間放一顆「把它放回來」。 */
  const gone = !extra && !fresh && !shown.tracks[0].clips.length && rows[0] ? media.find((m) => m.id === mediaId) : undefined;

  const live = useRef<Live>({ ...IDLE });
  /** ⇧ 連選從哪一段開始算。 */
  const anchor = useRef<string | null>(null);
  const latest = useRef({ props, d, placing, rows, zones, slots, hot, stageH, top, sections, maxTop, local, media, t, lanes });
  latest.current = { props, d, placing, rows, zones, slots, hot, stageH, top, sections, maxTop, local, media, t, lanes };

  const raf = useRef(0);
  const redraw = useRef(() => {
    raf.current ||= requestAnimationFrame(() => {
      raf.current = 0;
      const cv = canvasRef.current;
      const g = cv?.getContext("2d");
      const v = latest.current;
      const p = v.props;
      if (!cv || !g) return;
      const s = useTimeline.getState();
      const m = live.current;
      const { now } = useTrial.getState();
      const trial = now?.mediaId === p.mediaId ? now : null;
      const dpr = window.devicePixelRatio || 1;
      const [cw, ch] = [Math.round(s.viewWidth * dpr), Math.round(v.stageH * dpr)];
      if (cv.width !== cw || cv.height !== ch) {
        cv.width = cw;
        cv.height = ch;
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, s.viewWidth, v.stageH);
      const pxPerMs = pxPerSecOf(s) / 1000;
      drawTimeline(g, {
        w: s.viewWidth,
        h: v.stageH,
        top: v.top,
        tl: m.draft ?? trial?.timeline ?? v.d.tl,
        rows: v.rows,
        zones: v.zones,
        slots: v.slots,
        zoneHot: v.hot,
        viewTop: s.viewTop,
        mediaId: p.mediaId,
        lanes: trial?.stems ? triedLanes(v.lanes, p.mediaId, trial.stems) : v.lanes,
        pxPerMs,
        scroll: Math.round(s.viewStartMs * pxPerMs),
        waveOf: (id) => (v.local[id] ? waveOf(v.local[id]) : null),
        nameOf: (id) => v.media.find((x) => x.id === id)?.name ?? "",
        lengthOf: sourceMs,
        transcript: p.transcript,
        effects: p.effects,
        sections: v.sections,
        picked: new Set(m.picked ?? (v.placing ? [v.placing.clip] : s.clips)),
        // 正拖著交叉淡化要放上來：只畫預告，接點上原本的提示先不畫
        grip: m.seamDrop ? null : m.grip,
        divider: m.divider,
        gap: s.gap,
        seam: s.seam,
        unlinked: s.unlinked,
        lanePick: s.lane,
        seamHot: m.seamDrop ? null : m.seamHot,
        seamDrop: m.seamDrop,
        seamOpen: m.seamOpen,
        // 選的字畫在它現在的位置；那幾個字剪掉了就沒有寬度
        range: s.range ?? (s.words ? outSpan(v.d, s.words) : null),
        inMs: s.markInMs,
        outMs: s.markOutMs,
        preview: usePlayback.getState().preview,
        ghosts: m.ghosts,
        faint: m.faint ?? v.placing?.clip ?? null,
        snapMs: m.snapMs,
        marquee: m.marquee,
        tip: m.tip,
      });
    });
  }).current;

  // 量寬度要趕在第一次畫之前，不然會先閃一下錯的比例
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => useTimeline.getState().setViewWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ready]);

  useEffect(redraw, [redraw, d, local, media, rows, hot, lanes, stageH, sections, props.transcript, props.effects, themeId]);
  useEffect(() => {
    // 音量拉到一半：手停一下波形再跟上，不跟把手搶時間
    let calm = 0;
    const offs = [
      useTimeline.subscribe(redraw),
      useTrial.subscribe(({ now }) => {
        window.clearTimeout(calm);
        calm = window.setTimeout(redraw, now ? CALM_MS : 0);
      }),
      () => window.clearTimeout(calm),
      usePlayback.subscribe((s, p) => {
        if (s.preview !== p.preview) redraw();
      }),
    ];
    void document.fonts?.ready.then(redraw);
    return () => {
      offs.forEach((f) => f());
      cancelAnimationFrame(raf.current);
      raf.current = 0;
    };
  }, [redraw]);

  // 滾輪要能擋掉瀏覽器自己的縮放與上一頁，所以不能用 React 的（passive）
  useEffect(() => {
    const el = stageRef.current?.parentElement;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const s = useTimeline.getState();
      const down = Math.abs(e.deltaY) > Math.abs(e.deltaX);
      if (e.ctrlKey || e.metaKey || e.altKey) {
        // 觸控板兩指開合也是 ctrlKey，一次只動一點點
        const step = Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : 0.003));
        s.zoomBy(Math.min(1.6, Math.max(0.625, step)));
      } else if (down && latest.current.maxTop) s.setViewTop(Math.min(latest.current.maxTop, Math.max(0, s.viewTop + e.deltaY)));
      else s.setViewStart(s.viewStartMs + ((down ? e.deltaY : e.deltaX) / pxPerSecOf(s)) * 1000);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [ready]);

  /** 滑鼠位置 → 畫布座標與剪完之後的時間。 */
  const at = (e: { clientX: number; clientY: number }) => {
    const box = canvasRef.current!.getBoundingClientRect();
    const s = useTimeline.getState();
    const pxPerMs = pxPerSecOf(s) / 1000;
    const x = e.clientX - box.left;
    const y = e.clientY - box.top;
    return { x, y, rowY: y - top + s.viewTop, pxPerMs, out: s.viewStartMs + x / pxPerMs };
  };
  const inRows = (y: number) => y >= top;
  const hit = (p: ReturnType<typeof at>): Hit => {
    const { clips, unlinked } = useTimeline.getState();
    const find = (len?: typeof sourceMs) => hitAt(tl, rows, p.out, p.rowY, p.pxPerMs, clips.length === 1 ? clips[0] : null, len);
    const h = find(sourceMs);
    if (!unlinked || !h.seam || !seamYields(h.seam, p.out, p.pxPerMs, sourceMs)) return h;
    const under = find();
    return laneUnder(under, p) ? under : h;
  };

  /** 按住之後一路跟到放開；拖到邊邊會自動捲。Esc 或系統中斷就當作沒拖過。 */
  const track = (e: ReactPointerEvent, onMove: (p: Point) => void, onEnd: (ok: boolean) => void) => {
    const id = e.pointerId;
    let last: Point = e.nativeEvent;
    let moved = false;
    let pan = 0;
    live.current = { ...IDLE, dragging: true, grip: live.current.grip };
    const step = () => {
      pan = requestAnimationFrame(step);
      const box = stageRef.current?.getBoundingClientRect();
      if (!moved || !box) return;
      const over = (v: number, a: number, b: number) => (v < a + EDGE_PX ? Math.max(-EDGE_PX, v - a - EDGE_PX) : v > b - EDGE_PX ? Math.min(EDGE_PX, v - b + EDGE_PX) : 0) / 2;
      const s = useTimeline.getState();
      const [dx, dy] = [over(last.clientX, box.left, box.right), over(last.clientY, box.top + top - EDGE_PX, box.bottom)];
      s.setViewStart(s.viewStartMs + (dx / pxPerSecOf(s)) * 1000);
      if (latest.current.maxTop) s.setViewTop(Math.min(latest.current.maxTop, Math.max(0, s.viewTop + dy)));
      const now = useTimeline.getState();
      if (now.viewStartMs !== s.viewStartMs || now.viewTop !== s.viewTop) onMove(last);
    };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      last = ev;
      moved ||= Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) >= DRAG_PX;
      onMove(ev);
    };
    const finish = (ok: boolean) => {
      cancelAnimationFrame(pan);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("keyup", key, true);
      live.current = { ...IDLE };
      setExtra(null);
      onEnd(ok);
      redraw();
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId === id) finish(true);
    };
    const cancel = () => finish(false);
    const key = (ev: KeyboardEvent) => {
      if (ev.key === "Escape" && ev.type === "keydown") {
        ev.preventDefault();
        ev.stopPropagation();
        finish(false);
      } else if (ev.key === "Alt" && moved) {
        // 拖到一半才按 ⌥ 也算複製
        ev.preventDefault();
        last = { clientX: last.clientX, clientY: last.clientY, altKey: ev.altKey };
        onMove(last);
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key, true);
    window.addEventListener("keyup", key, true);
    pan = requestAnimationFrame(step);
  };

  /** 磁吸的位置：別的片段的頭尾、播放線、標記。關著的時候是空的。 */
  const points = (skip: (c: Clip, track: string) => boolean): number[] =>
    useTimeline.getState().snap ? snapPoints(tl, (c, x) => skip(c, x.id), [usePlayback.getState().outMs, ...props.markers.map((m) => toOut(d, m.ms))]) : [];

  const seekDrag = (e: ReactPointerEvent) => {
    const snaps = useTimeline.getState().snap ? snapPoints(tl, () => false, []) : [];
    const go = (ev: { clientX: number; clientY: number }) => {
      const p = at(ev);
      const out = Math.min(d.outMs, Math.max(0, p.out));
      seek(out + (snapBy(snaps, [out], SNAP_PX / p.pxPerMs)?.by ?? 0));
    };
    go(e);
    track(e, go, () => {});
  };

  /** 拉邊緣、接縫、淡化：放開之前都只是預覽。 */
  const gripDrag = (e: ReactPointerEvent, c: Clip, grip: Grip) => {
    const p0 = at(e);
    const row = findClip(tl, c.id)!.track;
    const dur = sourceMs(c.mediaId);
    const from = grip === "head" || grip === "fadeIn" ? c.startMs : endOf(c);
    const fade = grip === "fadeIn" ? (c.fadeInMs ?? 0) : grip === "fadeOut" ? (c.fadeOutMs ?? 0) : 0;
    const start = grip === "fadeIn" ? from + fade : from - fade;
    // 同一條軌的其他片段會跟著動，拿來當參考點會越拉越遠
    const snaps = fade || grip === "fadeIn" || grip === "fadeOut" ? points((x) => x.id === c.id) : points((_, id) => id === row.id).filter((ms) => Math.abs(ms - from) > 1);
    let next = tl;
    live.current.grip = { clip: c.id, grip };
    track(
      e,
      (ev) => {
        const p = at(ev);
        let by = p.out - p0.out;
        // 還沒真的拖動之前不動，點一下邊緣不會剪到東西
        if (next === tl && Math.abs(p.x - p0.x) < 2) return;
        const near = snapBy(snaps, [start + by], SNAP_PX / p.pxPerMs);
        if (near) by += near.by;
        if (grip === "fadeIn" || grip === "fadeOut") {
          const room = lenOf(c) - ((grip === "fadeIn" ? c.fadeOutMs : c.fadeInMs) ?? 0);
          const ms = Math.min(room, Math.max(0, fade + (grip === "fadeIn" ? by : -by)));
          next = ops.setClip(tl, [c.id], { [grip === "fadeIn" ? "fadeInMs" : "fadeOutMs"]: ms < 30 ? 0 : Math.round(ms) });
          live.current.tip = { text: `${(ms / 1000).toFixed(2)}s`, x: p.x, y: p.y };
        } else {
          next = grip === "roll" ? ops.roll(tl, c.id, by, dur) : ops.trim(tl, c.id, grip, by, dur);
          const now = findClip(next, c.id)?.clip ?? c;
          const delta = grip === "head" ? c.inMs - now.inMs : now.outMs - c.outMs;
          live.current.tip = { text: `${seconds(delta)}　${lengthText(now)}`, x: p.x, y: p.y };
        }
        live.current.draft = next;
        live.current.snapMs = near?.at ?? null;
        redraw();
      },
      (ok) => {
        if (ok) applyDraft(grip === "roll" ? "移動接點" : grip === "head" || grip === "tail" ? "修剪" : "淡入淡出", tl, next, grip === "head" || grip === "tail" || grip === "roll");
        // 沒拖動、點在兩段接著的地方：選那個接點
        if (!ok || next !== tl || grip === "fadeIn" || grip === "fadeOut") return;
        const i = row.clips.indexOf(c);
        const [left, right] = grip === "head" ? [row.clips[i - 1], c] : [c, row.clips[i + 1]];
        if (left && right && Math.abs(endOf(left) - right.startMs) < 1) useTimeline.getState().setSeam(right.id);
      },
    );
  };

  /**
   * 交叉淡化的記號：點一下選起來（Delete 拿掉），抓兩邊拉長拉短。只改淡化多長，中間那一點和別的片段不動。
   * 自己加的、兩段疊出來的都一樣：前一種改的是記在接點上的長度，後一種是兩段各伸縮一半。
   */
  const seamDrag = (e: ReactPointerEvent, h: SeamHit) => {
    useTimeline.getState().setSeam(h.right.id);
    const { edge } = h;
    if (!edge) return;
    const p0 = at(e);
    const lap = endOf(h.left) - h.right.startMs;
    const room = xfadeRoom(h.left, h.right, sourceMs);
    const from = lap > 0 ? lap : (seamOf(h.left, h.right, sourceMs)?.fadeMs ?? 0);
    let next = tl;
    track(
      e,
      (ev) => {
        const p = at(ev);
        // 還沒真的拖動之前不動，點一下邊邊只是選起來
        if (next === tl && Math.abs(p.x - p0.x) < 2) return;
        // 兩邊一起長：這一邊拉出去多少，另一邊也多那麼多
        const by = (p.out - p0.out) * (edge === "r" ? 2 : -2);
        const want = Math.max(XFADE_MIN_MS, Math.round((from + by) / 2) * 2);
        let ms = Math.min(room, want);
        if (lap > 0) {
          // 疊出來的：放不放得下由 setLap 決定，實際疊了多長再量回來
          next = ops.setLap(tl, h.right.id, want, sourceMs);
          const now = findClip(next, h.right.id);
          const prev = now?.track.clips[now.index - 1];
          ms = now && prev ? endOf(prev) - now.clip.startMs : lap;
        } else next = ops.setXfade(tl, h.right.id, ms);
        live.current.draft = next;
        live.current.tip = { text: `${(ms / 1000).toFixed(2)}s`, x: p.x, y: p.y };
        redraw();
      },
      (ok) => {
        if (ok) applyDraft("交叉淡化", tl, next, false);
      },
    );
    live.current.seamHot = { right: h.right.id, edge };
  };

  /**
   * 工具列的交叉淡化拖過來：滑鼠附近放得上去的接點直接畫出放下去的樣子，放開就加在那裡。
   * 每條軌同一個位置的接點會一起加，所以預告也是一起亮。
   */
  const dropXfade = useRef<XfadeDragTarget>(() => false);
  dropXfade.current = (phase, pt) => {
    const cv = canvasRef.current;
    const show = (ids: readonly string[] | null, open = false) => {
      const key = (v: Iterable<string> | null) => (v ? [...v].join("|") : "");
      if (key(live.current.seamDrop) === key(ids) && live.current.seamOpen === open) return;
      live.current = { ...live.current, seamDrop: ids?.length ? new Set(ids) : null, seamOpen: open };
      redraw();
    };
    if (phase === "cancel" || !cv) return show(null), false;
    const box = cv.getBoundingClientRect();
    const p = at(pt);
    const inside = pt.clientX >= box.left && pt.clientX <= box.right && pt.clientY >= box.top && pt.clientY <= box.bottom && inRows(p.y);
    const line = inside ? tl.tracks[rowAt(rows, p.rowY)] : undefined;
    const near = (ok?: (a: Clip, b: Clip) => boolean) => (line && !line.locked ? joinNear(line, p.out, DROP_PX / p.pxPerMs, ok) : null);
    const to = near((a, b) => !!xfadeFit(a, b, sourceMs));
    if (phase === "move") return show(to ? joinsNear(tl, to.startMs, 1, sourceMs) : null, true), !!to;
    show(null);
    if (!to) {
      if (line?.locked) sayLocked();
      else {
        const no = near();
        if (no) toast.info(whyNoXfade(no.id));
        else if (inside) toast.info(t("放在兩段中間的接點上"));
      }
      return false;
    }
    const done = addXfadeAt(to.id);
    if (done) {
      useTimeline.getState().setSeam(to.id);
      // 接點變成交叉淡化了，剛才滑過去留下的「滾動剪輯點」提示不留
      live.current = { ...live.current, grip: null };
    }
    return done;
  };
  useEffect(() => onXfadeDrag((phase, pt) => dropXfade.current(phase, pt)), []);

  /** 拉兩條軌中間的分隔線。不走 track()：靠近左右邊緣時畫面不該跟著捲。 */
  const dividerDrag = (e: ReactPointerEvent, i: number) => {
    if (e.button !== 0) return;
    // 抓住指標，拖到別的東西上面游標也不會變
    e.currentTarget.setPointerCapture(e.pointerId);
    live.current = { ...IDLE, dragging: true, divider: i };
    redraw();
    follow(
      e,
      (ev) => {
        const { id, h } = pullDivider(rows, i, ev.clientY - e.clientY, maxTop > 0, mainMin);
        useTimeline.getState().setRowH(id, h);
      },
      () => {
        live.current = { ...IDLE };
        redraw();
      },
    );
  };

  /** 按兩下分隔線：上下兩條都回到預設高度。 */
  const dividerReset = (i: number) => {
    for (const r of rows.slice(i, i + 2)) useTimeline.getState().setRowH(r.id, null);
  };

  /** 點片段 = 選取，按住拖曳 = 換位置、換軌。whole = 先從這一段往後／往前全選，再整群左右搬（不換軌、不複製）。 */
  const clipDrag = (e: ReactPointerEvent, h: Hit & { clip: Clip }, whole?: 1 | -1) => {
    const s = useTimeline.getState();
    const p0 = at(e);
    const add = e.metaKey || e.ctrlKey;
    const c = h.clip;
    const had = s.clips.includes(c.id);
    if (whole) selectFromClip(c.id, whole);
    if (whole && h.track?.locked) return;
    if (e.shiftKey && !whole) {
      const from = tl.tracks[h.row].clips.findIndex((x) => x.id === anchor.current);
      const to = tl.tracks[h.row].clips.indexOf(c);
      s.setClips(from < 0 ? [c.id] : tl.tracks[h.row].clips.slice(Math.min(from, to), Math.max(from, to) + 1).map((x) => x.id));
      if (from < 0) anchor.current = c.id;
      return;
    }
    anchor.current = c.id;
    if (add && !whole) return s.setClips(had ? s.clips.filter((x) => x !== c.id) : [...s.clips, c.id]);
    if (!had && !whole) s.setClips([c.id]);

    const ids = useTimeline.getState().clips;
    const group = ops.movable(tl, ids);
    // 主軌和別軌一起搬：要嘛一起動，要嘛都不動
    const mixed = new Set(group.map((x) => findClip(tl, x.id)!.trackIndex === 0)).size > 1;
    let shift: number | null = null;
    const snaps = points((x) => ids.includes(x.id));
    let added: { tl: Tracks; id: string } | null = null;
    let drop: { base: Tracks; to: ops.Drop; copy: boolean } | null = null;
    let warned = false;
    track(
      e,
      (ev) => {
        const p = at(ev);
        if (!drop && Math.hypot(p.x - p0.x, p.y - p0.y) < DRAG_PX) return;
        if (!group.some((x) => x.id === c.id)) {
          if (!warned) sayLocked();
          warned = true;
          return;
        }
        // 拖到最下面那條軌的下面：多開一條。已經長出來之後，還在那一列裡就不縮回去
        const list = latest.current.rows;
        const r = whole ? h.row : Math.max(0, rowAt(list, p.rowY));
        const fresh = r >= tl.tracks.length;
        if (fresh) added ??= ops.addTrack(tl);
        const base = fresh ? added!.tl : tl;
        const row = fresh ? tl.tracks.length : r;
        let by = p.out - p0.out;
        const near = snapBy(snaps, [...new Set([c.startMs, endOf(c), group[0].startMs, Math.max(...group.map(endOf))])].map((ms) => ms + by), SNAP_PX / p.pxPerMs);
        if (near) by += near.by;
        by = Math.max(by, -group[0].startMs);
        drop = { base, to: { track: base.tracks[row].id, startMs: c.startMs + by }, copy: !whole && ev.altKey };
        shift = whole || (mixed && row === h.row && !drop.copy) ? by : null;
        const res = shift === null ? { ...ops.moveClips(base, ids, c.id, drop.to, drop.copy), stuck: false } : moveGroup(base, ids, c.id, shift);
        const lift = row - h.row;
        const m = live.current;
        m.draft = res.tl;
        m.picked = res.ids;
        m.ghosts = group.map((x) => ({ row: Math.min(base.tracks.length - 1, Math.max(0, findClip(tl, x.id)!.trackIndex + lift)), startMs: x.startMs + by, lenMs: lenOf(x) }));
        m.snapMs = near?.at ?? null;
        m.tip = { text: res.stuck ? t("主軌自動接合開著，整群搬不動") : `${drop.copy ? "＋ " : ""}${formatMs(findClip(res.tl, res.ids[ids.indexOf(c.id)] ?? c.id)?.clip.startMs ?? c.startMs)}`, x: p.x, y: p.y };
        canvasRef.current!.style.cursor = drop.copy ? "copy" : "grabbing";
        setExtra(fresh ? base : null);
        redraw();
      },
      (ok) => {
        canvasRef.current!.style.cursor = "";
        if (drop && shift !== null) return void (ok && dropGroup(drop.base, ids, c.id, shift));
        if (drop) return void (ok && dropClips(drop.base, ids, c.id, drop.to, drop.copy));
        if (!ok || warned || whole) return;
        // 點一下：只留這一段，播放線也過去
        if (ids.length > 1) useTimeline.getState().setClips([c.id]);
        seek(Math.min(d.outMs, p0.out));
      },
    );
  };

  /** 分軌拆開來修的時候，滑鼠在主錄音片段的哪一條上（空的聲道、鎖住的軌不算）。 */
  const laneUnder = (h: Hit, p: { rowY: number }): string | null => {
    if (!useTimeline.getState().unlinked || !h.clip || !h.track || h.track.locked || h.clip.mediaId !== mediaId || !lanes.length) return null;
    const i = laneAt(rows[h.row].h, sizes, p.rowY - rows[h.row].top);
    return i !== null && lanes[i].mediaId ? lanes[i].id : null;
  };

  /** 分軌拆開來修：在其中一條上按住拖 = 選那一條的一段；點一下 = 選那一條在這個片段裡的全部，播放線也過去。 */
  const laneDrag = (e: ReactPointerEvent, h: Hit & { clip: Clip }, lane: string) => {
    const p0 = at(e);
    const trackId = h.track!.id;
    const c = h.clip;
    const locked = !!lanes.find((l) => l.id === lane)?.locked;
    let warned = false;
    const before = useTimeline.getState().lane;
    const snaps = points(() => false);
    const from = Math.min(d.outMs, Math.max(0, p0.out));
    let dragged = false;
    track(
      e,
      (ev) => {
        const p = at(ev);
        if (!dragged && Math.abs(p.x - p0.x) < DRAG_PX) return;
        if (locked) {
          if (!warned) sayLocked();
          warned = true;
          return;
        }
        dragged = true;
        let to = Math.min(d.outMs, Math.max(0, p.out));
        const near = snapBy(snaps, [to], SNAP_PX / p.pxPerMs);
        if (near) to += near.by;
        const s = useTimeline.getState();
        if (Math.abs(to - from) < 20) s.clearSelection();
        else s.setLaneRange({ lane, track: trackId, startMs: Math.min(from, to), endMs: Math.max(from, to) });
        live.current.snapMs = near?.at ?? null;
        live.current.tip = { text: `${(Math.abs(to - from) / 1000).toFixed(2)}s`, x: p.x, y: p.y };
        canvasRef.current!.style.cursor = "text";
      },
      (ok) => {
        canvasRef.current!.style.cursor = "";
        const s = useTimeline.getState();
        // 鎖住的那一條：點一下只移播放線
        if (locked) return void (ok && !warned && seek(from));
        if (!ok) return before ? s.setLaneRange(before) : s.clearSelection();
        if (dragged) return;
        s.setLaneRange({ lane, track: trackId, startMs: c.startMs, endMs: endOf(c) });
        seek(from);
      },
    );
  };

  /** 空的地方：點一下清掉選取（或選到那段空白），按住拖曳是框選。 */
  const emptyDrag = (e: ReactPointerEvent, h: Hit) => {
    const s = useTimeline.getState();
    const p0 = at(e);
    const top0 = s.viewTop;
    const start0 = s.viewStartMs;
    const add = e.metaKey || e.ctrlKey || e.shiftKey;
    const before = add ? s.clips : [];
    if (!add) {
      if (h.gap && h.track && !h.track.locked) s.setGap({ ...h.gap, track: h.track.id });
      else s.clearSelection();
    }
    let boxed = false;
    track(
      e,
      (ev) => {
        const p = at(ev);
        if (!boxed && Math.hypot(p.x - p0.x, p.y - p0.y) < DRAG_PX) return;
        boxed = true;
        const now = useTimeline.getState();
        const clampY = (y: number) => Math.min(stageH - 1, Math.max(top, y));
        // 起點跟著捲動走，框才不會跑掉
        live.current.marquee = { x0: p0.x - (now.viewStartMs - start0) * p.pxPerMs, y0: clampY(p0.y - (now.viewTop - top0)), x1: p.x, y1: clampY(p.y) };
        now.setClips([...new Set([...before, ...clipsIn(tl, rows, [p0.out, p.out], [p0.rowY, Math.max(0, p.rowY)])])]);
        redraw();
      },
      (ok) => {
        if (ok && !boxed && !add) seek(Math.min(d.outMs, Math.max(0, p0.out)));
      },
    );
  };

  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    // 不搶走焦點，但輸入框要放掉（不然快捷鍵會打進框裡）
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur?.();
    const p = at(e);
    if (placing) return inRows(p.y) ? pickPlaceAt(p.out) : undefined;
    if (!inRows(p.y)) return seekDrag(e);
    // 分隔線只有這幾個像素；片段邊緣整條高度都抓得到，讓給它
    const line = dividerAt(rows, p.rowY);
    if (line !== null) return dividerDrag(e, line);
    const h = hit(p);
    // ⇧⌘ 點 = 從這一段往後全選，⌥⌘ 點 = 往前全選，按著就能整群拖；點在接點附近也算點到片段
    const from = (e.metaKey || e.ctrlKey) && e.shiftKey !== e.altKey ? (h.clip ?? h.track?.clips.find((c) => c.startMs <= p.out && endOf(c) > p.out)) : null;
    if (from) return clipDrag(e, { ...h, clip: from }, e.shiftKey ? 1 : -1);
    if (h.seam) seamDrag(e, h.seam);
    else if (h.clip && h.grip && !e.shiftKey && !e.metaKey && !e.ctrlKey) gripDrag(e, h.clip, h.grip);
    else if (h.clip && !e.shiftKey && !e.metaKey && !e.ctrlKey && laneUnder(h, p)) laneDrag(e, { ...h, clip: h.clip }, laneUnder(h, p)!);
    else if (h.clip) clipDrag(e, { ...h, clip: h.clip });
    else emptyDrag(e, h);
  };

  const onPointerMove = (e: ReactPointerEvent) => {
    if (live.current.dragging || placing) return;
    const p = at(e);
    const divider = inRows(p.y) ? dividerAt(rows, p.rowY) : null;
    const h = inRows(p.y) && divider === null ? hit(p) : null;
    const grip = h?.clip && h.grip ? { clip: h.clip.id, grip: h.grip } : null;
    const seamHot = h?.seam ? { right: h.seam.right.id, edge: h.seam.edge } : null;
    const was = live.current;
    if (grip?.clip !== was.grip?.clip || grip?.grip !== was.grip?.grip || divider !== was.divider || seamHot?.right !== was.seamHot?.right || seamHot?.edge !== was.seamHot?.edge) {
      live.current = { ...was, grip, divider, seamHot };
      redraw();
    }
    // 分軌拆開來修：在其中一條上是選一段，游標跟選字一樣
    const over = h && !seamHot && !grip ? laneUnder(h, p) : null;
    const onLane = !!over && !lanes.find((l) => l.id === over)?.locked;
    canvasRef.current!.style.cursor = seamHot ? (seamHot.edge ? "ew-resize" : "pointer") : grip ? CURSOR[grip.grip] : divider !== null ? "row-resize" : onLane ? "text" : "";
    // 滑過就聽得到。正在播的時候不做 —— 那會變成兩個聲音疊在一起
    if (useTimeline.getState().skim && e.buttons === 0 && p.out >= 0 && p.out <= d.outMs) scrub(p.out);
  };

  const onPointerLeave = () => {
    const m = live.current;
    if (m.dragging || (!m.grip && m.divider === null && !m.seamHot)) return;
    live.current = { ...m, grip: null, divider: null, seamHot: null };
    redraw();
  };

  const onContextMenu = (e: ReactMouseEvent) => {
    e.preventDefault();
    if (placing) return;
    const p = at(e);
    const h = inRows(p.y) ? hit(p) : null;
    const ms = Math.min(d.outMs, Math.max(0, p.out));
    const s = useTimeline.getState();
    const seam = h?.seam ? h.seam.left : h?.grip === "roll" ? h.clip : null;
    const gap = h?.gap && h.track && !h.track.locked ? { ...h.gap, track: h.track.id } : null;
    const under = h?.clip && !seam && h.track ? laneUnder(h, p) : null;
    const lane = lanes.find((l) => l.id === under)?.locked ? null : under;
    if (h?.seam) s.setSeam(h.seam.right.id);
    else if (gap) s.setGap(gap);
    else if (lane && h?.clip && h.track) {
      // 右鍵點在已經選的那一段裡面就留著，不然選那一條在這個片段裡的全部
      const on = s.lane && s.lane.lane === lane && s.lane.track === h.track.id && ms >= s.lane.startMs && ms <= s.lane.endMs;
      if (!on) s.setLaneRange({ lane, track: h.track.id, startMs: h.clip.startMs, endMs: endOf(h.clip) });
    } else if (h?.clip && !seam && !s.clips.includes(h.clip.id) && !s.range && !s.words) s.setClips([h.clip.id]);
    const src = h?.clip?.mediaId === mediaId ? h.clip.inMs + ms - h.clip.startMs : null;
    props.onContextMenu({
      x: e.clientX,
      y: e.clientY,
      ms,
      clip: h?.clip ?? null,
      seam,
      gap,
      lane: !!lane,
      effectId: src === null ? null : (props.effects.find((f) => f.startMs <= src && src <= f.endMs)?.id ?? null),
    });
  };

  const onDoubleClick = (e: ReactMouseEvent) => {
    if (placing) return;
    const p = at(e);
    const line = inRows(p.y) ? dividerAt(rows, p.rowY) : null;
    if (line !== null) return dividerReset(line);
    if (p.y < RULER_H || p.y >= stripTop || !props.transcript) return;
    const copy = sentenceAt(shownOf(props.transcript, d).copies.flatMap((x) => x.sentences), COPY_AT + p.out);
    if (copy) return useTimeline.getState().setRange({ startMs: copy.startMs - COPY_AT, endMs: copy.endMs - COPY_AT }, true);
    const q = sentenceAt(props.transcript.sentences, toSrc(d, p.out));
    if (q) useTimeline.getState().setWords({ startMs: q.startMs, endMs: q.endMs });
  };

  /** 正從媒體清單拖過來的這一次。top0 是拖進來時捲到哪裡，from 是還沒進來之前。 */
  const incoming = useRef<{ tl: Tracks; snaps: number[]; top0: number; from: number } | null>(null);
  /**
   * 滑鼠在這裡放開會怎樣。拖著走時畫的、放開時存的都是它算的。
   * 指著哪一軌一律照還沒多出新軌的位置算；新的軌就長在空的那一格裡（一樣高），滑鼠沒動就不會換來換去。
   * scroll：滑鼠靠近上下邊緣就往那邊捲。
   */
  const aimAt = (e: { clientX: number; clientY: number }, scroll = false) => {
    const item = media.find((x) => x.id === draggedMedia());
    if (!item || !fresh) return null;
    const s = useTimeline.getState();
    if (incoming.current?.tl !== tl) incoming.current = { top0: s.viewTop, from: s.viewTop, ...incoming.current, tl, snaps: points(() => false) };
    const now = incoming.current;
    const p = at(e);
    const y = p.y - top;
    const box = stageH - top;
    const base = layoutRows(tl.tracks, box, heights, mainMin, fresh);
    if (scroll && inRows(p.y)) now.top0 = Math.max(0, Math.min(base.height - box, now.top0 + (y > box - EDGE_PX ? EDGE_PX / 3 : y < EDGE_PX ? -EDGE_PX / 3 : 0)));
    const to = aimMedia({ tl, rows: base.rows, slots: base.slots, item: { id: item.id, ms: item.probe?.duration_ms ?? 0 }, out: p.out, rowY: inRows(p.y) ? y + now.top0 : null, snaps: now.snaps, tolMs: SNAP_PX / p.pxPerMs, fresh, main: item.id === mediaId });
    // 去的不是指著的那一軌：捲到看得見它
    const after = to.placed?.tl.tracks ?? tl.tracks;
    const row = layoutRows(after, box, heights, mainMin, fresh).rows[to.row];
    const viewTop = to.row === to.pointed || !row ? now.top0 : Math.min(row.top, Math.max(now.top0, row.top + row.h - box));
    return { ...to, x: p.x, y: p.y, viewTop, zone: after[to.row] ? zoneOf(after[to.row]) : null };
  };
  /** 預覽收掉。back：沒有放下去，捲回拖進來之前的位置。 */
  const clearIncoming = (back: boolean) => {
    const was = incoming.current;
    if (!was) return;
    incoming.current = null;
    if (back) useTimeline.getState().setViewTop(was.from);
    live.current = { ...IDLE };
    setExtra(null);
    setHot(null);
    redraw();
  };
  const cancelIncoming = useRef(() => {});
  cancelIncoming.current = () => clearIncoming(true);
  // 按 Esc、在別的地方放掉
  useEffect(() => {
    const offs = [onMediaDragStart(() => (cancelPlace(), setFresh(trackId()))), onMediaDragEnd(() => (cancelIncoming.current(), setFresh(null)))];
    return () => offs.forEach((f) => f());
  }, []);

  /** 媒體清單拖過來：畫出放開之後的樣子。 */
  const onDragOver = (e: ReactDragEvent) => {
    if (!e.dataTransfer.types.includes(MEDIA_DRAG)) return;
    const to = aimAt(e, true);
    if (!to) return;
    e.preventDefault();
    const { placed } = to;
    e.dataTransfer.dropEffect = placed ? "copy" : "none";
    const tip = placed ? formatMs(to.startMs) : tl.tracks[to.pointed]?.locked ? t("這一軌鎖住了") : null;
    live.current = {
      ...IDLE,
      dragging: true,
      draft: placed?.tl ?? null,
      picked: placed ? [placed.clip] : null,
      faint: placed?.clip ?? null,
      ghosts: to.lenMs ? [{ row: to.row, startMs: to.startMs, lenMs: to.lenMs, no: !placed }] : [],
      snapMs: to.snapMs,
      tip: tip ? { text: tip, x: to.x, y: to.y } : null,
    };
    // 多一條軌的時候左邊的名字也要先長出來；還是同一條就不用重畫整塊
    const next = placed && placed.tl.tracks.length > tl.tracks.length ? placed.tl : null;
    setExtra((was) => (was && next && was.tracks.every((x, i) => x.id === next.tracks[i]?.id) ? was : next));
    setHot(to.zone);
    useTimeline.getState().setViewTop(to.viewTop);
    redraw();
  };
  const onDragLeave = (e: ReactDragEvent) => {
    // 只是移到時間軸裡的另一層（標記、章節名）上面，不算離開
    if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
    clearIncoming(true);
  };
  /** 主要錄音整段都不在時間軸上了，放回來。 */
  const putBack = (placed: Placed | null) => {
    if (!placed) return sayLocked();
    commitMedia(tl, placed, "放回主要錄音");
  };
  /**
   * 放下去。錄音區的先看是什麼：同一場的下一段、上一段就接起來，另一支麥克風就一起剪，都不是才放在那裡。
   * 時間軸整個是空的：拖進錄音區的就是現在要剪的錄音，直接當主要錄音，原本那份的剪輯留著。
   */
  const settle = async (placed: Placed) => {
    const f = findClip(placed.tl, placed.clip);
    const id = f?.clip.mediaId;
    if (!f || !id) return;
    if (id === mediaId) return putBack(placed);
    if (zoneOf(f.track) !== "voice") return void commitMedia(tl, placed);
    if (tl.tracks.every((x) => !x.clips.length)) {
      await makeMain(id);
      const name = media.find((m) => m.id === id)?.name ?? "";
      return toast.undo(t("「{name}」現在是主要錄音", { name }), () => void makeMain(mediaId));
    }
    if ((await addTake(mediaId, { id }, "place")) !== "apart") return;
    if (useProject.getState().activeMediaId !== mediaId) return;
    // 看檔案的時候時間軸可能改過：照原本指的地方重新放一次
    const now = timelineOf(mediaId);
    const again = now === tl ? placed : planMedia(now, { id, ms: lenOf(f.clip) }, f.clip.startMs, now.tracks.some((x) => x.id === f.track.id) ? f.track.id : NEW_VOICE);
    if (again) commitMedia(now, again);
  };
  const onDrop = (e: ReactDragEvent) => {
    if (!e.dataTransfer.types.includes(MEDIA_DRAG)) return;
    e.preventDefault();
    const to = aimAt(e);
    clearIncoming(!to?.placed);
    if (to?.placed) void settle(to.placed);
  };

  if (!ready) return <TimelinePlaceholder mediaId={mediaId} height={height} onRetry={props.onRetry} onOpenSettings={props.onOpenSettings} />;
  return (
    <div className="relative h-full overflow-hidden px-2 py-2" style={{ height }}>
      <div className="flex h-full w-full">
        <TrackHeaders mediaId={mediaId} tl={shown} rows={rows} zones={zones} hot={hot} height={stageH} top={top} onDivider={dividerDrag} onDividerReset={dividerReset} />
        <div ref={stageRef} className="relative h-full min-w-0 flex-1 touch-none select-none overflow-hidden" onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
          <canvas
            ref={canvasRef}
            className="absolute inset-x-0 top-0 w-full"
            style={{ height: stageH }}
            data-testid="timeline-canvas"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerLeave={onPointerLeave}
            onContextMenu={onContextMenu}
            onDoubleClick={onDoubleClick}
          />
          {bare && bare.top + bare.h / 2 - viewTop > 14 && (
            <button
              type="button"
              onClick={() => void addTo("audio")}
              className="absolute left-1/2 flex h-7 -translate-x-1/2 -translate-y-1/2 items-center gap-1.5 rounded-md border border-dashed border-fg/25 bg-well px-3 text-xs text-fg/60 hover:border-fg/45 hover:text-fg"
              style={{ top: top - viewTop + bare.top + bare.h / 2 }}
            >
              <Icon icon={Music} size={13} />
              {t("加入音效")}
            </button>
          )}
          {gone && (
            <button
              type="button"
              data-testid="put-back"
              onClick={() => putBack(planBack(tl, { id: mediaId, ms: gone.probe?.duration_ms ?? 0 }))}
              className="absolute left-1/2 flex h-7 max-w-[90%] -translate-x-1/2 -translate-y-1/2 items-center gap-1.5 rounded-md border border-dashed border-fg/25 bg-well px-3 text-xs text-fg/60 hover:border-fg/45 hover:text-fg"
              style={{ top: top - viewTop + rows[0].top + rows[0].h / 2 }}
            >
              <Icon icon={Mic} size={13} className="shrink-0" />
              <span className="truncate">{t("把「{name}」放回來", { name: gone.name })}</span>
            </button>
          )}
          {strip && <ChapterStrip mediaId={mediaId} d={d} sections={sections} parts={parts} top={stripTop} />}
          <MarkerOverlay mediaId={mediaId} markers={props.markers} d={d} />
          <PlayheadOverlay height={stageH} dragging={() => live.current.dragging} />
          <CutFlash top={top} height={stageH - top} />
        </div>
      </div>
    </div>
  );
}
