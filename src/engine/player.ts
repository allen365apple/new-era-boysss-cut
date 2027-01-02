// 最後更新：2027-01-02 15:41（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：邊拉音量邊聽得到；只改音量時聲音不中斷
// 播放器：直接播時間軸上的片段，剪完馬上聽得到。畫面、快捷鍵都從這裡控制播放。
//
// 主執行緒把接下來半秒混好送給音訊執行緒（worklet.ts），它照順序放、回報放到哪裡。
// 改了剪輯、跳位置、換速度都是同一件事：從現在的位置重新送一輪。
import { errMessage } from "../api";
import { t } from "../i18n";
import { nextGrain, IDLE_SKIM } from "../preview/skim";
import { SHUTTLE_STOPPED, type ShuttleState } from "../preview/shuttle";
import { subscribeTick, TICK_PRIORITY } from "../preview/ticker";
import { useEdits } from "../store/edits";
import { usePlayback } from "../store/playback";
import { useProject } from "../store/project";
import { useTranscript } from "../store/transcript";
import { derivedOf, timelineOf } from "../tracks/current";
import { toOut } from "../tracks/derive";
import { durationOf, type Timeline } from "../tracks/model";
import { remap } from "../tracks/ops";
import { installSound, rackFor } from "../sound/live";
import { feedFrom, Rack, type RackSettings, type Reading } from "../sound/rack";
import { toast } from "../ui";
import { BLOCK, Feeder } from "./feed";
import { mixFor } from "./input";
import { FRAMES_PER_MS, onlyLevels, SR, type MixClip } from "./mix";
import { onFx, preloadFx, readFx } from "./fx";
import { useSolo } from "../store/solo";
import { useSound } from "../store/sound";
import { useTrial, type Trial } from "../store/trial";
import { onPcm, preparePcm, readPcm } from "./pcm";
import { renderMix } from "./render";
import workletUrl from "./worklet?worker&url";
import type { Block, FromWorklet, ToWorklet } from "./worklet";

/** 先送這麼多聲音在前面：主執行緒忙一下也不會斷音。 */
const AHEAD = SR / 2;
/** 先把後面幾秒讀進記憶體。 */
const PRELOAD_MS = 8000;
/** 換聲音設定時，從這麼久之後開始換：剛好夠把新的算好送過去。 */
const SWAP_AHEAD = SR * 0.12;
/** 拖滑桿時最多多久換一次。 */
const TUNE_MS = 90;
/** 停這麼久沒播就讓聲音裝置休息。 */
const IDLE_MS = 10_000;

const state = usePlayback.getState;
const active = () => useProject.getState().activeMediaId;

let ctx: AudioContext | null = null;
let node: AudioWorkletNode | null = null;
let ear: AnalyserNode | null = null;
let idle: ReturnType<typeof setTimeout> | undefined;

let tl: Timeline | null = null;
let clips: MixClip[] = [];

/** 第幾輪。重新送就加一，舊的回報不理。 */
let gen = 0;
let feeder: Feeder | null = null;
/** 上一個處理器：換過去之前的讀數還要看它。 */
let before: Rack | null = null;
/** 這一輪從成品的第幾格開始。 */
let origin = 0;
let sent = 0;
let played = 0;
/** 最近一次回報：那一刻放到成品的第幾格。time null = 停在那裡等聲音。 */
let anchor: { at: number; time: number | null; step: number } = { at: 0, time: null, step: 1 };
let onEnd: (() => void) | null = null;
let unTick: (() => void) | null = null;
let loadedTo = 0;

// ---- 聲音裝置 ----

async function open(): Promise<void> {
  if (ctx) return;
  const c = new AudioContext({ sampleRate: SR, latencyHint: "interactive" });
  ctx = c;
  try {
    await c.audioWorklet.addModule(workletUrl);
  } catch (e) {
    ctx = null;
    void c.close();
    throw e;
  }
  node = new AudioWorkletNode(c, "aicut-player", { numberOfInputs: 0, outputChannelCount: [2] });
  node.port.onmessage = (e: MessageEvent<FromWorklet>) => heard(e.data);
  node.connect(c.destination);
  ear = c.createAnalyser();
  ear.fftSize = 4096;
  node.connect(ear);
}

