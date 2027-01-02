// 最後更新：2027-01-02 15:41（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：拉音量時只有數字跟著動，放開才寫進專案
import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { ArrowDown, ArrowUp, AudioLines, Captions, ChevronDown, ChevronRight, Ellipsis, Eraser, FoldHorizontal, Headphones, Lock, LockOpen, Mic, Music, Palette, Pencil, Plus, Rows3, SquareDashed, Trash2, TrendingDown, TriangleAlert, Volume2, VolumeX, type LucideIcon } from "lucide-react";
import { addStems } from "../commands/appActions";
import { menuOf } from "../commands/menuModel";
import { useT } from "../i18n";
import { useEdits } from "../store/edits";
import { useTriedDb } from "../store/trial";
import { useSolo } from "../store/solo";
import { useTimeline } from "../store/timeline";
import { DENSITY_SCALE, useUi } from "../store/ui";
import { dropEmptyLanes, listenTo, removeLanes, setLane } from "../stems/actions";
import { audible, GAIN as LANE_GAIN, lanesOf, MIX, patchLane, type Lane } from "../stems/model";
import type { Timeline, Track } from "../tracks/model";
import { timelineOf } from "../tracks/current";
import { trackName } from "../tracks/names";
import { audioFrom, type Zone } from "../tracks/zones";
import { emptyTracks, hasGaps, setTrack } from "../tracks/ops";
import { uiConfirm } from "../ui";
import { Button, Icon, IconButton } from "../ui/index";
import * as T from "./actions";
import { follow } from "./follow";
import GainSlider, { signed } from "./GainSlider";
import { CAPTION_H, DIVIDER_PX, laneBands, laneSizes, pullLane, rowAt, RULER_H, STRIP_H, type Layout, type Row, type Span } from "./geometry";
import { useRightClick } from "../ui/rightClick";
import WaveContextMenu, { type MenuItem } from "./WaveContextMenu";

/** 每一軌都是兩行：名字、按鈕和音量。矮到這個高度以下就擠緊一點，最矮的軌（MIN_ROW_H、LANE_MIN_H）也放得下。 */
const ROOMY_H = 52;
/** 左邊這一欄比這個窄，按鈕就排緊一點，位子留給音量。 */
const ROOMY_W = 150;
const GAIN = { min: -30, max: 12, step: 0.5 };
/** 最左邊寫「錄音」「音效」的那一條直欄。 */
const RAIL_W = 22;
/** 「更多」平常收著，滑到那一軌（或用鍵盤走到）才出現。其他按鈕一直都在。 */
const TUCK = "opacity-0 group-hover/row:opacity-100 group-has-[:focus-visible]/row:opacity-100";
/** 反過來：平常看得到，滑過去就讓位給「更多」。 */
const REST = "group-hover/row:opacity-0 group-has-[:focus-visible]/row:opacity-0";
/** 沒開的按鈕淡一點，開著的才有顏色和底。 */
const OFF = "!text-fg/40 hover:!text-fg";

