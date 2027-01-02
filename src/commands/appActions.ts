// 最後更新：2027-01-02 20:20（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：拖進時間軸檔會開匯入的視窗；新增：把時間軸檔用到的錄音照順序接好、當主要錄音開
import { api, errKind, errMessage } from "../api";
import { ScanText } from "lucide-react";
import { missingWords } from "../analysis/preflight";
import { MEDIA_EXTENSIONS } from "../brand";
import { t } from "../i18n";
import { restoreAnalysis, runAnalyze, type AnalyzeOptions } from "../pipeline/analyze";
import { enrichAnalysis } from "../pipeline/persist";
import { heardMs, seek, seekBy, setShuttle } from "../engine/player";
import { nextShuttle } from "../preview/shuttle";
import { defaultProjectFileName } from "../project/format";
import { useEdits } from "../store/edits";
import { openDialog, type SettingsFocus } from "../store/dialogs";
import { usePlayback } from "../store/playback";
import { selectActiveMedia, useProject } from "../store/project";
import { useSettings } from "../store/settings";
import { outlineOf } from "../store/outline";
import { activeModel, useSpeech } from "../store/speech";
import { activeRange, useTimeline } from "../store/timeline";
import { useTranscript } from "../store/transcript";
import { commitMedia, onSeam, restoreSelected, splitAtPlayhead, trimToPlayhead } from "../timeline/actions";
import { NEW_VOICE, planMedia } from "../timeline/mediaPlan";
import { addTake, askBatch, batchOf, joinTo, mergePlain, nearFirst, saySame, type Batch, type Mode } from "../takes/add";
import type { Side } from "../takes/clues";
import { fillTranscript } from "../takes/fill";
import { pendingOf } from "../takes/join";
import { useTakes } from "../takes/status";
import { attachStems, byName, MULTI, openMulti, outPaths } from "../stems/import";
import { intake, sayFailed, useIntake } from "../store/intake";
import { useWaiting } from "../store/waiting";
import { derivedOf, editTimeline, timelineOf } from "../tracks/current";
import { moveClips } from "../tracks/ops";
import { formatMs } from "../time";
import { endOf, findClip } from "../tracks/model";
import type { Zone } from "../tracks/zones";
import { pickOpenFile, pickOpenFiles, pickSaveFile, toast, uiConfirm, uiPick } from "../ui";
import { PublishIcon } from "../ui/actionIcons";
import { keysInText } from "./shortcut";
import { isWeb } from "../web/env";
import { useJournal } from "../journal/store";
import { earlierProject, isDraftPath } from "../web/session";
import { openPublishPage } from "../web/publish";
import { askStudio } from "../web/studioBack";
import { sendToStudio } from "../web/studioHandoff";
import { useChat } from "../store/chat";
import { useNoisePrint } from "../store/noisePrint";
import { useOutline } from "../store/outline";
import { publishOf, usePublish } from "../store/shownotes";
import { needsIdle } from "./guards";
import { leaveFirst, practicing } from "../guide/flag";
import { switchWindow } from "../web/window";

/**
 * App 層的動作：從 App.tsx 的 closure 搬出來的 module 函式。
 * 它們只碰 store / api / toast / t，不需要 React；指令表、快捷鍵、面板、MCP 都直接呼叫。
 */

/** 最近開啟（設定檔，最多 10 筆）。 */
export function rememberRecent(path: string): void {
  const st = useSettings.getState();
  const next = [path, ...st.s.recent_projects.filter((p) => p !== path)].slice(0, 10);
  void st.save({ recent_projects: next });
}

export function isAudioPath(p: string): boolean {
  const ext = p.split(".").pop()?.toLowerCase() ?? "";
  return MEDIA_EXTENSIONS.includes(ext);
}

