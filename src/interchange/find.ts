// 最後更新：2027-01-02 20:19（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新檔：時間軸檔用到的錄音在哪：自己找、換電腦也找得到、長度不一樣要講
// 時間軸檔裡只寫了錄音「那時候」在哪。換了電腦、換了外接硬碟、從 Windows 搬到 Mac，位置就不一樣。
// 先自己找（原本的位置、時間軸檔旁邊），找不到的等人指一個資料夾：用原本位置的最後幾層去對，所以指大一點的資料夾也找得到。
// 同一個檔名不一定是同一份錄音：長度跟那邊寫的不一樣就標起來，讓人自己決定，不默默接上。
import { api } from "../api";
import type { ForeignSource } from "./foreign";

export interface Found {
  path: string;
  ms: number;
  channels: number;
  /** 跟時間軸檔裡寫的長度不一樣：可能不是同一個檔。 */
  off?: boolean;
}
/** 用來源的 id 查。 */
export type FoundMap = Readonly<Record<string, Found>>;

const SAME_MS = 100;
/** 原本的位置最多拿最後幾層去對。 */
const DEEP = 6;

const cut = (p: string) => Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
export const fileName = (p: string): string => p.slice(cut(p) + 1);
/** 結尾有斜線；沒有資料夾就是空的。 */
export const dirOf = (p: string): string => p.slice(0, cut(p) + 1);
const parentOf = (dir: string) => dirOf(dir.slice(0, -1));
/** 同一個中文、日文檔名，Mac 和 Windows 存的編碼可能不一樣，大小寫也不一定一樣。 */
const same = (name: string) => name.normalize("NFC").toLowerCase();
const stem = (name: string) => same(name).replace(/\.[^.]+$/, "");
const named = (s: ForeignSource) => [...new Set([...(s.path ? [fileName(s.path)] : []), s.name])].filter(Boolean);

/** 時間軸檔裡寫的長度只準到一格。沒寫就沒得比。 */
export const fits = (s: ForeignSource, ms: number, frameMs: number): boolean => s.durMs === undefined || Math.abs(s.durMs - ms) <= frameMs + SAME_MS;

/** 這幾個檔旁邊，和它們的上一層（接分軌拆出來的錄音在「…分軌」資料夾裡，原始檔在上一層）。 */
export const around = (files: readonly string[]): string[] => [...new Set(files.flatMap((p) => [dirOf(p), parentOf(dirOf(p))]).filter(Boolean))];

/** 可能在哪，照可能的程度排：那邊寫的位置，再來是每個資料夾底下、原本位置的最後幾層（長的先）。 */
export function tries(s: ForeignSource, dirs: readonly string[]): string[] {
  const parts = (s.path ?? "").split(/[\\/]+/).filter(Boolean);
  const tails: string[] = [];
  for (let n = Math.min(DEEP, parts.length - 1); n > 0; n--) tails.push(parts.slice(-n).join("/"));
  tails.push(...named(s));
  const list = [...(s.path ? [s.path] : [])];
  for (const d of dirs) {
    const sep = d.includes("\\") && !d.includes("/") ? "\\" : "/";
    const at = /[\\/]$/.test(d) ? d : d + sep;
    for (const x of tails) list.push(at + x.replace(/\//g, sep));
  }
  return [...new Set(list.flatMap((p) => [p, p.normalize("NFC"), p.normalize("NFD")]))];
}

const measured = new Map<string, Promise<{ ms: number; channels: number } | null>>();
/** 量這個檔實際多長。讀不了回 null。 */
function measure(path: string): Promise<{ ms: number; channels: number } | null> {
  let m = measured.get(path);
  if (!m) {
    m = api.mediaProbe(path).then(
      (p) => (p.duration_ms > 0 ? { ms: p.duration_ms, channels: p.audio?.channels ?? 0 } : null),
      () => null,
    );
    measured.set(path, m);
  }
  return m;
}
/** 重新選一個時間軸檔：檔案可能換過了，重量。 */
export const forget = (): void => measured.clear();

/** 在這幾個資料夾裡找還沒找到的、長度不對的。已經找到的不動。 */
export async function lookFor(sources: readonly ForeignSource[], dirs: readonly string[], frameMs: number, have: FoundMap = {}): Promise<Record<string, Found>> {
  const out: Record<string, Found> = { ...have };
  const left = sources.filter((s) => !out[s.id] || out[s.id].off);
  const lists = left.map((s) => tries(s, dirs));
  const all = [...new Set(lists.flat())];
  const ok = all.length ? await api.pathsExist(all).catch(() => all.map(() => false)) : [];
  const there = new Set(all.filter((_, i) => ok[i]));
  const from = (s: ForeignSource) => same(s.path ?? "");
  for (const [i, s] of left.entries()) {
    // 兩個資料夾裡各有一個 REC001：不能都認成同一個檔
    const taken = new Set(sources.flatMap((x) => (x.id !== s.id && from(x) !== from(s) && out[x.id] ? [same(out[x.id].path)] : [])));
    let off: Found | null = null;
    for (const path of lists[i]) {
      if (!there.has(path) || taken.has(same(path))) continue;
      const m = await measure(path);
      if (!m) continue;
      if (fits(s, m.ms, frameMs)) {
        out[s.id] = { path, ...m };
        off = null;
        break;
      }
      off ??= { path, ...m, off: true };
    }
    if (off && !out[s.id]) out[s.id] = off;
  }
  return out;
}

/**
 * 他自己選的檔：檔名對得上的就認；只選一個、檔名改過的，算在他按的那一列（want）。
 * 回的 unknown 是對不上、也讀不了的檔名。其他還缺的，接著在這些檔旁邊找。
 */
export async function takeFiles(files: readonly string[], sources: readonly ForeignSource[], frameMs: number, have: FoundMap = {}, want?: string): Promise<{ found: Record<string, Found>; unknown: string[] }> {
  const found: Record<string, Found> = { ...have };
  const unknown: string[] = [];
  const done = new Set<string>();
  for (const path of files) {
    const m = await measure(path);
    const open = sources.filter((s) => !done.has(s.id) && (!found[s.id] || found[s.id].off || s.id === want));
    const hit = (eq: (a: string) => string) => {
      const list = open.filter((s) => named(s).some((n) => eq(n) === eq(fileName(path))));
      return list.find((s) => s.id === want) ?? list[0];
    };
    const s = hit(same) ?? hit(stem) ?? (files.length === 1 ? open.find((x) => x.id === want) : undefined);
    if (!m || !s) {
      unknown.push(fileName(path));
      continue;
    }
    done.add(s.id);
    found[s.id] = { path, ...m, ...(fits(s, m.ms, frameMs) ? {} : { off: true }) };
  }
  return { found: await lookFor(sources, around(files), frameMs, found), unknown };
}