/** 時間軸左邊：每條軌的名字、靜音、閃避、鎖定與音量。拖名字換順序，拉分隔線改高度。 */
export default function TrackHeaders({ mediaId, tl, rows, zones, hot, height, top, onDivider, onDividerReset }: { mediaId: string; tl: Timeline; rows: readonly Row[]; zones: Layout["zones"]; hot: Zone | null; height: number; top: number; onDivider: (e: ReactPointerEvent, i: number) => void; onDividerReset: (i: number) => void }) {
  const t = useT();
  const viewTop = useTimeline((s) => s.viewTop);
  const box = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const stems = useEdits((s) => s.stems[mediaId]);
  const solo = useSolo((s) => s.ids[mediaId]);
  /** 主錄音的分軌：混音加每支麥克風。 */
  const lanes = useMemo(() => lanesOf(mediaId, stems), [mediaId, stems]);
  const heard = useMemo(() => new Set(audible(lanes, solo).map((l) => l.id)), [lanes, solo]);
  /** 每條分軌想佔多高；收起來 = 只留混音。只是畫面的排法，跟聽不聽得到沒有關係。 */
  const laneH = useTimeline((s) => s.laneH[mediaId]);
  const headW = useTimeline((s) => s.headW);
  const folded = useTimeline((s) => s.laneFold.includes(mediaId));
  const sizes = useMemo(() => laneSizes(lanes.map((l) => l.id), laneH, folded), [lanes, laneH, folded]);
  const saveSizes = (next: readonly number[]) => useTimeline.getState().setLaneH(mediaId, Object.fromEntries(lanes.map((l, i) => [l.id, next[i]])));
  /** 拉兩條分軌中間的線。 */
  const laneDivider = (e: ReactPointerEvent, i: number) => {
    const rowH = rows[0]?.h;
    if (e.button !== 0 || !rowH) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const from = sizes;
    follow(
      e,
      (ev) => saveSizes(pullLane(rowH, from, i, ev.clientY - e.clientY)),
      () => {},
    );
  };
  const [laneMenu, setLaneMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [laneRenaming, setLaneRenaming] = useState<string | null>(null);
  /** 正在拖的軌道會放到第幾條。 */
  const [move, setMove] = useState<{ id: string; to: number } | null>(null);

  /** 這條軌可以排在第幾條到第幾條：只在自己那一區，主要錄音固定在最上面。 */
  const spanOf = (id: string): [number, number] => {
    const line = audioFrom(tl);
    return tl.tracks.findIndex((x) => x.id === id) < line ? [1, line - 1] : [line, tl.tracks.length - 1];
  };
  const reorder = (e: ReactPointerEvent, id: string) => {
    if (e.button !== 0 || rows[0]?.id === id) return;
    let to = -1;
    const [lo, hi] = spanOf(id);
    follow(
      e,
      (ev) => {
        if (to < 0 && Math.abs(ev.clientY - e.clientY) < 5) return;
        to = Math.min(hi, Math.max(lo, rowAt(rows, ev.clientY - box.current!.getBoundingClientRect().top - top + viewTop)));
        setMove({ id, to });
      },
      (ok) => {
        setMove(null);
        if (ok && to > 0) T.reorderTrack(id, to);
      },
    );
  };

  const remove = async (x: Track) => {
    if (x.locked) return T.sayLocked();
    if (!x.clips.length || (await uiConfirm(t("「{name}」上面還有 {n} 段聲音，要一起刪掉嗎？", { name: trackName(tl, x.id), n: x.clips.length }), { danger: true }))) T.removeTrack(x.id);
  };

  const items = (id: string): MenuItem[] => {
    const i = tl.tracks.findIndex((x) => x.id === id);
    const x = tl.tracks[i];
    if (!x) return [];
    const empty = emptyTracks(tl).length;
    const [lo, hi] = spanOf(id);
    return [
      { label: t("重新命名"), icon: Pencil, onClick: () => setRenaming(id) },
      { label: t("選取整條軌"), icon: SquareDashed, disabled: !x.clips.length, onClick: () => T.selectTrack(id) },
      ...(i ? [] : [{ label: t("收掉空白"), icon: FoldHorizontal, disabled: !hasGaps(x), onClick: T.closeAllGaps } as MenuItem]),
      ...(i ? [] : mainItems(x)),
      { separator: true },
      ...(i ? [{ label: t("上面加一條軌"), icon: Plus, onClick: () => T.addTrack({ id, where: "above" }) } as MenuItem] : []),
      { label: t("下面加一條軌"), icon: Plus, onClick: () => T.addTrack({ id, where: "below" }) },
      ...(i
        ? ([
            { separator: true },
            { label: t("往上移"), icon: ArrowUp, disabled: i <= lo, onClick: () => T.reorderTrack(id, i - 1) },
            { label: t("往下移"), icon: ArrowDown, disabled: i >= hi, onClick: () => T.reorderTrack(id, i + 1) },
            { separator: true },
            { label: t("刪除音軌"), icon: Trash2, danger: true, onClick: () => void remove(x) },
          ] as MenuItem[])
        : []),
      ...(empty ? [...(i ? [] : [{ separator: true } as MenuItem]), { label: t("刪除空的音軌（{n}）", { n: empty }), icon: Trash2, onClick: T.removeEmptyTracks } as MenuItem] : []),
    ];
  };

  const empties = lanes.filter((l) => !l.mediaId).length;
  const mics = lanes.filter((l) => l.id !== MIX && l.mediaId);
  /** 主軌才有的：分軌。有分軌時靜音、鎖定的按鈕讓位給每一條，改放這裡。 */
  const mainItems = (x: Track): MenuItem[] => [
    { separator: true },
    { label: t("加入分軌錄音…"), icon: AudioLines, onClick: () => void addStems() },
    ...(lanes.length
      ? ([
          ...(mics.length
            ? [
                { label: t("只聽混音"), icon: Headphones, disabled: heard.has(MIX) && !mics.some((l) => heard.has(l.id)), onClick: () => listenTo(mediaId, "mix") },
                { label: t("改聽各支麥克風"), icon: Headphones, disabled: !heard.has(MIX) && mics.every((l) => heard.has(l.id)), onClick: () => listenTo(mediaId, "mics") },
              ]
            : []),
          { label: t("拿掉空的聲道（{n}）", { n: empties }), icon: Eraser, disabled: !empties, onClick: () => dropEmptyLanes(mediaId) },
          { separator: true },
          { label: x.muted ? t("取消靜音") : t("靜音"), icon: x.muted ? Volume2 : VolumeX, onClick: () => T.setTrack(x.id, { muted: !x.muted }, "靜音音軌") },
          { label: x.locked ? t("解除鎖定") : t("鎖定"), icon: x.locked ? LockOpen : Lock, onClick: () => T.setTrack(x.id, { locked: !x.locked }, "鎖定音軌") },
          // 有分軌之後整條主軌的音量沒有拉桿了；之前調過的不能變成看不到的差距
          ...(x.gainDb ? [{ label: t("整條主軌的音量歸零（現在 {db} dB）", { db: `${x.gainDb > 0 ? "+" : ""}${x.gainDb}` }), icon: Volume2, onClick: () => T.setTrack(x.id, { gainDb: 0 }, "音軌音量") } as MenuItem] : []),
        ] as MenuItem[])
      : []),
  ];
  const laneItems = (id: string): MenuItem[] => {
    const l = lanes.find((x) => x.id === id);
    if (!l) return [];
    return [
      ...menuOf("edit.unlinkLanes"),
      { separator: true },
      { label: t("重新命名"), icon: Pencil, onClick: () => setLaneRenaming(id) },
      ...(id === MIX ? [] : [{ label: t("拿掉這一條"), icon: Trash2, danger: true, onClick: () => (l.locked ? T.sayLocked() : removeLanes(mediaId, [id], "拿掉分軌")) } as MenuItem]),
      { separator: true },
      { label: t("每一條一樣高"), icon: Rows3, disabled: !laneH || folded, onClick: () => useTimeline.getState().setLaneH(mediaId, null) },
      { separator: true },
      { label: t("拿掉空的聲道（{n}）", { n: empties }), icon: Eraser, disabled: !empties, onClick: () => dropEmptyLanes(mediaId) },
      { label: t("加入分軌錄音…"), icon: AudioLines, onClick: () => void addStems() },
    ];
  };

  const second = tl.tracks[1] ?? tl.tracks[0];
  useRightClick("track", { where: t("時間軸左邊的軌道名稱上"), items: () => items(second.id), el: () => box.current });
  useRightClick("mainTrack", second === tl.tracks[0] ? null : { where: t("時間軸左邊主軌的名稱上"), items: () => items(tl.tracks[0].id), el: () => box.current });
  useRightClick("lane", lanes.length ? { where: t("時間軸左邊某支麥克風的名稱上"), items: () => laneItems(lanes[lanes.length - 1].id), el: () => box.current } : null);

  // 按鈕和字跟著介面密度變大，這一欄也要，不然音量會被切掉
  const scale = DENSITY_SCALE[useUi((s) => s.density)];
  const width = headW ?? Math.round((lanes.length ? 176 : 152) * Math.max(1, scale));
  const widen = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    // 抓住指標，拖到別的東西上面游標也不會變
    e.currentTarget.setPointerCapture(e.pointerId);
    follow(e, (ev) => useTimeline.getState().setHeadW(width + ev.clientX - e.clientX), () => {});
  };

  /** 直欄裡的字和「＋」只排在看得到的那一截，捲到哪都按得到。 */
  const seen: Span = { top: viewTop, h: height - top };
  /** 剛按了哪一區的「＋」：新的那一軌在畫面外就捲過去。 */
  const grew = useRef<Zone | null>(null);
  useEffect(() => {
    const z = grew.current && zones[grew.current];
    grew.current = null;
    if (!z) return;
    const s = useTimeline.getState();
    if (z.top + z.h > s.viewTop + height - top) s.setViewTop(z.top + z.h - (height - top));
  }, [zones, height, top]);
  const grow = (zone: Zone) => {
    grew.current = zone;
    T.addTrack(null, zone);
  };

  const line = move && rows[move.to];
  return (
    <div ref={box} className="relative shrink-0 select-none overflow-hidden border-r border-fg/10" style={{ height, width }} data-testid="track-headers">
      <div className="absolute inset-x-0" style={{ top: top - viewTop }}>
        <ZoneRail at={zones.voice} seen={seen} hot={hot === "voice"} icon={Mic} name={t("錄音")} add={t("新增錄音軌")} cmd="edit.addVoiceTrack" onAdd={() => grow("voice")} />
        <ZoneRail at={zones.audio} seen={seen} hot={hot === "audio"} icon={Music} name={t("音效")} add={t("新增音軌")} cmd="edit.addTrack" onAdd={() => grow("audio")} />
        <div className="absolute right-0 top-0" style={{ left: RAIL_W }}>
        {tl.tracks.map((x, i) =>
          i === 0 && lanes.length ? (
            <LaneHeads
              key={x.id}
              track={x}
              row={rows[0]}
              mediaId={mediaId}
              lanes={lanes}
              sizes={sizes}
              onFold={() => useTimeline.getState().toggleLaneFold(mediaId)}
              onLaneDivider={laneDivider}
              onLaneReset={() => useTimeline.getState().setLaneH(mediaId, null)}
              heard={heard}
              solo={solo}
              renaming={laneRenaming}
              onRenaming={setLaneRenaming}
              onLaneMenu={(id, px, py) => setLaneMenu({ id, x: px, y: py })}
              onMenu={(px, py) => setMenu({ id: x.id, x: px, y: py })}
              onDivider={tl.tracks.length > 1 ? (e) => onDivider(e, 0) : undefined}
              onDividerReset={() => onDividerReset(0)}
            />
          ) : (
          <Head
            mediaId={mediaId}
            key={x.id}
            track={x}
            row={rows[i]}
            name={trackName(tl, x.id)}
            main={i === 0}
            roomy={width >= ROOMY_W * scale}
            lifted={move?.id === x.id}
            renaming={renaming === x.id}
            onRename={(name) => {
              setRenaming(null);
              if (name !== null && name !== (x.name ?? "")) T.setTrack(x.id, { name }, "重新命名音軌");
            }}
            onEdit={() => setRenaming(x.id)}
            onMenu={(px, py) => setMenu({ id: x.id, x: px, y: py })}
            onGrab={(e) => reorder(e, x.id)}
            onDivider={i < tl.tracks.length - 1 ? (e) => onDivider(e, i) : undefined}
            onDividerReset={() => onDividerReset(i)}
          />
          ),
        )}
        {line && <div className="pointer-events-none absolute inset-x-0 z-10 h-0.5 bg-accent" style={{ top: (move.to > tl.tracks.findIndex((x) => x.id === move.id) ? line.top + line.h : line.top) - 1 }} />}
        </div>
      </div>
      <div className="absolute inset-x-0 top-0 bg-well" style={{ height: top }}>
        <div title={t("字幕")} className="absolute inset-x-0 flex items-center gap-2 border-y border-fg/10 px-2 text-fg/60" style={{ top: RULER_H, height: CAPTION_H }}>
          <Icon icon={Captions} size={15} />
        </div>
        {top > RULER_H + CAPTION_H && (
          <div title={t("章節")} className="absolute inset-x-0 bottom-0 flex items-center border-b border-fg/10 px-2 text-fg/60" style={{ height: STRIP_H }}>
            <Icon icon={Palette} size={14} />
          </div>
        )}
      </div>
      <div
        title={`${t("拉動改變寬度")}\n${t("按兩下還原")}`}
        role="separator"
        aria-orientation="vertical"
        data-testid="track-headers-edge"
        onPointerDown={widen}
        onDoubleClick={() => useTimeline.getState().setHeadW(null)}
        className="absolute inset-y-0 right-0 z-20 w-1 cursor-col-resize touch-none hover:bg-accent/50 active:bg-accent"
      />
      {menu && <WaveContextMenu x={menu.x} y={menu.y} items={items(menu.id)} onClose={() => setMenu(null)} />}
      {laneMenu && <WaveContextMenu x={laneMenu.x} y={laneMenu.y} items={laneItems(laneMenu.id)} onClose={() => setLaneMenu(null)} />}
    </div>
  );
}