let opening: Promise<void> | null = null;
/** 準備好聲音裝置。要在使用者按了什麼的當下叫，瀏覽器才准出聲。 */
function wake(): Promise<void> {
  clearTimeout(idle);
  opening ??= open().catch((e) => {
    opening = null;
    throw e;
  });
  void ctx?.resume();
  return opening;
}

function rest(): void {
  clearTimeout(idle);
  idle = setTimeout(() => void (state().playing || ctx?.suspend()), IDLE_MS);
}

const post = (m: ToWorklet) => node?.port.postMessage(m, m.type === "stop" ? [] : m.blocks.flatMap((b) => (b.l.byteLength === b.l.buffer.byteLength ? [b.l.buffer, b.r.buffer] : [])));

function heard(m: FromWorklet): void {
  if (m.gen !== gen || !state().playing) return;
  if (m.type === "at") {
    anchor = { at: m.at, time: m.time, step: anchor.step };
    played = m.played;
    pump("push");
  } else if (m.type === "dry") anchor = { at: feeder?.pos ?? anchor.at, time: null, step: anchor.step };
  else finish();
}

/** 喇叭現在放到 AudioContext 的哪一刻。 */
function clock(): number {
  if (!ctx) return 0;
  const ts = ctx.getOutputTimestamp?.();
  if (ts?.contextTime && ts.performanceTime) return ts.contextTime + Math.min(0.1, (performance.now() - ts.performanceTime) / 1000);
  return ctx.currentTime - (ctx.outputLatency || 0);
}

/** 現在聽到成品的第幾毫秒。 */
export function heardMs(): number {
  if (!state().playing) return state().outMs;
  const { at, time, step } = anchor;
  const frames = time === null ? at : at + Math.max(-0.05, clock() - time) * SR * step;
  const end = feeder?.pos ?? frames;
  return Math.max(0, (step > 0 ? Math.min(frames, end) : Math.max(frames, end)) / FRAMES_PER_MS);
}

// ---- 送聲音 ----

function pump(type: "push" | "restart"): void {
  const f = feeder;
  if (!f) return;
  const blocks: Block[] = [];
  while (sent - played < AHEAD) {
    const b = f.next();
    if (!b) break;
    blocks.push(b);
    sent += b.l.length;
  }
  if (type === "restart" || blocks.length) post({ type, gen, blocks, last: f.done });
  if (f.dir > 0 && loadedTo - f.pos < (PRELOAD_MS / 2) * FRAMES_PER_MS) warm(f.pos, f.rate);
}

/** 把成品 from 之後幾秒會用到的聲音先讀進來；聲音處理要暖身，前面也要一點。 */
function warm(at: number, rate = 1): void {
  const from = feedFrom(at);
  const to = at + PRELOAD_MS * FRAMES_PER_MS * Math.max(1, rate);
  for (const c of clips) {
    if (c.out >= to) break;
    if (c.out + c.len <= from) continue;
    preloadFx(c.path, c.src + Math.max(0, from - c.out), c.src + Math.min(c.len, to - c.out));
  }
  loadedTo = to;
}

const endFrame = () => (tl ? durationOf(tl) * FRAMES_PER_MS : 0);

/** 換一個來源；舊的處理器收掉。 */
function feed(next: Feeder | null): void {
  before = feeder?.rack ?? null;
  before?.close();
  feeder = next;
}

function rack(from: number): Rack | null {
  const id = active();
  const s: RackSettings | null = id ? rackFor(id) : null;
  return s && new Rack(s, from);
}