const isProject = (p: string): boolean => p.endsWith(".aicut.json");
/** 別的剪輯軟體的時間軸檔。fcpxml 還讀不了，但要讓匯入的視窗跟他講原因。 */
export const isTimeline = (p: string): boolean => /\.(?:xml|drt|fcpxml)$/i.test(p);
/** 拖得進來的檔。 */
export const canDrop = (p: string): boolean => isAudioPath(p) || isProject(p) || isTimeline(p);
/** 拖進來的裡面有時間軸檔：開匯入的視窗，一起拖的錄音給它找。 */
function droppedTimeline(paths: readonly string[]): boolean {
  const file = paths.find(isTimeline);
  if (file) openDialog("importTimeline", { file, files: paths.filter((p) => isAudioPath(p)) });
  return !!file;
}
const pickAudio = () => pickOpenFiles([{ name: t("音訊 / 影片"), extensions: MEDIA_EXTENSIONS }]);
const mainId = () => useProject.getState().activeMediaId;

let line: Promise<unknown> = Promise.resolve();
let ahead = 0;
/**
 * 加檔案要排隊：長的錄音一段要好一會兒，常常前一段還沒好就拖了下一段。同時跑的話兩邊都以為自己是第一個，
 * 問的視窗也會互相蓋掉。選檔案要在排隊之前（瀏覽器只准在剛按下去的時候開選檔視窗）。
 */
function inTurn<T>(run: () => Promise<T>): Promise<T> {
  if (ahead++) toast.info(t("前一個好了就接著加"));
  const mine = line.then(() => intake(run)).finally(() => ahead--);
  line = mine.catch(() => {});
  return mine;
}

/** 開檔。還沒有主要錄音時它就是主要錄音；已經有了就只進媒體清單，等人拖到時間軸的錄音區或音效區。 */
export async function openMedia(path?: string): Promise<void> {
  await openPaths(path ? [path] : await pickAudio().catch((e) => (toast.error(errMessage(e)), [])));
}

/** 他自己按的取消：不是失敗，不用講。 */
const canceled = (e: unknown) => errKind(e) === "canceled";
/** 好幾個檔裡有一個開不了：寫出是哪一個，其他的照樣開。 */
const notOpened = (p: string, e: unknown) => void (canceled(e) || sayFailed(t("{name} 沒開成：{why}", { name: p.split(/[\\/]/).pop() ?? p, why: errMessage(e) })));

/** how：已經有主要錄音時，先看是不是同一場的另一段；null = 剛問過了，直接放清單。 */
async function openOne(p: string, how: Mode | null = "open"): Promise<void> {
  if (isProject(p)) {
    await loadProject(p);
    return rememberRecent(p);
  }
  const main = mainId();
  if (main && how && (await addTake(main, { paths: [p] }, how)) !== "apart") return rememberRecent(p);
  if (await isMulti(p)) {
    // 拆好的混音才是主錄音：之前拆過、剪過，就接著剪
    if (!main && (await resume(outPaths([p]).mix))) return;
    if (await openStems([p])) return;
  }
  if (!main && (await resume(p))) return rememberRecent(p);
  await useProject.getState().openMedia(p, { activate: !main });
  rememberRecent(p);
}

/** 媒體清單裡看得到幾個：分軌拆出來的不算。 */
function listed(): number {
  const hide = new Set(Object.values(useEdits.getState().stems).flatMap((x) => x.list.map((y) => y.mediaId)));
  return useProject.getState().media.filter((m) => !hide.has(m.id)).length;
}

/** 開檔前後該說、該收尾的：只進了清單要講一聲；剛有了主要錄音，先加的音效就放進去。 */
async function opening(run: () => Promise<void>): Promise<void> {
  const main = mainId();
  const had = listed();
  try {
    await run();
  } catch (e) {
    if (!canceled(e)) sayFailed(errMessage(e));
  }
  const s = useProject.getState();
  if (main && s.activeMediaId === main && listed() > had) toast.info(t("加進媒體清單了，拖到時間軸的「錄音」或「音效」"));
  if (!main && s.activeMediaId) await placeWaiting(s.activeMediaId);
}

