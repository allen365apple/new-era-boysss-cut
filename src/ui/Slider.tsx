// 最後更新：2027-01-02 15:41（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：會動到整個專案的拉桿可以放開才算；Esc 回到原本的
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Pull } from "./pull";

export interface SliderProps {
  /** 無障礙標籤，也是滑過去的提示。 */
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
  onChange: (v: number) => void;
  className?: string;
  /**
   * 有給的話，放開才叫 onChange（一次拖曳一次），途中的值只走這裡；null = 放開了或按了 Esc。
   * onChange 會動到整個專案的拉桿要用這個，不然把手追不上滑鼠。
   */
  onPull?: (v: number | null) => void;
  /** 把值寫成字（「−5.5 dB」）。有給的話，拉的時候、用鍵盤調的時候會浮在拉桿上面。 */
  reading?: (v: number) => string;
  /** 把那一排剩下的位子填滿，擠的時候會縮；寬度上限用 className 給。 */
  fill?: boolean;
}

/** 用鍵盤調完，數字再留這麼久。 */
const KEY_MS = 1200;
/** 拉桿那顆圓點多寬（styles.css 裡的同一個數字）。 */
const THUMB = 10;

/** 用鍵盤動拉桿的鍵。 */
const KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"]);

/** 滑桿。放開就把焦點還回去，不然接著按空白鍵、方向鍵會變成在動滑桿。 */
export default function Slider({ label, value: saved, min, max, step = 1, disabled = false, onChange, onPull, className = "w-28", reading, fill = false }: SliderProps) {
  const ref = useRef<HTMLInputElement>(null);
  /** 正在拉，或剛用鍵盤調過。 */
  const [live, setLive] = useState(false);
  /** 拉到一半、還沒算數的值。 */
  const [draft, setDraft] = useState<number | null>(null);
  const value = draft ?? saved;
  const timer = useRef(0);
  const end = useRef<(() => void) | null>(null);
  const latest = useRef({ saved, onChange, onPull });
  latest.current = { saved, onChange, onPull };
  const [pull] = useState(
    () =>
      new Pull({
        show: (v) => {
          setDraft(v);
          latest.current.onPull?.(v);
        },
        commit: (v) => v !== latest.current.saved && latest.current.onChange(v),
      }),
  );
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      // 拉到一半整支拉桿不見了（換了節目、分軌收起來）：不算
      pull.cancel();
      end.current?.();
    },
    [pull],
  );
  const hold = () => {
    window.clearTimeout(timer.current);
    end.current?.();
    setLive(true);
    if (onPull) pull.press("pointer");
    // 在哪裡放開都算
    const up = () => {
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", stop, true);
      window.removeEventListener("pointermove", lost, true);
      window.removeEventListener("keydown", esc, true);
      end.current = null;
      setLive(false);
      pull.release();
    };
    const stop = () => {
      pull.cancel();
      up();
    };
    // 切到別的視窗才放開，這裡收不到：回來時手已經沒按著
    const lost = (e: PointerEvent) => e.buttons === 0 && up();
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !pull.cancel()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    end.current = up;
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", stop, true);
    window.addEventListener("pointermove", lost, true);
    window.addEventListener("keydown", esc, true);
  };
  return (
    <span className={fill ? "flex min-w-0 flex-1 items-center justify-end" : "inline-flex items-center"} title={label}>
      <input
        ref={ref}
        type="range"
        aria-label={label}
        aria-valuetext={reading?.(value)}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (onPull) pull.move(v);
          else onChange(v);
          if (!reading || end.current) return;
          setLive(true);
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => setLive(false), KEY_MS);
        }}
        onPointerDown={(reading || onPull) && !disabled ? hold : undefined}
        onPointerUp={(e) => e.currentTarget.blur()}
        // 按著方向鍵不放也一樣，放開才算
        onKeyDown={(e) => onPull && !pull.by && KEYS.has(e.key) && pull.press("key")}
        onKeyUp={() => pull.by === "key" && pull.release()}
        onBlur={() => {
          if (pull.by === "key") pull.release();
          if (!end.current) setLive(false);
        }}
        className={`${className} ${disabled ? "opacity-40" : ""}`}
      />
      {live && reading && ref.current && <Reading at={ref.current.getBoundingClientRect()} part={(value - min) / (max - min)} text={reading(value)} />}
    </span>
  );
}

/** 浮在圓點正上方的數字。掛在最外層，不會被旁邊的欄位切掉；太靠上就放到下面。 */
function Reading({ at, part, text }: { at: DOMRect; part: number; text: string }) {
  const x = at.left + THUMB / 2 + (at.width - THUMB) * Math.min(1, Math.max(0, part));
  const below = at.top < 40;
  return createPortal(
    <div
      aria-hidden
      data-testid="slider-reading"
      className="pointer-events-none fixed z-[130] w-[74px] rounded border border-fg/15 bg-elevated py-1 text-center text-[13px] font-semibold leading-4 tabular-nums text-fg shadow-e3"
      style={{ left: Math.min(window.innerWidth - 78, Math.max(4, x - 37)), ...(below ? { top: at.bottom + 6 } : { bottom: window.innerHeight - at.top + 4 }) }}
    >
      {text}
    </div>,
    document.body,
  );
}
