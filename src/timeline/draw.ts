// 最後更新：2027-01-02 17:17（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：分軌高度一條軌只算一次
// 時間軸的畫面：時間尺、字幕、每條軌的片段與波形、接點、選取。只負責畫，不碰 store。
import type { CutRange } from "../analysis/cuts";
import { effectLabel, type AudioEffect } from "../analysis/effects";
import type { Transcript } from "../analysis/types";
import { xfadeFit } from "../engine/mix";
import { cssRgb } from "../theme";
import { formatMs } from "../time";
import { colorOf } from "../tracks/colors";
import { endOf, gainOf, lastStartingBy, lenOf, type Clip, type Timeline, type Track } from "../tracks/model";
import type { Section } from "../tracks/sections";
import type { Zone } from "../tracks/zones";
import type { Patch } from "../stems/model";
import { CAPTION_H, DOT_Y, fadeDots, laneBands, RULER_H, seamBand, seamBox, seamSpan, ZONE_GAP, type Grip, type Layout, type Row } from "./geometry";
import { levelFor, peakIn, scaleOf, type Wave } from "./wave";

const STEPS_S = [0.01, 0.02, 0.05, 0.1, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
const MIN_LABEL_PX = 76;
const MONO = "10px 'JetBrains Mono Variable', ui-monospace, monospace";
const SANS = "11px 'Inter Variable', system-ui, sans-serif";
/** 片段上寫檔名的那一條。 */
const NAME_H = 15;
/** 選著的片段左上角有淡入的圓點，字從它右邊開始。 */
const DOT_CLEAR_PX = 14;

/** 讀 CSS 變數不便宜，畫一次只讀一次。 */
const inks = new Map<string, string>();
function ink(name: string, alpha = 1): string {
  const key = name + alpha;
  let v = inks.get(key);
  if (!v) inks.set(key, (v = cssRgb(name, alpha)));
  return v;
}

/** 標籤間隔（秒）：取第一個不會讓相鄰標籤疊在一起的。 */
export function rulerStep(pxPerSec: number): number {
  return STEPS_S.find((s) => s * pxPerSec >= MIN_LABEL_PX) ?? STEPS_S[STEPS_S.length - 1];
}

/** 第一個結尾在 ms 之後的位置（依時間排序的清單）。 */
export function firstEndingAfter(list: readonly { endMs: number }[], ms: number): number {
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].endMs > ms) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** ms 落在哪一句（沒有就 null）。句子依時間排序。 */
export function sentenceAt<T extends { startMs: number; endMs: number }>(sentences: T[], ms: number): T | null {
  const s = sentences[firstEndingAfter(sentences, ms)];
  return s && s.startMs <= ms ? s : null;
}

export interface Scene {
  w: number;
  h: number;
  /** 第一條軌從哪裡開始。 */
  top: number;
  tl: Timeline;
  rows: readonly Row[];
  zones: Layout["zones"];
  /** 拖素材的時候才有：放進去就多開一軌的那一格。 */
  slots: Layout["slots"];
  /** 放開會落在哪一區。 */
  zoneHot: Zone | null;
  /** 軌道往下捲了多少。 */
  viewTop: number;
  /** 主錄音。 */
  mediaId: string;
  /** 主錄音的分軌，由上到下；沒有就是空的。on = 現在聽得到；patches = 只改這一條的段落（錄音的時間）。 */
  /** size：這一條想佔多高（當比例用），0 = 收起來。 */
  lanes: readonly { id: string; mediaId: string | null; gainDb: number; on: boolean; locked: boolean; patches: readonly Patch[]; size: number }[];
  /** 分軌拆開來修：每一條畫成分開的。 */
  unlinked: boolean;
  /** 選著其中一條上的一段。 */
  lanePick: { lane: string; track: string; startMs: number; endMs: number } | null;
  /** 一毫秒幾個像素；左邊捲掉幾個像素（整數，波形捲動時才不會閃）。 */
  pxPerMs: number;
  scroll: number;
  waveOf: (mediaId: string) => Wave | null;
  nameOf: (mediaId: string) => string;
  lengthOf: (mediaId: string) => number;
  transcript: Transcript | null;
  effects: readonly AudioEffect[];
  sections: readonly Section[];
  picked: ReadonlySet<string>;
  /** 滑鼠停在哪個片段的哪裡，或正在拉哪裡。 */
  grip: { clip: string; grip: Grip } | null;
  gap: (CutRange & { track: string }) | null;
  /** 選著的交叉淡化（接點後面那一段的 id），以及滑鼠停在哪一個的哪一邊。 */
  seam: string | null;
  seamHot: { right: string; edge: "l" | "r" | null } | null;
  /** 正拖著交叉淡化要放上去的接點（接點後面那一段的 id）；每條軌同一個位置的會一起加，所以可能不只一個。 */
  seamDrop: ReadonlySet<string> | null;
  /** 正拖著交叉淡化的圖示：放得上去的接點都標出來。 */
  seamOpen: boolean;
  range: CutRange | null;
  inMs: number | null;
  outMs: number | null;
  /** 正在播的範圍。 */
  preview: CutRange | null;
  /** 跟著滑鼠走的片段。 */
  /** no：這裡放不上去。 */
  ghosts: readonly { row: number; startMs: number; lenMs: number; no?: boolean }[];
  /** 還沒放開、正要放進來的那一段：畫成半透明。 */
  faint: string | null;
  /** 滑鼠停在哪條軌下面的分隔線，或正在拉它。 */
  divider: number | null;
  /** 磁吸貼到的位置。 */
  snapMs: number | null;
  /** 框選中的範圍（px，相對畫布）。 */
  marquee: { x0: number; y0: number; x1: number; y1: number } | null;
  /** 拖曳時跟在旁邊的字。 */
  tip: { text: string; x: number; y: number } | null;
}

