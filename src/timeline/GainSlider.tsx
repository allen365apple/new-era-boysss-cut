// 最後更新：2027-01-02 15:41（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新檔：三個地方共用的音量拉桿，放開才寫進專案
// 音量拉桿：左邊每一軌、每一條分軌、選了分軌上一段時，三個地方都用這一支。
// 拉的途中只放在 store/trial.ts（數字、聲音、波形跟著），放開才寫進專案，算一筆復原。
import { useT } from "../i18n";
import { tryGain, type Trial } from "../store/trial";
import { Slider } from "../ui/index";

export const signed = (db: number) => `${db > 0 ? "+" : db < 0 ? "−" : ""}${Math.abs(db)}`;
/** 拉的時候浮出來的數字。固定一位小數，字才不會忽長忽短。 */
export const dbText = (db: number) => `${db > 0 ? "+" : db < 0 ? "−" : ""}${Math.abs(db).toFixed(1)} dB`;

/** 一次拖曳一個編號。用鍵盤一下一下調的，接在上一次後面算同一筆復原。從時間開始數：重新整理之後復原紀錄還在，不能跟舊的撞號。 */
let turn = Date.now();

export default function GainSlider({ mediaId, name, what, db, range, fill, preview, onSet, className }: { mediaId: string; /** Trial 的 key。 */ name: string; /** 提示的第一行（後面會接現在幾 dB）。 */ what: string; db: number; range: { min: number; max: number; step: number }; fill?: boolean; /** 照這個音量的話會是什麼樣子；改不了（鎖住）回 null。 */ preview: (db: number) => Pick<Trial, "timeline" | "stems"> | null; /** 寫進專案。merge 相同的算同一筆復原；點兩下歸零自己算一筆。 */ onSet: (db: number, merge?: string) => void; className: string }) {
  const t = useT();
  return (
    <span className={fill ? "flex min-w-0 flex-1" : "flex shrink-0 items-center"} onPointerDown={() => turn++} onDoubleClick={() => onSet(0)}>
      <Slider
        fill={fill}
        reading={dbText}
        label={`${what} ${signed(db)} dB\n${t("按兩下歸零")}`}
        min={range.min}
        max={range.max}
        step={range.step}
        value={db}
        onPull={(v) => tryGain(v === null ? null : { mediaId, key: name, db: v, ...preview(v) })}
        onChange={(v) => onSet(v, `${name}:${turn}`)}
        className={className}
      />
    </span>
  );
}