/** 還沒有錄音時先加的音效：全新的時間軸就一個接一個放進音效區；是以前剪過的就只進媒體清單。 */
async function placeWaiting(main: string): Promise<void> {
  const fresh = !useEdits.getState().timelines[main] && !useProject.getState().analysis[main];
  let at = 0;
  for (const p of useWaiting.getState().take()) {
    try {
      const id = await useProject.getState().openMedia(p, { activate: false });
      if (!fresh || id === main) continue;
      at = placeAt(id, at, null) ?? at;
    } catch (e) {
      notOpened(p, e);
    }
  }
}

/** 把專案裡的一個檔放到時間軸。回放好之後的結尾；放不了回 null。 */
function placeAt(id: string, at: number, to: string | null): number | null {
  const main = mainId();
  const ms = useProject.getState().media.find((m) => m.id === id)?.probe?.duration_ms ?? 0;
  if (!main) return null;
  const tl = timelineOf(main);
  const placed = planMedia(tl, { id, ms }, at, to);
  if (!placed || !commitMedia(tl, placed)) return null;
  const clip = findClip(placed.tl, placed.clip)?.clip;
  return clip ? endOf(clip) : null;
}

/** 媒體清單裡的檔改當主要錄音。每份錄音的剪輯各自留著，換回來還在。 */
export const makeMain = (id: string): Promise<void> => opening(async () => useProject.getState().setActive(id));

/** 「接下一段錄音」：同一場的另一段接到主要錄音上。看不出來就問，不會默默放進清單。 */
export async function addNextTake(): Promise<void> {
  const list = await pickAudio().catch((e) => (toast.error(errMessage(e)), []));
  if (list.length) await inTurn(() => opening(() => (list.length === 1 ? openOne(list[0], "next") : openSeveral(list, "next"))));
}

/** 媒體清單右鍵：不猜，照他說的接在主要錄音後面或前面。 */
export async function joinMedia(id: string, side: Side): Promise<void> {
  await inTurn(async () => {
    const main = mainId();
    if (main) await joinTo(main, id, side);
  });
}

/** 時間軸上「加入錄音」「加入音效」：沒給檔案就讓人選。已經有錄音時放在播放線的位置。 */
export async function addTo(zone: Zone, paths?: readonly string[]): Promise<void> {
  if (paths && droppedTimeline(paths)) return;
  const list = paths ?? (await pickAudio().catch((e) => (toast.error(errMessage(e)), [])));
  if (list.length) await inTurn(() => putIn(zone, list, !paths));
}

async function putIn(zone: Zone, list: readonly string[], chosen: boolean): Promise<void> {
  if (!mainId() && (zone === "voice" || list.some(isProject))) {
    const inList = useProject.getState().media.find((m) => list.length === 1 && m.path === list[0]);
    if (!inList) return openAll([...list]);
    return makeMain(inList.id);
  }
  const main = mainId();
  if (!main) return useWaiting.getState().add(list);
  const from = heardMs();
  let at = from;
  const files = list.filter((x) => !isProject(x));
  for (const p of files) {
    try {
      // 從清單右鍵來的（已經在專案裡）是他自己選的，不問
      if (zone === "voice" && !useProject.getState().media.some((m) => m.path === p) && (await addVoice(main, p))) continue;
      at = placeAt(await useProject.getState().openMedia(p, { activate: false }), at, zone === "voice" ? NEW_VOICE : null) ?? at;
    } catch (e) {
      notOpened(p, e);
    }
  }
  // 用選檔視窗加的（拖進來的自己看得到放在哪）：畫面可能正好捲在別的地方，講清楚放在哪
  if (chosen && files.length === 1 && at > from && from >= 500) sayPlaced(from);
}

/** 新加進錄音區的檔是不是同一場的另一段、另一支麥克風：是的話在這裡處理完，回 true。 */
async function addVoice(main: string, p: string): Promise<boolean> {
  const source = (await isMulti(p)) ? { paths: [p] } : { id: await useProject.getState().openMedia(p, { activate: false }) };
  return (await addTake(main, source, "place")) !== "apart";
}

