// 最後更新：2027-01-02 13:50（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：中場配樂改成跟開頭一樣空出時間，後面往後讓；以前墊著放的不動
import { bestSpot, breakSpots, isSetup, openingSpots, placeCue, spotHere, type CuePart, type CueSpot } from "../analysis/cueSpots";
import { errMessage } from "../api";
import { rowsNow } from "../assistant/chapterList";
import { withUndoToast } from "../commands/undoToast";
import { seek } from "../engine/player";
import { t } from "../i18n";
import { cueName, loadMusic, pickMusic, setOwnMusic } from "../pipeline/showMusic";
import { useCuePlace, type CuePlacing } from "../store/cuePlace";
import { useEdits } from "../store/edits";
import { usePlayback } from "../store/playback";
import { useProject } from "../store/project";
import { pxPerSecOf, useTimeline } from "../store/timeline";
import { useTranscript } from "../store/transcript";
import { derivedOf, editTimeline, sourceMs, timelineOf } from "../tracks/current";
import { cueOf, removeCue, type CueMusic } from "../tracks/cues";
import { derive, type Derived } from "../tracks/derive";
import { endOf, gainOf, lenOf, type Clip, type CueKind, type Timeline } from "../tracks/model";
import { removeClips } from "../tracks/ops";
import { toast, uiConfirm } from "../ui";

const active = () => useProject.getState().activeMediaId;
const trackLabel = () => t("配樂");
const derived = (mediaId: string, tl: Timeline): Derived => derive(tl, mediaId, sourceMs(mediaId), useTranscript.getState().byMedia[mediaId]?.words ?? []);

/** 這一集的這首配樂；沒放回 null。 */
export function cueNow(kind: CueKind, mediaId = active()) {
  return mediaId ? cueOf(timelineOf(mediaId), kind) : null;
}

const partsOf = (mediaId: string, d: Derived) => rowsNow(mediaId, d).flatMap((r): CuePart[] => (r.own ? [{ ...r.own, title: r.part?.title ?? r.named?.name ?? "" }] : []));

/** 在這條時間軸上可以放哪些地方。tl 要是還沒放這首的。 */
export function spotsOf(mediaId: string, kind: CueKind, tl: Timeline, headMs: number): CueSpot[] {
  const d = derived(mediaId, tl);
  const parts = partsOf(mediaId, d);
  return (kind === "opening" ? openingSpots : breakSpots)(d, useTranscript.getState().byMedia[mediaId], parts, headMs);
}

/** 給人看的位置。 */
export function spotName(s: CueSpot): string {
  if (s.at === "start") return t("最前面");
  if (s.at === "teaser") return t("精華後面");
  if (s.at === "here") return t("這裡");
  return s.title || (s.at === "playhead" ? t("播放線這裡") : t("中間"));
}

/** 比這短的是音效，不算已經有音樂。 */
const SONG_MS = 8000;
const BESIDE_MS = 15_000;
/** 比這長的是整集墊底的音樂，跟開頭配樂不衝突。 */
const BED_MS = 120_000;
/** 要放配樂的地方旁邊已經有的音樂（人自己拖進來的）；沒有回 null。 */
export function musicBeside(base: Timeline, spot: CueSpot): { id: string; name: string; locked: boolean } | null {
  const near = (c: Clip) => !c.cue && !c.muted && lenOf(c) >= SONG_MS && lenOf(c) <= BED_MS && c.startMs < spot.atMs + BESIDE_MS && endOf(c) > spot.atMs - BESIDE_MS;
  for (const x of base.tracks) {
    const c = x.kind === "audio" && !x.muted ? x.clips.find(near) : undefined;
    if (c) return { id: c.id, name: useProject.getState().media.find((m) => m.id === c.mediaId)?.name ?? c.name ?? t("音樂"), locked: !!x.locked };
  }
  return null;
}

/** 放配樂的時候順便講一聲的事：照放，但不講會以為放錯。base 是還沒放的時間軸。 */
export function cueNotes(mediaId: string, kind: CueKind, base: Timeline, spot: CueSpot): string[] {
  const had = musicBeside(base, spot);
  const first = kind === "opening" ? partsOf(mediaId, derived(mediaId, base))[0] : undefined;
  return [
    ...(had ? [t("旁邊本來就有「{name}」，現在有兩段音樂，不要的那段刪掉", { name: had.name })] : []),
    ...(first && first.startMs < 2000 && isSetup(first.title) ? [t("最前面的「{name}」還沒剪掉，剪掉之後配樂就在最前面", { name: first.title })] : []),
  ];
}