export function drawTimeline(g: CanvasRenderingContext2D, s: Scene): void {
  inks.clear();
  const { w, h, pxPerMs, scroll } = s;
  const x = (ms: number) => ms * pxPerMs - scroll;
  const fromMs = scroll / pxPerMs;
  const toMs = (scroll + w) / pxPerMs;

  g.save();
  g.beginPath();
  g.rect(0, s.top, w, h - s.top);
  g.clip();
  if (s.zoneHot) {
    const z = s.zones[s.zoneHot];
    g.fillStyle = ink("--c-accent", 0.08);
    g.fillRect(0, s.top + z.top - s.viewTop, w, z.h);
  }
  s.tl.tracks.forEach((t, i) => {
    const row = s.rows[i];
    if (row) drawRow(g, s, t, row, s.top + row.top - s.viewTop, x, fromMs, toMs);
  });
  g.fillStyle = ink("--c-fg", 0.1);
  g.fillRect(0, s.top + s.zones.audio.top - ZONE_GAP - s.viewTop, w, ZONE_GAP);
  for (const k of [s.slots.voice, s.slots.audio]) if (k) slot(g, w, s.top + k.top - s.viewTop, k.h);
  // 選著其中一條上的一段：框在那一條的高度裡
  const pick = s.lanePick;
  const pickRow = pick ? s.rows[s.tl.tracks.findIndex((t) => t.id === pick.track)] : null;
  const pickLane = pick ? s.lanes.findIndex((l) => l.id === pick.lane) : -1;
  if (pick && pickRow && pickLane >= 0) {
    const band = laneBands(pickRow.h, s.lanes.map((l) => l.size))[pickLane];
    const [a, b] = [Math.max(-4, x(pick.startMs)), Math.min(w + 4, x(pick.endMs))];
    if (b > a) {
      const y = s.top + pickRow.top - s.viewTop + band.y;
      g.fillStyle = ink("--c-accent", 0.24);
      g.fillRect(a, y, b - a, band.h);
      g.strokeStyle = ink("--c-accent");
      g.lineWidth = PICK_PX - 1;
      g.strokeRect(a + 1, y + 1, Math.max(1, b - a - 2), band.h - 2);
    }
  }
  const line = s.divider === null ? null : s.rows[s.divider];
  if (line) {
    g.fillStyle = ink("--c-accent");
    g.fillRect(0, s.top + line.top + line.h - s.viewTop - 1.5, w, 2);
  }
  for (const m of s.ghosts) {
    const row = s.rows[m.row];
    if (!row) continue;
    box(g, x(m.startMs), s.top + row.top - s.viewTop + 2, m.lenMs * pxPerMs, row.h - 4);
    const tone = m.no ? "--c-danger" : "--c-accent";
    g.fillStyle = ink(tone, 0.2);
    g.fill();
    g.strokeStyle = ink(tone, 0.9);
    g.lineWidth = 1.5;
    g.stroke();
  }
  g.restore();

  ruler(g, s, fromMs, toMs);
  g.fillStyle = ink("--c-well");
  g.fillRect(0, RULER_H, w, CAPTION_H);
  captions(g, s, fromMs, toMs);

  if (s.preview) span(g, x(s.preview.startMs), x(s.preview.endMs), RULER_H, h, ink("--c-accent", 0.08), ink("--c-accent", 0.45));
  if (s.range) span(g, x(s.range.startMs), x(s.range.endMs), RULER_H, h, ink("--c-accent", 0.16), ink("--c-accent"));
  if (s.inMs !== null || s.outMs !== null) {
    // 時間尺底下一條細線：點了別的片段、範圍的底色不見了，還是看得出要輸出的是哪一段
    const [a, b] = [x(s.inMs ?? 0), x(s.outMs ?? Math.max(0, ...s.tl.tracks.flatMap((t) => t.clips.map(endOf))))];
    g.fillStyle = ink("--c-accent");
    g.fillRect(a, RULER_H - 2, Math.max(1, b - a), 2);
  }
  if (s.inMs !== null) flag(g, x(s.inMs), 1, h);
  if (s.outMs !== null) flag(g, x(s.outMs), -1, h);

  if (s.snapMs !== null) {
    g.fillStyle = ink("--c-warning");
    g.fillRect(Math.round(x(s.snapMs)), RULER_H, 1, h - RULER_H);
  }
  if (s.marquee) {
    const m = s.marquee;
    const r: [number, number, number, number] = [Math.min(m.x0, m.x1) + 0.5, Math.min(m.y0, m.y1) + 0.5, Math.abs(m.x1 - m.x0), Math.abs(m.y1 - m.y0)];
    g.fillStyle = ink("--c-accent", 0.16);
    g.fillRect(...r);
    g.strokeStyle = ink("--c-accent");
    g.lineWidth = 1;
    g.strokeRect(...r);
  }
  if (s.tip) bubble(g, s.tip.text, s.tip.x + 12, Math.min(h - 20, s.tip.y + 10), w);
}

