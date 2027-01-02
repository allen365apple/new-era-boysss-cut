// 最後更新：2027-01-02 16:33（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：還在問麥克風權限就放開，等於取消，不會之後自己錄起來
// 說話變成文字的流程：按下 → 收音 → 辨識 → 給文字。只管順序和取消，不管畫面、也不管是誰在辨識。
// 一按下去就同時做兩件事：跟瀏覽器要麥克風、請辨識的那一頭先把模型載入好；說完才不用再等載入。
import { micWhy, openMic, to16k, type MicWhy, type OpenMic, type OpenMicFn, type Take } from "./mic";

/** 還缺什麼要先下載。 */
export interface Need {
  /** 辨識的程式也還沒裝。 */
  engine: boolean;
  /** 模型還要下載多少（MB）；0 = 已經有了。 */
  model_mb: number;
}

export interface SetupStep {
  what: "engine" | "model";
  pct: number | null;
}

/** 誰來辨識。剪輯台的在 desk.ts；別的頁面換一個就能用。 */
export interface Recognizer {
  /** 先準備好。缺東西就回缺什麼，準備好了回 null。 */
  open: (id: string) => Promise<Need | null>;
  /** 聲音是 16 kHz 單聲道 16-bit。沒聽到人說話回空字串。 */
  finish: (id: string, pcm: Int16Array) => Promise<string>;
  cancel: (id: string) => void;
  setup: (id: string, on: (s: SetupStep) => void) => Promise<void>;
  cancelSetup: (id: string) => void;
}

/** short = 太快放開；silent = 麥克風沒有聲音；unheard = 有聲音但沒聽出字；failed = 辨識出錯（detail 有原因）。 */
export type Trouble = MicWhy | "short" | "silent" | "unheard" | "failed";

export type DictationState =
  | { phase: "idle" }
  /** 等瀏覽器給麥克風（第一次會問要不要允許）。 */
  | { phase: "asking" }
  | { phase: "recording"; since: number; levels: readonly number[] }
  | { phase: "working" }
  | { phase: "need"; need: Need }
  | { phase: "setup"; step: SetupStep }
  /** 下載好了，可以按了。 */
  | { phase: "ready" }
  | { phase: "trouble"; why: Trouble; detail?: string };

export const MAX_MS = 120_000;
/** 音量條留最近幾格（一秒大約十二格）。 */
export const BARS = 72;
/** 比這個短的是按錯了。 */
const LEAST_SEC = 0.35;
/** 整段都比這個小聲（約 −50 dB）：麥克風靜音、或選到沒在收音的那一支。 */
const SILENT = 0.003;

export interface DictationHost {
  recognizer: Recognizer;
  /** 開始收音之前：正在播的要先停，不然會錄到自己的聲音。 */
  onStart?: () => void;
  onText: (text: string) => void;
  /** 測試時換成假的。 */
  mic?: OpenMicFn;
  convert?: (take: Take) => Promise<Int16Array>;
  messageOf?: (e: unknown) => string;
}

export interface Dictation {
  get: () => DictationState;
  subscribe: (f: () => void) => () => void;
  start: () => void;
  /** 說完了。 */
  stop: () => void;
  cancel: () => void;
  /** 沒在說就開始，正在說就結束，其他的時候取消。 */
  toggle: () => void;
  setup: () => void;
}

/** 正在收音或辨識：Esc 是取消它，不是給別人的。 */
export const isLive = (s: DictationState) => s.phase === "asking" || s.phase === "recording" || s.phase === "working";

/** 按鈕要不要停用。錄到一半 AI 才變成不能用：還是要按得到「說完了」，字會留在輸入框。 */
export const micOff = (s: DictationState, aiOff: boolean) => (aiOff && !isLive(s)) || s.phase === "setup";

export function createDictation(host: () => DictationHost): Dictation {
  let state: DictationState = { phase: "idle" };
  const subs = new Set<() => void>();
  const set = (s: DictationState) => {
    state = s;
    subs.forEach((f) => f());
  };
  /** 這一次的編號；取消或重來就換掉，晚回來的結果對不上就不理它。 */
  let id = "";
  let mic: OpenMic | null = null;
  let opening: Promise<Need | null> | null = null;
  let limit: ReturnType<typeof setTimeout> | undefined;

  const letGo = () => {
    clearTimeout(limit);
    mic?.cancel();
    mic = null;
  };
  const end = (s: DictationState) => {
    const was = id;
    id = "";
    letGo();
    if (was) host().recognizer.cancel(was);
    set(s);
  };
  const fail = (e: unknown) => {
    const why = micWhy(e);
    end(why ? { phase: "trouble", why } : { phase: "trouble", why: "failed", detail: host().messageOf?.(e) ?? String((e as Error)?.message ?? e) });
  };

  const start = () => {
    if (isLive(state) || state.phase === "setup") return;
    const me = (id = crypto.randomUUID());
    const { recognizer, onStart, mic: open = openMic } = host();
    set({ phase: "asking" });
    onStart?.();
    opening = recognizer.open(me);
    opening.then(
      (need) => {
        // 準備好的時候已經取消了：那一頭也要收掉
        if (id !== me) recognizer.cancel(me);
        else if (need) end({ phase: "need", need });
      },
      (e) => id === me && fail(e),
    );
    open({
      level: (v) => id === me && state.phase === "recording" && set({ ...state, levels: [...state.levels.slice(1 - BARS), v] }),
      lost: () => id === me && stop(),
    }).then(
      (m) => {
        if (id !== me) return m.cancel();
        mic = m;
        limit = setTimeout(stop, MAX_MS);
        set({ phase: "recording", since: Date.now(), levels: [] });
      },
      (e) => id === me && fail(e),
    );
  };

  const stop = () => {
    // 還在問要不要給麥克風就放開了：什麼都還沒錄到，等於不要了。不然一允許就自己錄起來
    if (state.phase === "asking") return cancel();
    if (state.phase !== "recording" || !mic) return;
    const [me, m, ready] = [id, mic, opening];
    mic = null;
    clearTimeout(limit);
    set({ phase: "working" });
    void (async () => {
      const { recognizer, convert = to16k } = host();
      const take = await m.stop();
      if (id !== me) return;
      if (take.samples.length < take.rate * LEAST_SEC) return end({ phase: "trouble", why: "short" });
      if (take.samples.every((v) => Math.abs(v) < SILENT)) return end({ phase: "trouble", why: "silent" });
      const pcm = await convert(take);
      if ((await ready) || id !== me) return;
      const text = (await recognizer.finish(me, pcm)).trim();
      if (id !== me) return;
      end(text ? { phase: "idle" } : { phase: "trouble", why: "unheard" });
      if (text) host().onText(text);
    })().catch((e) => id === me && fail(e));
  };

  const cancel = () => {
    if (state.phase === "setup") host().recognizer.cancelSetup(id);
    end({ phase: "idle" });
  };

  const setup = () => {
    if (state.phase !== "need") return;
    const me = (id = crypto.randomUUID());
    set({ phase: "setup", step: { what: state.need.engine ? "engine" : "model", pct: null } });
    host()
      .recognizer.setup(me, (step) => id === me && set({ phase: "setup", step }))
      .then(
        () => id === me && end({ phase: "ready" }),
        (e) => id === me && fail(e),
      );
  };

  return {
    get: () => state,
    subscribe: (f) => {
      subs.add(f);
      return () => void subs.delete(f);
    },
    start,
    stop,
    cancel,
    toggle: () => (state.phase === "recording" ? stop() : isLive(state) ? cancel() : start()),
    setup,
  };
}