const LABEL: Record<CueKind, string> = { opening: "加開頭配樂", break: "加中場配樂" };
const MOVE: Record<CueKind, string> = { opening: "換開頭配樂的位置", break: "換中場配樂的位置" };

/** 真的放上去，一筆復原。mediaId 的時間軸要還是算的時候那一份。 */
export function commitCue(mediaId: string, kind: CueKind, base: Timeline, spot: CueSpot, music: CueMusic): boolean {
  const had = !!cueNow(kind, mediaId);
  return editTimeline(mediaId, had ? MOVE[kind] : LABEL[kind], () => placeCue(base, kind, spot, music, trackLabel()));
}

/** 放好之後帶過去：畫面上看得到、播放線停在音樂前幾秒，按空白鍵就聽得到接得順不順。 */
const LEAD_MS = 4000;
export function showCue(kind: CueKind): void {
  const x = cueNow(kind);
  if (!x) return;
  reveal(x.clip.startMs);
}
function reveal(ms: number, play = true): void {
  const s = useTimeline.getState();
  const wide = (s.viewWidth / pxPerSecOf(s)) * 1000;
  if (ms < s.viewStartMs + wide * 0.05 || ms > s.viewStartMs + wide * 0.8) s.setViewStart(ms - wide * 0.35);
  if (play && !usePlayback.getState().playing) seek(Math.max(0, ms - LEAD_MS));
}

// ---- 先預覽、左右換位置 ----

function preview(p: Omit<CuePlacing, "d" | "clip">): CuePlacing | null {
  const tl = placeCue(p.base, p.kind, p.spots[p.i], p.music, trackLabel());
  const clip = cueOf(tl, p.kind)?.clip;
  return clip ? { ...p, d: derived(p.mediaId, tl), clip: clip.id } : null;
}

/** 預覽的後面整個往後移了，播的還是原本的：只捲過去，播放線不動。 */
const look = (p: CuePlacing) => reveal(cueOf(p.d.tl, p.kind)!.clip.startMs, false);

let off: (() => void) | null = null;
function begin(p: Omit<CuePlacing, "d" | "clip" | "headMs">): void {
  cancelPlace();
  const now = preview({ ...p, headMs: usePlayback.getState().outMs });
  if (!now) return void toast.info(t("主軌鎖住了，先解鎖才能改"));
  useTimeline.getState().clearSelection();
  useCuePlace.setState({ now });
  // 挑到一半又剪了別的、換了錄音：剛才算的位置不算數了
  const check = () => (active() !== p.mediaId || timelineOf(p.mediaId) !== p.from) && cancelPlace();
  const offs = [useEdits.subscribe(check), useProject.subscribe(check)];
  off = () => offs.forEach((f) => f());
  look(now);
}

export function stepPlace(by: number): void {
  const { now } = useCuePlace.getState();
  if (now) pickPlace((now.i + by + now.spots.length) % now.spots.length);
}
export function pickPlace(i: number): void {
  const { now } = useCuePlace.getState();
  const next = now && now.i !== i && preview({ ...now, i });
  if (!next) return;
  useCuePlace.setState({ now: next });
  look(next);
}
/** 點時間軸：旁邊有挑好的位置就用那一個，沒有就是點的地方（挪到最近的停頓）。 */
const NEAR_PX = 24;
export function pickPlaceAt(ms: number): void {
  const { now } = useCuePlace.getState();
  if (!now) return;
  // 畫面上配樂後面的東西都往後移了一段，點的位置要換回還沒放的時候
  const x = cueOf(now.d.tl, now.kind)!;
  const gap = x.cue.gapMs ?? 0;
  const at = gap && ms > x.clip.startMs ? Math.max(x.clip.startMs, ms - gap) : ms;
  const i = nearest(now.spots, at);
  const wide = (NEAR_PX / pxPerSecOf(useTimeline.getState())) * 1000;
  if (Math.abs(now.spots[i].atMs - at) <= wide) return pickPlace(i);
  const spot = { ...spotHere(derived(now.mediaId, now.base), useTranscript.getState().byMedia[now.mediaId], at), at: "here" as const };
  const spots = [...now.spots.filter((s) => s.at !== "here" && s.atMs !== spot.atMs), spot].sort((a, b) => a.atMs - b.atMs);
  const next = preview({ ...now, spots, i: spots.indexOf(spot) });
  if (next) useCuePlace.setState({ now: next });
}

