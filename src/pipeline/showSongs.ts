// 最後更新：2027-01-02 14:20（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新檔：自己拖進來的音檔，哪些就是節目的開頭、中場配樂
import { api, type MediaProbe } from "../api";
import { parseAnalysis } from "../analysis/peaks";
import { LENGTH_MS, sameSong } from "../analysis/sameSong";
import { newJobId } from "../store/jobs";
import { useProject } from "../store/project";
import { ownMusic } from "./showMusic";
import { ensureLocalAnalysis } from "./waveform";

/** 內建的和他自己換過的那幾首。讀不到的（舊的主程式、檔案搬走了）就少比一首。 */
async function refs(): Promise<MediaProbe[]> {
  const paths = await Promise.all((["opening", "break"] as const).flatMap((kind) => [api.showMusic(kind).catch(() => null), ownMusic(kind)]));
  const found = await Promise.all([...new Set(paths)].map((p) => (p ? api.mediaProbe(p).catch(() => null) : null)));
  return found.filter((p): p is MediaProbe => !!p);
}

/**
 * 這幾個音檔裡，哪些就是節目的開頭、中場配樂。比的是檔案內容，不是檔名：
 * 一模一樣的檔案直接認得；改過標籤、重新存過的，長度差不多就比波形。
 */
export async function showSongs(mediaIds: readonly string[]): Promise<ReadonlySet<string>> {
  const out = new Set<string>();
  const media = useProject.getState().media.filter((m) => mediaIds.includes(m.id) && m.probe);
  if (!media.length) return out;
  const known = await refs();
  const same = async (m: (typeof media)[number]): Promise<boolean> => {
    if (known.some((r) => r.fingerprint === m.fingerprint)) return true;
    for (const r of known) {
      if (Math.abs(r.duration_ms - m.probe!.duration_ms) > LENGTH_MS) continue;
      const [a, b] = await Promise.all([ensureLocalAnalysis(m.id), api.mediaAnalyzeLocal(newJobId(), r.path, r.fingerprint, r.duration_ms).then(parseAnalysis)]);
      if (sameSong(a, b)) return true;
    }
    return false;
  };
  await Promise.all(media.map(async (m) => (await same(m).catch(() => false)) && out.add(m.id)));
  return out;
}
