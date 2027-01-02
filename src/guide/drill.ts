// 最後更新：2027-01-02 14:30（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新檔：練快捷鍵：按對了沒、按到別的鍵、用滑鼠做的怎麼提醒
import { create } from "zustand";
import { capsOf, chordOf, parseShortcut, sameChord, typingTarget } from "../commands/shortcut";

export interface Drill {
  /** 要按的鍵（跟指令的 shortcuts 同一種寫法）。 */
  key: string;
  /** 複習時這幾個也算對。 */
  or?: readonly string[];
  /** 要做幾次。 */
  times: number;
  /** 一次裡要連按好幾下的（L 快轉）：共幾下、現在第幾下。 */
  taps?: { of: number; now: () => number };
  /** 複習：先不給看是哪個鍵。 */
  quiz?: boolean;
}

/** 沒照著按：按到別的鍵，或是用滑鼠做到的。 */
export type Miss = { by: "key"; caps: string[] } | { by: "mouse" };

interface DrillState {
  /** 正在練的那一步；null = 現在不是在練鍵。 */
  on: Drill | null;
  rep: number;
  /** 手指現在壓著的鍵帽（⌘ 和字母各自亮）。 */
  down: string[];
  miss: Miss | null;
  misses: number;
  /** 複習時已經給看答案了。 */
  shown: boolean;
  /** 最後一次按對、最後一次動滑鼠是什麼時候。 */
  hitAt: number;
  mouseAt: number;
}
const FRESH = { rep: 0, down: [] as string[], miss: null, misses: 0, shown: false, hitAt: 0, mouseAt: 0 };
export const useDrill = create<DrillState>(() => ({ on: null, ...FRESH }));

/** 換到下一步（或離開）。 */
export const setDrill = (on: Drill | null): void => useDrill.setState({ on, ...FRESH });
/** 同一步再來一次：提醒的字先收掉。 */
export const nextRep = (rep: number): void => useDrill.setState({ rep, miss: null, hitAt: 0, mouseAt: 0 });

/** 複習時錯兩次就給看，不要卡住人。 */
export const SHOW_AFTER = 2;
export const missed = (miss: Miss): void =>
  useDrill.setState((s) => {
    const misses = s.misses + 1;
    return { miss, misses, shown: s.shown || misses >= SHOW_AFTER };
  });

type KeyLike = Parameters<typeof chordOf>[0];
const MODS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn"]);
/** 換焦點、關視窗、系統的鍵：按了不算按錯。 */
const IGNORE = /^(Tab|Escape|F\d{1,2}|Dead|Unidentified)$/;

/** 按下去的這一下：ok 就是這顆；mod 只壓了 ⌘ 之類的；skip 不管它；其他就是按錯，回按到哪幾顆。 */
export function judge(e: KeyLike, d: Drill): "ok" | "mod" | "skip" | string[] {
  if (MODS.has(e.key)) return "mod";
  if (IGNORE.test(e.key)) return "skip";
  const c = chordOf(e);
  return [d.key, ...(d.or ?? [])].some((k) => sameChord(parseShortcut(k), c)) ? "ok" : capsOf(c);
}

/** 聽鍵盤和滑鼠。快捷鍵照常由剪輯台自己處理，這裡只在旁邊看。 */
export function watchKeys(): () => void {
  const at = () => useDrill.getState();
  let lift = 0;
  const release = () => at().down.length && useDrill.setState({ down: [] });
  const onDown = (e: KeyboardEvent) => {
    const d = at().on;
    if (!d || e.repeat || document.body.dataset.modalCount || typingTarget(e)) return;
    const r = judge(e, d);
    if (r === "skip") return;
    const held = capsOf(chordOf(e));
    useDrill.setState({ down: r === "mod" ? held.slice(0, -1) : held });
    window.clearTimeout(lift);
    // Mac 壓著 ⌘ 的時候收不到字母鍵放開，自己彈回來
    if (r !== "mod") lift = window.setTimeout(release, 260);
    if (r === "ok") useDrill.setState({ hitAt: Date.now(), miss: null });
    else if (r !== "mod") missed({ by: "key", caps: r });
  };
  const onUp = (e: KeyboardEvent) => void (MODS.has(e.key) && release());
  const onMouse = () => at().on && useDrill.setState({ mouseAt: Date.now() });
  window.addEventListener("keydown", onDown, true);
  window.addEventListener("keyup", onUp, true);
  window.addEventListener("pointerdown", onMouse, true);
  window.addEventListener("blur", release);
  return () => {
    window.clearTimeout(lift);
    window.removeEventListener("keydown", onDown, true);
    window.removeEventListener("keyup", onUp, true);
    window.removeEventListener("pointerdown", onMouse, true);
    window.removeEventListener("blur", release);
  };
}