const close = () => {
  off?.();
  off = null;
  useCuePlace.setState({ now: null });
};

/** 沒有用到的音樂不留在媒體清單。 */
function unload(music: CueMusic, fresh: boolean): void {
  const used = Object.values(useEdits.getState().timelines).some((tl) => tl.tracks.some((x) => x.clips.some((c) => c.mediaId === music.mediaId)));
  if (fresh && !used) useProject.getState().removeMedia(music.mediaId);
}

export function cancelPlace(): void {
  const { now } = useCuePlace.getState();
  if (!now) return;
  close();
  if (active() === now.mediaId && !usePlayback.getState().playing) seek(now.headMs);
  unload(now.music, now.fresh);
}

export async function confirmPlace(): Promise<void> {
  const { now } = useCuePlace.getState();
  if (!now) return;
  close();
  const at = spotName(now.spots[now.i]);
  await withUndoToast(t("{name}：{at}", { name: cueName(now.kind), at }), () => void commitCue(now.mediaId, now.kind, now.base, now.spots[now.i], now.music));
  if (!cueNow(now.kind, now.mediaId)) return;
  showCue(now.kind);
  cueNotes(now.mediaId, now.kind, now.base, now.spots[now.i]).forEach((s) => toast.info(s));
}

// ---- 按鈕 ----

/** 準備音樂的時候鈕轉圈；一次只準備一首。 */
async function withBusy(kind: CueKind, fn: () => Promise<void>): Promise<void> {
  if (useCuePlace.getState().busy) return;
  useCuePlace.setState({ busy: kind });
  try {
    await fn();
  } catch (e) {
    toast.error(errMessage(e));
  } finally {
    useCuePlace.setState({ busy: null });
  }
}

/** 沒有章節可以照的時候講一聲是照什麼挑的，不然看不懂為什麼放在那裡。 */
function whyHere(mediaId: string): void {
  if (!useTranscript.getState().byMedia[mediaId]) toast.info(t("還沒有逐字稿，沒辦法自動挑。點時間軸選要放哪裡"));
  else if (rowsNow(mediaId, derivedOf(mediaId)).filter((r) => r.part).length < 2) toast.info(t("還沒分章節，先挑停頓比較久的地方。點時間軸可以換地方"));
}

const besideBest = (mediaId: string) => {
  const tl = timelineOf(mediaId);
  const spots = spotsOf(mediaId, "opening", tl, usePlayback.getState().outMs);
  return musicBeside(tl, spots[bestSpot(spots)]);
};

/**
 * 按一下：開頭直接放在精華後面（沒有精華就最前面）；中場先給看放在哪一個交界，左右可以換，確定了才放。
 * 已經放過的是換位置；旁邊已經有自己拖進來的音樂，先問要不要換掉，不換就不放。
 */
export async function addCue(kind: CueKind): Promise<void> {
  const mediaId = active();
  if (!mediaId) return;
  if (cueNow(kind)) return moveCue(kind);
  // 正在挑同一首：帶回正在看的位置就好。重新載入的話，收掉舊預覽會把新預覽要用的同一首音樂也收走
  const { now } = useCuePlace.getState();
  if (now?.kind === kind && now.mediaId === mediaId) return look(now);
  cancelPlace();
  const old = kind === "opening" ? besideBest(mediaId) : null;
  if (old?.locked) return void toast.info(t("這裡已經有「{name}」了，那一軌鎖住了，先解鎖才能換", { name: old.name }));
  if (old && !(await uiConfirm(t("這裡已經有「{name}」了，要換成開頭配樂嗎？", { name: old.name }), { title: t("開頭配樂"), confirmText: t("換掉") }))) return;
  // 問的時候換到別的錄音，或已經從別的地方放好了
  if (active() !== mediaId || cueNow(kind)) return;
  await withBusy(kind, async () => {
    const got = await loadMusic(mediaId, kind);
    if (!got) return;
    // 換掉和放上去是同一筆，按一次復原就全部回來
    const from = old ? removeClips(timelineOf(mediaId), [old.id]) : timelineOf(mediaId);
    const spots = spotsOf(mediaId, kind, from, usePlayback.getState().outMs);
    const i = bestSpot(spots);
    if (kind === "break") whyHere(mediaId);
    if (kind === "break") return begin({ mediaId, kind, spots, i, music: got.music, from, base: from, fresh: got.fresh });
    await withUndoToast(t("{name}：{at}", { name: cueName(kind), at: spotName(spots[i]) }), () => void commitCue(mediaId, kind, from, spots[i], got.music));
    if (cueNow(kind, mediaId)) {
      showCue(kind);
      cueNotes(mediaId, kind, from, spots[i]).forEach((s) => toast.info(s));
    } else unload(got.music, got.fresh);
  });
}

