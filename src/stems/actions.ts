// 最後更新：2027-01-02 15:41（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：拉桿還沒放開時，可以先拿到改好的樣子
// 分軌的操作：改名、音量、靜音、拿掉。都走剪輯的復原紀錄。
import { t } from "../i18n";
import { useEdits } from "../store/edits";
import { useProject } from "../store/project";
import { useSolo } from "../store/solo";
import { useTimeline, type LaneSelection } from "../store/timeline";
import { timelineOf } from "../tracks/current";
import { endOf } from "../tracks/model";
import { toast } from "../ui";
import { dropStems, emptyStems, lanesOf, MIX, patchIn, patchLane, setPatches, writePatch, type Lane, type Patch, type Stems } from "./model";

const of = (mediaId: string): Stems | null => useEdits.getState().stems[mediaId] ?? null;

/** 改其中一條。merge 相同的連續幾次只算一筆復原（拉音量用）。 */
export function setLane(mediaId: string, laneId: string, patch: { name?: string; gainDb?: number; muted?: boolean; locked?: boolean }, label: string, merge?: string): void {
  const s = of(mediaId);
  if (s) useEdits.getState().commit(mediaId, label, { stems: patchLane(s, laneId, patch) }, false, merge);
}

/** 拿掉幾條（音檔本身不刪）。 */
export function removeLanes(mediaId: string, ids: readonly string[], label: string): void {
  const s = of(mediaId);
  if (!s || !ids.length) return;
  useEdits.getState().commit(mediaId, label, { stems: dropStems(s, ids) }, false);
  const solo = useSolo.getState();
  for (const id of ids) if (solo.ids[mediaId]?.includes(id)) solo.toggle(mediaId, id);
}

/** 空的聲道全部拿掉，回拿掉幾條。 */
export function dropEmptyLanes(mediaId: string): number {
  const ids = emptyStems(of(mediaId)).map((x) => x.id);
  removeLanes(mediaId, ids, "拿掉空的聲道");
  return ids.length;
}

export function listening(s: Stems, what: "mix" | "mics"): Stems {
  let next = patchLane(s, MIX, { muted: what === "mics" });
  for (const x of s.list) next = patchLane(next, x.id, { muted: what === "mix" });
  return next;
}

/** 聽混音，還是聽各支麥克風：兩邊一起開，同一個人的聲音會疊兩次。 */
export function listenTo(mediaId: string, what: "mix" | "mics"): void {
  const s = of(mediaId);
  if (!s) return;
  useEdits.getState().commit(mediaId, what === "mix" ? "改聽混音" : "改聽麥克風", { stems: listening(s, what) }, false);
  useSolo.getState().clear(mediaId);
}

// ---- 只改其中一條的某一段（分軌拆開來修） ----

/** 選到的那一段（剪完之後的時間）在那條軌上蓋到主錄音的哪幾段。 */
export function laneSource(mediaId: string, sel: LaneSelection): { startMs: number; endMs: number }[] {
  const track = timelineOf(mediaId).tracks.find((x) => x.id === sel.track);
  return (track?.clips ?? []).flatMap((c) => {
    if (c.mediaId !== mediaId) return [];
    const [a, b] = [Math.max(sel.startMs, c.startMs), Math.min(sel.endMs, endOf(c))];
    return b > a ? [{ startMs: c.inMs + a - c.startMs, endMs: c.inMs + b - c.startMs }] : [];
  });
}

/** 選到的那一段現在的樣子（工具列的按鈕和拉桿要看）。 */
export function laneState(mediaId: string, sel: LaneSelection): { muted: boolean; gainDb: number; any: boolean } {
  const lane = lanesOf(mediaId, of(mediaId)).find((l) => l.id === sel.lane);
  const src = laneSource(mediaId, sel);
  if (!lane || !src.length) return { muted: false, gainDb: 0, any: false };
  const each = src.map((r) => patchIn(lane.patches, r));
  return { muted: each.every((x) => x.muted), gainDb: each[0].gainDb, any: each.some((x) => x.any) };
}

/** 選到的那一段改成 v 的話，分軌會是什麼樣子；鎖住、沒有變化回 null。swap：同一筆裡改成聽各支麥克風。 */
function patched(mediaId: string, sel: LaneSelection, s: Stems, v: number | null | "clear"): { stems: Stems; lane: Lane; swap: boolean } | "locked" | null {
  const lanes = lanesOf(mediaId, s);
  const lane = lanes.find((l) => l.id === sel.lane);
  if (!lane) return null;
  if (lane.locked || timelineOf(mediaId).tracks[0].locked) return "locked";
  let patches: Patch[] = [...lane.patches];
  for (const r of laneSource(mediaId, sel)) patches = writePatch(patches, r, v);
  if (JSON.stringify(patches) === JSON.stringify(lane.patches)) return null;
  const next = setPatches(s, sel.lane, patches);
  const swap = v !== "clear" && lane.muted && sel.lane !== MIX && !lanes[0].muted;
  return { stems: swap ? listening(next, "mics") : next, lane, swap };
}

/** 拉桿還沒放開時先聽、先看的樣子。 */
export function trySelectedLane(mediaId: string, sel: LaneSelection, db: number): { stems: Stems } | null {
  const s = of(mediaId);
  const p = s && patched(mediaId, sel, s, db);
  return p && p !== "locked" ? { stems: p.stems } : null;
}

/**
 * 把選到的那一段改成 v（null 靜音、數字加減 dB、"clear" 回到沒改過）。回有沒有改到。
 * 現在聽的是混音、那支麥克風本身關著的話，改了根本聽不出來 —— 同一筆裡改成聽各支麥克風，並講一聲。
 */
export function patchSelectedLane(v: number | null | "clear", label: string, merge?: string): boolean {
  const mediaId = useProject.getState().activeMediaId;
  const sel = useTimeline.getState().lane;
  const s = mediaId ? of(mediaId) : null;
  if (!mediaId || !sel || !s) return false;
  const p = patched(mediaId, sel, s, v);
  if (p === "locked") return toast.info(t("這一軌鎖住了")), false;
  if (!p) return false;
  const { lane, swap } = p;
  useEdits.getState().commit(mediaId, label, { stems: p.stems }, false, merge);
  if (swap) useSolo.getState().clear(mediaId);
  // 用鍵盤一下一下調的時候，同一趟只講一次
  const once = !merge || said !== merge;
  said = merge ?? "";
  if (swap && once) toast.info(t("改成聽各支麥克風了：聽混音的話，只改一支麥克風是聽不出來的"));
  else if (v !== "clear" && lane.muted && once) toast.info(t("這一條現在是靜音的，改了也聽不到"));
  return true;
}
let said = "";

/** Delete：選到的那一段在那一條上靜音（已經靜音就不動）。 */
export const muteSelectedLane = (): boolean => patchSelectedLane(null, "靜音這一條的這一段");
/** R：選到的那一段回到沒改過。 */
export const clearSelectedLane = (): boolean => patchSelectedLane("clear", "還原這一條的這一段");
