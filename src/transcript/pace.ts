// 最後更新：2027-01-02 14:19（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：大約要多久跟模型選單用同一個數字
import { t } from "../i18n";
import type { Job } from "../store/jobs";
import { activeModel, useSpeech, waitFor, waitText } from "../store/speech";
import { formatDuration } from "../time";

/** 「已經跑 1:20，大約要 5 分鐘」。有百分比、或還沒開始辨識就不寫；匯入現成逐字稿的沒有實測過，只寫跑了多久。 */
export function paceText(job: Pick<Job, "phase" | "phaseAt" | "pct" | "imported" | "model">, durationMs = 0, now = Date.now()): string {
  if (job.phase !== "transcribe" || job.pct != null || !job.phaseAt) return "";
  const ran = now - job.phaseAt;
  const run = formatDuration(ran);
  const { models } = useSpeech.getState();
  const wait = job.imported ? null : waitFor(durationMs, models?.rows.find((m) => m.name === job.model) ?? activeModel(models), models?.device);
  if (!wait) return t("已經跑 {run}", { run });
  return ran > wait.ms ? t("已經跑 {run}，比預計久一點，還在跑", { run }) : t("已經跑 {run}，大約要 {est}", { run, est: waitText(wait.ms) });
}
