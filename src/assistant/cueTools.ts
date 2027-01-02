// 最後更新：2027-01-02 14:19（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：AI 也可以放在播放線那裡；說明講清楚按鈕現在怎麼用
import { bestSpot, spotHere, type CueSpot } from "../analysis/cueSpots";
import { t as tr } from "../i18n";
import { cueName, loadMusic } from "../pipeline/showMusic";
import { usePlayback } from "../store/playback";
import { useTranscript } from "../store/transcript";
import { cancelPlace, commitCue, cueNotes, cueNow, musicBeside, musicOf, showCue, spotForAdd, spotForMove, spotName, spotsOf } from "../timeline/cueActions";
import { derivedOf, editTimeline, sourceMs } from "../tracks/current";
import { removeCue } from "../tracks/cues";
import { derive } from "../tracks/derive";
import { endOf, mainOf, type CueKind } from "../tracks/model";
import { remap, removeClips } from "../tracks/ops";
import { spotOf } from "./editTools";
import { among, bool, clock, editsSince, given, LINE, lengthLine, needMain, NUM, open, pastNow, ToolError, type Args, type ToolOut, type ToolSpec } from "./kit";

const KINDS = ["opening", "break"] as const;
const ACTIONS = ["add", "move", "remove", "list"] as const;
const WHERE = ["at", "before_sentence", "before_chapter", "after_chapter"] as const;

const name = (kind: CueKind) => (kind === "opening" ? "開頭配樂" : "中場配樂");

const derivedFor = (mediaId: string, tl: Parameters<typeof derive>[0]) => derive(tl, mediaId, sourceMs(mediaId), useTranscript.getState().byMedia[mediaId]?.words ?? []);

function read(args: Args): { kind: CueKind; action: (typeof ACTIONS)[number] } {
  const kind = among(args.kind, "kind", KINDS);
  if (!kind) throw new ToolError("kind 要給 opening（開頭配樂）或 break（中場配樂）。");
  return { kind, action: among(args.action, "action", ACTIONS) ?? "add" };
}

/** 現在沒放這首的時間軸，和 AI 指定的（或最適合的）位置。 */
function plan(mediaId: string, kind: CueKind, args: Args) {
  const { tl } = open(mediaId);
  const base = removeCue(tl, kind);
  if (args.at === "playhead") {
    const now = cueNow(kind, mediaId);
    const spot = now ? spotForMove(mediaId, now, base, usePlayback.getState().outMs) : spotForAdd(mediaId);
    if (!spot) throw new ToolError(`${name(kind)}已經在播放線那裡了。`);
    return { tl, base, spots: [spot], spot };
  }
  const spots = spotsOf(mediaId, kind, base, usePlayback.getState().outMs);
  if (!WHERE.some((k) => given(args[k]))) return { tl, base, spots, spot: spots[bestSpot(spots)] };
  const { at, say } = spotOf(mediaId, args);
  const here = spotHere(derivedFor(mediaId, base), useTranscript.getState().byMedia[mediaId], remap(mainOf(tl).clips, mainOf(base).clips, at));
  const spot: CueSpot = here.at ? here : { ...here, title: say };
  return { tl, base, spots, spot };
}

/** 不用等音樂的：列位置、拿掉、換位置。要放新的回 null。 */
function quick(mediaId: string, args: Args): ToolOut | null {
  const { kind, action } = read(args);
  const { tl } = open(mediaId);
  const now = cueNow(kind, mediaId);
  if (action === "list") {
    const { spots } = plan(mediaId, kind, {});
    const best = bestSpot(spots);
    const at = now ? `現在放在 ${clock(now.clip.startMs)}–${clock(endOf(now.clip))}。` : "現在還沒放。";
    return { label: tr("看{name}可以放哪裡", { name: cueName(kind) }), text: `${name(kind)}：${at}\n可以放的位置（時間是還沒放這首的時候）：\n${spots.map((s, i) => `- ${clock(s.atMs)} ${spotName(s)}${i === best ? "（最適合）" : ""}`).join("\n")}` };
  }
  needMain(tl);
  if (now?.track.locked) throw new ToolError("放配樂的那一軌鎖住了，請使用者先解鎖。");
  if (action === "remove") {
    if (!now) throw new ToolError(`本來就沒有${name(kind)}。`);
    cancelPlace();
    editTimeline(mediaId, kind === "opening" ? "拿掉開頭配樂" : "拿掉中場配樂", (x) => removeCue(x, kind));
    return { edit: true, label: tr("拿掉了{name}", { name: cueName(kind) }), text: `拿掉了${now.cue.gapMs ? "，讓出來的空白也收掉了" : ""}。${lengthLine(derivedOf(mediaId))}` };
  }
  if (!now) {
    if (action === "move") throw new ToolError(`還沒有${name(kind)}，要放就用 action: add。`);
    return null;
  }
  if (!WHERE.some((k) => given(args[k]))) throw new ToolError(`已經有${name(kind)}了，在 ${clock(now.clip.startMs)}。要換位置就給 at、before_sentence、before_chapter 或 after_chapter。`);
  const { base, spot } = plan(mediaId, kind, args);
  return put(mediaId, kind, base, spot, musicOf(now));
}