/** 現在放著的那一首，連人自己調過的修剪、音量、淡化。 */
export function musicOf(x: NonNullable<ReturnType<typeof cueNow>>): CueMusic {
  const { clip, track } = x;
  return { mediaId: clip.mediaId, inMs: clip.inMs, outMs: clip.outMs, gainDb: gainOf(track, clip), name: clip.name ?? cueName(x.cue.kind), fadeInMs: clip.fadeInMs ?? 0, fadeOutMs: clip.fadeOutMs ?? 0 };
}

const nearest = (spots: readonly CueSpot[], ms: number) => spots.reduce((best, s, i) => (Math.abs(s.atMs - ms) < Math.abs(spots[best].atMs - ms) ? i : best), 0);

/** 換位置：從現在的位置開始左右換。 */
export function moveCue(kind: CueKind): void {
  const mediaId = active();
  const x = cueNow(kind);
  if (!mediaId || !x) return;
  const from = timelineOf(mediaId);
  const base = removeCue(from, kind);
  if (base === from) return void toast.info(t("這一軌鎖住了"));
  const spots = spotsOf(mediaId, kind, base, usePlayback.getState().outMs);
  begin({ mediaId, kind, spots, i: nearest(spots, kind === "opening" || x.cue.next ? x.clip.startMs : x.clip.startMs + x.cue.leadMs), music: musicOf(x), from, base, fresh: false });
}

export async function dropCue(kind: CueKind): Promise<void> {
  const mediaId = active();
  if (!mediaId) return;
  cancelPlace();
  if (cueNow(kind)?.track.locked) return void toast.info(t("這一軌鎖住了"));
  await withUndoToast(t("拿掉了{name}", { name: cueName(kind) }), () => void editTimeline(mediaId, kind === "opening" ? "拿掉開頭配樂" : "拿掉中場配樂", (tl) => removeCue(tl, kind)));
}

/** 就地換一首：還是同一個片段、同一個開頭，長短不一樣時空出來的時間會跟著變（tracks/cues.ts 的 keepCues）。 */
export function replaceCue(mediaId: string, kind: CueKind, music: CueMusic): boolean {
  const x = cueNow(kind, mediaId);
  if (!x || x.track.locked) return false;
  const gainDb = Math.round((music.gainDb - (x.track.gainDb ?? 0)) * 10) / 10;
  return editTimeline(mediaId, kind === "opening" ? "換開頭配樂" : "換中場配樂", (tl) => ({
    ...tl,
    tracks: tl.tracks.map((row) => (row.id !== x.track.id ? row : { ...row, clips: row.clips.map((c) => (c.id === x.clip.id ? { ...c, mediaId: music.mediaId, inMs: music.inMs, outMs: music.outMs, gainDb } : c)) })),
  }));
}

/** 換成別的音樂（以後每一集都用它）；builtin = 換回內建的。已經放著的就地換掉，位置不變。 */
export async function swapMusic(kind: CueKind, builtin = false): Promise<void> {
  const mediaId = active();
  if (!mediaId) return;
  const path = builtin ? null : await pickMusic();
  if (!builtin && !path) return;
  cancelPlace();
  setOwnMusic(kind, path);
  await withBusy(kind, async () => {
    const x = cueNow(kind, mediaId);
    if (!x) return void toast.success(t("換好了，下次按就用這首"));
    const got = await loadMusic(mediaId, kind);
    if (!got || cueNow(kind, mediaId)?.clip.id !== x.clip.id) return;
    await withUndoToast(t("{name}換好了", { name: cueName(kind) }), () => void replaceCue(mediaId, kind, got.music));
  });
}