/** 剛放好、還選著的那一段在播放線上；要放開頭的按一下就過去。 */
function sayPlaced(at: number): void {
  const main = mainId();
  const [id] = useTimeline.getState().clips;
  if (!main || !id) return;
  const toFront = () => {
    if (mainId() !== main) return;
    const f = findClip(timelineOf(main), id);
    if (f && editTimeline(main, "移動片段", (tl) => moveClips(tl, [id], id, { track: f.track.id, startMs: 0 }).tl, false)) {
      useTimeline.getState().setClips([id]);
      seek(0);
    }
  };
  toast.info(t("放在播放線 {at}", { at: formatMs(at, { millis: false }) }), { label: t("移到開頭"), onClick: toFront });
}

/** 一次進來好幾個檔（拖進來的）：跟在「開啟音檔」裡一次選好幾個一樣。 */
export async function openPaths(paths: string[]): Promise<void> {
  if (droppedTimeline(paths)) return;
  if (paths.length) await inTurn(() => openAll(paths));
}
async function openAll(paths: string[]): Promise<void> {
  await leaveFirst();
  await opening(() => (paths.length === 1 ? openOne(paths[0]) : openSeveral(paths)));
}

/**
 * 匯入時間軸檔用：這幾個錄音照給的順序接成一份，當主要錄音開。手上開著別的就先存好、另外開一份。
 * fresh：不要接著以前剪的那一份。回主要錄音的代號；中途取消、沒開成回 null。
 */
export function openRecording(paths: readonly string[], fresh = false): Promise<string | null> {
  return inTurn(async () => {
    await leaveFirst();
    if (mainId()) await newProject();
    if (mainId()) return null; // 手上那份存不起來：不蓋掉它
    await opening(async () => {
      const list = [...paths];
      const multi = (await Promise.all(list.map(isMulti))).every(Boolean);
      if (multi && !fresh && (await resume(outPaths(list).mix))) return;
      if (multi && (await openStems(list))) return;
      const one = list.length > 1 ? await mergePlain(list) : list[0];
      if (!fresh && (await resume(one))) return rememberRecent(one);
      await useProject.getState().openMedia(one, { activate: true });
      rememberRecent(one);
    });
    return mainId();
  });
}

/** 瀏覽器版會自動暫存：同一個音檔剪過就接著剪，不要從頭來。 */
async function resume(p: string): Promise<boolean> {
  if (!isWeb() || useProject.getState().media.length) return false;
  const earlier = await earlierProject(p).catch(() => null);
  if (!earlier) return false;
  await loadProject(earlier);
  return true;
}

/** 錄音機的多聲道檔（混音之外還有每支麥克風）。 */
async function isMulti(p: string): Promise<boolean> {
  return ((await api.mediaProbe(p)).audio?.channels ?? 0) >= MULTI;
}

/** 當成分軌錄音開。開不了（後端還是舊的、不是 WAV）回 false，照一般的音檔開。 */
async function openStems(paths: string[]): Promise<boolean> {
  try {
    const id = await openMulti(paths, !mainId());
    if (id) rememberRecent(useProject.getState().media.find((m) => m.id === id)?.path ?? paths[0]);
    return true;
  } catch (e) {
    const why = errMessage(e);
    // 舊版後端沒有這個指令：不吵，照舊開
    if (!/not found|stems_/i.test(why)) sayFailed(why, "split");
    return false;
  }
}

/** 同一場錄音切開的好幾個檔當主要錄音開。都處理完回 true；要一個一個開回 false。 */
async function openBatch(b: Batch): Promise<boolean> {
  const ok = await askBatch(b);
  if (!ok) return ok === null;
  if (b.multi) {
    if (await resume(outPaths(b.paths).mix)) return true;
    if (!(await openStems(b.paths))) return false;
  } else await openOne(await mergePlain(b.paths));
  const path = useProject.getState().media.find((m) => m.id === mainId())?.path;
  if (!path) return true;
  if (b.missing.length) useTakes.setState({ gap: { path, parts: b.paths.length, missing: b.missing } });
  else if (b.sure) {
    const [main, steps] = [mainId(), useEdits.getState().past.length];
    // 開出來就是接好的，沒有上一步可以復原：給一顆「分開放」
    const apart = () => (mainId() === main && useEdits.getState().past.length === steps ? void inTurn(() => openApart(b.paths)) : toast.info(t("已經開始剪了，要分開的話開一份新專案再加")));
    toast.success(saySame(b.paths.length), { label: t("分開放"), onClick: apart });
  }
  return true;
}

