// 最後更新：2027-01-02 20:47（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：帶不過來的多列：別的軌的片段音量、音量曲線
// 匯入別的軟體的剪接：把 DaVinci、Premiere 剪到一半的進度接過來繼續剪。
// 只帶剪接點（哪幾段留著、順序）、淡化、XML 裡的片段音量。那邊的效果、EQ、壓縮器不帶：在這裡的「聲音」面板重設。
//
// 兩種走法：現在開的錄音就是時間軸用的那一份 → 直接換掉主軌的剪接；
// 不是、或什麼都還沒開 → 把時間軸用到的錄音照順序接好、開成新的一份，再套上去。
import { openRecording } from "../commands/appActions";
import { t } from "../i18n";
import { MULTI, sameLength } from "../stems/import";
import type { Stem } from "../stems/model";
import { useEdits } from "../store/edits";
import { selectActiveMedia, useProject } from "../store/project";
import { formatMs } from "../time";
import { editTimeline, timelineOf } from "../tracks/current";
import { clipId, mainOf } from "../tracks/model";
import { toast } from "../ui";
import { fits, type Found, type FoundMap } from "./find";
import { ForeignError, type Foreign, type ForeignSource } from "./foreign";
import { E_LENGTH, mainSources, mates, place, unite, type Placed, type Target } from "./place";

/** 要找的錄音：主軌用到的，和每個人各錄一個檔、剪法一樣的那幾軌。 */
export const needed = (f: Foreign): ForeignSource[] => [...new Map([...mainSources(f), ...mates(f)].map((s) => [s.id, s])).values()];

/** 現在開的錄音，當匯入的對象。 */
export function current(): Target | null {
  const m = selectActiveMedia(useProject.getState());
  return m?.probe ? { mediaId: m.id, name: m.name, durationMs: m.probe.duration_ms } : null;
}

export interface Plan {
  /** here：換掉現在這份的剪接；open：把錄音開成新的一份。 */
  how: "here" | "open";
  placed: Placed;
  /** 剪之前多長。 */
  totalMs: number;
  /** 沒找到的錄音，和用到它們的有幾段。 */
  missing: string[];
  lost: number;
  /** 要開的錄音，照接起來的順序。 */
  files: Found[];
  /** 跟著一起剪的麥克風：每個人各錄的檔。 */
  mics: Found[];
  /** 套用的時候用的：同一個檔登記兩次的已經併好。 */
  f: Foreign;
  lens: Record<string, number>;
  only: ReadonlySet<string>;
}

const stem = (name: string) => name.replace(/\.[^.]+$/, "").toLowerCase();

/** 現在開的就是時間軸用的那一份嗎？是的話直接對上去。 */
function onCurrent(f: Foreign, here: Target, lens: Record<string, number>): Placed | null {
  const same = mainSources(f).filter((s) => stem(s.name) === stem(here.name));
  // 同名但不一樣長：多半是另一個檔
  if (same.length === 1 && !fits(same[0], here.durationMs, f.frameMs)) return null;
  try {
    return place(f, here, lens);
  } catch (e) {
    if (e instanceof ForeignError) return null;
    throw e;
  }
}

/** 照目前找到的錄音，會匯入成什麼樣子。一個錄音都沒找到回 null；沒有用得上的片段丟 ForeignError。 */
export function plan(f: Foreign, found: FoundMap, here: Target | null): Plan | null {
  const lensOf = (list: readonly ForeignSource[]) => Object.fromEntries(list.flatMap((s) => (found[s.id] ? [[s.id, found[s.id].ms]] : [])));
  if (here) {
    const lens = lensOf(mainSources(f));
    const placed = onCurrent(f, here, lens);
    if (placed) return { how: "here", placed, totalMs: here.durationMs, missing: [], lost: 0, files: [], mics: [], f, lens, only: new Set() };
  }
  const first = new Map<string, string>();
  const to: Record<string, string> = {};
  for (const s of needed(f)) {
    const path = found[s.id]?.path;
    if (!path) continue;
    if (first.has(path)) to[s.id] = first.get(path)!;
    else first.set(path, s.id);
  }
  const g = unite(f, to);
  const have = mainSources(g).filter((s) => found[s.id]);
  // 錄音機的多聲道檔和一般音檔（配樂之類）不能接在一起：以錄音機的為主
  const multi = have.filter((s) => found[s.id].channels >= MULTI);
  const use = multi.length ? multi : have;
  if (!use.length) return null;
  const files = use.map((s) => found[s.id]);
  const totalMs = files.reduce((n, x) => n + x.ms, 0);
  const only = new Set(use.map((s) => s.id));
  const lens = lensOf(use);
  const placed = place(g, { mediaId: "", name: "", durationMs: totalMs }, lens, clipId, only);
  const gone = mainSources(g).filter((s) => !found[s.id]);
  const ids = new Set(gone.map((s) => s.id));
  const lost = g.tracks.find((x) => x.clips.length)!.clips.filter((c) => ids.has(c.source) && !c.warp).length;
  // 長度跟主軌的不一樣就不能一起剪，算成沒匯入的軌
  const mics = mates(g).flatMap((s) => (found[s.id] && sameLength(found[s.id].ms, totalMs) ? [found[s.id]] : []));
  return { how: "open", placed: { ...placed, skipped: placed.skipped - lost, others: placed.others - mics.length }, totalMs, missing: gone.map((s) => s.name), lost, files, mics, f: g, lens, only };
}

