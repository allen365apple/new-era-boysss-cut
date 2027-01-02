// 最後更新：2027-01-02 17:17（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：同一個音檔只查一次
// 混音要用的資料從 store 拿：每個音檔在哪裡、哪裡有人說話。
import type { Region } from "./duck";
import { mergeRegions, voiceOut } from "./duck";
import { mixOf, type MixClip, type MixInput } from "./mix";
import { derivedOf, timelineOf } from "../tracks/current";
import type { Derived } from "../tracks/derive";
import { endOf } from "../tracks/model";
import { zoneOf } from "../tracks/zones";
import { useEdits } from "../store/edits";
import { useProject } from "../store/project";
import { useSolo } from "../store/solo";
import type { Trial } from "../store/trial";
import { audible, lanesOf, type Stems } from "../stems/model";
import { useTranscript } from "../store/transcript";

/** 主錄音裡有人說話的地方（來源時間）。 */
function speech(mediaId: string): readonly Region[] {
  const tr = useTranscript.getState().byMedia[mediaId];
  return tr?.vad.length ? tr.vad : (tr?.words ?? []);
}

/** 錄音區裡主錄音以外的片段（成品時間）。有逐字稿就看哪裡在說話，沒有就整段都算。 */
function others(d: Derived): Region[] {
  return d.tl.tracks.flatMap((x) =>
    x.muted || zoneOf(x) !== "voice"
      ? []
      : x.clips.flatMap((c) => {
          if (c.muted || c.mediaId === d.mediaId) return [];
          const said = speech(c.mediaId);
          return said.length ? voiceOut(said, [{ srcStartMs: c.inMs, srcEndMs: c.outMs, outStartMs: c.startMs }]) : [{ startMs: c.startMs, endMs: endOf(c) }];
        }),
  );
}

/** solo：照獨聽的按鈕來（播放用）。輸出、量響度不看獨聽，那只是用來聽的。 */
export function mixInputOf(mediaId: string, d: Derived = derivedOf(mediaId), opts: { solo?: boolean; stems?: Stems } = {}): MixInput {
  const media = useProject.getState().media;
  const saved = useEdits.getState().stems;
  const stems = opts.stems ? { ...saved, [mediaId]: opts.stems } : saved;
  const solo = opts.solo ? useSolo.getState().ids : {};
  // 混音清單每個片段、每個接點都要問一次，同一個音檔只查一次
  const found = new Map<string, ReturnType<MixInput["source"]>>();
  const find: MixInput["source"] = (id) => {
    const m = media.find((x) => x.id === id);
    if (!m) return null;
    const lanes = lanesOf(id, stems[id]);
    const on = lanes.length ? audible(lanes, solo[id]).flatMap((l) => (media.find((x) => x.id === l.mediaId) ? [{ path: media.find((x) => x.id === l.mediaId)!.path, gainDb: l.gainDb, ...(l.patches.length ? { patches: l.patches } : {}) }] : [])) : null;
    return { path: m.path, durationMs: m.probe?.duration_ms ?? 0, ...(on ? { lanes: on } : {}) };
  };
  const ducked = d.tl.tracks.some((t) => t.duck && !t.muted && t.clips.length);
  return {
    mediaId,
    source: (id) => {
      if (!found.has(id)) found.set(id, find(id));
      return found.get(id)!;
    },
    ...(ducked ? { voice: mergeRegions([...(d.tl.tracks[0].muted ? [] : voiceOut(speech(mediaId), d.keeps)), ...others(d)], 0) } : {}),
  };
}

/**
 * 後端拿清單裡第一個人聲片段的檔案當降噪的樣本。那一段不是主錄音時（另外加的錄音排在前面、這一段只有它），
 * 前面放一個長度 0 的主錄音：不會有聲音，只是告訴後端要看哪個檔。
 */
export function sampleMain(mediaId: string, clips: MixClip[]): MixClip[] {
  const first = clips.find((c) => !c.bed);
  const src = mixInputOf(mediaId).source(mediaId);
  if (!first || !src) return clips;
  const paths = src.lanes?.length ? src.lanes.map((l) => l.path) : [src.path];
  if (paths.includes(first.path)) return clips;
  return [{ path: paths[0], src: 0, out: 0, len: 0, gain_db: 0, fade_in: 0, fade_out: 0, linear_in: true, linear_out: true, points: [], bed: false }, ...clips];
}

/** 目前剪輯的混音清單。trial：音量拉到一半、還沒寫進專案的樣子（只有播放用，輸出不看）。 */
export const mixFor = (mediaId: string, { solo, trial }: { solo?: boolean; trial?: Trial | null } = {}): MixClip[] => {
  const now = trial?.mediaId === mediaId ? trial : null;
  return mixOf(now?.timeline ?? timelineOf(mediaId), mixInputOf(mediaId, undefined, { solo, stems: now?.stems }));
};
