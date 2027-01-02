// 最後更新：2027-01-02 17:17（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：每一步只存差異，剪愈多刀也不會愈存愈慢
// 存在 IndexedDB：每一步的時間軸只記跟前一步差在哪（historySlim.ts），存的時間不會隨著剪過幾刀變長。
// 不進專案檔。放回去之前先對：開回來的剪輯跟紀錄裡哪一步之後的樣子一模一樣，才從那一步接；都對不上就不用。
// 對的是「專案檔裡寫的」，不是「讀進來整理過的」：讀檔會補編號、去小數，整理過的跟紀錄永遠差一點。
import { practicing } from "../guide/flag";
import { linkNotes, notesOf } from "../journal/store";
import { fullHistory, slimHistory, type SlimHistory } from "./historySlim";
import { sideFrom, useEdits, type Kept, type Patch, type Snapshot } from "./edits";
import type { Turn } from "./turns";

/** 重新整理之後最多退得回這麼多步。更早的靠「回到舊版本」。 */
export const KEEP_STEPS = 60;
/** 等一下才寫，不是因為慢（寫一次約 2 毫秒）：拉拉桿、按著方向鍵一秒會改好幾十次，合成一次寫進硬碟。 */
const SAVE_MS = 150;
/** 留幾集的紀錄。 */
const KEEP_FILES = 8;

type Stored = Omit<Patch, "side"> & { side?: Kept; /** AI 做的 */ ai?: true; /** 剪輯紀錄的第幾筆 */ notes?: number[] };
/** AI 的一則回覆。數字是 pool 裡的第幾筆；base -1 = 不知道。 */
interface StoredTurn {
  id: string;
  /** 「連我改的一起退」的清單，不是它做的修改。 */
  offer?: true;
  base: number | null;
  off: number[];
  on: number[];
  mixed?: true;
}
export interface History {
  mediaId: string;
  at: number;
  /** 用到的每一筆。 */
  pool: Stored[];
  past: number[];
  future: number[];
  turns: StoredTurn[];
}

/** 對話那邊的事由它自己講（這裡不能 import 對話，會繞回來）。 */
export interface Talk {
  isMine: (p: Patch) => boolean;
  turns: () => { id: string; offer?: true; turn: Turn }[];
  back: (mine: Patch[], turns: { id: string; offer?: true; turn: Turn }[], past: readonly Patch[]) => void;
}
let talk: Talk = { isMine: () => false, turns: () => [], back: () => {} };
export const setTalk = (t: Talk): void => void (talk = t);

/** 現在的復原紀錄 → 存得起來的樣子。改到剪輯以外的東西、又說不出怎麼換回去的那一步，到它就停。 */
export function pack(mediaId: string, now: { past: readonly Patch[]; future: readonly Patch[] } = useEdits.getState()): History {
  const pool: Stored[] = [];
  const at = new Map<Patch, number>();
  const add = (p: Patch): number | null => {
    const had = at.get(p);
    if (had !== undefined) return had;
    const { side, ...rest } = p;
    const kept = side ? (side.keep?.() ?? null) : undefined;
    if (p.mediaId !== mediaId || kept === null) return null;
    const notes = notesOf(p);
    at.set(p, pool.length);
    return pool.push({ ...rest, ...(kept ? { side: kept } : {}), ...(talk.isMine(p) ? { ai: true as const } : {}), ...(notes ? { notes } : {}) }) - 1;
  };
  const near = (list: readonly Patch[]): number[] => {
    const out: number[] = [];
    for (let i = list.length - 1; i >= 0 && out.length < KEEP_STEPS; i--) {
      const n = add(list[i]);
      if (n === null) break;
      out.unshift(n);
    }
    return out;
  };
  const past = near(now.past);
  const future = near(now.future);
  const turns = talk.turns().flatMap(({ id, offer, turn }): StoredTurn[] => {
    if (turn.off.length > KEEP_STEPS || turn.on.length > KEEP_STEPS) return [];
    const off = turn.off.map(add);
    const on = turn.on.map(add);
    if (![...off, ...on].every((n) => n !== null)) return [];
    const base = turn.base ? (at.get(turn.base) ?? -1) : turn.base === null ? null : -1;
    return [{ id, ...(offer ? { offer } : {}), base, off: off as number[], on: on as number[], ...(turn.mixed ? { mixed: true as const } : {}) }];
  });
  return { mediaId, at: Date.now(), pool, past, future, turns };
}

