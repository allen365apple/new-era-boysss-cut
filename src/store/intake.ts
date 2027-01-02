// 最後更新：2027-01-02 14:15（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新增：放進錄音後中間那個進度視窗什麼時候開、什麼時候收，以及失敗的原因
import { create } from "zustand";
import { noteTrouble } from "../report/log";
import { toast } from "../ui";
import { useJobs, type Job } from "./jobs";
import { useProject } from "./project";
import { useTranscript } from "./transcript";

/** 忙了這麼久才跳：很快做完的不跳。 */
export const SHOW_MS = 600;
/** 跳出來至少留這麼久，不要一閃就過。 */
const KEEP_MS = 800;
/** 兩個步驟中間的空檔在這以內，視窗不關。 */
const GAP_MS = 500;

export interface Win {
  open: boolean;
  /** 從什麼時候開始忙、開始閒（沒有就是 0）。 */
  busyAt: number;
  idleAt: number;
  openAt: number;
}
export const CLOSED: Win = { open: false, busyAt: 0, idleAt: 0, openAt: 0 };

/** 每隔一下看一次：該開、該關、還是照舊。asking = 正在問他問題，問的時間不算。 */
export function nextWin(w: Win, { busy, asking }: { busy: boolean; asking: boolean }, now: number): Win {
  if (asking) return w.open || !w.busyAt ? w : { ...w, busyAt: now };
  if (busy) {
    const busyAt = w.busyAt || now;
    if (!w.open && now - busyAt >= SHOW_MS) return { open: true, busyAt, idleAt: 0, openAt: now };
    return w.busyAt && !w.idleAt ? w : { ...w, busyAt, idleAt: 0 };
  }
  if (!w.open) return w.busyAt ? CLOSED : w;
  const idleAt = w.idleAt || now;
  if (now - idleAt >= GAP_MS && now - w.openAt >= KEEP_MS) return CLOSED;
  return w.idleAt ? w : { ...w, idleAt };
}

export interface Failure {
  /** split：麥克風沒分開，但錄音會照一般的開。 */
  what: "add" | "split" | "words" | "wave";
  why: string;
}

interface Intake {
  /** 正在把檔案放進來（探測、拆、接、問問題都算）。 */
  running: number;
  /** 進度視窗開著（先收起來的不算）。 */
  open: boolean;
  /** 先收起來了：這一趟都做完之前不再跳。 */
  folded: boolean;
  /** 這一趟按了取消：後面排著的檔也不用再開。 */
  stopped: boolean;
  failed: Failure[];
}
export const useIntake = create<Intake>(() => ({ running: 0, open: false, folded: false, stopped: false, failed: [] }));

/** 放檔案進來的整段過程包在這裡面。 */
export async function intake<T>(run: () => Promise<T>): Promise<T> {
  useIntake.setState((s) => ({ running: s.running + 1, folded: false, stopped: false }));
  try {
    return await run();
  } finally {
    useIntake.setState((s) => ({ running: s.running - 1 }));
  }
}

/** 沒做成：進度視窗開著就在同一個視窗裡講，不然照舊跳提示。 */
export function sayFailed(why: string, what: Failure["what"] = "add"): void {
  if (!useIntake.getState().open) return void toast.error(why);
  noteTrouble(why);
  useIntake.setState((s) => ({ failed: [...s.failed, { what, why }] }));
}

const live = (j: Job) => j.status === "running" || j.status === "queued";
/** 同時有好幾件在跑時，先講前面這幾種。 */
const ORDER = ["stems", "merge", "analyze", "waveform"] as const;

/** 現在要講的是哪一件。配樂和各支麥克風的波形在背景算就好，不擋人。 */
export function jobNow(jobs: readonly Job[], main: string | null): Job | null {
  for (const kind of ORDER) {
    const j = jobs.find((x) => x.kind === kind && live(x) && (kind === "stems" || kind === "merge" || (!!main && x.mediaId === main)));
    if (j) return j;
  }
  return null;
}

/** 時間軸上已經有東西可以剪：可以先收起來邊等邊做。 */
export const canWork = (): boolean => {
  const id = useProject.getState().activeMediaId;
  return !!id && !!useTranscript.getState().local[id];
};

/** 大約還要多久（毫秒）。剛開始、或剩沒多少就不講，講了也不準。 */
export function leftMs(ranMs: number, pct: number | null): number | null {
  if (pct == null || pct < 8 || ranMs < 4000) return null;
  const left = (ranMs * (100 - pct)) / pct;
  return left >= 8000 ? left : null;
}

/** 取消：跟左下角那一列的叉叉同一條路，後端會真的停。 */
export function cancelNow(id: string): void {
  useIntake.setState({ stopped: true });
  useJobs.getState().cancel(id);
}