function box(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  g.beginPath();
  g.roundRect(x, y, Math.max(0.6, w), h, w > 4 ? Math.min(5, w / 4) : 0);
}

/** 空的一格：虛線框加一個「＋」。 */
function slot(g: CanvasRenderingContext2D, w: number, y: number, h: number) {
  g.save();
  g.strokeStyle = ink("--c-fg", 0.3);
  g.setLineDash([4, 4]);
  g.lineWidth = 1;
  box(g, 2.5, y + 3.5, w - 5, h - 7);
  g.stroke();
  g.setLineDash([]);
  g.strokeStyle = ink("--c-fg", 0.6);
  g.lineWidth = 1.5;
  const [cx, cy] = [w / 2, y + h / 2];
  g.beginPath();
  g.moveTo(cx - 5, cy);
  g.lineTo(cx + 5, cy);
  g.moveTo(cx, cy - 5);
  g.lineTo(cx, cy + 5);
  g.stroke();
  g.restore();
}

function drawRow(g: CanvasRenderingContext2D, s: Scene, t: Track, row: Row, top: number, x: (ms: number) => number, fromMs: number, toMs: number) {
  const { w } = s;
  if (top > s.h || top + row.h < s.top) return;
  g.fillStyle = ink("--c-fg", 0.08);
  g.fillRect(0, top + row.h - 1, w, 1);
  if (t.kind !== "main") {
    g.fillStyle = ink("--c-fg", 0.025);
    g.fillRect(0, top, w, row.h - 1);
  }

  const { clips } = t;
  // 前一段可能跟畫面左邊的那一段重疊，多看一段
  const first = Math.max(0, lastStartingBy(clips, fromMs) - 1);
  let last = first;
  while (last < clips.length && clips[last].startMs < toMs) last++;
  const tags: Tag[] = [];
  // 分軌每一條在哪裡，整條軌都一樣：算一次就好
  const bands = laneBands(row.h, s.lanes.map((ln) => ln.size));
  for (let i = first; i < last; i++) tags.push(...drawClip(g, s, t, clips[i], top, row.h, bands, x));
  for (let i = Math.max(1, first); i < Math.min(clips.length, last + 1); i++) seam(g, s, clips[i - 1], clips[i], top, row.h, x);
  // 太窄的效果：名字寫在旁邊，疊到前一個的就不寫（那條實線還在）
  let free = -Infinity;
  for (const k of tags.sort((a, b) => a.x - b.x)) if (k.x >= free) free = bubble(g, k.text, Math.max(k.x, 0) + 2, k.y, w) + 2;

  // 空白：主軌的一律畫出來（那裡會沒有聲音），其他軌只畫選到的
  for (let i = first; i < Math.min(clips.length, last + 1); i++) {
    const a = i ? endOf(clips[i - 1]) : 0;
    const b = clips[i].startMs;
    const on = s.gap?.track === t.id && s.gap.startMs < b && s.gap.endMs > a;
    if (b - a < 5 || (!on && t.kind !== "main")) continue;
    const [l, r] = [Math.max(-4, x(a) + 1), Math.min(w + 4, x(b) - 1)];
    if (r - l < 3) continue;
    g.save();
    box(g, l, top + 2, r - l, row.h - 5);
    if (on) {
      g.fillStyle = ink("--c-accent", 0.12);
      g.fill();
    }
    g.setLineDash([4, 4]);
    g.lineWidth = on ? 2 : 1;
    g.strokeStyle = on ? ink("--c-accent") : ink("--c-fg", 0.28);
    g.stroke();
    g.restore();
  }
}