/** 帶得過來、帶不過來的，匯入之前列給他看。 */
export function report(p: Plan): { yes: string[]; no: string[] } {
  const x = p.placed;
  const sec = (v: number) => formatMs(Math.max(0, v), { millis: false });
  const yes = [t("{n} 段，剪完 {out}（剪掉 {cut}）", { n: x.clips.length, out: sec(x.keptMs), cut: sec(p.totalMs - x.keptMs) })];
  if (x.fades) yes.push(t("{n} 個淡化，照那邊的長度", { n: x.fades }));
  if (x.clips.some((c) => c.gainDb)) yes.push(t("片段的音量"));
  if (p.mics.length) yes.push(t("{n} 支麥克風，跟著一起剪", { n: p.mics.length + 1 }));
  const no: string[] = [];
  if (p.lost) no.push(t("{n} 段，因為找不到「{name}」", { n: p.lost, name: p.missing.join(t("、")) }));
  if (x.skipped) no.push(t("{n} 段，用的是別的檔案、有變速，或超出檔案長度", { n: x.skipped }));
  if (x.others) no.push(t("另外 {n} 條軌，剪法跟主軌不一樣", { n: x.others }));
  if (x.gaps) no.push(t("中間的 {n} 個空白，前後會接起來", { n: x.gaps }));
  if (x.lostFades) no.push(t("{n} 個淡化，旁邊沒有多的聲音可以疊", { n: x.lostFades }));
  if (x.otherGains) no.push(t("另外 {n} 條軌的片段音量", { n: x.otherGains }));
  no.push(p.f.from === "drt" ? t("效果、EQ、壓縮器、音量曲線、片段音量") : t("效果、EQ、壓縮器、音量曲線"));
  return { yes, no };
}

/** 每個人各錄的那幾個檔，變成跟著主軌一起剪的麥克風。本來就都聽得到，所以不靜音。 */
async function addMics(mainId: string, mics: readonly Found[]): Promise<void> {
  const list: Stem[] = [];
  const ms = (id: string) => useProject.getState().media.find((m) => m.id === id)?.probe?.duration_ms ?? 0;
  for (const [i, x] of mics.entries()) {
    const mediaId = await useProject.getState().openMedia(x.path, { activate: false });
    if (mediaId !== mainId && sameLength(ms(mediaId), ms(mainId)) && !list.some((s) => s.mediaId === mediaId)) list.push({ id: `tl-${Date.now().toString(36)}${i}`, mediaId });
  }
  const now = useEdits.getState().stems[mainId] ?? { list: [] };
  const more = list.filter((x) => !now.list.some((y) => y.mediaId === x.mediaId));
  if (more.length) useEdits.getState().commit(mainId, "加入分軌", { stems: { ...now, list: [...now.list, ...more] } }, false);
}

/** 套上去。做成了回 true；中途取消、錄音沒開成回 false（為什麼已經講過了）。 */
export async function bring(p: Plan, here: Target | null): Promise<boolean> {
  let [target, placed] = [here, p.placed];
  let before = false;
  if (p.how === "open") {
    const files = p.files.map((x) => x.path);
    const open = async (fresh: boolean) => {
      if (!(await openRecording(files, fresh))) return false;
      target = current();
      if (!target) return false;
      placed = place(p.f, target, p.lens, clipId, p.only);
      return true;
    };
    try {
      if (!(await open(false))) return false;
    } catch (e) {
      // 以前剪的那一份後來又接了別段，長度不一樣了：另外開一份
      if (!(e instanceof ForeignError) || e.message !== E_LENGTH) throw e;
      if (!(await open(true))) return false;
    }
    before = !!useEdits.getState().timelines[target!.mediaId];
  }
  if (!target || useProject.getState().activeMediaId !== target.mediaId) return false;
  const id = target.mediaId;
  if (mainOf(timelineOf(id)).locked) return toast.error(t("主軌鎖住了，先解鎖再匯入")), false;
  if (p.mics.length) await addMics(id, p.mics);
  editTimeline(id, "匯入剪接", (tl) => ({ ...tl, tracks: tl.tracks.map((x, i) => (i === 0 ? { ...x, clips: placed.clips } : x)), removed: undefined }));
  const n = placed.clips.length;
  toast.success(before ? t("匯入了 {n} 段。這份錄音之前在這裡剪過，想回到那時候就按復原", { n }) : t("匯入了 {n} 段", { n }));
  return true;
}
