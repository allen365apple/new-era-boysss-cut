// 最後更新：2027-01-02 14:51（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：音量的解釋可以帶數字
import { useEffect, useState } from "react";
import { Captions, ChevronDown, ChevronRight, CircleCheck, Folder } from "lucide-react";
import { api } from "../api";
import type { LoudnessNote } from "../analysis/loudness/compliance";
import { useT } from "../i18n";
import { NotesResult } from "../journal/NotesShare";
import type { SavedNotes } from "../journal/save";
import { formatMs } from "../time";
import { Icon } from "../ui/index";
import { sizeText, splitPath } from "./renderText";

/** 輸出成功。打開位置、去上架的按鈕在視窗下面。 */
export default function RenderResult({ path, outMs, stems, srt, loud, notes }: { /** 主要的那個檔：成品；只輸出字幕時是字幕檔。 */ path: string; outMs: number; stems: string[]; /** 一起存的字幕檔在哪裡。 */ srt: string | null; /** 只有字幕就沒有音量可以說。 */ loud: LoudnessNote | null; notes: SavedNotes | null }) {
  const t = useT();
  const { dir } = splitPath(path);
  const [bytes, setBytes] = useState<number | null>(null);
  // 照手動音量輸出、沒有到目標的，直接攤開：不然以為已經是目標響度了
  const [why, setWhy] = useState(loud?.cause === "manual");
  useEffect(() => {
    let on = true;
    if (!loud) return;
    // 讀不到大小不影響成品，就不寫
    void api.mediaProbe(path).then((p) => on && setBytes(p.size_bytes), () => {});
    return () => void (on = false);
  }, [path, loud]);

  return (
    <div className="space-y-4 text-sm" data-testid="render-ok">
      <div role="status" className="flex flex-col items-center gap-1 pb-1 pt-3 text-center">
        <Icon icon={CircleCheck} size={36} className="text-success" />
        <div className="mt-1 text-base font-medium text-fg">{t("輸出成功")}</div>
        <div className="max-w-full break-all text-fg/85">{path.slice(dir.length + 1)}</div>
        <div className="tabular-nums text-xs text-fg/55">{[formatMs(outMs, { millis: false }), ...(bytes ? [sizeText(bytes)] : [])].join("　")}</div>
        {srt && (
          <div className="flex max-w-full items-center gap-1.5 text-xs text-fg/70" title={srt} data-testid="render-srt-file">
            <Icon icon={Captions} size={12} className="shrink-0" />
            <span className="break-all">{srt.split(/[\\/]/).pop()}</span>
          </div>
        )}
        {stems.length > 0 && <div className="text-xs text-fg/55">{t("另外存了分軌：{names}", { names: stems.join("、") })}</div>}
        <div className="flex max-w-full items-center gap-1.5 text-xs text-fg/45" title={dir}>
          <Icon icon={Folder} size={12} className="shrink-0" />
          <span className="truncate">{splitPath(dir).stem || dir}</span>
        </div>
      </div>
      {notes && <NotesResult {...notes} />}
      {loud && (
        <div className="text-xs">
          {loud.detail ? (
            <>
              <button type="button" aria-expanded={why} onClick={() => setWhy(!why)} className={`flex min-h-6 items-center gap-1 text-left ${loud.cause === "manual" ? "text-warning" : "text-fg/65 hover:text-fg"}`} data-testid="render-loud">
                <Icon icon={why ? ChevronDown : ChevronRight} size={12} />
                {t(loud.title, loud.vars)}
              </button>
              {why && <p className="pl-4 leading-5 text-fg/60">{t(loud.detail, loud.vars)}</p>}
            </>
          ) : (
            <div className="text-center text-fg/50">{t(loud.title, loud.vars)}</div>
          )}
        </div>
      )}
    </div>
  );
}