/** 在一塊高 hh 的帶子裡畫波形。pad 是上下留的邊。 */
function waveIn(g: CanvasRenderingContext2D, s: Scene, wave: Wave, c: Clip, x0: number, l: number, r: number, top: number, hh: number, db: number, pad: number) {
  const { pxPerMs, w } = s;
  const half = hh / 2;
  const mid = top + half;
  const amp = ((half - pad - 1) / 127) * wave.gain * scaleOf(db);
  const level = levelFor(wave, 1 / pxPerMs);
  const out: [number, number] = [0, 0];
  for (let px = Math.max(0, Math.ceil(l)); px < Math.min(w, Math.floor(r)); px++) {
    const at = c.inMs + (px - x0) / pxPerMs;
    peakIn(level, at, at + 1 / pxPerMs, out);
    const hi = Math.min(half - pad, out[1] * amp);
    const lo = Math.max(pad - half, out[0] * amp);
    g.fillRect(px, mid - hi, 1, Math.max(1, hi - lo));
  }
}

function drawClip(g: CanvasRenderingContext2D, s: Scene, t: Track, c: Clip, top: number, rowH: number, bands: ReturnType<typeof laneBands>, x: (ms: number) => number): Tag[] {
  const { pxPerMs, w } = s;
  const x0 = x(c.startMs);
  const x1 = x(endOf(c));
  if (x1 < -2 || x0 > w + 2) return [];
  const wide = x1 - x0 > 4;
  // 片段之間留一條縫，一眼看得出是兩塊
  const l = x0 + (wide ? 1 : 0);
  const r = Math.max(l + 0.6, x1 - (wide ? 1 : 0));
  const y = top + 1;
  const h = rowH - 3;
  const bed = c.mediaId !== s.mediaId;
  const on = s.picked.has(c.id);
  const dots = on && s.picked.size === 1 && !t.locked ? fadeDots(c, pxPerMs) : null;
  // 左上角的字讓開淡入的圓點
  const clear = dots && x0 > -DOT_CLEAR_PX ? DOT_CLEAR_PX : 0;
  g.save();
  if (t.muted || c.muted) g.globalAlpha = 0.35;
  else if (s.faint === c.id) g.globalAlpha = 0.7;
  box(g, l, y, r - l, h);
  g.fillStyle = ink(bed && t.kind === "audio" ? "--c-clip-bed" : "--c-clip");
  g.fill();
  // 下面全部畫在片段裡面，超出去的切掉
  g.save();
  g.clip();
  if (!bed && c.color !== undefined) {
    // 自己有顏色的（開頭精華）整塊用它的，不照來源那一章的
    g.fillStyle = colorOf(c.color);
    g.fillRect(l, y, r - l, h);
  } else if (!bed) {
    for (const k of s.sections) {
      const a = Math.max(k.startMs, c.inMs);
      const b = Math.min(k.endMs, c.outMs);
      if (b <= a) continue;
      g.fillStyle = colorOf(k.color);
      g.fillRect(x0 + (a - c.inMs) * pxPerMs, y, (b - a) * pxPerMs, h);
    }
  }
  if (on) {
    g.fillStyle = ink("--c-fg", 0.14);
    g.fillRect(l, y, r - l, h);
  }

  const named = bed && r - l > 34 && h >= 34;
  const head = named ? NAME_H : 0;
  // 塗過顏色之後底色不只一種，波形改用中性的白
  g.fillStyle = !bed && (s.sections.length || c.color !== undefined) ? "rgb(255 255 255 / 0.84)" : ink("--c-clip-wave", 0.92);
  const lanes = bed ? [] : s.lanes;
  if (lanes.length) {
    // 分軌：同一個片段從上到下一條一條，跟左邊的名字對齊（每條多高、有沒有收起來，兩邊用同一份算法）
    const paint = g.fillStyle;
    lanes.forEach((ln, i) => {
      const [by, bh] = [top + bands[i].y, bands[i].h];
      if (bh <= 0) return;
      if (i) {
        // 拆開來修的時候，每一條中間是一道看得見的縫
        g.fillStyle = s.unlinked ? ink("--c-well") : "rgb(0 0 0 / 0.3)";
        g.fillRect(l, Math.round(by) - (s.unlinked ? 1 : 0), r - l, s.unlinked ? 2 : 1);
        g.fillStyle = paint;
      }
      const wv = ln.mediaId ? s.waveOf(ln.mediaId) : null;
      if (!wv) return;
      const was = g.globalAlpha;
      if (!ln.on) g.globalAlpha = was * 0.28;
      waveIn(g, s, wv, c, x0, l, r, by, bh, gainOf(t, c) + ln.gainDb, 1);
      g.globalAlpha = was;
      // 只改這一條的段落：靜音的蓋掉（剩一條平的線），加減音量的上一層顏色、寫上幾 dB
      for (const p of ln.patches) {
        const [a, b] = [Math.max(p.startMs, c.inMs), Math.min(p.endMs, c.outMs)];
        if (b <= a) continue;
        const [pa, pb] = [Math.max(l, x0 + (a - c.inMs) * pxPerMs), Math.min(r, x0 + (b - c.inMs) * pxPerMs)];
        if (pb <= pa || pb < 0 || pa > w) continue;
        const top = by + (i ? 1 : 0);
        if (p.gainDb === null) {
          g.fillStyle = ink("--c-well", 0.86);
          g.fillRect(pa, top, pb - pa, bh - (i ? 1 : 0));
          g.fillStyle = ink("--c-fg", 0.3);
          g.fillRect(pa, Math.round(by + bh / 2), pb - pa, 1);
        } else {
          g.fillStyle = ink("--c-accent", 0.26);
          g.fillRect(pa, top, pb - pa, bh - (i ? 1 : 0));
          // 跟片段音量同一種標籤；那一條太矮、那一段太窄就不寫，顏色還在
          if (pb - pa > 62 && bh >= 22) bubble(g, `${p.gainDb > 0 ? "+" : "−"}${Math.abs(p.gainDb)} dB`, Math.max(pa, 0) + 4, by + (bh - 18) / 2, w, pb - Math.max(pa, 0) - 6);
        }
        g.fillStyle = paint;
      }
      if (ln.locked && !t.locked) {
        g.save();
        g.beginPath();
        g.rect(l, by, r - l, bh);
        g.clip();
        hatch(g, l, by, r - l, bh);
        g.restore();
      }
    });
  } else {
    const wave = s.waveOf(c.mediaId);
    if (wave) waveIn(g, s, wave, c, x0, l, r, y + head, h - head, gainOf(t, c), 2);
  }

  // 被淡化壓下去的部分變暗
  g.fillStyle = ink("--c-well", 0.6);
  g.strokeStyle = ink("--c-fg", 0.85);
  g.lineWidth = 1;
  for (const [a, b] of [
    [x0, x0 + (c.fadeInMs ?? 0) * pxPerMs],
    [x1, x1 - (c.fadeOutMs ?? 0) * pxPerMs],
  ]) {
    if (Math.abs(b - a) < 1) continue;
    g.beginPath();
    g.moveTo(a, y);
    g.lineTo(a, y + h);
    g.lineTo(b, y);
    g.closePath();
    g.fill();
    g.beginPath();
    g.moveTo(a, y + h);
    g.lineTo(b, y);
    g.stroke();
  }
  const tags = bed ? [] : fx(g, s, c, x0, y, h);

  if (named) {
    g.fillStyle = "rgb(0 0 0 / 0.28)";
    g.fillRect(l, y, r - l, NAME_H);
    g.fillStyle = "rgb(255 255 255 / 0.92)";
    g.font = SANS;
    g.textAlign = "left";
    g.textBaseline = "middle";
    g.fillText((c.cue && c.name) || s.nameOf(c.mediaId), Math.max(l, 0) + 6 + clear, y + NAME_H / 2 + 0.5);
  }
  if (c.gainDb && r - l > 62) bubble(g, `${c.gainDb > 0 ? "+" : ""}${c.gainDb} dB`, Math.max(l, 0) + 4 + (named ? 0 : clear), y + head + 4, w);
  if (t.locked) hatch(g, l, y, r - l, h);
  g.restore();

  const grip = s.grip?.clip === c.id ? s.grip.grip : null;
  if (on) {
    box(g, l + PICK_PX / 2, y + PICK_PX / 2, r - l - PICK_PX, h - PICK_PX);
    g.strokeStyle = ink("--c-accent");
    g.lineWidth = PICK_PX;
    g.stroke();
  }
  if (grip === "head" || (on && s.picked.size === 1 && r - l >= 24 && !t.locked)) handle(g, l + 1, y, h, grip === "head");
  if (grip === "tail" || (on && s.picked.size === 1 && r - l >= 24 && !t.locked)) handle(g, r - 5, y, h, grip === "tail");
  if (grip === "roll") {
    g.fillStyle = ink("--c-accent");
    g.fillRect(x1 - 1.5, y, 3, h);
  }
  if (dots) {
    for (const [at, hot] of [
      [dots.in, grip === "fadeIn"],
      [dots.out, grip === "fadeOut"],
    ] as const) {
      g.beginPath();
      g.arc(x0 + at, top + DOT_Y, hot ? 6 : 5, 0, Math.PI * 2);
      g.fillStyle = hot ? ink("--c-accent") : "rgb(255 255 255)";
      g.fill();
      g.strokeStyle = "rgb(0 0 0 / 0.55)";
      g.lineWidth = 1;
      g.stroke();
    }
  }
  g.restore();
  return tags;
}

