// 最後更新：2027-01-02 14:51（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：說話已經對準、只是配樂拉低平均的，照實說，不講成沒調好
// 輸出完的音量說明：有沒有對準預定的響度；沒有的話為什麼、可以怎麼辦。
// 沒對準最常見的原因不是壞掉，是錄音很小聲、又有幾個特別大聲的地方，再拉就破音。不講的話，人會去改一個改不動的設定。
import type { Params } from "../../i18n";

export interface LoudnessInput {
  /** 成品量到的響度（LUFS）。 */
  outputLufs: number | null;
  /** 成品量到的真實峰值（dBTP）。 */
  outputTp: number | null;
  targetLufs: number;
  /** 允許的真實峰值上限（dBTP，預設 TRUE_PEAK_DBTP）。 */
  truePeakDbtp?: number;
  /** 總音量是手動調的，沒有自動對準目標。 */
  manual?: boolean;
  /** 說話本身已經對準了，整集比較小聲只是因為配樂：說話是多少（spec.ts 的 voiceOnTarget）。 */
  voiceLufs?: number | null;
}

export type LoudnessCause = "ok" | "unknown" | "peak" | "manual" | "music" | "headroom" | "loud" | "quiet";

export interface LoudnessNote {
  cause: LoudnessCause;
  title: string;
  vars?: Params;
  /** 為什麼、可以怎麼辦。對準了就沒有。 */
  detail?: string;
}

/**
 * 真實峰值上限（dBTP）。
 * Apple 要求成品 ≤ −1，而編碼成 mp3 / aac 時峰值會再冒高：上限 −1.5 時實測成品到 −0.7。
 * 所以編碼前先壓到 −2；Spotify 的 Podcast 廣告規格也是 −2。
 */
export const TRUE_PEAK_DBTP = -2;

/** 差這麼多以內算對準了；超過 LUFS_FAR 就不是「一點」。 */
export const LUFS_OK = 0.5;
export const LUFS_FAR = 1.5;

/** 峰值離上限這麼近就算「被上限擋住了」。 */
const AT_CEILING_DB = 0.3;

const DETAIL: Record<Exclude<LoudnessCause, "ok">, string> = {
  unknown: "檔案已經存好了，只是不知道多大聲。可以點開聽一下。",
  peak: "最大聲的地方超過上限，有些平台轉檔後會聽到破音。把「聲音」面板的總音量調小一點再輸出。",
  manual: "想對準就按「再輸出一次」，視窗裡可以改成自動。",
  music: "配樂比說話小聲，所以整集平均是 {lufs}。不用再調，節目越長差得越少。",
  headroom: "有幾個地方特別大聲，整集再拉大就會破音，所以停在這裡。想更大聲：「進階」的「不壓縮」不要勾，或打開「聲音」面板的壓縮器。",
  loud: "平台播放時會自動調小，不會壞掉。可以看看配樂是不是太大聲。",
  quiet: "安靜的地方比較多。勾「進階」的「逐段音量平衡」再輸出一次，通常會好一些。",
};

const num = (v: number) => v.toFixed(1).replace("-", "−");
/** 說給人聽的響度：整數就不寫小數。 */
export const lufsText = (v: number) => num(v).replace(/\.0$/, "");

export function loudnessNote(i: LoudnessInput): LoudnessNote {
  if (i.outputLufs == null) return { cause: "unknown", title: "沒有量到音量", detail: DETAIL.unknown };
  if (i.outputTp != null && i.outputTp > 0) return { cause: "peak", title: "有些地方可能會破音", detail: DETAIL.peak };
  const delta = i.outputLufs - i.targetLufs;
  const vars = { lufs: num(i.outputLufs), target: num(i.targetLufs) };
  if (Math.abs(delta) <= LUFS_OK) return { cause: "ok", title: "音量對準了（{lufs} LUFS）", vars };
  if (i.manual) {
    const said = { lufs: lufsText(i.outputLufs), target: lufsText(i.targetLufs) };
    return { cause: "manual", title: delta > 0 ? "成品是 {lufs}，比 {target} 大聲（總音量是手動的）" : "成品是 {lufs}，比 {target} 小聲（總音量是手動的）", vars: said, detail: DETAIL.manual };
  }
  if (delta < 0 && i.voiceLufs != null) return { cause: "music", title: "說話的音量對準了（{voice} LUFS）", vars: { ...vars, voice: num(i.voiceLufs) }, detail: DETAIL.music };
  const far = Math.abs(delta) > LUFS_FAR;
  const title = delta > 0 ? (far ? "比預定大聲不少（{lufs}，預定 {target}）" : "比預定大聲一點（{lufs}，預定 {target}）") : far ? "比預定小聲不少（{lufs}，預定 {target}）" : "比預定小聲一點（{lufs}，預定 {target}）";
  const ceiling = i.truePeakDbtp ?? TRUE_PEAK_DBTP;
  const cause: Exclude<LoudnessCause, "ok"> = delta > 0 ? "loud" : i.outputTp != null && i.outputTp >= ceiling - AT_CEILING_DB ? "headroom" : "quiet";
  return { cause, title, vars, detail: DETAIL[cause] };
}