/** 一區的名字：直的一條，跨過那一區所有的軌。矮的時候只留圖示，再矮只留「＋」。 */
function ZoneRail({ at, seen, hot, icon, name, add, cmd, onAdd }: { at: Span; seen: Span; hot: boolean; icon: LucideIcon; name: string; add: string; cmd: string; onAdd: () => void }) {
  const text = [...name].length * 11 + 4;
  const from = Math.max(0, seen.top - at.top);
  const h = Math.min(at.h, seen.top + seen.h - at.top) - from;
  const room = h - 22;
  return (
    <div title={name} className={`absolute left-0 transition-colors ${hot ? "bg-accent/20 text-fg" : "bg-fg/6 text-fg/65"}`} style={{ top: at.top, height: at.h, width: RAIL_W }} data-zone-rail={cmd}>
      {h >= 18 && (
        <div className="absolute inset-x-0 flex flex-col items-center gap-1 overflow-hidden pt-1.5" style={{ top: from, height: h }}>
          {(room >= text + 22 || (room < text + 4 && room >= 18)) && <Icon icon={icon} size={13} className="shrink-0" />}
          {room >= text + 4 && <span className="shrink-0 text-[10px] leading-none tracking-[1px] [text-orientation:upright] [writing-mode:vertical-rl]">{name}</span>}
          <IconButton icon={Plus} label={add} iconSize={13} box="h-[18px] w-5" className="absolute bottom-0.5" data-cmd={cmd} onClick={onAdd} />
        </div>
      )}
    </div>
  );
}

