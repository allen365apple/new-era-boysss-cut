// 最後更新：2027-01-02 16:28（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：AI 分的章節最多 8 段、每段小重點最多 3 個
// 分析章節：把整份逐字稿交給 AI，要回大段與小重點。
import { api, errMessage } from "../api";
import { outputLanguageLine } from "../analysis/lang";
import { applySections, basisOf, capParts, capPoints, normalizeOutline, NOTE_MAX, OUTLINE_SCHEMA, OUTLINE_SYSTEM, outlinePrompt, saysHowMany, transcriptKey } from "../analysis/outline";
import { aiOutputLanguage, t } from "../i18n";
import { shownChapters } from "../store/chapters";
import { useEdits } from "../store/edits";
import { newJobId, useJobs } from "../store/jobs";
import { freeOutlineOf, outlineOf, useOutline } from "../store/outline";
import { SHARED_ID } from "../llm/shared";
import { agentBackend, aiState, primaryModel, useSettings } from "../store/settings";
import { useTranscript } from "../store/transcript";
import { toast } from "../ui";
import { habits } from "../journal/guide";
import { noteOutline } from "../journal/store";
import { chapterize } from "./chapterize";

/** 一集 90 分鐘實測約一分鐘；慢的模型給足時間，不要讀到一半被砍掉。 */
/** 推理強度開到最高，一集可能要十幾分鐘。 */
const TIMEOUT_MS = 1_800_000;

const running = new Set<string>();

/** 不能自己開始：確定沒有 AI 可以用（還沒查完不算），或選的是共用的付費 API，那個只在人按下去才花。 */
function noAi(): boolean {
  if (agentBackend() === SHARED_ID) return true;
  const st = aiState(agentBackend(), useSettings.getState());
  return st === "missing" || st === "login" || st === "unset";
}

/**
 * 分析一次。同一個檔案同時只跑一份；失敗不自動重試，讀完整集是要花使用者額度的。
 *
 * `auto` = 逐字稿剛準備好時自己跑的那一次：沒有 AI 就安靜跳過，失敗也只留在面板上。
 * `free` = 不看使用者塗的顏色，AI 自己從頭分；結果另外存，照顏色分的那份留著。
 * `note` = 使用者開始前交代 AI 的話（例如「第 2、3 段合成一段」）。有交代而且已經有章節，就把畫面上現在的章節一起給 AI，
 *   請它以那份為底去改；在「照顏色」那一頁，改完直接換到時間軸上（一筆復原）。
 */
export async function runOutline(mediaId: string, opts: { auto?: boolean; free?: boolean; note?: string } = {}): Promise<void> {
  const tr = useTranscript.getState().byMedia[mediaId];
  if (!tr?.sentences.length || running.has(mediaId)) return;
  // 同一份逐字稿已經分過就不再自動重分：花額度，邊界也會跟已經剪掉的對不上
  if (opts.auto && (noAi() || outlineOf(mediaId))) return;
  running.add(mediaId);
  const id = newJobId();
  const { upsert } = useJobs.getState();
  let canceled = false;
  upsert({ id, kind: "outline", mediaId, step: t("AI 正在讀逐字稿"), pct: null, status: "running", cancel: () => void ((canceled = true), running.delete(mediaId)) });
  try {
    const lang = outputLanguageLine(aiOutputLanguage(tr.language));
    const painted = useEdits.getState().sections[mediaId] ?? [];
    // 沒塗顏色的時候本來就是 AI 自己分，存在原本的位置
    const free = !!opts.free && painted.length > 0;
    const note = (opts.note ?? "").trim().slice(0, NOTE_MAX);
    // 他說的「第幾段」是面板上現在列的那一份：在這裡現抓，等的時候逐字稿被換掉重跑也對得上
    const main = outlineOf(mediaId);
    const shown = note ? shownChapters(main, freeOutlineOf(mediaId), painted, free ? "free" : "color", applySections(main, painted, tr)).parts : [];
    const revise = shown.length > 0;
    const sections = free || revise ? [] : painted;
    const raw = await api.claudeStructured(outlinePrompt(tr, lang + habits(), sections, { note, parts: shown }), OUTLINE_SCHEMA, primaryModel(), OUTLINE_SYSTEM, TIMEOUT_MS, agentBackend());
    if (canceled) return;
    const now = useTranscript.getState().byMedia[mediaId];
    // 等的時候逐字稿被換掉了：句子編號對不上，這份不能用
    if (!now || transcriptKey(now) !== transcriptKey(tr)) {
      upsert({ id, status: "canceled", endedAt: Date.now() });
      running.delete(mediaId);
      // 換上的那一份還沒有人讀過，接著讀它。記號交給它，收尾時別拿掉
      canceled = true;
      return runOutline(mediaId, opts);
    }
    const made = normalizeOutline(raw, now, { basis: basisOf(sections, now) });
    if (!made) throw new Error(t("AI 沒有分出章節，再試一次"));
    // 最多 8 段，AI 沒照做就併起來。塗好的、現有章節改出來的、交代裡講了要幾段的，段數聽使用者的
    const few = sections.length || revise || saysHowMany(note) ? made : capParts(made, now);
    // 每段最多 3 個小重點；交代裡特別講到小重點的照他的
    const outline = /小重點|子章節|小節/.test(note) ? few : { ...few, parts: few.parts.map((p) => ({ ...p, points: capPoints(p.points, now) })) };
    // AI 當下分的結果留一份：之後會被調整、被下一次分析蓋掉
    noteOutline(mediaId, outline, now, note);
    const store = useOutline.getState();
    if (free) store.setFree(mediaId, outline);
    else if (revise && useEdits.getState().sections[mediaId]?.length) {
      if (outline.parts.length === shown.length && outline.parts.every((p, i) => p.from === shown[i].from)) {
        // 交代的不是怎麼分（人名、標題的語氣…）：分段沒變，只換名字和小重點，時間軸不用動
        store.set(mediaId, { ...outline, basis: basisOf(useEdits.getState().sections[mediaId], now) });
        toast.success(t("分段沒變，名字和重點照你交代的更新了"));
      } else {
        // 照交代改過的分法：時間軸上的章節跟著換；沒被改到的段落顏色和位置留著
        const n = chapterize(mediaId, outline, { revise: true });
        if (!n) throw new Error(t("AI 沒有分出章節，再試一次"));
        toast.success(t("照你說的重新分成 {n} 段了", { n }));
      }
    } else {
      // 照顏色重分之前，原本 AI 自己分的那份先留到旁邊，之後還切得回去看
      const old = outlineOf(mediaId);
      if (outline.basis && old && !old.basis && !freeOutlineOf(mediaId)) store.setFree(mediaId, old);
      store.set(mediaId, outline);
      // 還沒塗過顏色：分好就直接照章節切開、上色，不用自己一段一段塗
      if (!useEdits.getState().sections[mediaId]?.length) {
        const n = chapterize(mediaId, outline);
        if (n) toast.success(t("照章節切成 {n} 段、上好顏色了", { n }));
      }
    }
    upsert({ id, status: "done", step: t("完成"), pct: 100, endedAt: Date.now() });
  } catch (e) {
    if (canceled) return;
    const error = errMessage(e);
    upsert({ id, status: "error", step: t("失敗"), error, endedAt: Date.now() });
    if (!opts.auto) toast.error(error);
  } finally {
    if (!canceled) running.delete(mediaId);
  }
}
