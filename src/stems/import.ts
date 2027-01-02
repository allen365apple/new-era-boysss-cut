// 最後更新：2027-01-02 14:51（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：空的聲道用白話說明是什麼
// 匯入分軌錄音：錄音機的 WAV 一個檔裡有很多聲道（前兩個是混好的，後面每支麥克風一個）。
// 這裡把它拆成各自的音檔，空的聲道問一聲要不要拿掉。原本的錄音不動。
import { listen } from "@tauri-apps/api/event";
import { api, type StemPick, type StemsProgress } from "../api";
import { t } from "../i18n";
import { useEdits } from "../store/edits";
import { newJobId, useJobs } from "../store/jobs";
import { useProject } from "../store/project";
import { pickOpenFiles, toast, uiConfirm } from "../ui";
import { AUDIO_EXTENSIONS } from "../brand";
import { formatMs } from "../time";
import { EMPTY_DB, type Stem, type Stems } from "./model";

/** 聲道數到這裡就當成分軌錄音（前兩個是混音）。 */
export const MULTI = 3;
/** 兩邊長度差在這以內（毫秒）算一樣長。 */
const SAME_MS = 100;

export interface Mic {
  /** 錄音檔裡的第幾聲道（從 1 算）。 */
  channel: number;
  empty: boolean;
}

/** 混音後面的每個聲道，哪幾個是空的。 */
export const micsOf = (peakDb: readonly number[]): Mic[] => peakDb.slice(2).map((db, i) => ({ channel: i + 3, empty: !(db >= EMPTY_DB) }));

/**
 * 拆出來的檔放哪：錄音旁邊的「<檔名> 分軌」資料夾。幾個檔接成一份的，名字帶頭尾兩個檔名，
 * 才不會跟只拆第一個檔的撞在一起。
 */