function Head({
  mediaId,
  track: x,
  row,
  name,
  main,
  roomy,
  lifted,
  renaming,
  onRename,
  onEdit,
  onMenu,
  onGrab,
  onDivider,
  onDividerReset,
}: {
  mediaId: string;
  track: Track;
  row: Row | undefined;
  name: string;
  main: boolean;
  /** 這一欄夠寬，按鈕不用排緊。 */
  roomy: boolean;
  lifted: boolean;
  renaming: boolean;
  onRename: (name: string | null) => void;
  onEdit: () => void;
  onMenu: (x: number, y: number) => void;
  onGrab: (e: ReactPointerEvent) => void;
  /** 下面還有軌道才有分隔線可以拉。 */
  onDivider?: (e: ReactPointerEvent) => void;
  onDividerReset: () => void;
}) {
  const t = useT();
  if (!row) return null;
  const tall = row.h >= ROOMY_H;
  const db = x.gainDb ?? 0;
  const toggle = (icon: LucideIcon, label: string, on: boolean, patch: Partial<Track>, what: string, tone = "") => (
    <IconButton icon={icon} label={label} active={on} iconSize={tall ? 14 : 13} box={`${tall ? "h-6" : "h-[17px]"} ${roomy && tall ? "w-6" : "w-5"}`} aria-pressed={on} className={on ? tone : OFF} data-track-action={what} onClick={() => T.setTrack(x.id, patch, what)} />
  );
  const buttons = (
    <>
      {toggle(x.muted ? VolumeX : Volume2, x.muted ? t("取消靜音") : t("靜音"), !!x.muted, { muted: !x.muted }, "靜音音軌", "!text-danger")}
      {x.kind === "audio" && toggle(TrendingDown, t("有人說話時自動變小聲"), !!x.duck, { duck: !x.duck }, "自動變小聲", "!text-accent")}
      {toggle(x.locked ? Lock : LockOpen, x.locked ? t("解除鎖定") : t("鎖定"), !!x.locked, { locked: !x.locked }, "鎖定音軌", "!text-warning")}
    </>
  );
  return (
    <div
      className={`group/row absolute inset-x-0 flex flex-col justify-center border-b border-fg/10 px-1.5 ${lifted ? "bg-accent/12" : ""}`}
      style={{ top: row.top, height: row.h }}
      data-track={x.id}
      data-row-name={name}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(e.clientX, e.clientY);
      }}
    >
      {/* 靜音的軌只淡掉名字和音量，開著的按鈕照樣看得清楚 */}
      <div className={`relative flex min-w-0 items-center ${x.muted ? "opacity-60" : ""}`}>
        {renaming ? (
          <input
            autoFocus
            defaultValue={x.name ?? name}
            aria-label={t("重新命名")}
            onFocus={(e) => e.currentTarget.select()}
            onBlur={(e) => onRename(e.currentTarget.value.trim() === name && !x.name ? null : e.currentTarget.value.trim())}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur();
              if (e.key === "Escape") onRename(null);
            }}
            className={`${tall ? "h-6 text-xs" : "h-[15px] text-[11px]"} min-w-0 flex-1 select-text rounded-sm border border-accent/60 bg-inset px-1 outline-none`}
          />
        ) : (
          <span
            // 名字顯示得完就不跳提示，不然會蓋住下面那排按鈕
            title=""
            onPointerEnter={(e) => (e.currentTarget.title = e.currentTarget.scrollWidth > e.currentTarget.clientWidth ? name : "")}
            onPointerDown={onGrab} onDoubleClick={onEdit} className={`min-w-0 flex-1 truncate px-1 ${tall ? "py-1 text-xs" : "text-[11px] leading-[15px]"} text-fg/80 ${main ? "" : "cursor-grab active:cursor-grabbing"}`}>
            {name}
          </span>
        )}
        {!renaming && <Db name={`track:${x.id}`} saved={db} className={`pr-1 ${tall ? `absolute right-0 bg-well pl-1 ${REST}` : ""}`} />}
        {tall && !renaming && (
          <IconButton
            icon={Ellipsis}
            label={t("更多")}
            iconSize={14}
            box="h-6 w-6"
            className={TUCK}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              onMenu(r.left, r.bottom + 2);
            }}
          />
        )}
      </div>
      <div className="flex items-center">
        {buttons}
        <span className={`flex min-w-0 flex-1 pl-0.5 ${x.muted ? "opacity-60" : ""}`}>
          <GainSlider
            fill
            mediaId={mediaId}
            name={`track:${x.id}`}
            what={t("音量")}
            db={db}
            range={GAIN}
            preview={(gainDb) => ({ timeline: setTrack(timelineOf(mediaId), x.id, { gainDb }) })}
            onSet={(gainDb, merge) => T.setTrack(x.id, { gainDb }, "音軌音量", merge)}
            className="w-full min-w-0 max-w-14"
          />
        </span>
      </div>
      {onDivider && <div title={`${t("拉動改變高度")}\n${t("按兩下還原")}`} onPointerDown={onDivider} onDoubleClick={onDividerReset} data-divider={x.id} className="absolute inset-x-0 z-[1] cursor-row-resize hover:bg-accent/50 active:bg-accent" style={{ bottom: -DIVIDER_PX, height: DIVIDER_PX * 2 }} />}
    </div>
  );
}