/** 選起來的外框多粗。片段、空白、接點、範圍都用這個，看起來才是同一種「選著」。 */
const PICK_PX = 3;

function handle(g: CanvasRenderingContext2D, x: number, y: number, h: number, hot: boolean) {
  g.beginPath();
  g.roundRect(x, y + 1, 4, h - 2, 2);
  g.fillStyle = hot ? ink("--c-accent") : "rgb(255 255 255 / 0.9)";
  g.fill();
}

/** 鎖住的軌道：斜線。 */
function hatch(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  const [l, r] = [Math.max(x, 0), Math.min(x + w, 6000)];
  g.strokeStyle = "rgb(0 0 0 / 0.28)";
  g.lineWidth = 3;
  g.beginPath();
  for (let i = Math.floor((l - h) / 12) * 12; i < r; i += 12) {
    g.moveTo(i, y + h);
    g.lineTo(i + h, y);
  }
  g.stroke();
}

/**
 * 接點。自己加的交叉淡化、兩段疊出來的交叉淡化是同一個記號；選著還沒加的接點、正拖著交叉淡化要放上來也在這裡畫。
 */
function seam(g: CanvasRenderingContext2D, s: Scene, a: Clip, b: Clip, top: number, rowH: number, x: (ms: number) => number) {
  const band = seamBand(rowH);
  const [y, h] = [top + band.y, band.h];
  const box = seamBox(a, b, s.pxPerMs, s.lengthOf);
  if (!box) {
    if (s.seamDrop?.has(b.id)) {
      // 正拖著交叉淡化要放上來：直接畫出放下去的樣子
      const to = seamSpan(b.startMs, xfadeFit(a, b, s.lengthOf)?.ms ?? 0, s.pxPerMs);
      xfadeMark(g, to.l - s.scroll, to.r - s.scroll, y, h, "drop", null);
    } else if (s.seam === b.id) plainJoin(g, x(b.startMs), top, rowH, ink("--c-accent"));
    // 剪了幾百刀、縮到看全部的時候接點擠在一起：太擠的不標，不然一片白線
    else if (s.seamOpen && Math.abs(endOf(a) - b.startMs) < 1 && Math.min(lenOf(a), lenOf(b)) * s.pxPerMs > 10 && xfadeFit(a, b, s.lengthOf)) plainJoin(g, x(b.startMs), top, rowH, "rgb(255 255 255 / 0.9)");
    return;
  }
  const [l, r] = [box.l - s.scroll, box.r - s.scroll];
  if (r < -8 || l > s.w + 8) return;
  const hot = s.seamHot?.right === b.id ? s.seamHot : null;
  xfadeMark(g, l, r, y, h, s.seam === b.id ? "picked" : hot ? "hot" : "idle", hot?.edge ?? null);
}