/** 從頭來，一個一個開，不接。 */
async function openApart(paths: readonly string[]): Promise<void> {
  await newProject();
  await opening(async () => {
    for (const p of paths) await openOne(p, null).catch((e) => notOpened(p, e));
  });
}

/** 一次選了好幾個：是同一場錄音切開的就接成一份，不然一個一個開；還沒有主要錄音時，最長的那個就是。 */
async function openSeveral(paths: string[], how: Mode = "open"): Promise<void> {
  const long = new Map<string, number>();
  const multi = new Set<string>();
  await Promise.all(
    paths.map(async (p) => {
      if (isProject(p)) return void long.set(p, Infinity);
      try {
        const info = await api.mediaProbe(p);
        long.set(p, info.duration_ms);
        if ((info.audio?.channels ?? 0) >= MULTI) multi.add(p);
      } catch (e) {
        notOpened(p, e);
      }
    }),
  );
  let good = paths.filter((p) => long.has(p));
  if (good.length < 2) return good.length ? openOne(good[0], how) : undefined;
  const main = mainId();
  const each = async (list: readonly string[], ask: Mode | null) => {
    for (const p of list) if (!useIntake.getState().stopped) await openOne(p, ask).catch((e) => notOpened(p, e));
  };
  if (good.some(isProject)) return each([...good].sort((a, b) => long.get(b)! - long.get(a)!), how);
  const batch = await batchOf(good).catch(() => null);
  if (main) {
    // 都是同一台錄音機的多聲道檔、一段沒少：整批一次接，不用接好幾次
    if (batch?.multi && !batch.missing.length && batch.paths.length > 1) {
      if ((await addTake(main, { paths: batch.paths }, how)) === "apart") await each(batch.paths, null);
      return each(batch.rest, how);
    }
    return each(await nearFirst(main, good), how);
  }
  let ask: Mode | null = how;
  if (batch) {
    if (await openBatch(batch)) good = batch.rest;
    else ask = null;
    if (!mainId() && good === batch.rest) return;
  } else if (good.every((p) => multi.has(p))) {
    const list = byName(good);
    if (await resume(outPaths(list).mix)) return;
    if (!(await uiConfirm(t("這 {n} 個檔會照檔名接成一份錄音。", { n: list.length }), { title: t("分軌錄音"), confirmText: t("接起來") }))) return;
    if (await openStems(list)) return;
  }
  if (!good.length) return;
  const first = mainId() ? null : good.reduce((a, b) => (long.get(b)! > long.get(a)! ? b : a));
  await each(first ? [first, ...good.filter((x) => x !== first)] : good, ask);
}

/** 幫現在這份主錄音加上分軌（每支麥克風各一條）。 */
export async function addStems(): Promise<void> {
  const id = useProject.getState().activeMediaId;
  if (!id) return;
  try {
    await attachStems(id);
  } catch (e) {
    const why = errMessage(e);
    sayFailed(/not found|stems_/i.test(why) ? t("這個功能要先換上新版的程式") : why);
  }
}

/** 手上這份還沒寫進檔案的修改先寫進去（自動儲存有 2 秒的延遲）。 */
export async function flushProject(): Promise<void> {
  const s = useProject.getState();
  if (s.dirty && s.path) await s.saveTo(s.path, enrichAnalysis);
}

export async function loadProject(path: string): Promise<void> {
  await leaveFirst();
  const cur = useProject.getState();
  if (cur.path === path) return; // 已經開著
  await flushProject();
  await readProject(path);
}