let tuning: ReturnType<typeof setTimeout> | undefined;
let tuned = -Infinity;
/** 聲音設定變了：位置不動，從前面一點點的地方換成新的，聽不出接縫。 */
function retune(): void {
  clearTimeout(tuning);
  const wait = tuned + TUNE_MS - performance.now();
  if (wait > 0) {
    tuning = setTimeout(retune, wait);
    return;
  }
  const old = feeder;
  if (!state().playing || !old || old.dir < 0) return;
  tuned = performance.now();
  const at = Math.ceil((played + SWAP_AHEAD) / BLOCK) * BLOCK;
  // 還沒送出那麼多（剛開始播、或聲音還在讀）：整輪重來
  if (at >= sent) return start(heardMs());
  const from = Math.round(origin + at * old.rate);
  const next = new Feeder(clips, from, old.stop, old.rate, 1, readFx, rack(from));
  const first = next.next();
  if (!first) {
    // 要用到的聲音還沒讀進來，舊的先繼續播
    next.rack?.close();
    if (!next.done) tuning = setTimeout(retune, TUNE_MS);
    return;
  }
  feed(next);
  const blocks = [first];
  sent = at + first.l.length;
  while (sent - played < AHEAD) {
    const b = next.next();
    if (!b) break;
    blocks.push(b);
    sent += b.l.length;
  }
  post({ type: "swap", gen, from: at, blocks, last: next.done });
}

/** 現在聽到的聲音的讀數（響度、壓縮量）。沒在播、或沒有處理就 null。 */
export function heardLevels(): Reading | null {
  if (!state().playing) return null;
  const at = heardMs() * FRAMES_PER_MS;
  return feeder?.rack?.at(at) ?? before?.at(at) ?? null;
}

/** 現在聽到的聲音的頻譜（dB），每格 SR / 4096 Hz。沒在播回 false。 */
export function heardSpectrum(out: Float32Array<ArrayBuffer>): boolean {
  if (!state().playing || !ear) return false;
  ear.getFloatFrequencyData(out);
  return true;
}

/** 從成品的 fromMs 開始播（正在播就直接換過去）。 */
function start(fromMs: number): void {
  const { shuttle, rate, preview } = state();
  const dir = shuttle.dir < 0 ? -1 : 1;
  const speed = shuttle.dir ? shuttle.rate : rate;
  const from = Math.round(fromMs * FRAMES_PER_MS);
  const stop = dir < 0 ? 0 : preview ? Math.min(endFrame(), Math.round(preview.endMs * FRAMES_PER_MS)) : endFrame();
  if ((stop - from) * dir <= 0) return finish();
  gen++;
  sent = 0;
  played = 0;
  loadedTo = 0;
  origin = from;
  feed(new Feeder(clips, from, stop, speed, dir, readFx, dir > 0 ? rack(from) : null));
  anchor = { at: from, time: null, step: speed * dir };
  usePlayback.setState({ playing: true });
  state().setAt(fromMs);
  unTick ??= subscribeTick(() => state().setAt(heardMs()), TICK_PRIORITY.store);
  const g = gen;
  void wake().then(
    () => g === gen && state().playing && pump("restart"),
    (e) => {
      halt();
      toast.error(t("聲音放不出來：{e}", { e: errMessage(e) }));
    },
  );
}

/** 停在現在聽到的地方。 */
function halt(at = heardMs()): void {
  onEnd = null;
  clearTimeout(tuning);
  feed(null);
  unTick?.();
  unTick = null;
  if (!state().playing) return;
  gen++;
  post({ type: "stop", gen });
  usePlayback.setState({ playing: false, preview: null, shuttle: SHUTTLE_STOPPED });
  state().setAt(at);
  rest();
}

/** 播到底了。 */
function finish(): void {
  const { shuttle, preview } = state();
  const cb = onEnd;
  halt(shuttle.dir < 0 ? 0 : Math.min(preview?.endMs ?? Infinity, endFrame() / FRAMES_PER_MS));
  cb?.();
}

// ---- 給畫面與快捷鍵用 ----

export const isPlaying = () => state().playing;