/**
 * 交叉淡化的記號：一塊半透明的深色蓋在兩段交接的地方，裡面是前一段淡出、後一段淡入的兩條曲線（跟工具列那顆同一個造型）。
 * 有分軌也是從最上面到最下面一組：整段一起淡，不是一條一條各自淡。drop = 還沒放開，預告放下去的樣子。
 */
function xfadeMark(
  g: CanvasRenderingContext2D,
  l: number,
  r: number,
  y: number,
  h: number,
  state: "idle" | "hot" | "picked" | "drop",
  edge: "l" | "r" | null,
) {
  const w = r - l;
  g.beginPath();
  g.roundRect(l, y, w, h, Math.min(4, w / 2));
  g.fillStyle = state === "drop" ? ink("--c-accent", 0.3) : ink("--c-well", state === "idle" ? 0.5 : 0.64);
  g.fill();
  g.strokeStyle = state === "picked" || state === "drop" ? ink("--c-accent") : `rgb(255 255 255 / ${state === "hot" ? 1 : 0.8})`;
  g.lineWidth = state === "picked" ? PICK_PX : state === "drop" ? 1.5 : 1;
  g.stroke();
  const [cx, cy] = [(l + r) / 2, y + h / 2];
  const [dx, dy] = [Math.min(4, w / 4), Math.min(5, h / 6)];
  const [x0, x1, y0, y1] = [l + dx, r - dx, y + dy, y + h - dy];
  g.strokeStyle = "rgb(255 255 255 / 0.92)";
  g.lineWidth = 1.25;
  g.lineCap = "round";
  g.beginPath();
  g.moveTo(x0, y0);
  g.bezierCurveTo(cx, y0, cx, y1, x1, y1);
  g.moveTo(x0, y1);
  g.bezierCurveTo(cx, y1, cx, y0, x1, y0);
  g.stroke();
  g.lineCap = "butt";
  // 選著、或滑鼠在上面：兩邊各一根把手，可以拉長拉短。高的軌道把手不用跟著拉那麼長
  if (state === "picked" || state === "hot") {
    const hh = Math.min(h, 28);
    handle(g, l - 5, cy - hh / 2, hh, edge === "l");
    handle(g, r + 1, cy - hh / 2, hh, edge === "r");
  }
}

