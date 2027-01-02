// 最後更新：2027-01-02 14:39（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：接上共用的 Gemini 付費 API：聊完重新看還剩多少
// AI 對話窗格的對話：一個錄音一串，窗格自己記（存在這台電腦的瀏覽器裡），不靠哪一家 AI 記。
//
// 兩種送法，畫面看起來一樣：
// - Claude、API 金鑰：後端有逐字回覆和工具橋接，AI 自己決定什麼時候用工具（走 `claude-stream` 與 `mcp-tool-call`）。
// - ChatGPT、Gemini：它們的程式一次只能問一題，所以由這裡一輪一輪問：它說要用哪些工具 → 這裡替它執行 → 結果再給它。
//   回答是一整段出現，不會逐字。
//
// 換 AI 的時候把對話紀錄交給接手的那一個（見 assistant/record.ts），所以中途換模型接得上前文。
import { habits } from "../journal/guide";
import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import type { CutRange } from "../analysis/cuts";
import { api, errMessage, type ClaudeStreamEvent, type McpToolCall } from "../api";
import { pickRows } from "../assistant/pick";
import type { Quote } from "../assistant/quote";
import { countFromOne, fitNotes, parseRound, pickLine, recordOf, roundPrompt, ROUND_SCHEMA, stoppedLine, systemPrompt, textOf, turnPrompt, type Done, type Msg, type Part } from "../assistant/record";
import { hearerOf } from "../assistant/hear";
import { changedSpots } from "../assistant/preview";
import { failLine, nth, ownAgain, type ToolOut, type Wait } from "../assistant/kit";
import { BRIDGE_TOOLS, disown, editsSince, isMine, mergeSince, nowLine, own, runLater, runTool, screenLine, ToolError, toolOf, toolsFor } from "../assistant/tools";
import { t, uiLanguageLine } from "../i18n";
import { aiLabel, choiceOf } from "../llm/models";
import { derivedOf, sourceMs } from "../tracks/current";
import { newTimeline, type Timeline } from "../tracks/model";
import { useWebLink } from "../web/env";
import { useEdits, wasUndone, type Patch } from "./edits";
import { useHear } from "./hear";
import { setTalk } from "./history";
import { canAgain, canBack, extend, extendWith, freshOf, goAgain, goBack, newTurn, stateAfter, stateNow, type Turn } from "./turns";
import { SHARED_ID } from "../llm/shared";
import { agentBackend, aiName, isApiBackend, primaryModel, useSettings } from "./settings";
import { useTranscript } from "./transcript";

/** 這個 AI 自己記得到第幾則。epoch 對不上 = 它的記憶已經不在了（後端重開過）。 */
interface Session {
  id: string;
  known: number;
  epoch: string;
}

export interface Thread {
  messages: Msg[];
  sessions: Record<string, Session>;
  usedAt: number;
  /** 句子從 1 數。沒有這個的是以前從 0 數的。 */
  fromOne?: true;
}

const KEY = "aicut:chat";
const MAX_MSGS = 80;
const MAX_THREADS = 12;
/** ChatGPT／Gemini 一次最多用幾輪工具。 */
const MAX_ROUNDS = 12;
const ROUND_TIMEOUT_MS = 600_000;
const EMPTY: Thread = { messages: [], sessions: {}, usedAt: 0, fromOne: true };

/** Claude 叫工具時前面多一段橋接的名字。 */
const bare = (tool: string): string => tool.replace(/^mcp__[^_]+__/, "");

/** 這個 AI 是不是只能一輪一輪問。 */
export const byRounds = (backend: string): boolean => backend === "codex" || backend === "antigravity";

/** Claude 的記憶在它自己的檔案裡，重開也在；API 金鑰那邊的只在後端的記憶體裡。 */
const epochOf = (backend: string): string => (isApiBackend(backend) ? `mem:${useWebLink.getState().boots}` : openTools(backend) ? "disk:open" : "disk");

/** 這一家現在是不是連這台電腦上其他的工具都能用。只有 Claude 有這個開關；開、關各記各的，免得它記著「這裡不能用」。 */
export const openTools = (backend: string): boolean => backend === "claude" && !!useSettings.getState().s.ai_open_tools;
const onDisk = (epoch: unknown): boolean => epoch === "disk" || epoch === "disk:open";