function put(mediaId: string, kind: CueKind, base: Parameters<typeof commitCue>[2], spot: CueSpot, music: Parameters<typeof commitCue>[4]): ToolOut {
  // 先放再收預覽：使用者正在挑的可能是同一首，先收會把這首從專案拿掉，放下去就沒聲音
  const ok = commitCue(mediaId, kind, base, spot, music);
  cancelPlace();
  if (!ok) throw new ToolError("沒有變化。");
  showCue(kind);
  const x = cueNow(kind, mediaId)!;
  const notes = cueNotes(mediaId, kind, base, spot);
  return { edit: true, label: tr("{name}：{at}", { name: cueName(kind), at: spotName(spot) }), text: `${name(kind)}放在 ${clock(x.clip.startMs)}–${clock(endOf(x.clip))}（${spotName(spot)}），${kind === "opening" ? "前一段講完音樂就進來" : "前一段快講完音樂就墊進來，快播完新話題淡進來，中間只有音樂"}，後面的錄音整個往後讓了。之後再剪，它會跟著那個接點走。${lengthLine(derivedOf(mediaId))}${notes.map((s) => `\n要跟使用者說：${s}。`).join("")}` };
}

export const CUE_TOOL: ToolSpec = {
  name: "show_music",
  description:
    "節目固定的兩段配樂：kind 給 opening（開頭配樂，放在精華和正片中間，沒有精華就最前面，後面自動往後讓）或 break（中場配樂，放在中段換話題的地方，一樣空出時間、後面自動往後讓）。action：add 放上去（預設）、move 換位置、remove 拿掉、list 看可以放哪些地方。位置不給就自動挑最適合的；要指定就給 at（start、playhead＝使用者的播放線，或 m:ss）、before_sentence、before_chapter 或 after_chapter。旁邊已經有別的音樂會先擋下來，問過使用者再給 replace（true 換掉、false 兩段都留）。音樂、音量、淡化、避開講到一半的字都會自己處理，不用另外調。使用者說「加開頭音樂」「加中場音樂」「大哉問前面放音樂」用這個，不要用 add_audio。使用者自己按時間軸上的「開頭」「中場」：放在播放線那裡（挪到最近的停頓），放過再按是搬過去，播放線在最前面時自動找位置；換音樂、拿掉在旁邊的小箭頭。分完章節之後可以順口問一句要不要加，但他沒說要就不要放。",
  inputSchema: {
    type: "object",
    properties: { kind: { type: "string", enum: KINDS }, action: { type: "string", enum: ACTIONS }, at: { type: "string" }, before_sentence: LINE, before_chapter: NUM, after_chapter: NUM, replace: { type: "boolean" } },
    required: ["kind"],
    additionalProperties: false,
  },
  run: (mediaId, args) => {
    const out = quick(mediaId, args);
    if (!out) throw new ToolError("這裡放不了，換個方式再叫一次。");
    return out;
  },
  later: async (mediaId, args) => {
    const before = pastNow();
    let out = quick(mediaId, args);
    if (!out) {
      const { kind } = read(args);
      const first = plan(mediaId, kind, args); // 位置有問題先講，不要等音樂準備好才說
      const old = musicBeside(first.base, first.spot);
      const swap = bool(args.replace);
      if (old && swap === undefined) throw new ToolError(`那裡已經有「${old.name}」了，直接放會變成兩段音樂。先問使用者要不要換掉：要換就帶 replace: true，兩段都要就帶 replace: false。`);
      if (old?.locked && swap) throw new ToolError(`「${old.name}」那一軌鎖住了，請使用者先解鎖。`);
      const got = await loadMusic(mediaId, kind, false);
      if (!got) throw new ToolError("這個版本的主程式沒有附音樂。請使用者按時間軸上面的「開頭」或「中場」自己選一首。");
      const { base: now, spot } = plan(mediaId, kind, args);
      // 只拿掉音效軌上的那一段，主軌沒動，挑好的位置還是同一個
      const base = old && swap ? removeClips(now, [old.id]) : now;
      const from = pastNow();
      out = put(mediaId, kind, base, spot, got.music);
      return { ...out, made: editsSince(from) };
    }
    return { ...out, made: editsSince(before) };
  },
};