/** 還沒有交叉淡化的接點：一條直線加中間一顆菱形。選著的是粉紅，正拖著圖示、可以放的是白色。 */
function plainJoin(g: CanvasRenderingContext2D, at: number, top: number, rowH: number, color: string) {
  const mid = Math.round(at);
  g.fillStyle = color;
  g.fillRect(mid - PICK_PX / 2, top + 1, PICK_PX, rowH - 3);
  const cy = top + rowH / 2;
  g.beginPath();
  g.moveTo(mid, cy - 7);
  g.lineTo(mid + 7, cy);
  g.lineTo(mid, cy + 7);
  g.lineTo(mid - 7, cy);
  g.closePath();
  g.fill();
  g.strokeStyle = "rgb(0 0 0 / 0.5)";
  g.lineWidth = 1;
  g.stroke();
}

/** 寬到名字放得進去。 */
const FX_ROOMY = 34;
interface Tag {
  text: string;
  x: number;
  y: number;
}

/** 降噪、回音這類效果蓋在哪一段。太窄放不下名字的，回傳名字和位置，等整排畫完再寫在上面。 */
function fx(g: CanvasRenderingContext2D, s: Scene, c: Clip, x0: number, y: number, h: number): Tag[] {
  const small: Tag[] = [];
  for (const e of s.effects) {
    const a = Math.max(e.startMs, c.inMs);
    const b = Math.min(e.endMs, c.outMs);
    if (b <= a) continue;
    const l = Math.max(-2, x0 + (a - c.inMs) * s.pxPerMs);
    const r = Math.min(s.w + 2, x0 + (b - c.inMs) * s.pxPerMs);
    if (r <= l) continue;
    g.fillStyle = ink("--c-info", 0.2);
    g.fillRect(l, y, r - l, h);
    // 底色在有顏色的章節上很難看出來，再加一條實線
    g.fillStyle = ink("--c-info");
    g.fillRect(l, y + h - 3, Math.max(2, r - l), 3);
    if (r - l > FX_ROOMY) bubble(g, effectLabel(e), Math.max(l, 0) + 4, y + h - 24, s.w, r - Math.max(l, 0) - 8);
    else small.push({ text: effectLabel(e), x: l, y: y + h - 24 });
  }
  return small;
}

function ruler(g: CanvasRenderingContext2D, { pxPerMs, scroll }: Scene, fromMs: number, toMs: number) {
  const step = rulerStep(pxPerMs * 1000) * 1000;
  const minor = step / 5;
  g.font = MONO;
  g.textBaseline = "top";
  g.textAlign = "left";
  g.fillStyle = ink("--c-fg", 0.6);
  for (let i = Math.floor(fromMs / minor); i * minor <= toMs; i++) {
    const major = i % 5 === 0;
    const px = Math.round(i * minor * pxPerMs - scroll);
    g.fillRect(px, major ? 2 : RULER_H - 5, 1, major ? RULER_H - 2 : 5);
    if (major) g.fillText(formatMs(i * minor, { millis: step < 1000 }), px + 4, 3);
  }
}