function load(): Record<string, Thread> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, Partial<Thread>>;
    const out: Record<string, Thread> = {};
    for (const [id, th] of Object.entries(v && typeof v === "object" ? v : {})) {
      if (!Array.isArray(th?.messages)) continue;
      const messages = th.messages.filter((m): m is Msg => !!m && Array.isArray(m.parts) && (m.role === "user" || m.role === "assistant"));
      const sessions = Object.fromEntries(Object.entries(th.sessions ?? {}).filter(([, s]) => onDisk(s?.epoch) && typeof s.id === "string"));
      // 舊對話：編號換成從 1 數。Claude 自己記得的還是舊編號，所以不接它的記憶，整份紀錄重新交接
      out[id] = { messages: th.fromOne ? messages : countFromOne(messages), sessions: th.fromOne ? sessions : {}, usedAt: Number(th.usedAt) || 0, fromOne: true };
    }
    return out;
  } catch {
    return {};
  }
}

function save(threads: Record<string, Thread>): void {
  try {
    const keep = Object.entries(threads)
      .filter(([, th]) => th.messages.length)
      .sort((a, b) => b[1].usedAt - a[1].usedAt)
      .slice(0, MAX_THREADS)
      .map(([id, th]) => {
        const drop = Math.max(0, th.messages.length - MAX_MSGS);
        // 只留 Claude 的：其他家的記憶重新整理就沒了。前面的訊息丟掉之後，它記得到第幾則也要跟著往前移
        const sessions = Object.fromEntries(Object.entries(th.sessions).flatMap(([k, s]) => (onDisk(s.epoch) ? [[k, { ...s, known: Math.max(0, s.known - drop) }]] : [])));
        return [id, { ...th, messages: th.messages.slice(drop), sessions }];
      });
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(keep)));
  } catch {
    /* 存不進去就算了，對話還在畫面上 */
  }
}

interface Running {
  reqId: string;
  mediaId: string;
  backend: string;
  msgId: string;
  /** 帶著舊記憶去問的；失敗的話丟掉記憶、整份紀錄重新交接一次。 */
  resumed: boolean;
  ask: string;
  startedAt: number;
  /** 這一次回答聽了幾段；使用者說過不要傳聲音就不再問。 */
  heard: { n: number; no?: boolean };
  /** 按停的時候要做的事。 */
  onStop: (() => void)[];
}

interface ChatStore {
  threads: Record<string, Thread>;
  running: Running | null;
  /** 正在做一件要等的事（在聽哪一段）。 */
  doing: string | null;
  /** 還在回的時候又送出的，排著等。 */
  queue: Record<string, string[]>;
  /** 從逐字稿引用、或要回覆的那一則，還沒送出。 */
  quotes: Record<string, Quote[]>;
  /** 打到一半的字：窗格收起來再打開還在。 */
  drafts: Record<string, string>;
  setDraft: (mediaId: string, text: string) => void;
  quote: (mediaId: string, q: Quote) => void;
  unquote: (mediaId: string, index: number) => void;
  send: (mediaId: string, text: string) => void;
  stop: () => void;
  clear: (mediaId: string) => void;
  unqueue: (mediaId: string, index: number) => void;
  /** 把這一則 AI 做的修改全部復原。 */
  undo: (mediaId: string, msgId: string) => void;
  /** 照清單連自己改的一起退；退了再按一次就全部拿回來。 */
  undoMore: (mediaId: string, msgId: string) => void;
  /** 復原了又反悔：整則再套用回去。 */
  redo: (mediaId: string, msgId: string) => void;
  /** 勾選清單：現在勾了哪幾項。 */
  pick: (mediaId: string, msgId: string, picked: number[]) => void;
  /** 回報卡片：送出了，或選了不送。 */
  report: (mediaId: string, msgId: string, id: string, done: Partial<Extract<Part, { kind: "report" }>>) => void;
  /** 把清單上勾的段落剪掉（一筆復原）。 */
  cutPicked: (mediaId: string, msgId: string) => void;
}

/** 每一則 AI 的回覆把復原紀錄變成怎樣：多做了哪幾筆、退掉了哪幾筆。 */
const made = new Map<string, Turn>();
/** 「連我改的一起退」的清單對應到哪幾筆。 */
const offers = new Map<string, Turn>();

type Past = readonly Patch[];
/** 「連我改的一起退」現在能按什麼：之後又改過東西就都不能，免得連新改的一起退掉。 */
export const offerOf = (msgId: string, past: Past): "undo" | "redo" | null => (canBack(offers.get(msgId), past) ? "undo" : canAgain(offers.get(msgId), past) ? "redo" : null);

/** 下一次送出時順便告訴 AI 的事（例如使用者把它的修改復原了）。 */
const tell = new Map<string, string[]>();
/** 使用者剛從哪幾則的清單剪了東西，下一次送出時告訴 AI。 */
const cutFrom = new Map<string, Set<string>>();
/** ChatGPT／Gemini 之前查到的資料，下一輪還看得到。 */
const notes = new Map<string, Done[]>();

