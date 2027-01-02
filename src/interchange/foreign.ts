// 最後更新：2027-01-02 20:19（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：路徑認得更多種寫法（沒編碼的、Windows、區域網路）；檔名看位置，不看片段的名字
// 別的剪輯軟體的時間軸，讀成同一種樣子：哪幾條軌、每條上面有哪幾段（用哪個檔的哪裡、放在哪裡）。
// 兩種來源：
// - Final Cut Pro 7 XML（xmeml）：公開的格式，Premiere、DaVinci 都能匯出。
// - DaVinci 的 .drt：Resolve 自己的格式，沒有文件，照實際檔案的樣子讀；樣子不對就明講，不硬猜。
import { all, kid, kids, num, parseXml, val, type XmlNode } from "./xml";

export interface ForeignSource {
  id: string;
  name: string;
  /** 匯出那台電腦上的位置。 */
  path?: string;
  /** 檔案自己說的長度：只準到一格，算位置時要另外量實際長度。 */
  durMs?: number;
}

export interface ForeignClip {
  source: string;
  /** 用到來源的哪一段。 */
  inMs: number;
  outMs: number;
  /** 放在時間軸的哪裡。 */
  startMs: number;
  gainDb?: number;
  /** 在那邊是關掉的（聽不到）。 */
  off?: boolean;
  /** 有變速之類、長度對不起來的：不能照搬。 */
  warp?: boolean;
}

/** 那邊加的淡化：在時間軸的哪裡到哪裡。夾在兩段中間的是交叉淡化，只靠著一段的是淡入或淡出。 */
export interface ForeignFade {
  startMs: number;
  endMs: number;
}

export interface ForeignTrack {
  clips: ForeignClip[];
  fades: ForeignFade[];
}

export interface Foreign {
  from: "xmeml" | "drt";
  name: string;
  /** 時間軸一格多長（毫秒）。 */
  frameMs: number;
  tracks: ForeignTrack[];
  sources: ForeignSource[];
}

export interface Doc {
  name: string;
  text: string;
}

/** 讀不懂的原因。message 是翻譯用的句子，args 是要代進去的字。 */
export class ForeignError extends Error {
  constructor(
    message: string,
    readonly args: Record<string, string | number> = {},
  ) {
    super(message);
  }
}

export const E_UNKNOWN = "這個檔案不是認得的時間軸檔。可以匯入：DaVinci 的 .drt，或 Premiere、DaVinci 匯出的 XML（Final Cut Pro 7 XML）";
export const E_FCPX = "這是 Final Cut Pro X 的 XML（fcpxml），還不能匯入。請改匯出「Final Cut Pro 7 XML」";
export const E_EMPTY = "時間軸裡沒有聲音的片段";
export const E_DRT = "這個 DRT 的樣子跟認得的不一樣（DaVinci {ver}）。請改匯出 XML 再匯入";

