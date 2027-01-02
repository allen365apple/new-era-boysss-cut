// 最後更新：2027-01-02 17:17（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：重新整理也走變小再展開那一段
import { beforeEach, describe, expect, it, vi } from "vitest";

const heard: Record<string, (e: { payload: unknown }) => void> = {};
const kept = new Map<string, string>();
vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k), clear: () => kept.clear() });
vi.mock("../api", () => ({
  api: { claudeSend: async () => {}, claudeCancel: async () => {}, mcpToolResult: async () => true, mcpSetTools: async () => 0 },
  errMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async (name: string, cb: (e: { payload: unknown }) => void) => ((heard[name] = cb), () => {}) }));
vi.mock("../ui", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));
vi.mock("../engine/player", () => ({ heardMs: () => 0, seek: vi.fn(), seekSrc: vi.fn() }));

import type { Transcript } from "../analysis/types";
import { isMine } from "../assistant/tools";
import { enrichAnalysis, restoreEdits, type StoredAnalysis } from "../pipeline/persist";
import { cutRanges, restoreRange } from "../timeline/actions";
import { canRedo, canUndo, installChat, offerOf, turnOf, useChat } from "./chat";
import { useEdits, type Snapshot } from "./edits";
import { pack, resume } from "./history";
import { fullHistory, slimHistory } from "./historySlim";
import { useOutline } from "./outline";
import { useProject } from "./project";
import { DEFAULT_SETTINGS, useSettings } from "./settings";
import { useTranscript } from "./transcript";

const M = "m1";
const N = 24;
const tr = (): Transcript => {
  const words = Array.from({ length: N }, (_, i) => ({ id: i, segId: 0, startMs: i * 1000 + 0.4, endMs: i * 1000 + 800.6, text: `字${i}`, norm: `字${i}`, prob: 1 }));
  return { words, segments: [], vad: [], language: "zh", model: "", sentences: words.map((w) => ({ id: w.id, wordIds: [w.id], startMs: w.startMs, endMs: w.endMs, endsWithQuestion: false })), durationMs: N * 1000 };
};
const ed = () => useEdits.getState();
const chat = () => useChat.getState();
const msgs = () => chat().threads[M]?.messages ?? [];
const answers = () => msgs().filter((m) => m.role === "assistant");
const look = (): string => JSON.stringify([ed().timelines[M] ?? null, ed().effects[M] ?? [], ed().markers[M] ?? [], ed().sections[M] ?? []]);

/** 固定的亂數：失敗時照種子重跑得出來。 */
const dice = (seed: number) => {
  let a = seed;
  return (n: number) => {
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) % n;
  };
};

const reset = () => {
  kept.clear();
  useChat.getState().clear(M);
  useChat.setState({ threads: {}, running: null, queue: {} });
  useOutline.setState({ byMedia: {}, free: {}, view: {}, past: {} });
  useEdits.setState({ past: [], future: [] });
  ed().load(M, {});
  useTranscript.setState({ byMedia: { [M]: tr() } });
  useProject.setState({ activeMediaId: M, analysis: {}, media: [{ id: M, path: "/x/a.wav", name: "a.wav", fingerprint: "", probe: null, analysis: "idle" }] } as never);
  useSettings.setState({ s: { ...DEFAULT_SETTINGS, agent_backend: "claude" } });
  installChat();
};

/** 重新整理：剪輯從專案檔讀回來，復原紀錄從瀏覽器讀回來。 */
const reload = (): boolean => {
  const h = fullHistory(structuredClone(slimHistory(pack(M))));
  const rec = JSON.parse(JSON.stringify(enrichAnalysis({}))) as Record<string, StoredAnalysis>;
  useEdits.setState({ past: [], future: [] });
  ed().clear(M);
  restoreEdits(M, rec[M]);
  const file = rec[M] as unknown as Partial<Snapshot> | undefined;
  return h.past.length + h.future.length === 0 || resume(h, [file ?? {}]);
};

/** 兩份從哪裡開始不一樣。 */
const apart = (a: string, b: string): string => {
  let i = 0;
  while (a[i] === b[i]) i++;
  return `…${a.slice(Math.max(0, i - 200), i + 80)}… 變成 …${b.slice(Math.max(0, i - 10), i + 80)}…`;
};