async function readProject(path: string): Promise<void> {
  // 逐字稿與剪輯依媒體 id 存在各自的 store。同一個音檔的另一份專案如果不先清掉，
  // 畫面會留著舊的剪輯，兩秒後的自動儲存就把它寫進剛打開的這個檔。
  await useProject.getState().loadFrom(path, (f) => {
    for (const m of f.media) {
      useTranscript.getState().setTranscript(m.id, null);
      useEdits.getState().clear(m.id);
      useJournal.getState().clear(m.id);
      useNoisePrint.getState().load(m.id, null);
      useOutline.getState().load(m.id, null, null);
      usePublish.getState().load(m.id, undefined);
    }
  });
  // 同一個錄音（回到舊版本、開它的另一份專案）畫面看不出換過了，要自己把剪輯放回來，
  // 不然下一次自動儲存會把檔案裡的剪輯清空
  const id = useProject.getState().activeMediaId;
  if (id) await restoreAnalysis(id);
  void askStudio(); // 在工作台改完，隔天才回來剪
}

/** 回到某個舊版本。現在的樣子後端會先留一份，換錯了還能換回來。 */
export async function restoreVersion(name: string): Promise<boolean> {
  const idle = needsIdle();
  if (!idle.ok) {
    toast.error(t(idle.why));
    return false;
  }
  if (useChat.getState().running) {
    toast.error(t("AI 還在回，等它說完"));
    return false;
  }
  try {
    await flushProject();
    const { path, media } = useProject.getState();
    if (!path || !media[0]) return false;
    await api.projectVersionRestore(path, media[0].id, name);
    await readProject(path);
    return true;
  } catch (e) {
    toast.error(errMessage(e));
    return false;
  }
}

/** 瀏覽器版：一般分頁與獨立視窗互換。 */
export async function switchWebWindow(): Promise<void> {
  try {
    if (!(await switchWindow(flushProject))) toast.error(t("還沒存好，請再按一次"));
  } catch (e) {
    toast.error(errMessage(e));
  }
}

/** 講過、他說照樣上架的那幾段：同一段不再問。 */
const toldWordless = new Set<string>();

/** 接上的那一段還沒辨識，文案會少掉它：上架之前講一次。false = 先不上架。新分頁一開就蓋住這一頁，所以要在開之前講。 */
async function wordsReady(): Promise<boolean> {
  const media = selectActiveMedia(useProject.getState());
  if (!media) return true;
  const { id } = media;
  const pending = useTranscript.getState().byMedia[id]?.sentences.length ? pendingOf(id) : [];
  const bare = pending.length ? missingWords(derivedOf(id), pending, publishOf(id).output?.range) : null;
  const key = JSON.stringify([id, pending]);
  if (!bare || toldWordless.has(key)) return true;
  const go = await uiPick(
    t(bare.title, bare.vars),
    [
      { id: "words", label: t(media.analysis === "analyzing" ? "等辨識完" : "去辨識"), hint: t("辨識完再按一次上架"), icon: ScanText },
      { id: "go", label: t("照樣上架"), hint: t("標題、簡介、章節不會寫到這一段"), icon: PublishIcon },
    ],
    { best: "words" },
  );
  if (go === "words") void recognizeRest();
  if (go !== "go") return false;
  toldWordless.add(key);
  return true;
}

/** 連接了網頁版的工作台，就把這一集帶過去那邊做（這一頁不用停）。沒連接、連不上就開剪輯台自己的上架台：另一個分頁，這一頁會先停住，從上架台按「剪輯台」或在這一頁按「回來剪輯」就接回來。 */
export async function openPublish(): Promise<void> {
  if (practicing()) return void toast.info(t("這是練習用的，先離開練習場"));
  if (!(await wordsReady())) return;
  const { done, tab } = await sendToStudio(selectActiveMedia(useProject.getState())?.id ?? null);
  if (done) return;
  // 這一頁一交棒，跑到一半的工作就沒有地方收結果了
  const idle = needsIdle();
  if (!idle.ok) {
    tab?.close();
    return void toast.error(t(idle.why));
  }
  try {
    const r = await openPublishPage(flushProject, tab);
    if (r === "blocked") toast.error(t("瀏覽器擋住了新分頁。請允許這個網站開新分頁，再按一次。"));
    else if (r === "unsaved") toast.error(t("還沒存好，請再按一次"));
  } catch (e) {
    toast.error(errMessage(e));
  }
}