export function outPaths(paths: readonly string[]): { mix: string; mic: (channel: number) => string } {
  const first = paths[0];
  const cut = Math.max(first.lastIndexOf("/"), first.lastIndexOf("\\"));
  const sep = first.includes("\\") && !first.includes("/") ? "\\" : "/";
  const stem = (p: string) => p.slice(Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\")) + 1).replace(/\.[^.]+$/, "");
  const base = paths.length > 1 ? `${stem(first)}-${stem(paths[paths.length - 1])}` : stem(first);
  const at = `${first.slice(0, cut + 1)}${base} ${t("分軌")}${sep}${base}`;
  return { mix: `${at} ${t("混音")}.wav`, mic: (channel) => `${at} ${t("聲道")} ${channel}.wav` };
}

/** 照檔名排（POD00002 排在 POD00010 前面）。 */
export const byName = (paths: readonly string[]): string[] => [...paths].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

export const sameLength = (aMs: number, bMs: number): boolean => Math.abs(aMs - bMs) <= SAME_MS;

interface Split {
  /** 混音那一個檔；沒要就是 null。 */
  mix: string | null;
  /** 留下來的每一條；空的聲道沒有檔案。 */
  mics: (Mic & { path: string | null })[];
}

/** 掃過、問過、拆好。使用者中途取消回 null。mainMs：要跟這麼長的主錄音對得起來。 */
async function split(paths: string[], withMix: boolean, mainMs?: number): Promise<Split | null> {
  const jobs = useJobs.getState();
  const id = newJobId();
  // 剛好做完那一下才按的取消：後端已經沒東西可停，這裡也要認
  let gone = false;
  const cancel = () => {
    gone = true;
    void api.mediaCancel(id).catch(() => {});
  };
  jobs.upsert({ id, kind: "stems", mediaId: "", step: t("正在聽每支麥克風有沒有聲音"), pct: 0, status: "running", cancel });
  const unlisten = await listen<StemsProgress>("stems-progress", (ev) => {
    if (ev.payload.job_id === id) useJobs.getState().upsert({ id, pct: Math.round(ev.payload.pct) });
  });
  const stop = (status: "done" | "canceled" | "error") => {
    unlisten();
    // 取消、沒拆成：這次新寫的檔收掉（跟接錄音同一套）
    void api.jobSettle(id, status === "done").catch(() => {});
    useJobs.getState().remove(id);
    return status;
  };
  try {
    const scan = await api.stemsScan(id, paths);
    if (!scan || gone) return stop("canceled"), null;
    const totalMs = (scan.files.reduce((s, f) => s + f.frames, 0) / scan.sample_rate) * 1000;
    if (mainMs !== undefined && !sameLength(totalMs, mainMs)) throw new Error(t("分軌錄音（{a}）跟主錄音（{b}）不一樣長，對不起來", { a: formatMs(totalMs), b: formatMs(mainMs) }));
    const all = micsOf(scan.peak_db);
    const empty = all.filter((m) => m.empty).length;
    const drop =
      empty > 0 &&
      (await uiConfirm(t("錄音機的每個麥克風孔各錄成一個聲道。這份有 {n} 個，其中 {e} 個完全沒有聲音，通常是沒接麥克風。\n拿掉不會少掉任何聲音，要拿掉嗎？", { n: scan.channels, e: empty }), { title: t("空的聲道"), confirmText: t("拿掉"), cancelText: t("留著") }));
    const kept = all.filter((m) => !(drop && m.empty));
    const out = outPaths(paths);
    const picks: StemPick[] = [...(withMix ? [{ channels: [0, 1], out: out.mix }] : []), ...kept.filter((m) => !m.empty).map((m) => ({ channels: [m.channel - 1], out: out.mic(m.channel) }))];
    if (picks.length) {
      useJobs.getState().upsert({ id, step: t("正在把每支麥克風分開"), pct: 0 });
      if (!(await api.stemsExtract(id, paths, picks)) || gone) return stop("canceled"), null;
    }
    stop("done");
    return { mix: withMix ? out.mix : null, mics: kept.map((m) => ({ ...m, path: m.empty ? null : out.mic(m.channel) })) };
  } catch (e) {
    stop("error");
    throw e;
  }
}

/** 拆好的檔加進專案（不出現在清單、不變成主錄音），變成分軌的條目。麥克風先靜音：聲音跟加之前一樣。 */
async function toStems(mainId: string, mics: Split["mics"], taken: ReadonlySet<string>): Promise<Stem[]> {
  const used = new Set([mainId, ...taken]);
  const list: Stem[] = [];
  for (const m of mics) {
    const id = `ch${m.channel}-${Date.now().toString(36)}${list.length}`;
    if (!m.path) {
      list.push({ id, mediaId: null, channel: m.channel });
      continue;
    }
    const mediaId = await useProject.getState().openMedia(m.path, { activate: false });
    // 檔案的代號看大小和頭尾：兩條頭尾一模一樣的分不出來，只能留一條
    if (used.has(mediaId)) {
      toast.error(t("第 {n} 聲道跟另一條分不出來，沒有加進來", { n: m.channel }));
      continue;
    }
    used.add(mediaId);
    list.push({ id, mediaId, channel: m.channel, muted: true });
  }
  return list;
}

const sayMuted = () => toast.info(t("麥克風那幾條先關著（M），現在聽到的還是混音"));

/**
 * 開一份分軌錄音當主錄音（幾個檔就照給的順序接起來）；activate = false 只放進清單，不換掉現在的主錄音。回主錄音的 id；使用者取消回 null。
 * 後端太舊或不是 WAV 會丟錯，呼叫的人退回一般的開法。
 */
export async function openMulti(paths: readonly string[], activate = true): Promise<string | null> {
  const r = await split([...paths], true);
  if (!r?.mix) return null;
  const mainId = await useProject.getState().openMedia(r.mix, { activate });
  const list = await toStems(mainId, r.mics, new Set());
  if (list.length) {
    useEdits.getState().commit(mainId, "加入分軌", { stems: { list } }, false);
    if (list.some((x) => x.mediaId)) sayMuted();
  }
  return mainId;
}

/** 這個檔是不是跟主錄音一樣長、還沒變成分軌：多半是同一場的另一支麥克風。 */
export function couldLink(mainId: string, mediaId: string): boolean {
  const ms = (id: string) => useProject.getState().media.find((m) => m.id === id)?.probe?.duration_ms ?? 0;
  const linked = useEdits.getState().stems[mainId]?.list.some((x) => x.mediaId === mediaId);
  return mediaId !== mainId && !linked && ms(mediaId) > 0 && sameLength(ms(mediaId), ms(mainId));
}

/** 已經在專案裡的檔變成主錄音的分軌，之後一起剪。先靜音，聲音跟加之前一樣。 */
export function linkMedia(mainId: string, mediaId: string): void {
  const now: Stems = useEdits.getState().stems[mainId] ?? { list: [] };
  useEdits.getState().commit(mainId, "加入分軌", { stems: { ...now, list: [...now.list, { id: `add-${Date.now().toString(36)}`, mediaId, muted: true }] } }, false);
  sayMuted();
}

/** 幫已經開著的主錄音加上分軌：選錄音機的原始檔（多聲道），或每個人各自的音檔。 */
export async function attachStems(mainId: string): Promise<void> {
  const main = useProject.getState().media.find((m) => m.id === mainId);
  if (!main) return;
  const picked = byName(await pickOpenFiles([{ name: t("音訊"), extensions: AUDIO_EXTENSIONS }]));
  if (!picked.length) return;
  const mainMs = main.probe?.duration_ms ?? 0;
  const probes = await Promise.all(picked.map((p) => api.mediaProbe(p)));
  const multi = probes.filter((p) => (p.audio?.channels ?? 0) >= MULTI).length;
  if (multi && multi !== picked.length) throw new Error(t("錄音機的多聲道檔和一般音檔要分兩次加"));
  let mics: Split["mics"];
  if (multi) {
    const r = await split(picked, false, mainMs);
    if (!r) return;
    mics = r.mics;
  } else {
    const off = probes.find((p) => !sameLength(p.duration_ms, mainMs));
    if (off) throw new Error(t("「{name}」（{a}）跟主錄音（{b}）不一樣長，對不起來", { name: off.path.split(/[\\/]/).pop() ?? off.path, a: formatMs(off.duration_ms), b: formatMs(mainMs) }));
    mics = picked.map((path) => ({ channel: 0, empty: false, path }));
  }
  const now: Stems = useEdits.getState().stems[mainId] ?? { list: [] };
  const taken = new Set(now.list.flatMap((x) => (x.mediaId ? [x.mediaId] : [])));
  const list = (await toStems(mainId, mics, taken)).map((x) => (x.channel ? x : { id: x.id, mediaId: x.mediaId, ...(x.muted ? { muted: true } : {}) }));
  if (!list.length) return;
  useEdits.getState().commit(mainId, "加入分軌", { stems: { ...now, list: [...now.list, ...list] } }, false);
  if (list.some((x) => x.mediaId)) sayMuted();
}