/** 走一趟。回哪裡不對；都對回 null。 */
function walk(seed: number, steps: number): string | null {
  reset();
  const roll = dice(seed);
  const log: string[] = [];
  let human = 0;
  /** 每一則：動手前、做完後的樣子；中間有沒有人插手。 */
  const seen = new Map<string, { before: string; after: string; clean: boolean }>();
  const bad = (why: string) => `種子 ${seed}：${why}\n${log.join("\n")}`;
  const range = () => {
    const a = roll(N - 1);
    return { startMs: a * 1000, endMs: (a + 1 + roll(3)) * 1000 };
  };
  const byHand = (what = roll(5)) => {
    const n = ed().past.length;
    if (what === 0) ed().undo();
    else if (what === 1) ed().redo();
    else if (what === 2) restoreRange(M, range());
    else if (what === 3) ed().addMarker(M, roll(N) * 1000, `標${++human}`);
    else cutRanges(M, [range()]);
    // 人做的取個認得出來的名字
    const top = ed().past[ed().past.length - 1];
    if (what > 1 && top && ed().past.length > n && !isMine(top)) (top as { label: string }).label = `人${++human}`;
    log.push(`人：${["復原", "重做", "放回", "標記", "剪"][what]}`);
  };
  const tool = (name: string, args: unknown) => heard["mcp-tool-call"]({ payload: { id: "c", name, args } });
  const ev = (p: Record<string, unknown>) => heard["claude-stream"]({ payload: { req_id: chat().running!.reqId, ...p } });

  for (let i = 0; i < steps; i++) {
    const what = roll(10);
    if (what < 3) byHand();
    else if (what < 7) {
      const before = look();
      chat().send(M, "動手");
      const id = chat().running!.msgId;
      let clean = true;
      for (let k = 1 + roll(3); k > 0; k--) {
        const from = 1 + roll(N - 3);
        const [name, args] = (
          [
            ["cut_sentences", { ranges: [{ from, to: from + roll(3) }] }],
            ["restore_sentences", { ranges: [{ from, to: from + roll(4) }] }],
            ["add_marker", { sentence: from, title: `AI${i}` }],
            ["undo_last", {}],
            ["undo_last", { scope: "own" }],
            ["undo_last", { scope: "conversation" }],
            ["redo_last", {}],
          ] as [string, Record<string, unknown>][]
        )[roll(7)];
        const his = ed().past.filter((p) => p.label.startsWith("人"));
        tool(name, args);
        const step = msgs().find((m) => m.id === id)!.parts.slice(-1)[0];
        log.push(`AI：${name} ${JSON.stringify(args)} → ${step?.kind === "step" ? step.label : step?.kind}`);
        const lost = his.filter((p) => !ed().past.includes(p));
        // 「上一步」可以退到他的，但卡片一定要寫是他自己做的；其他的都不准動到
        if (lost.length && !(name === "undo_last" && !args.scope && lost.length === 1 && step?.kind === "step" && step.label.includes("你自己做的"))) return bad(`悄悄退掉了人做的 ${lost.map((p) => p.label).join("、")}`);
        if (k > 1 && roll(6) === 0) {
          clean = false;
          byHand();
        }
      }
      ev({ kind: "text", text: "好" });
      ev({ kind: "result", session_id: "s", text: "好" });
      ev({ kind: "done", code: 0 });
      seen.set(id, { before, after: look(), clean });
    } else if (what < 9) {
      const list = answers().filter((m) => canUndo(m.id, ed().past) || canRedo(m.id, ed().past) || offerOf(m.id, ed().past));
      const m = list[roll(Math.max(1, list.length))];
      if (!m) continue;
      const w = seen.get(m.id);
      const offer = offerOf(m.id, ed().past);
      if (offer && roll(2)) {
        const was = look();
        chat().undoMore(M, m.id);
        const part = msgs().find((x) => x.id === m.id)!.parts.find((p) => p.kind === "undo");
        log.push(`按 連我改的一起退（${offer}）`);
        if (part?.kind !== "undo" || !!part.done !== (offer === "undo")) return bad("清單卡片寫的跟實際不一樣");
        chat().undoMore(M, m.id);
        if (look() !== was) return bad("連我改的一起退：按兩次沒有回到原樣");
      } else if (canUndo(m.id, ed().past)) {
        const his = ed().past.filter((p) => p.label.startsWith("人") && !turnOf(m.id)!.on.includes(p));
        chat().undo(M, m.id);
        log.push(`按 復原 ${m.id.slice(-6)}`);
        if (his.some((p) => !ed().past.includes(p))) return bad("復原 AI 的那一則，連人做的也退掉了");
        // 它動手之前人又插手的，要回到的不是送出那一刻的樣子
        if (w?.clean && look() !== w.before) return bad("復原之後不是它動手前的樣子");
        if (!msgs().find((x) => x.id === m.id)!.parts.every((p) => p.kind !== "step" || !p.edit || p.undone)) return bad("復原了，卡片沒寫");
      } else if (canRedo(m.id, ed().past)) {
        chat().redo(M, m.id);
        log.push(`按 再套用 ${m.id.slice(-6)}`);
        // 做到一半人又剪了、自己又退掉的，做完當下的樣子不是它的
        if (w?.clean && look() !== w.after) return bad("再套用之後跟原本不一樣");
        if (msgs().find((x) => x.id === m.id)!.parts.some((p) => p.kind === "step" && p.edit && p.undone)) return bad("再套用了，卡片還寫已復原");
      }
    } else {
      const face = () => JSON.stringify([look(), ed().past.map((p) => [p.label, isMine(p)]), ed().future.map((p) => [p.label, isMine(p)]), msgs().map((m) => [canUndo(m.id, ed().past), canRedo(m.id, ed().past), offerOf(m.id, ed().past), m.parts])]);
      const was = face();
      log.push("重新整理");
      if (!reload()) return bad("重新整理之後復原紀錄接不回來");
      if (face() !== was) return bad(`重新整理之後不一樣了：${apart(was, face())}`);
    }
    for (const p of [...ed().past, ...ed().future]) if (isMine(p) === p.label.startsWith("人")) return bad(`「${p.label}」算錯是誰做的`);
    for (const m of answers()) {
      const turn = turnOf(m.id);
      if (turn && m.parts.some((p) => (p.kind === "step" && p.edit && p.undone) || (p.kind === "undo" && p.done)) && turn.on.some((p) => ed().past.includes(p)) && !turn.mixed) return bad(`卡片寫已復原，其實還在：${JSON.stringify(m.parts.filter((p) => p.kind !== "text"))} 退 ${turn.off.map((p) => p.label).join()} 做 ${turn.on.map((p) => p.label).join()} 現在 ${ed().past.map((p) => p.label).join()}`);
    }
  }
  return null;
}

describe("復原隨機測", () => {
  beforeEach(reset);
  it("人剪、AI 剪、復原、拿回來、重新整理怎麼排都對", () => {
    for (let seed = 1; seed <= 120; seed++) expect(walk(seed, 40)).toBeNull();
    // 整套一起跑、電腦忙的時候會慢很多
  }, 30_000);
});