export async function newProject(): Promise<void> {
  try {
    await leaveFirst();
    await flushProject();
    useWaiting.getState().take();
    useProject.getState().newProject();
  } catch (e) {
    toast.error(errMessage(e));
  }
}

/** 存在錄音旁邊，不問。已經有同名的檔、或那裡寫不進去就回 false，改成問放哪裡。 */
async function saveBeside(dir: string, name: string): Promise<boolean> {
  try {
    const [taken] = await api.pathsExist([dir + name]);
    if (taken !== false) return false;
    await useProject.getState().saveTo(dir + name, enrichAnalysis);
  } catch {
    return false;
  }
  rememberRecent(dir + name);
  toast.success(t("已存到錄音旁邊：{name}", { name }));
  return true;
}

export async function saveProject(opts?: { as?: boolean }): Promise<void> {
  if (practicing()) return void toast.info(t("練習場的不用存"));
  const st = useProject.getState();
  try {
    // 暫存檔不算使用者存的檔：第一次按存檔直接放在錄音旁邊
    let target = opts?.as || isDraftPath(st.path) ? null : st.path;
    if (!target) {
      const media = selectActiveMedia(st);
      const name = defaultProjectFileName(media?.name ?? null, st.name);
      const dir = media?.path.match(/^.*[\\/]/)?.[0] ?? "";
      if (!opts?.as && dir && (await saveBeside(dir, name))) return;
      target = await pickSaveFile(dir + name, [{ name: t("AI Podcast Cut 專案"), extensions: ["json"] }]);
      if (!target) return;
    }
    await st.saveTo(target, enrichAnalysis);
    rememberRecent(target);
    toast.success(t("已儲存"));
  } catch (e) {
    toast.error(errMessage(e));
  }
}

export function openSettings(focus: SettingsFocus = null): void {
  openDialog("settings", { focus });
}

/** 所有「分析」入口共用的前置檢查：缺 ffmpeg 就不動手，直接帶到該設定欄位。 */
export function analyzeWithPreflight(mediaId?: string, opts: AnalyzeOptions = {}): void {
  const id = mediaId ?? useProject.getState().activeMediaId;
  if (!id) return;
  const st = useSettings.getState();
  if (st.ffmpeg && !st.ffmpeg.found) {
    toast.error(t("找不到 ffmpeg，先到設定指定路徑"));
    openSettings("ffmpeg");
    return;
  }
  void runAnalyze(id, opts).catch(() => {});
}

/** 章節是照句子編號記的，換了逐字稿就要重分；先講，免得白等一次。 */
const chaptersNote = (mediaId: string) => (outlineOf(mediaId) ? t("章節會重新分析。") : "");

/** 只辨識接上的、還沒有逐字稿的那一段。 */
export async function recognizeRest(): Promise<void> {
  const id = mainId();
  const { ffmpeg } = useSettings.getState();
  if (!id) return;
  if (ffmpeg && !ffmpeg.found) return analyzeWithPreflight(id);
  await fillTranscript(id);
}

/** 選單的「語音辨識」。已經有逐字稿的話，問過才重來一次。 */
export async function recognize(): Promise<void> {
  const media = selectActiveMedia(useProject.getState());
  if (!media) return;
  if (media.analysis !== "ready") return analyzeWithPreflight(media.id);
  // 後來接上的那一段還沒有逐字稿：只補那一段
  if (pendingOf(media.id).length) return recognizeRest();
  await useSpeech.getState().refresh();
  const model = activeModel(useSpeech.getState().models);
  const ok = await uiConfirm(t("用 {model} 重新辨識？現在的逐字稿會換掉，剪好的地方不變。", { model: model?.name ?? "" }) + chaptersNote(media.id));
  if (ok) analyzeWithPreflight(media.id, { forceTranscribe: true });
}

