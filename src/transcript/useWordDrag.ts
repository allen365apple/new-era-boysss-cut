// 最後更新：2027-01-02 14:11（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：找字縫的算法拿出來給「搬移」共用，多回那條縫在畫面的哪裡
import { useEffect, useMemo, useRef } from "react";

/** 離上下邊這麼近就開始捲。 */
const EDGE_PX = 36;
/** 手抖這麼多還算點一下。 */
const SLOP_PX = 4;
/** 捲軸的寬度。macOS 的捲軸疊在內容上，不佔 clientWidth。 */
const BAR_PX = 16;

/** 按在捲軸上（捲軸是容器自己的，不屬於任何一段）。 */
export const onScrollbar = (e: React.PointerEvent): boolean => e.target === e.currentTarget && e.nativeEvent.offsetX >= e.currentTarget.clientWidth - BAR_PX;

const away = (v: number, lo: number, hi: number) => (v < lo ? lo - v : v > hi ? v - hi : 0);

/**
 * (x, y) 落在哪個字縫：n = 第 n 個字的前面，n+0.5 = 第 n 個字的後面（搬動過的時候，後面不一定是第 n+1 個字）。先找最近的一行，再找那一行最近的字，
 * 點在字的左半邊算前面、右半邊算後面 —— 跟一般文字編輯器一樣。
 *
 * stay：段落最後一個字的後面不算下一段的開頭（點一下放播放線用，不然會跳到下一段）。
 */
export function gapAt(box: HTMLElement, x: number, y: number, stay = false): { gap: number; x: number; rect: DOMRect } | null {
  let row: Element | null = null;
  for (const r of box.querySelectorAll("[data-pid]")) {
    if (row && r.getBoundingClientRect().top > y) break;
    row = r;
  }
  const words = row ? [...row.querySelectorAll<HTMLElement>("[data-wid]")] : [];
  let hit: HTMLElement | null = null;
  let rect: DOMRect | null = null;
  let right = false;
  let best = Infinity;
  for (const el of words) {
    for (const r of el.getClientRects()) {
      const d = away(y, r.top, r.bottom) * 10_000 + away(x, r.left, r.right);
      if (d >= best) continue;
      best = d;
      hit = el;
      rect = r;
      right = x > (r.left + r.right) / 2;
    }
  }
  if (!hit || !rect) return null;
  return { gap: Number(hit.dataset.wid) + (right && !(stay && hit === words[words.length - 1]) ? 0.5 : 0), x: right ? rect.right : rect.left, rect };
}

export interface WordDragHandlers {
  /** 拖到哪選到哪；兩個字縫一樣就是什麼都沒選。 */
  select: (from: number, to: number) => void;
  done: () => void;
  /** 點一下；shift = 從上次點的地方選到這裡。 */
  caret: (at: number, shift: boolean) => void;
}

/**
 * 在逐字稿上按住拖過去選一段字，拖到上下邊會自動捲。
 *
 * 不用瀏覽器內建的選字：清單只畫看得到的那幾段，捲出去的段落一拿掉，選取就斷了。
 * 事件掛在 window：拖到逐字稿外面（甚至視窗外面）放開也收得到，不會卡在「還在拖」。
 */
export function useWordDrag(scrollRef: React.RefObject<HTMLElement>, on: WordDragHandlers) {
  const cb = useRef(on);
  cb.current = on;
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  return useMemo(
    () => ({
      dragging: () => stop.current !== null,
      onPointerDown: (e: React.PointerEvent) => {
        const box = scrollRef.current;
        // Mac 的 Ctrl＋點是右鍵
        if (e.button !== 0 || e.ctrlKey || !box || onScrollbar(e) || (e.target as Element).closest("button, [data-cutbar]")) return;
        const x0 = e.clientX;
        const y0 = e.clientY;
        const from = gapAt(box, x0, y0)?.gap;
        if (from === undefined) return;
        const shift = e.shiftKey;
        let x = x0;
        let y = y0;
        let last: number | null = null;
        let raf = 0;

        const update = () => {
          if (last === null && Math.hypot(x - x0, y - y0) < SLOP_PX) return;
          const r = box.getBoundingClientRect();
          const to = gapAt(box, Math.max(r.left, Math.min(r.right, x)), Math.max(r.top + 4, Math.min(r.bottom - 4, y)))?.gap;
          if (to === undefined || to === (last ?? from)) return;
          last = to;
          cb.current.select(from, to);
        };
        const scroll = () => {
          const r = box.getBoundingClientRect();
          const over = y < r.top + EDGE_PX ? y - (r.top + EDGE_PX) : y > r.bottom - EDGE_PX ? y - (r.bottom - EDGE_PX) : 0;
          // 按在邊邊還沒拖就不捲，不然點一下畫面就跑掉
          if (over && last !== null) {
            box.scrollTop += Math.max(-24, Math.min(24, over / 3));
            update();
          }
          raf = requestAnimationFrame(scroll);
        };
        const move = (ev: PointerEvent) => {
          x = ev.clientX;
          y = ev.clientY;
          update();
        };
        const off = () => {
          cancelAnimationFrame(raf);
          window.removeEventListener("pointermove", move);
          window.removeEventListener("pointerup", up);
          window.removeEventListener("pointercancel", off);
          stop.current = null;
        };
        const up = () => {
          off();
          if (last !== null) return cb.current.done();
          const at = gapAt(box, x0, y0, !shift)?.gap;
          if (at !== undefined) cb.current.caret(at, shift);
        };
        stop.current = off;
        raf = requestAnimationFrame(scroll);
        window.addEventListener("pointermove", move);
        window.addEventListener("pointerup", up);
        window.addEventListener("pointercancel", off);
      },
    }),
    [scrollRef],
  );
}