/** 這一則做的修改現在還能不能一次復原：之後都沒有再改過才行。 */
export const canUndo = (msgId: string, past: Past): boolean => canBack(made.get(msgId), past);

/** 復原之後還能不能再套用。 */
export const canRedo = (msgId: string, past: Past): boolean => canAgain(made.get(msgId), past);

/** 測試用：這一則記著的。 */
export const turnOf = (msgId: string): Turn | undefined => made.get(msgId) ?? offers.get(msgId);

/** 不能復原的時候講為什麼：後來又改過，還是紀錄裡已經沒有了。 */
export const whyStuck = (msgId: string): "later" | "gone" | null => {
  const turn = made.get(msgId);
  // 做了又自己收回，等於沒改：沒有東西要復原
  return !turn ? "gone" : turn.on.length || turn.off.length ? "later" : null;
};

/** 好幾筆併成一筆時的名字：寫得下的都寫，寫不下的講還有幾處。 */
const JOIN_MAX = 60;
export function joinLabels(labels: readonly string[]): string {
  const list = [...new Set(labels)];
  let n = 1;
  while (n < list.length && list.slice(0, n + 1).join("、").length <= JOIN_MAX) n++;
  return n < list.length ? t("{what}…等 {n} 處", { what: list.slice(0, n).join("、"), n: list.length }) : list.join("、");
}
/** 復原紀錄上的名字換成看得懂的。同一筆物件改字，別的地方才認得出是同一筆。 */
function rename(list: readonly object[], label: string): void {
  if (!list.length) return;
  for (const p of list) (p as { label: string }).label = label;
  useEdits.setState((s) => ({ past: [...s.past] }));
}

/** 復原紀錄沒動、但哪一步是哪一則做的換了：叫它再存一次，卡片也重算。 */
const again = (): void => useEdits.setState((s) => ({ past: [...s.past] }));

/** 這一則改過的地方，「試聽」要播哪幾段。只在還能整則復原時算：之後又改過，位置就對不上了。 */
export function spotsOf(mediaId: string, msgId: string): CutRange[] {
  const turn = made.get(msgId);
  if (!turn || !canUndo(msgId, useEdits.getState().past)) return [];
  const tl = (x: Timeline | null | undefined) => x ?? newTimeline(mediaId, sourceMs(mediaId));
  const { off, on } = turn;
  return changedSpots(tl(off.length ? off[off.length - 1].after.timeline : on[0].before.timeline), tl(on.length ? on[on.length - 1].after.timeline : off[0].before.timeline), derivedOf(mediaId).outMs);
}

/** 使用者按了那張「連我改的一起退」。 */
const ALL_BACK = "〔使用者照你列的清單，";
const UNDONE = "〔使用者把你上一次做的修改復原了，剪輯回到你動手之前的樣子〕";

/** 現在選的這一個叫什麼（哪一家・模型）。 */
export const who = (backend: string): string => {
  const st = useSettings.getState();
  const { model } = choiceOf(backend, st.s, st.models[backend]);
  // ChatGPT 沒選過模型時用的是 codex 自己的設定，清單載入前不知道是哪個：先只講哪一家，不猜
  const unsure = backend === "codex" && !st.s.codex_model && !st.models.codex;
  return aiLabel(t(aiName(backend)), unsure ? null : model?.name);
};

/** 開始聽後端的回覆、登記工具。整個程式只做一次：窗格關掉再開不會多聽一份（不然同一個修改會做兩次）。 */
export const installChat = (): void => install();
let install: () => void = () => {};