/** 匯入現成的逐字稿（SRT / VTT），取代「重新辨識」那一步。 */
export async function importTranscript(): Promise<void> {
  const media = selectActiveMedia(useProject.getState());
  if (!media) return;
  const p = await pickOpenFile([{ name: t("字幕檔（SRT / VTT）"), extensions: ["srt", "vtt"] }]);
  if (!p) return;
  if (media.analysis === "ready" && !(await uiConfirm(t("這一集已經有逐字稿，要換成匯入的這一份嗎？") + chaptersNote(media.id)))) return;
  analyzeWithPreflight(media.id, { subtitlePath: p });
}

export { openRender } from "./openRender";

export function restoreWithToast(): void {
  const lane = !!useTimeline.getState().lane;
  if (!restoreSelected()) toast.info(t(lane ? "這一段沒有改過" : "這裡沒有剪掉的東西"));
}

/**
 * 分軌拆開來修。拆開之後 Delete、R、點和拖的意思都跟平常不一樣，所以打開前先講清楚（可以勾「下次不用再提醒」）；
 * 連回去不用問。
 */
export async function toggleUnlinkLanes(): Promise<void> {
  if (useTimeline.getState().unlinked) return useTimeline.getState().toggleUnlinked();
  const lines = [
    t("拆開之後，這幾件事跟平常不一樣："),
    `・${t("在混音或某支麥克風上點、拖：選到的只有那一條（平常是整個片段）")}`,
    `・${t("Delete：只讓那一條在那裡沒聲音，片段還在、後面不會補上來（平常是剪掉）")}`,
    `・${t("R：那一段回到沒改過（平常是把剪掉的放回來）")}`,
    `・${t("片段不能用拖的搬位置")}`,
    `・${t("第一次改某支麥克風，會自動改成聽各支麥克風（聽混音的話聽不出差別）")}`,
    "",
    t("照舊的：切一刀、拉片段的邊緣、逐字稿刪字，都還是每一條一起。"),
    t("要剪掉整段：按著 Ctrl 點片段再按 Delete，或再按一次 U 連回去。改過的會留著。"),
  ];
  const ok = await uiConfirm(keysInText(lines.join("\n")), { title: t("分軌拆開來修"), confirmText: t("拆開"), skipKey: "aicut:unlinkHint" });
  if (ok && !useTimeline.getState().unlinked) useTimeline.getState().toggleUnlinked();
}

// ---- 播放線 ----

export function shuttle(key: "J" | "K" | "L", opts: { slow: boolean }): void {
  const { shuttle: now, playing, rate } = usePlayback.getState();
  // 一般播放中按 L 是再快一格，不是從頭開始算
  setShuttle(nextShuttle(playing && !now.dir ? { dir: 1, rate } : now, key, opts));
}

export const nudge = (ms: number): void => seekBy(ms);

export const markIn = (): void => void useTimeline.getState().markIn(heardMs());
export const markOut = (): void => void useTimeline.getState().markOut(heardMs());

export function gotoIn(): void {
  const ms = useTimeline.getState().markInMs ?? activeRange()?.startMs;
  if (ms !== undefined) seek(ms);
}

export function gotoOut(): void {
  const ms = useTimeline.getState().markOutMs ?? activeRange()?.endMs;
  if (ms !== undefined) seek(ms);
}

/** 切在播放線正下方，不吸附：線畫在哪裡就切在哪裡。 */
export function bladeWithToast(): void {
  if (!splitAtPlayhead()) toast.info(onSeam() ? t("這裡已經切開了") : t("這裡切不了"));
}

export function cutToEditPointWithToast(side: "before" | "after"): void {
  if (!trimToPlayhead(side)) toast.info(t("這一側沒有東西可以剪"));
}

export function openPath(path: string): void {
  void api.openPath(path).catch((e) => toast.error(errMessage(e)));
}