/** 名字旁邊的小數字：拉的時候跟著手，只有它自己重畫。0 不寫。 */
function Db({ name, saved, className }: { name: string; saved: number; className: string }) {
  const db = useTriedDb(name, saved);
  return db ? <span className={`pointer-events-none shrink-0 text-[10px] tabular-nums text-fg/60 ${className}`}>{signed(db)}</span> : null;
}

/** 分軌預設叫什麼：混音，或第幾支麥克風。 */
export function laneLabel(t: ReturnType<typeof useT>, lanes: readonly Lane[], l: Lane): string {
  if (l.name) return l.name;
  if (l.id === MIX) return t("混音");
  return t("麥克風 {n}", { n: lanes.filter((x) => x.id !== MIX).indexOf(l) + 1 });
}

/** 主錄音有分軌時的左邊：一條兩行，名字在上，獨聽、靜音、鎖定、音量在下。跟右邊的波形一條對一條（高度用同一份算法）。 */
function LaneHeads({
  track: x,
  row,
  mediaId,
  lanes,
  sizes,
  onFold,
  onLaneDivider,
  onLaneReset,
  heard,
  solo = [],
  renaming,
  onRenaming,
  onLaneMenu,
  onMenu,
  onDivider,
  onDividerReset,
}: {
  track: Track;
  row: Row | undefined;
  mediaId: string;
  lanes: readonly Lane[];
  /** 每條想佔多高，0 = 收起來。 */
  sizes: readonly number[];
  /** 混音前面的箭頭：麥克風全部收起來／展開。 */
  onFold: () => void;
  /** 拉第 i 條下面的線。 */
  onLaneDivider: (e: ReactPointerEvent, i: number) => void;
  onLaneReset: () => void;
  /** 現在聽得到的是哪幾條。 */
  heard: ReadonlySet<string>;
  solo?: readonly string[];
  renaming: string | null;
  onRenaming: (id: string | null) => void;
  onLaneMenu: (id: string, x: number, y: number) => void;
  onMenu: (x: number, y: number) => void;
  onDivider?: (e: ReactPointerEvent) => void;
  onDividerReset: () => void;
}) {
  const t = useT();
  if (!row) return null;
  // 混音和麥克風一起開：同一個人的聲音會疊兩次
  const doubled = heard.has(MIX) && lanes.some((l) => l.id !== MIX && heard.has(l.id));
  const bands = laneBands(row.h, sizes);
  const folded = lanes.length > 1 && !(sizes[1] > 0);
  return (
    <div
      className={`absolute inset-x-0 border-b border-fg/10 ${x.muted ? "opacity-60" : ""}`}
      style={{ top: row.top, height: row.h }}
      data-track={x.id}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(e.clientX, e.clientY);
      }}
    >
      {lanes.map((l, i) => {
        const name = laneLabel(t, lanes, l);
        const empty = !l.mediaId;
        const soloed = solo.includes(l.id);
        const tall = bands[i].h >= 40;
        const box = tall ? "h-5 w-5" : "h-[17px] w-5";
        const letter = `${tall ? "!h-5" : "!h-[17px]"} !w-5 !px-0 !text-[10px] !font-semibold shrink-0`;
        const locked = l.id === MIX ? !!x.locked : l.locked || !!x.locked;
        const place = { top: bands[i].y, height: bands[i].h };
        const menu = (e: ReactMouseEvent) => {
          e.preventDefault();
          e.stopPropagation();
          onLaneMenu(l.id, e.clientX, e.clientY);
        };
        if (!(sizes[i] > 0)) return null;
        return (
          <div key={l.id} data-lane={l.id} data-row-name={name} className={`group/row absolute inset-x-0 flex flex-col justify-center pl-1.5 pr-1 ${i ? "border-t border-fg/[0.07]" : ""}`} style={place} onContextMenu={menu}>
            <div className="flex min-w-0 items-center gap-0.5">
            {l.id === MIX && lanes.length > 1 && (
              <IconButton
                icon={folded ? ChevronRight : ChevronDown}
                label={folded ? t("展開麥克風") : `${t("收起麥克風，只看混音")}\n${t("聲音照舊")}`}
                aria-expanded={!folded}
                iconSize={13}
                box="h-[14px] w-4"
                className="-ml-1"
                data-testid="lane-fold"
                onClick={onFold}
              />
            )}
            {renaming === l.id ? (
              <input
                autoFocus
                defaultValue={l.name || name}
                aria-label={t("重新命名")}
                onFocus={(e) => e.currentTarget.select()}
                onBlur={(e) => {
                  const v = e.currentTarget.value.trim();
                  onRenaming(null);
                  if (v !== name) setLane(mediaId, l.id, { name: v }, "重新命名分軌");
                }}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur();
                  if (e.key === "Escape") onRenaming(null);
                }}
                className="h-[14px] min-w-0 flex-1 select-text rounded-sm border border-accent/60 bg-inset px-1 text-[11px] outline-none"
              />
            ) : (
              <span
                title={`${name}${empty ? `\n${t("空的聲道，沒有聲音")}` : l.id === MIX ? `\n${t("錄音機混好的那一軌")}` : l.channel ? `\n${t("錄音檔的第 {n} 聲道", { n: l.channel })}` : ""}\n${t("按兩下改名字")}`}
                onDoubleClick={() => onRenaming(l.id)}
                className={`min-w-0 flex-1 truncate px-0.5 text-[11px] leading-[14px] ${heard.has(l.id) ? "text-fg/85" : "text-fg/40"}`}
              >
                {name}
              </span>
            )}
            {l.id === MIX && doubled && (
              <span title={t("混音和麥克風一起開，同一個人的聲音會疊兩次。\n留一邊就好：把混音關掉（M），或把麥克風關掉")} className="grid h-[14px] w-4 shrink-0 place-items-center text-warning" data-testid="lane-doubled">
                <Icon icon={TriangleAlert} size={12} />
              </span>
            )}
            {empty && <span className="shrink-0 text-[11px] leading-[14px] text-fg/50">{t("空的")}</span>}
            {!empty && <Db name={`lane:${l.id}`} saved={l.gainDb} className="leading-[14px]" />}
            </div>
            {!empty && (
              <div className="flex items-center">
                <Button
                  variant="ghost"
                  aria-pressed={soloed}
                  data-lane-action="solo"
                  title={`${t("獨聽：只聽這一條")}\n${t("只是用來聽的，輸出不受影響")}`}
                  className={`${letter} ${soloed ? "!bg-warning/25 !text-warning" : OFF}`}
                  onClick={() => useSolo.getState().toggle(mediaId, l.id)}
                >
                  S
                </Button>
                <Button
                  variant="ghost"
                  aria-pressed={l.muted}
                  data-lane-action="mute"
                  title={l.muted ? t("取消靜音") : `${t("靜音：這一條不出聲")}\n${t("輸出也不會有")}`}
                  className={`${letter} ${l.muted ? "!bg-danger/25 !text-danger" : OFF}`}
                  onClick={() => setLane(mediaId, l.id, { muted: !l.muted }, "靜音分軌")}
                >
                  M
                </Button>
                <IconButton
                  icon={locked ? Lock : LockOpen}
                  label={l.id === MIX ? (x.locked ? t("解除鎖定") : `${t("鎖定")}\n${t("混音和麥克風一起鎖，剪不到也搬不動")}`) : x.locked ? t("整條主軌鎖住了，要從混音那裡解鎖") : l.locked ? t("解除鎖定") : `${t("鎖定")}\n${t("拆開來修時改不到這一條；剪和搬還是跟混音一起")}`}
                  aria-pressed={locked}
                  data-lane-action="lock"
                  iconSize={12}
                  box={box}
                  disabled={l.id !== MIX && !!x.locked}
                  className={locked ? "!bg-warning/20 !text-warning" : OFF}
                  onClick={() => (l.id === MIX ? T.setTrack(x.id, { locked: !x.locked }, "鎖定音軌") : setLane(mediaId, l.id, { locked: !l.locked }, "鎖定分軌"))}
                />
                <span className="flex min-w-0 flex-1 pl-0.5">
                  <GainSlider
                    fill
                    mediaId={mediaId}
                    name={`lane:${l.id}`}
                    what={t("音量")}
                    db={l.gainDb}
                    range={LANE_GAIN}
                    preview={(gainDb) => {
                      const s = useEdits.getState().stems[mediaId];
                      return s ? { stems: patchLane(s, l.id, { gainDb }) } : null;
                    }}
                    onSet={(gainDb, merge) => setLane(mediaId, l.id, { gainDb }, "分軌音量", merge)}
                    className="w-full min-w-0 max-w-14"
                  />
                </span>
              </div>
            )}
          </div>
        );
      })}
      {/* 兩條中間的線：拉它，上面那條變高（矮），下面的全部一起讓（分） */}
      {lanes.slice(0, -1).map((l, i) =>
        folded ? null : (
          <div
            key={l.id}
            data-lane-divider={i}
            title={`${t("拉動改變高度")}\n${t("按兩下：每一條一樣高")}`}
            onPointerDown={(e) => onLaneDivider(e, i)}
            onDoubleClick={onLaneReset}
            className="absolute inset-x-0 z-[1] cursor-row-resize hover:bg-accent/50 active:bg-accent"
            style={{ top: bands[i].y + bands[i].h - 2, height: 4 }}
          />
        ),
      )}
      {onDivider && <div title={`${t("拉動改變高度")}\n${t("按兩下還原")}`} onPointerDown={onDivider} onDoubleClick={onDividerReset} data-divider={x.id} className="absolute inset-x-0 z-[1] cursor-row-resize hover:bg-accent/50 active:bg-accent" style={{ bottom: -DIVIDER_PX, height: DIVIDER_PX * 2 }} />}
    </div>
  );
}
