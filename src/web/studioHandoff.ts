// 最後更新：2027-01-02 07:00（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：帶過去之後記下編號，那邊改的名字才帶得回來
import { api, errMessage, type StudioEpisode } from "../api";
import { titledHints, withEpisode } from "../analysis/shownotes";
import { STUDIO_CHAPTERS } from "../analysis/studioBack";
import { t } from "../i18n";
import { handoffOf } from "../pipeline/shownotes";
import { srtOf } from "../pipeline/subtitles";
import { useProject } from "../store/project";
import { publishOf, usePublish } from "../store/shownotes";
import { toast } from "../ui";
import { isWeb } from "./env";
import { PUBLISH_TAB } from "./publish";
import { isLinked, lookAtLink } from "./studioLink";

/** 工作台收的標題最長這麼長。 */
const TITLE_MAX = 120;

/** 送出去的章節，和它們是剪輯台的哪一段。 */
export function sentChapters(mediaId: string): { id: string; ms: number; title: string }[] {
  return titledHints(handoffOf(mediaId)?.hints ?? [], publishOf(mediaId).chapterTitles)
    .map((h) => ({ id: h.id, ms: Math.max(0, Math.round(h.ms)), title: h.title.trim().slice(0, TITLE_MAX) }))
    .filter((c) => c.title)
    .slice(0, STUDIO_CHAPTERS);
}

/** 剪好的這一集，換成工作台看得懂的樣子。沒有逐字稿、或剪到一句都不剩是 null。只讀不寫。 */
export function studioEpisode(mediaId: string): StudioEpisode | null {
  const p = publishOf(mediaId);
  const hand = handoffOf(mediaId);
  const srt = srtOf(mediaId, p.output?.range ?? null);
  if (!hand || !srt) return null;
  const file = useProject.getState().media.find((m) => m.id === mediaId)?.name ?? "";
  const m = withEpisode(p.meta, file);
  return {
    name: file.replace(/\.[^./\\]+$/, "").slice(0, 200),
    srt,
    duration_ms: Math.round(hand.outMs),
    meta: { episode_no: m.episodeNo, guests: m.guests, sponsor: m.sponsor, links: m.links, notes: m.notes },
    chapters: sentChapters(mediaId).map(({ ms, title }) => ({ ms, title })),
  };
}

/** 工作台可能要等幾秒才打得開：空白分頁先寫一行字。已經有內容的分頁（上次的工作台、上架台）不動它。 */
function waiting(tab: Window): void {
  try {
    if (tab.location.href !== "about:blank") return;
    const d = tab.document;
    const look = getComputedStyle(document.body);
    d.title = t("上架工作台");
    d.body.textContent = t("正在打開上架工作台…");
    Object.assign(d.body.style, { margin: "0", height: "100vh", display: "grid", placeItems: "center", font: `15px ${look.fontFamily}`, color: look.color, background: look.backgroundColor });
  } catch {
    // 停在工作台的分頁碰不到，照舊就好
  }
}

/**
 * 帶到網頁版的工作台。done = 已經在那邊打開；不然就照舊開剪輯台自己的上架台
 * （`tab` 是已經開好的空白分頁：瀏覽器只准在按下去的當下開）。
 */
export async function sendToStudio(mediaId: string | null): Promise<{ done: boolean; tab?: Window }> {
  if (!mediaId || !isLinked()) return { done: false };
  const tab = isWeb() ? window.open("", PUBLISH_TAB) : null;
  if (isWeb() && !tab) return { done: false };
  if (tab) waiting(tab);
  try {
    const episode = studioEpisode(mediaId);
    if (!episode) return { done: false, tab: tab ?? undefined };
    const marks = sentChapters(mediaId).map(({ id, ms }) => ({ id, ms }));
    const url = await api.studioLinkHandoff(episode);
    const id = new URL(url).searchParams.get("from");
    // 換過的紀錄留著：再帶一次，人改回來的名字也不會又被蓋掉
    if (id) usePublish.getState().setStudio(mediaId, { id, marks, took: publishOf(mediaId).studio?.took ?? {} });
    if (!tab) {
      await api.openExternal(url);
      return { done: true };
    }
    try {
      tab.opener = null; // 那一頁不需要碰得到剪輯台
    } catch {
      // 已經停在工作台的分頁，本來就碰不到
    }
    tab.location.href = url;
    tab.focus();
    return { done: true };
  } catch (e) {
    toast.error(t("沒有帶到工作台，先用剪輯台裡的上架台：{why}", { why: errMessage(e) }));
    return { done: false, tab: tab ?? undefined };
  } finally {
    void lookAtLink();
  }
}