/** 播放／暫停：永遠從播放線開始；已經在結尾就從頭播。 */
export function togglePlayback(): void {
  if (state().playing) return halt();
  if (!active()) return;
  usePlayback.setState({ shuttle: SHUTTLE_STOPPED });
  start(state().outMs >= endFrame() / FRAMES_PER_MS - 1 ? 0 : state().outMs);
}

export const pause = (): void => halt();

const jumped = () => usePlayback.setState((s) => ({ jumps: s.jumps + 1 }));

/** 播放線移到成品的 outMs；正在播就從那裡接著播。 */
export function seek(outMs: number): void {
  const at = Math.max(0, Math.min(endFrame() / FRAMES_PER_MS, outMs));
  jumped();
  if (state().playing) {
    onEnd = null;
    usePlayback.setState({ preview: null });
    return start(at);
  }
  state().setAt(at);
  warm(at * FRAMES_PER_MS);
}

/** 播放線移到主錄音的某個時間（逐字稿、章節點下去）。 */
export function seekSrc(srcMs: number): void {
  const id = active();
  if (id) seek(toOut(derivedOf(id), srcMs));
}

export const seekBy = (deltaMs: number): void => seek(heardMs() + deltaMs);

/** 只播成品的一段。播到底才會叫 onEnd，中途停下來不算。 */
export function playRange(startMs: number, endMs: number, end?: () => void): void {
  if (!active() || endMs <= startMs) return;
  jumped();
  onEnd = null;
  usePlayback.setState({ preview: { startMs, endMs }, shuttle: SHUTTLE_STOPPED });
  start(Math.max(0, startMs));
  onEnd = end ?? null;
}

/** 聽播放線前後各 2 秒，播完回到原位。 */
export function playAround(aroundMs = 2000): void {
  const at = heardMs();
  playRange(Math.max(0, at - aroundMs), at + aroundMs, () => seek(at));
}

/** J / K / L。 */
export function setShuttle(s: ShuttleState): void {
  if (!s.dir) return halt();
  if (!active()) return;
  const at = heardMs();
  onEnd = null;
  usePlayback.setState({ shuttle: s, preview: null });
  start(s.dir > 0 && at >= endFrame() / FRAMES_PER_MS - 1 ? 0 : at);
}

export function setRate(rate: number): void {
  const at = heardMs();
  usePlayback.setState({ rate });
  if (state().playing && !state().shuttle.dir) start(at);
}

let skim = IDLE_SKIM;
/** 滑鼠滑過時間軸時放一小段出來聽。 */
export function scrub(outMs: number): void {
  if (state().playing || !tl) return;
  const g = nextGrain(skim, outMs, performance.now(), durationOf(tl));
  if (!g) return;
  skim = g.state;
  const from = Math.round(g.grain.startMs * FRAMES_PER_MS);
  const n = Math.round((g.grain.endMs - g.grain.startMs) * FRAMES_PER_MS);
  const m = n > 0 ? renderMix(clips, from, n, readPcm) : null;
  if (!m) return;
  const f = Math.min(480, n >> 1);
  for (let i = 0; i < f; i++)
    for (const x of [m.l, m.r]) {
      x[i] *= i / f;
      x[n - 1 - i] *= i / f;
    }
  void wake().then(
    () => state().playing || post({ type: "restart", gen: ++gen, blocks: [{ ...m, pos: from, step: 1 }], last: true }),
    () => {},
  );
  rest();
}

// ---- 跟著剪輯更新 ----

const mixNow = (id: string, trial: Trial | null = null) => mixFor(id, { solo: !useSound.getState().asExport, trial });

/** clips 裡放的是還沒放開的音量。 */
let tried = false;
let trying: ReturnType<typeof setTimeout> | undefined;
/** 音量拉到一半：位置不動，隔一小段時間換成新的音量，邊拉邊聽得到。沒在播就不用管。 */
function tryOut(): void {
  clearTimeout(trying);
  const id = active();
  const { now } = useTrial.getState();
  const { playing } = state();
  if (!id || (now ? !playing : !tried)) return;
  const wait = tuned + TUNE_MS - performance.now();
  if (playing && wait > 0) {
    trying = setTimeout(tryOut, wait);
    return;
  }
  clips = mixNow(id, now);
  tried = !!now;
  retune();
}