/** 欄位順序不同、沒寫的欄位，都算一樣。 */
function canon(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).filter(([, y]) => y !== undefined).sort(([a], [b]) => (a < b ? -1 : 1))) : x)) ?? "";
}
const SIX = ({ timeline, effects, markers, sections, sound, stems }: Partial<Snapshot>): Snapshot => ({ timeline: timeline ?? null, effects: effects ?? [], markers: markers ?? [], sections: sections ?? [], sound: sound ?? null, stems: stems ?? null });

export interface Back {
  state: Snapshot;
  past: Patch[];
  future: Patch[];
  mine: Patch[];
  turns: { id: string; offer?: true; turn: Turn }[];
}
/** 存著的 → 可以接著用的。`files` 是專案檔裡的樣子；都對不上回 null。 */
export function unpack(h: History, files: readonly Partial<Snapshot>[]): Back | null {
  if (!Array.isArray(h.pool) || !Array.isArray(h.past) || !Array.isArray(h.future)) return null;
  const line = [...h.past, ...[...h.future].reverse()];
  if (!line.length) return null;
  const want = new Set(files.map((x) => canon(SIX(x))));
  const state = (k: number): Snapshot => (k ? h.pool[line[k - 1]].after : h.pool[line[0]].before);
  // 先看離開時停的那一步，再往回找（剪完馬上重新整理，最後一步可能還沒寫進檔案：那一步放在「重做」），最後才往後
  const n = h.past.length;
  const at = [...Array.from({ length: n + 1 }, (_, i) => n - i), ...Array.from({ length: line.length - n }, (_, i) => n + 1 + i)].find((k) => want.has(canon(SIX(state(k)))));
  if (at === undefined) return null;
  const made = new Map<number, Patch | null>();
  const get = (i: number): Patch | null => {
    if (!made.has(i)) {
      const { side, ai: _ai, notes, ...p } = h.pool[i];
      const back = side ? sideFrom(h.mediaId, side) : undefined;
      const patch = back === null ? null : { ...p, ...(back ? { side: back } : {}) };
      if (patch && notes) linkNotes(patch, notes);
      made.set(i, patch);
    }
    return made.get(i)!;
  };
  const list = line.map(get);
  // 不知道怎麼換回去的那一步：退到它就停
  const from = list.slice(0, at).lastIndexOf(null) + 1;
  const stop = list.indexOf(null, at);
  const turns = (h.turns ?? []).flatMap(({ id, offer, base, off, on, mixed }): Back["turns"] => {
    const [a, b] = [off.map(get), on.map(get)];
    if (![...a, ...b].every((p) => p)) return [];
    return [{ id, ...(offer ? { offer } : {}), turn: { base: base === null ? null : base < 0 ? undefined : (get(base) ?? undefined), off: a as Patch[], on: b as Patch[], ...(mixed ? { mixed } : {}) } }];
  });
  return {
    state: state(at),
    past: list.slice(from, at) as Patch[],
    future: (list.slice(at, stop < 0 ? undefined : stop) as Patch[]).reverse(),
    mine: h.pool.flatMap((x, i) => (x.ai && get(i) ? [get(i)!] : [])),
    turns,
  };
}