/** 字幕照片段切開：剪掉的字不寫，句子被切成兩半就各寫各的。主軌的畫在最上面。 */
function captions(g: CanvasRenderingContext2D, s: Scene, fromMs: number, toMs: number) {
  const { transcript: tr, pxPerMs, scroll } = s;
  if (!tr) return;
  g.font = SANS;
  g.textAlign = "left";
  g.textBaseline = "middle";
  const y = RULER_H + 2;
  const h = CAPTION_H - 4;
  const color = ink("--c-caption");
  const seen = s.tl.tracks.filter((t, i) => !i || !t.muted).reverse();
  for (const t of seen) {
    for (let i = Math.max(0, lastStartingBy(t.clips, fromMs) - 1); i < t.clips.length && t.clips[i].startMs < toMs; i++) {
      const c = t.clips[i];
      if (c.mediaId !== s.mediaId || c.muted) continue;
      const srcFrom = Math.max(c.inMs, c.inMs + fromMs - c.startMs);
      const srcTo = Math.min(c.outMs, c.inMs + toMs - c.startMs);
      for (let j = firstEndingAfter(tr.sentences, srcFrom); j < tr.sentences.length; j++) {
        const q = tr.sentences[j];
        if (q.startMs >= srcTo) break;
        const a = Math.max(q.startMs, c.inMs);
        const b = Math.min(q.endMs, c.outMs);
        const px = (c.startMs + a - c.inMs) * pxPerMs - scroll;
        // 句子之間留 1px 縫，縮到整集時才看得出一句一句
        const wpx = Math.max(0.6, (b - a) * pxPerMs - 1);
        g.fillStyle = color;
        g.fillRect(px, y, wpx, h);
        if (wpx < 26) continue;
        let text = "";
        for (const id of q.wordIds) {
          const word = tr.words[id];
          if (word && word.startMs + word.endMs >= a * 2 && word.startMs + word.endMs <= b * 2) text += word.text;
        }
        g.save();
        g.beginPath();
        g.rect(px + 3, y, wpx - 6, h);
        g.clip();
        g.fillStyle = "#1c1a15";
        g.fillText(text, Math.max(px, 0) + 4, y + h / 2 + 0.5);
        g.restore();
      }
    }
  }
}

function span(g: CanvasRenderingContext2D, a: number, b: number, y0: number, y1: number, fill: string, line: string) {
  const l = Math.min(a, b);
  const r = Math.max(l + 1, Math.max(a, b));
  g.fillStyle = fill;
  g.fillRect(l, y0, r - l, y1 - y0);
  g.fillStyle = line;
  // 兩邊的線往裡面長，太窄就各佔一半
  const edge = Math.min(2, (r - l) / 2);
  g.fillRect(l, y0, edge, y1 - y0);
  g.fillRect(r - edge, y0, edge, y1 - y0);
}

/** 入點 / 出點：只標了一端也要看得到，否則按了 I 畫面上什麼都沒有。 */
function flag(g: CanvasRenderingContext2D, at: number, dir: 1 | -1, h: number) {
  const x = Math.round(at) + 0.5;
  g.strokeStyle = g.fillStyle = ink("--c-fg", 0.9);
  g.lineWidth = 1.5;
  g.beginPath();
  g.moveTo(x, 0);
  g.lineTo(x, h);
  g.stroke();
  g.beginPath();
  g.moveTo(x, 2);
  g.lineTo(x + dir * 9, 8);
  g.lineTo(x, 14);
  g.closePath();
  g.fill();
}

function bubble(g: CanvasRenderingContext2D, text: string, x: number, y: number, w: number, maxW = Infinity): number {
  g.save();
  g.font = SANS;
  g.textAlign = "left";
  g.textBaseline = "middle";
  const tw = Math.min(maxW, g.measureText(text).width + 12);
  const l = Math.max(2, Math.min(w - tw - 2, x));
  g.beginPath();
  g.roundRect(l, y, tw, 18, 4);
  g.fillStyle = ink("--c-elevated", 0.95);
  g.fill();
  g.clip();
  g.fillStyle = ink("--c-fg", 0.95);
  g.fillText(text, l + 6, y + 9.5);
  g.restore();
  return l + tw;
}

/** 片段被裁成多長之類的字：1:02.35。 */
export const lengthText = (c: Clip): string => (lenOf(c) < 60_000 ? `${(lenOf(c) / 1000).toFixed(2)}s` : formatMs(lenOf(c)));