function refresh(): void {
  const id = active();
  const before = tl;
  const was = clips;
  const next = id ? timelineOf(id) : null;
  const at = heardMs();
  tl = next;
  clips = id ? mixNow(id) : [];
  tried = false;
  clearTimeout(trying);
  if (!next) return;
  const same = before === next || !before || !useEdits.getState().follow;
  const to = Math.min(durationOf(next), same ? at : remap(before.tracks[0].clips, next.tracks[0].clips, at));
  // 只有音量變了：不用整輪重送，位置、正在聽的那一段都不動
  if (same && state().playing && feeder && feeder.dir > 0 && onlyLevels(was, clips)) return retune();
  if (state().playing && !state().preview) start(to);
  else {
    halt();
    state().setAt(to);
    warm(to * FRAMES_PER_MS);
  }
}

/** 換了音檔：停下來、回到開頭、準備聲音。 */
function load(): void {
  halt();
  tl = null;
  refresh();
  state().setAt(0);
  const m = useProject.getState().media.find((x) => x.id === active());
  if (!m) return void usePlayback.setState({ preparing: false });
  const slow = setTimeout(() => usePlayback.setState({ preparing: true }), 400);
  void preparePcm(m.path)
    .then(() => warm(0))
    .catch((e) => toast.error(t("讀不到聲音：{e}", { e: errMessage(e) })))
    .finally(() => {
      clearTimeout(slow);
      if (active() === m.id) usePlayback.setState({ preparing: false });
    });
}

export function installPlayer(): () => void {
  let failedAt = -Infinity;
  let fxFailedAt = -Infinity;
  onFx(
    () => state().playing && pump("push"),
    (e) => {
      if (performance.now() - fxFailedAt > 5000) toast.error(t("效果算不出來，這一段先播原本的聲音：{e}", { e }));
      fxFailedAt = performance.now();
    },
  );
  onPcm(
    () => state().playing && pump("push"),
    (e) => {
      halt();
      if (performance.now() - failedAt > 5000) toast.error(t("讀不到聲音：{e}", { e: errMessage(e) }));
      failedAt = performance.now();
    },
  );
  load();
  const uns = [
    installSound(retune),
    useProject.subscribe((s, p) => {
      if (s.activeMediaId !== p.activeMediaId) load();
      else if (s.media !== p.media && s.media.some((m) => m.path !== p.media.find((x) => x.id === m.id)?.path || m.probe !== p.media.find((x) => x.id === m.id)?.probe)) refresh();
    }),
    useEdits.subscribe((s, p) => {
      const id = active();
      if (id && (s.timelines[id] !== p.timelines[id] || s.stems[id] !== p.stems[id])) refresh();
      // 加了、拿掉效果：正在播就從現在的位置重來（已經送出去的是舊的），沒在播就先把這附近算好
      else if (id && s.effects[id] !== p.effects[id]) {
        const at = heardMs();
        if (!state().playing) warm(at * FRAMES_PER_MS);
        else if (!state().preview) start(at);
      }
    }),
    useTrial.subscribe(tryOut),
    // 獨聽換了一條
    useSolo.subscribe((s, p) => {
      const id = active();
      if (id && s.ids[id] !== p.ids[id]) refresh();
    }),
    // 輸出視窗打開、關掉：有人按著獨聽才需要換
    useSound.subscribe((s, p) => {
      const id = active();
      if (id && !s.asExport !== !p.asExport && useSolo.getState().ids[id]?.length) refresh();
    }),
    // 逐字稿到了才知道哪裡有人說話
    useTranscript.subscribe((s, p) => {
      const id = active();
      if (id && s.byMedia[id] !== p.byMedia[id] && tl?.tracks.some((x) => x.duck)) refresh();
    }),
  ];
  return () => {
    halt();
    uns.forEach((u) => u());
  };
}
