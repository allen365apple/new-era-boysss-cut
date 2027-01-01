// 最後更新：2027-01-02 07:01（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新增：切回剪輯台時，把在上架工作台改的集數、章節名字帶回來
import { api } from "../api";
import { withEpisode } from "../analysis/shownotes";
import { pickBack } from "../analysis/studioBack";
import { withUndoToast } from "../commands/undoToast";
import { practicing } from "../guide/flag";
import { t } from "../i18n";
import { useEdits, type Side } from "../store/edits";
import { useProject } from "../store/project";
import { publishOf, usePublish } from "../store/shownotes";
import { useWebLink } from "./env";
import { sentChapters } from "./studioHandoff";
import { isLinked, lookAtLink } from "./studioLink";

let asking = false;

/** 切回來、打開專案時問一次。沒帶過去過、沒連著、問不到都安靜略過；不會為了問把工作台叫起來。 */
export async function askStudio(): Promise<void> {
  await lookAtLink();
  if (asking || !isLinked() || practicing() || useWebLink.getState().state !== "ok") return;
  asking = true;
  try {
    for (const { id } of useProject.getState().media) await one(id);
  } catch {
    // 舊的主程式沒有這個指令，或剛好斷線：下次切回來再問
  } finally {
    asking = false;
  }
}

async function one(mediaId: string): Promise<void> {
  const asked = publishOf(mediaId).studio?.id;
  if (!asked) return;
  const raw = await api.studioLinkBack(asked);
  // 等回話的時候可能換了專案、又按了一次「去上架」，或 AI 正在寫這一集的文案
  const { media } = useProject.getState();
  const desk = publishOf(mediaId);
  if (!raw || desk.studio?.id !== asked || usePublish.getState().running[mediaId] || practicing()) return;
  const file = media.find((m) => m.id === mediaId);
  if (!file) return;
  const got = pickBack(raw, desk.studio, { episodeNo: withEpisode(desk.meta, file.name).episodeNo, titles: new Map(sentChapters(mediaId).map((c) => [c.id, c.title])) });
  if (!got) return;

  const sections = useEdits.getState().sections[mediaId] ?? [];
  // 章節面板上看得到名字的就改那裡；沒塗顏色的、之前另外取過上架用名字的，改上架用的那一份
  const onPanel = (id: string) => !desk.chapterTitles[id] && sections.some((s) => s.id === id);
  const painted = new Map(Object.entries(got.titles).filter(([id]) => onPanel(id)));
  const rest = Object.fromEntries(Object.entries(got.titles).filter(([id]) => !onPanel(id)));
  const was = { episodeNo: desk.meta.episodeNo, chapterTitles: desk.chapterTitles };
  const now = { episodeNo: got.episodeNo ?? was.episodeNo, chapterTitles: Object.keys(rest).length ? { ...was.chapterTitles, ...rest } : was.chapterTitles };
  // 復原只放回名字；「換過了」留著，不然下次切回來又換一次
  const put = (from: typeof was, to: typeof was) => () => {
    const d = publishOf(mediaId);
    if (d.meta.episodeNo !== from.episodeNo || JSON.stringify(d.chapterTitles) !== JSON.stringify(from.chapterTitles)) return;
    usePublish.setState((s) => ({ byMedia: { ...s.byMedia, [mediaId]: { ...d, meta: { ...d.meta, episodeNo: to.episodeNo }, chapterTitles: to.chapterTitles } } }));
  };
  const side: Side = { undo: put(now, was), redo: put(was, now) };

  const n = Object.keys(got.titles).length;
  const text = !n ? t("集數照上架工作台改成 {no} 了", { no: now.episodeNo }) : got.episodeNo ? t("集數和 {n} 個章節名字照上架工作台更新了", { n }) : t("{n} 個章節名字照上架工作台更新了", { n });
  await withUndoToast(text, () => {
    usePublish.getState().setStudio(mediaId, { ...desk.studio!, took: { ...desk.studio!.took, ...got.took } });
    put(was, now)();
    if (painted.size) useEdits.getState().commit(mediaId, "取名字", { sections: sections.map((s) => (painted.has(s.id) ? { ...s, title: painted.get(s.id)! } : s)) }, false, undefined, side);
    else useEdits.getState().note(mediaId, "改上架資料", side);
  });
}