const baseName = (p: string) => p.slice(Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")) + 1);
const ms = (frames: number, fps: number) => (frames * 1000) / fps;

/** 一段一段解：檔名裡本來就有 % 的（「100%.wav」）不會害整個路徑都解不開。 */
const decode = (s: string) =>
  s.replace(/(?:%[0-9a-f]{2})+/gi, (x) => {
    try {
      return decodeURIComponent(x);
    } catch {
      return x;
    }
  });

/** file:// 網址 → 本機路徑。有些軟體直接寫路徑，也認。 */
export function pathOfUrl(url: string): string | undefined {
  const raw = url.trim();
  if (/^(?:\/(?!\/)|[A-Za-z]:[\\/]|\\\\)/.test(raw)) return raw;
  const m = /^file:(?:\/\/([^/]*))?(\/.*)$/i.exec(raw);
  if (!m) return undefined;
  const p = decode(m[2]);
  // Windows：/C:/a/b → C:/a/b
  if (/^\/+[A-Za-z]:[\\/]/.test(p)) return p.replace(/^\/+/, "").replace(/\\/g, "/");
  const host = decode(m[1] ?? "");
  if (/^[A-Za-z]:$/.test(host)) return host + p;
  // 區域網路上的共用資料夾：file://server/share/a.wav
  return host && !/^(?:localhost|127\.0\.0\.1)$/i.test(host) ? `//${host}${p}` : p.replace(/^\/+/, "/");
}

// ---- Final Cut Pro 7 XML ----

function rateOf(n: XmlNode | undefined): number | null {
  const r = kid(n, "rate");
  const base = num(r, "timebase");
  if (!base || base <= 0) return null;
  return /^true$/i.test(val(r, "ntsc")) ? (base * 1000) / 1001 : base;
}

/** 淡接的「接點」在哪一格：置中就是中間，其他兩種是淡入、淡出，接點在頭或尾。 */
function cutOf(t: XmlNode): number | null {
  const [a, b] = [num(t, "start"), num(t, "end")];
  if (a === null || b === null) return null;
  const how = val(t, "alignment").toLowerCase();
  if (how.startsWith("start")) return a;
  if (how.startsWith("end")) return b;
  return Math.round((a + b) / 2);
}

function levelDb(clip: XmlNode): number | undefined {
  for (const f of kids(clip, "filter")) {
    const fx = kid(f, "effect");
    if (val(fx, "effectid").toLowerCase() !== "audiolevels") continue;
    const level = num(kid(fx, "parameter"), "value");
    if (level === null || level <= 0) return undefined;
    const db = Math.round(20 * Math.log10(level) * 10) / 10;
    return Math.abs(db) >= 0.1 ? db : undefined;
  }
  return undefined;
}

function readXmeml(root: XmlNode, fallbackName: string): Foreign {
  const seq = root.tag === "sequence" ? root : all(root, "sequence")[0];
  const fps = rateOf(seq);
  if (!seq || !fps) throw new ForeignError(E_UNKNOWN);
  const sources = new Map<string, ForeignSource>();
  const tracks: ForeignTrack[] = [];
  for (const track of kids(kid(kid(seq, "media"), "audio"), "track")) {
    const items = track.kids.filter((k) => k.tag === "clipitem" || k.tag === "transitionitem");
    const out: ForeignTrack = { clips: [], fades: [] };
    for (const x of items) {
      const [a, b] = [num(x, "start"), num(x, "end")];
      if (x.tag === "transitionitem" && a !== null && b !== null && b > a) out.fades.push({ startMs: ms(a, fps), endMs: ms(b, fps) });
    }
    items.forEach((c, i) => {
      if (c.tag !== "clipitem") return;
      const file = kid(c, "file");
      const id = file?.attrs.id || val(file, "pathurl") || val(file, "name");
      const [start, end, inF, outF] = [num(c, "start"), num(c, "end"), num(c, "in"), num(c, "out")];
      // 裡面包著另一條時間軸的（沒有檔案）：帶不過來，但要算進去，才講得出少了幾段
      if (!file && start !== null && end !== null && start >= 0 && end > start) return void out.clips.push({ source: "", inMs: 0, outMs: ms(end - start, fps), startMs: ms(start, fps), warp: true });
      if (!file || !id || start === null || end === null || inF === null || outF === null) return;
      // 同一個檔第二次出現只有代號，內容在第一次那裡
      if (!sources.has(id) || kid(file, "pathurl") || kid(file, "name")) {
        const path = pathOfUrl(val(file, "pathurl"));
        // 那邊改過片段的名字也沒關係：檔名看位置的最後一截
        const name = (path ? baseName(path) : "") || val(file, "name") || val(c, "name");
        const [dur, fileFps] = [num(file, "duration"), rateOf(file)];
        if (name && !sources.get(id)?.name) sources.set(id, { id, name, ...(path ? { path } : {}), ...(dur && fileFps ? { durMs: ms(dur, fileFps) } : {}) });
      }
      const clipFps = rateOf(c) ?? fps;
      // 旁邊有淡接的那一頭寫 -1：實際的接點在淡接上，in 指的是淡接開始那一格
      const [before, after] = [items[i - 1], items[i + 1]];
      const lead = start < 0 && before?.tag === "transitionitem" ? before : null;
      const tail = end < 0 && after?.tag === "transitionitem" ? after : null;
      const from = start >= 0 ? start : lead ? cutOf(lead) : null;
      const shown = start >= 0 ? start : lead ? num(lead, "start") : null;
      const to = end >= 0 ? end : tail ? cutOf(tail) : null;
      if (from === null || shown === null || to === null || to <= from) return;
      const inMs = ms(inF, clipFps) + ms(from - shown, fps);
      const gainDb = levelDb(c);
      out.clips.push({
        source: id,
        inMs,
        outMs: inMs + ms(to - from, fps),
        startMs: ms(from, fps),
        ...(gainDb ? { gainDb } : {}),
        ...(/^false$/i.test(val(c, "enabled")) ? { off: true } : {}),
        // 兩頭都寫明的才比得出來：來源用的長度跟時間軸上的不一樣就是變速
        ...(start >= 0 && end >= 0 && Math.abs(ms(outF - inF, clipFps) - ms(end - start, fps)) > 1 ? { warp: true } : {}),
      });
    });
    tracks.push(out);
  }
  return { from: "xmeml", name: val(seq, "name") || fallbackName, frameMs: 1000 / fps, tracks, sources: [...sources.values()] };
}

// ---- DaVinci .drt ----

function bytesOf(hex: string): Uint8Array | null {
  if (hex.length % 2 || /[^0-9a-fA-F]/.test(hex)) return null;
  const b = new Uint8Array(hex.length / 2);
  for (let i = 0; i < b.length; i++) b[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return b;
}

/** 片段上寫的每秒幾格：16 個位元組，前 8 個是小端的浮點數。 */
function drtFps(hex: string): number | null {
  const b = bytesOf(hex);
  if (!b || b.length < 8) return null;
  const v = new DataView(b.buffer).getFloat64(0, true);
  return Number.isFinite(v) && v >= 1 && v <= 1000 ? v : null;
}

/** 沒變速的片段，「時間對照」只有 9 個位元組：02 加上來源的長度（秒，大端浮點數）。 */
function drtSourceSec(hex: string): number | null {
  const b = bytesOf(hex);
  if (!b || b.length !== 9 || b[0] !== 2) return null;
  const v = new DataView(b.buffer).getFloat64(1, false);
  return Number.isFinite(v) && v > 0 ? v : null;
}

function readDrt(docs: readonly Doc[], roots: readonly (XmlNode | null)[], fallbackName: string): Foreign {
  const at = roots.findIndex((r) => r?.tag === "Sm2SequenceContainer");
  const seq = roots[at]!;
  const ver = /DbAppVer="([^"]+)"/.exec(docs[at].text.slice(0, 400))?.[1] ?? "?";
  const odd = () => new ForeignError(E_DRT, { ver });
  const vec = kid(seq, "AudioTrackVec");
  if (!vec) throw odd();
  const sources = new Map<string, ForeignSource>();
  const tracks: ForeignTrack[] = [];
  let fps: number | null = null;
  for (const track of all(vec, "Sm2TiTrack")) {
    const out: ForeignTrack = { clips: [], fades: [] };
    const fades = all(track, "Sm2TiTransition").map((x) => [num(x, "Start"), num(x, "Duration")]);
    for (const c of all(track, "Sm2TiAudioClip")) {
      const [start, dur, rate] = [num(c, "Start"), num(c, "Duration"), drtFps(val(c, "MediaFrameRate"))];
      // 從頭開始用的片段，In 是空的
      const inF = val(c, "In") === "" ? 0 : num(c, "In");
      const path = val(c, "MediaFilePath");
      const id = val(c, "MediaRef") || path;
      if (start === null || dur === null || inF === null || !rate || !id || start < 0 || dur <= 0 || inF < 0) throw odd();
      fps ??= rate;
      const sec = drtSourceSec(val(c, "MediaTimemapBA"));
      if (!sources.has(id)) sources.set(id, { id, name: baseName(path) || val(c, "Name"), ...(path ? { path } : {}), ...(sec ? { durMs: sec * 1000 } : {}) });
      out.clips.push({ source: id, inMs: ms(inF, rate), outMs: ms(inF + dur, rate), startMs: ms(start, rate), ...(sec ? {} : { warp: true }) });
    }
    out.clips.sort((a, b) => a.startMs - b.startMs);
    // 淡化的格數跟片段用同一個每秒幾格；這條軌沒有片段就沒有東西可以淡
    const rate = fps;
    if (rate) for (const [a, d] of fades) if (a !== null && d !== null && d > 0) out.fades.push({ startMs: ms(a, rate), endMs: ms(a + d, rate) });
    tracks.push(out);
  }
  if (!fps) throw new ForeignError(tracks.length ? E_EMPTY : E_DRT, { ver });
  return { from: "drt", name: fallbackName, frameMs: 1000 / fps, tracks, sources: [...sources.values()] };
}

/** 讀一個時間軸檔（後端讀出來的文字；.drt 會有好幾份）。讀不懂丟 ForeignError。 */
export function readForeign(docs: readonly Doc[], fallbackName = ""): Foreign {
  const roots = docs.map((d) => parseXml(d.text));
  let f: Foreign;
  if (roots.some((r) => r?.tag === "Sm2SequenceContainer")) f = readDrt(docs, roots, fallbackName);
  else {
    const root = roots.find((r) => r);
    if (root?.tag === "fcpxml") throw new ForeignError(E_FCPX);
    if (root?.tag !== "xmeml" && root?.tag !== "sequence") throw new ForeignError(E_UNKNOWN);
    f = readXmeml(root, fallbackName);
  }
  if (!f.tracks.some((t) => t.clips.length)) throw new ForeignError(E_EMPTY);
  return f;
}