/** 接回去：剪輯放回離開時的那一份，對話裡的卡片也認得自己的步驟。 */
export function resume(h: History, files: readonly Partial<Snapshot>[]): boolean {
  const back = unpack(h, files);
  if (!back) return false;
  // 先告訴對話哪幾步是它的，畫面重畫的時候卡片上的「復原」才會一起回來
  talk.back(back.mine, back.turns, back.past);
  useEdits.getState().resume(h.mediaId, back.state, back.past, back.future);
  return true;
}

const ask = <T>(r: IDBRequest<T>) =>
  new Promise<T>((ok, no) => {
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });
let opened: IDBDatabase | null = null;
let db: Promise<IDBDatabase> | null = null;
function box(): Promise<IDBDatabase> {
  db ??= new Promise((ok, no) => {
    const r = indexedDB.open("aicut", 1);
    r.onupgradeneeded = () => void r.result.createObjectStore("history", { keyPath: "mediaId" });
    r.onsuccess = () => ok((opened = r.result));
    r.onerror = () => no(r.error);
  });
  return db;
}
const store = (x: IDBDatabase, mode: IDBTransactionMode) => x.transaction("history", mode).objectStore("history");

/** 資料庫已經開著的話，這一行跑完就已經交給瀏覽器了：頁面正要關也來得及。 */
function put(x: IDBDatabase, mediaId: string): IDBObjectStore {
  const s = store(x, "readwrite");
  s.put(slimHistory(pack(mediaId)));
  return s;
}
async function write(mediaId: string): Promise<void> {
  const s = put(await box(), mediaId);
  const all = await ask(s.getAllKeys());
  if (all.length <= KEEP_FILES) return;
  const list = ((await ask(s.getAll())) as { mediaId: string; at: number }[]).sort((a, b) => b.at - a.at);
  for (const x of list.slice(KEEP_FILES)) s.delete(x.mediaId);
}

const nowOf = (id: string): Partial<Snapshot> => {
  const s = useEdits.getState();
  return { timeline: s.timelines[id], effects: s.effects[id], markers: s.markers[id], sections: s.sections[id], sound: s.sounds[id], stems: s.stems[id] };
};

/** 剪輯放回來之後接著做：把上次的復原紀錄接回去。已經又動手剪了就不接。`file` 是專案檔裡寫的那一份。 */
export async function bringBack(mediaId: string, file: Partial<Snapshot> | undefined): Promise<void> {
  if (typeof indexedDB === "undefined" || useEdits.getState().past.length) return;
  const was = nowOf(mediaId);
  try {
    const kept = (await ask(store(await box(), "readonly").get(mediaId))) as History | SlimHistory | undefined;
    const h = kept && fullHistory(kept);
    const now = nowOf(mediaId);
    const moved = (Object.keys(was) as (keyof Snapshot)[]).some((k) => was[k] !== now[k]);
    if (h && !moved && !useEdits.getState().past.length) resume(h, [file ?? {}, was]);
  } catch {
    /* 讀不到就跟以前一樣：從現在開始記 */
  }
}

/** 每次修改後記一份。回傳拆除函式。 */
export function installHistory(): () => void {
  if (typeof indexedDB === "undefined") return () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let due: string | null = null;
  const un = useEdits.subscribe((s, was) => {
    if (practicing() || (s.past === was.past && s.future === was.future)) return;
    const id = (s.past[s.past.length - 1] ?? s.future[s.future.length - 1] ?? was.past[was.past.length - 1])?.mediaId;
    if (!id) return;
    clearTimeout(timer);
    due = id;
    timer = setTimeout(() => {
      due = null;
      void write(id).catch(() => {});
    }, SAVE_MS);
  });
  // 剪完馬上重新整理：等不到上面那一下
  const leave = () => {
    if (!due || !opened) return;
    try {
      put(opened, due);
      due = null;
    } catch {
      /* 來不及就算了，前一份還在 */
    }
  };
  window.addEventListener("pagehide", leave);
  void box().catch(() => {});
  return () => {
    un();
    clearTimeout(timer);
    window.removeEventListener("pagehide", leave);
  };
}