export const useChat = create<ChatStore>((set, get) => {
  const thread = (mediaId: string): Thread => get().threads[mediaId] ?? EMPTY;
  const put = (mediaId: string, fn: (th: Thread) => Thread) => set((s) => ({ threads: { ...s.threads, [mediaId]: fn(s.threads[mediaId] ?? EMPTY) } }));
  const patch = (mediaId: string, msgId: string, fn: (m: Msg) => Msg) => put(mediaId, (th) => ({ ...th, messages: th.messages.map((m) => (m.id === msgId ? fn(m) : m)) }));

  const say = (r: Running, text: string) =>
    patch(r.mediaId, r.msgId, (m) => {
      const last = m.parts[m.parts.length - 1];
      return { ...m, parts: last?.kind === "text" ? [...m.parts.slice(0, -1), { kind: "text", text: last.text + text }] : [...m.parts, { kind: "text", text }] };
    });
  const step = (r: Pick<Running, "mediaId" | "msgId">, part: Part) => patch(r.mediaId, r.msgId, (m) => ({ ...m, parts: [...m.parts, part] }));

  /** 卡片寫「已復原」一定是真的退掉了：都從復原紀錄算，不記著按過什麼。 */
  const mark = (msgId: string, offer: boolean, state: "on" | "off" | null) => {
    if (!state) return;
    const now = state === "off";
    const hit = Object.entries(get().threads).find(([, th]) => th.messages.some((m) => m.id === msgId));
    const wrong = (p: Part) => (offer ? p.kind === "undo" && !!p.done !== now : p.kind === "step" && !!p.edit && !!p.undone !== now);
    if (!hit?.[1].messages.find((m) => m.id === msgId)?.parts.some(wrong)) return;
    patch(hit[0], msgId, (m) => ({ ...m, parts: m.parts.map((p) => (!wrong(p) ? p : p.kind === "undo" ? { ...p, done: now } : { ...p, undone: now })) as Part[] }));
    if (get().running?.msgId !== msgId) save(get().threads);
  };

  /** 工具做完了：記下可以復原的那幾筆，對話裡多一行。 */
  const landed = (r: Pick<Running, "mediaId" | "msgId">, tool: string, out: ToolOut, edits: Past, turn: Turn) => {
    // 重做回來的步驟名字照舊
    if (out.edit) rename(edits.filter((p) => !wasUndone(p)), out.label);
    if (turn.on.length || turn.off.length || made.has(r.msgId)) made.set(r.msgId, turn);
    const { pick, report, spot } = out;
    const more = out.more as Past | undefined;
    if (more) {
      const { past } = useEdits.getState();
      offers.set(r.msgId, { ...newTurn(past.slice(0, past.indexOf(more[0]))), on: [...more] });
      again();
      const steps = more.map((p) => ({ label: t((p as { label: string }).label), ...(isMine(p) ? {} : { yours: true as const }) }));
      patch(r.mediaId, r.msgId, (m) => ({ ...m, parts: [...m.parts.filter((p) => p.kind !== "undo"), { kind: "undo", steps }] }));
    }
    // 同一則裡重列一次：換掉前一份，不要疊兩份清單
    if (spot) return (step(r, spot), { text: out.text, ok: true });
    if (pick) patch(r.mediaId, r.msgId, (m) => ({ ...m, parts: [...m.parts.filter((p) => p.kind !== "pick"), pick] }));
    // 還沒決定的那張換成新的；送過、不送的留著
    else if (report) patch(r.mediaId, r.msgId, (m) => ({ ...m, parts: [...m.parts.filter((p) => p.kind !== "report" || p.status !== "pending"), report] }));
    else if (out.label) step(r, { kind: "step", label: out.label, ok: true, tool: bare(tool), ...(out.edit ? { edit: true } : {}), ...(out.ear ? { ear: true } : {}) });
    // 同一則裡先退掉又做了別的：整則還是有改到東西
    mark(r.msgId, false, stateNow(turn, useEdits.getState().past));
    return { text: out.text, ok: true };
  };
  /** 沒做成：原因原樣回給 AI，對話裡只寫一句白話。 */
  const failed = (r: Pick<Running, "mediaId" | "msgId">, tool: string, e: unknown) => {
    const why = e instanceof ToolError ? e.message : errMessage(e);
    step(r, { kind: "step", label: failLine(bare(tool), why), ok: false, tool: bare(tool) });
    return { text: why, ok: false };
  };

  /** 替 AI 跑一個工具。回給 AI 看的文字。 */
  const call = (r: Pick<Running, "mediaId" | "msgId">, name: string, args: unknown): { text: string; ok: boolean } => {
    const before = useEdits.getState().past;
    try {
      const out = runTool(r.mediaId, name, args);
      const now = useEdits.getState().past;
      return landed(r, name, out, editsSince(before) as Patch[], extend(made.get(r.msgId) ?? newTurn(before), before, now));
    } catch (e) {
      // 做到一半才失敗、已經動到的：照樣記著，復原這一則時才會一起回去
      const now = useEdits.getState().past;
      if (now !== before) made.set(r.msgId, extend(made.get(r.msgId) ?? newTurn(before), before, now));
      return failed(r, name, e);
    }
  };

  /** 要等的工具（聽一段、自動調整）也能跑。等到一半被按停就不在對話裡多寫一行。 */
  const callAny = async (r: Running, name: string, args: unknown): Promise<{ text: string; ok: boolean }> => {
    let later = false;
    try {
      later = !!toolOf(name).later;
    } catch {
      /* 沒有這個工具：下面會照樣講 */
    }
    if (!later) return call(r, name, args);
    const live = () => get().running?.reqId === r.reqId;
    const wait: Wait = {
      backend: r.backend,
      heard: r.heard,
      live,
      busy: (doing) => live() && set({ doing }),
      onStop: (fn) => void r.onStop.push(fn),
      mayHear: async () => {
        if (r.heard.no) return false;
        const yes = await useHear.getState().ask(r.backend);
        if (!yes) r.heard.no = true;
        return yes;
      },
    };
    try {
      const out = await runLater(r.mediaId, name, args, wait);
      const did = (out.made ?? []) as Patch[];
      const now = useEdits.getState().past;
      return live() ? landed(r, name, out, did, extendWith(made.get(r.msgId) ?? newTurn(now), did, now)) : { text: out.text, ok: true };
    } catch (e) {
      return live() ? failed(r, name, e) : { text: errMessage(e), ok: false };
    } finally {
      r.onStop.length = 0;
      if (live()) set({ doing: null });
    }
  };

  /** 一句話做了好幾筆：併成一筆，按一次復原就全部回來。中間夾著使用者自己改的就不併。 */
  const oneStep = (r: Running) => {
    const turn = made.get(r.msgId);
    const { past } = useEdits.getState();
    // 裡面有重做回來的就不併：那幾步是別則的，或是使用者自己的
    if (!turn || turn.on.length < 2 || freshOf(turn).length < turn.on.length || !canUndo(r.msgId, past)) return;
    mergeSince(past.slice(0, -turn.on.length), joinLabels(turn.on.map((p) => p.label)));
    const one = useEdits.getState().past.slice(-1);
    own(one);
    made.set(r.msgId, { ...turn, on: one });
    again();
  };

  const finish = (r: Running, done: Partial<Msg> = {}) => {
    if (get().running?.reqId !== r.reqId) return;
    patch(r.mediaId, r.msgId, (m) => ({ ...m, ...done, ms: Date.now() - r.startedAt }));
    oneStep(r);
    // 這個 AI 現在看過整串了
    put(r.mediaId, (th) => {
      const s = th.sessions[r.backend];
      // 按停的那一次它不一定記得，下次當作它沒看過，補給它
      const known = th.messages.length - (done.stopped ? 2 : 0);
      return { ...th, usedAt: Date.now(), sessions: s && !done.error ? { ...th.sessions, [r.backend]: { ...s, known: Math.max(s.known, known) } } : th.sessions };
    });
    set({ running: null, doing: null });
    save(get().threads);
    const next = get().queue[r.mediaId]?.[0];
    if (r.backend === SHARED_ID) void useSettings.getState().probeShared();
    if (next !== undefined && !done.stopped && !done.error) {
      get().unqueue(r.mediaId, 0);
      get().send(r.mediaId, next);
    }
  };

  /** Claude、API 金鑰：送出去，回覆從 `claude-stream` 一點一點進來。 */
  const stream = async (r: Running, known: number, sessionId: string | null) => {
    const th = thread(r.mediaId);
    // 最後兩則是這一次的問與答，不算在要補給它的紀錄裡
    const prompt = turnPrompt(th.messages.slice(0, -2), known, extra(r.mediaId), r.ask);
    try {
      await api.claudeSend(r.reqId, prompt, sessionId, primaryModel(), "agent", systemPrompt(uiLanguageLine() + habits(), { tools: BRIDGE_TOOLS, open: openTools(r.backend) }));
    } catch (e) {
      finish(r, { error: errMessage(e) });
    }
  };

  /** ChatGPT、Gemini：一輪一輪問，工具由這裡替它跑。 */
  const rounds = async (r: Running) => {
    const live = () => get().running?.reqId === r.reqId;
    const done: Done[] = [];
    const record = recordOf(thread(r.mediaId).messages.slice(0, -1));
    const screen = extra(r.mediaId);
    try {
      for (let i = 0; i <= MAX_ROUNDS; i++) {
        const tools = toolsFor(r.mediaId, r.backend);
        const prompt = roundPrompt({ tools, record, screen, notes: fitNotes(notes.get(r.mediaId) ?? []), done, left: MAX_ROUNDS - i });
        const raw = await api.claudeStructured(prompt, ROUND_SCHEMA, primaryModel(), systemPrompt(uiLanguageLine() + habits(), { tools, ears: !!hearerOf(r.backend) }), ROUND_TIMEOUT_MS, r.backend);
        if (!live()) return;
        const round = parseRound(raw);
        if (!round) throw new Error(t("AI 沒有照格式回答，再問一次看看"));
        if (!round.calls.length) {
          say(r, round.reply);
          break;
        }
        // 它記不得自己這一次說過什麼，每一輪都會把答案重講一遍：還在用工具時說的只當進度，閃過去就好
        if (round.reply) set({ doing: round.reply });
        if (i === MAX_ROUNDS) {
          say(r, "\n\n" + t("（這一次用的工具太多，先停在這裡。要它繼續就再說一聲。）"));
          break;
        }
        for (const c of round.calls) {
          done.push({ call: c, result: (await callAny(r, c.tool, c.args)).text });
          if (!live()) return;
        }
      }
      notes.set(r.mediaId, fitNotes([...(notes.get(r.mediaId) ?? []), ...done]));
      finish(r);
    } catch (e) {
      if (live()) finish(r, { error: errMessage(e) });
    }
  };

  /** 最近那份清單裡勾著、還沒動的：他可能直接打字說「把我勾的剪掉」。 */
  const tickedLine = (mediaId: string): string => {
    const part = [...thread(mediaId).messages].reverse().flatMap((m) => m.parts.filter((p) => p.kind === "pick"))[0];
    if (part?.kind !== "pick" || !part.picked.length) return "";
    const rows = pickRows(part.items, useTranscript.getState().byMedia[mediaId], derivedOf(mediaId), part.use);
    const list = part.items.filter((_, i) => part.picked.includes(i) && rows[i].state === "open");
    return list.length ? `〔清單上他目前勾著、還沒${part.use ? "放到最前面" : "剪"}的：${list.map((x) => `第 ${nth(x.from)}–${nth(x.to)} 句`).join("、")}〕` : "";
  };

  /** 剛從清單剪了（或複製到最前面）哪些。送出時才看：剪完又自己按 ⌘Z 的就不講。 */
  const cutLines = (mediaId: string): string[] => {
    const ids = cutFrom.get(mediaId);
    cutFrom.delete(mediaId);
    return thread(mediaId).messages.flatMap((m) =>
      !ids?.has(m.id)
        ? []
        : m.parts.flatMap((p) => {
            if (p.kind !== "pick") return [];
            const rows = pickRows(p.items, useTranscript.getState().byMedia[mediaId], derivedOf(mediaId), p.use);
            const gone = p.picked.filter((i) => rows[i]?.state === (p.use ?? "cut"));
            return gone.length ? [`〔使用者在你列的清單上${pickLine(p.items, gone)}。勾的已經${p.use ? "複製到最前面" : "剪掉"}了〕`] : [];
          }),
    );
  };

  const extra = (mediaId: string): string => {
    const told = [...(tell.get(mediaId) ?? []), ...cutLines(mediaId)];
    tell.delete(mediaId);
    // 最後兩則是這一次的問與答
    return [stoppedLine(thread(mediaId).messages.slice(0, -2)), ...told, tickedLine(mediaId), nowLine(mediaId), screenLine(mediaId)].filter(Boolean).join("\n");
  };

  const start = (mediaId: string, ask: string, retry = false) => {
    const backend = agentBackend();
    const reqId = `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const now = Date.now();
    const msgId = `${reqId}-a`;
    if (!retry)
      put(mediaId, (th) => ({
        ...th,
        usedAt: now,
        messages: [...th.messages, { id: `${reqId}-u`, role: "user", parts: [{ kind: "text", text: ask }], ts: now }, { id: msgId, role: "assistant", parts: [], by: who(backend), ai: backend, ts: now }],
      }));
    else put(mediaId, (th) => ({ ...th, messages: [...th.messages.slice(0, -1), { id: msgId, role: "assistant", parts: [], by: who(backend), ai: backend, ts: now }] }));
    const th = thread(mediaId);
    const s = th.sessions[backend];
    const alive = !retry && !!s && s.epoch === epochOf(backend);
    const r: Running = { reqId, mediaId, backend, msgId, resumed: alive, ask, startedAt: now, heard: { n: 0 }, onStop: [] };
    set({ running: r });
    if (byRounds(backend)) void rounds(r);
    else void stream(r, alive ? Math.min(s.known, th.messages.length - 2) : 0, alive ? s.id : null);
  };

  const onStream = (p: ClaudeStreamEvent) => {
    const r = get().running;
    if (!r || p.req_id !== r.reqId) return;
    switch (p.kind) {
      case "system":
      case "result":
        if (p.session_id) put(r.mediaId, (th) => ({ ...th, sessions: { ...th.sessions, [r.backend]: { id: p.session_id!, known: th.sessions[r.backend]?.known ?? 0, epoch: epochOf(r.backend) } } }));
        if (p.kind === "result") patch(r.mediaId, r.msgId, (m) => ({ ...m, parts: textOf(m) || !p.text?.trim() || p.is_error ? m.parts : [...m.parts, { kind: "text", text: p.text }], ...(p.is_error ? { error: p.text || m.error || t("AI 那邊出錯了") } : {}) }));
        break;
      case "text":
        if (p.text) say(r, p.text);
        break;
      case "tool":
        // 剪輯台以外的工具：列一行讓人看得到它做了什麼（剪輯工具走 mcp-tool-call，那邊自己會列）
        // ToolSearch 只是它在翻自己有哪些工具，不算做了什麼
        if (p.call_id && p.tool !== "ToolSearch") step(r, { kind: "step", label: [p.tool, p.text].filter(Boolean).join("："), ok: true, outside: true, callId: p.call_id });
        break;
      case "tool_result":
        if (p.call_id && p.is_error) patch(r.mediaId, r.msgId, (m) => ({ ...m, parts: m.parts.map((x) => (x.kind === "step" && x.callId === p.call_id ? { ...x, ok: false } : x)) }));
        break;
      case "error":
        patch(r.mediaId, r.msgId, (m) => ({ ...m, error: p.text || t("AI 那邊出錯了") }));
        break;
      case "done": {
        const m = thread(r.mediaId).messages.find((x) => x.id === r.msgId);
        const empty = !m || (!m.parts.length && !!m.error);
        // 帶著舊記憶去問卻什麼都沒回：多半是它的記憶過期了。丟掉，整份紀錄重新交接一次
        if (empty && r.resumed) {
          put(r.mediaId, (th) => {
            const { [r.backend]: _gone, ...sessions } = th.sessions;
            return { ...th, sessions };
          });
          set({ running: null });
          return start(r.mediaId, r.ask, true);
        }
        finish(r, m?.error ? { error: m.error } : !m?.parts.length ? { error: t("AI 沒有回答，再問一次看看") } : {});
        break;
      }
    }
  };

  const onTool = (c: McpToolCall) => {
    const r = get().running;
    // 沒有人在問卻有工具進來：不是這個窗格發起的，不替它動剪輯
    if (!r || byRounds(r.backend)) return void api.mcpToolResult(c.id, null, "現在沒有進行中的對話，不能動剪輯。").catch(() => {});
    const reply = (out: { text: string; ok: boolean }) => void api.mcpToolResult(c.id, out.ok ? out.text : null, out.ok ? null : out.text).catch(() => {});
    let later = false;
    try {
      later = !!toolOf(c.name).later;
    } catch {
      /* 沒有這個工具：call 會講 */
    }
    if (later) void callAny(r, c.name, c.args).then(reply);
    else reply(call(r, c.name, c.args));
  };

  // 卡片上的「已復原」照復原紀錄走：在對話裡按、按 ⌘Z、請 AI 退，都一樣
  useEdits.subscribe((s, was) => {
    if (s.past === was.past && s.future === was.future) return;
    for (const [msgId, turn] of made) mark(msgId, false, stateAfter(turn, s, was));
    for (const [msgId, turn] of offers) mark(msgId, true, stateAfter(turn, s, was));
  });

  // 重新整理之後，哪幾步是哪一則回覆做的也接回來
  setTalk({
    isMine,
    turns: () => [...[...made].map(([id, turn]) => ({ id, turn })), ...[...offers].map(([id, turn]) => ({ id, turn, offer: true as const }))],
    back: (mine, turns, past) => {
      ownAgain(mine);
      for (const { id, offer, turn } of turns) {
        (offer ? offers : made).set(id, turn);
        mark(id, !!offer, stateNow(turn, past));
      }
    },
  });

  let installed = false;
  install = () => {
    if (installed) return;
    installed = true;
    void listen<ClaudeStreamEvent>("claude-stream", (e) => onStream(e.payload)).catch(() => {});
    void listen<McpToolCall>("mcp-tool-call", (e) => onTool(e.payload)).catch(() => {});
    void api.mcpSetTools(BRIDGE_TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))).catch(() => {});
  };

  return {
    threads: load(),
    running: null,
    doing: null,
    queue: {},
    quotes: {},
    drafts: {},
    setDraft: (mediaId, text) => set((s) => ({ drafts: { ...s.drafts, [mediaId]: text } })),
    quote: (mediaId, q) =>
      set((s) => {
        const had = s.quotes[mediaId] ?? [];
        // 同一段按兩次：不重複，換個新的陣列讓輸入框再拿到游標
        return { quotes: { ...s.quotes, [mediaId]: [...had.filter((x) => (x.reply && q.reply ? false : x.from !== q.from || x.to !== q.to || x.text !== q.text || x.at !== q.at)), q] } };
      }),
    unquote: (mediaId, index) => set((s) => ({ quotes: { ...s.quotes, [mediaId]: (s.quotes[mediaId] ?? []).filter((_, i) => i !== index) } })),
    send: (mediaId, text) => {
      const ask = text.trim();
      if (!ask) return;
      if (get().running) return set((s) => ({ queue: { ...s.queue, [mediaId]: [...(s.queue[mediaId] ?? []), ask] } }));
      install();
      start(mediaId, ask);
    },
    stop: () => {
      const r = get().running;
      if (!r) return;
      if (!byRounds(r.backend)) void api.claudeCancel(r.reqId).catch(() => {});
      const stops = r.onStop.splice(0);
      finish(r, { stopped: true });
      // 先收掉這一則，再叫停正在等的事：它們收尾時就知道不用再寫東西進來
      useHear.getState().answer(null);
      for (const fn of stops) fn();
    },
    clear: (mediaId) => {
      if (get().running?.mediaId === mediaId) get().stop();
      for (const m of thread(mediaId).messages) {
        made.delete(m.id);
        offers.delete(m.id);
      }
      tell.delete(mediaId);
      cutFrom.delete(mediaId);
      notes.delete(mediaId);
      disown();
      for (const m of thread(mediaId).messages) {
        made.delete(m.id);
        offers.delete(m.id);
      }
      again();
      set((s) => {
        const { [mediaId]: _th, ...threads } = s.threads;
        const { [mediaId]: _q, ...queue } = s.queue;
        return { threads, queue };
      });
      save(get().threads);
    },
    unqueue: (mediaId, index) => set((s) => ({ queue: { ...s.queue, [mediaId]: (s.queue[mediaId] ?? []).filter((_, i) => i !== index) } })),
    pick: (mediaId, msgId, picked) => {
      patch(mediaId, msgId, (m) => ({ ...m, parts: m.parts.map((p) => (p.kind === "pick" ? { ...p, picked } : p)) }));
      save(get().threads);
    },
    report: (mediaId, msgId, id, done) => {
      patch(mediaId, msgId, (m) => ({ ...m, parts: m.parts.map((p) => (p.kind === "report" && p.id === id ? { ...p, ...done } : p)) }));
      save(get().threads);
    },
    cutPicked: (mediaId, msgId) => {
      const part = thread(mediaId).messages.find((m) => m.id === msgId)?.parts.find((p) => p.kind === "pick");
      if (part?.kind !== "pick" || get().running) return;
      // 送出當下再對一次：列清單之後他可能自己剪過
      const rows = pickRows(part.items, useTranscript.getState().byMedia[mediaId], derivedOf(mediaId), part.use);
      const list = rows.filter((r, i) => part.picked.includes(i) && r.state === "open");
      if (!list.length) return;
      if (call({ mediaId, msgId }, part.use ? "copy_to_front" : "cut_sentences", { ranges: list.map((x) => ({ from: nth(x.from), to: nth(x.to) })) }).ok) cutFrom.set(mediaId, (cutFrom.get(mediaId) ?? new Set()).add(msgId));
      save(get().threads);
    },
    undo: (mediaId, msgId) => {
      const turn = made.get(msgId);
      if (!turn || !canUndo(msgId, useEdits.getState().past)) return;
      goBack(turn);
      tell.set(mediaId, [...(tell.get(mediaId) ?? []), UNDONE]);
      save(get().threads);
    },
    undoMore: (mediaId, msgId) => {
      const turn = offers.get(msgId);
      const can = offerOf(msgId, useEdits.getState().past);
      if (!turn || !can || get().running) return;
      (can === "undo" ? goBack : goAgain)(turn);
      tell.set(mediaId, [...(tell.get(mediaId) ?? []).filter((x) => !x.startsWith(ALL_BACK)), ...(can === "undo" ? [`${ALL_BACK}退掉了 ${turn.on.length} 步（連他自己改的）〕`] : [`${ALL_BACK}又全部拿回來了〕`])]);
      save(get().threads);
    },
    redo: (mediaId, msgId) => {
      const turn = made.get(msgId);
      if (!turn || !canRedo(msgId, useEdits.getState().past)) return;
      goAgain(turn);
      // 還沒告訴 AI 復原過：就當沒發生
      const told = tell.get(mediaId) ?? [];
      const at = told.lastIndexOf(UNDONE);
      tell.set(mediaId, at >= 0 ? told.filter((_, i) => i !== at) : [...told, "〔使用者把剛剛復原的修改又套用回去了〕"]);
      save(get().threads);
    },
  };
});
