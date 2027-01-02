// 最後更新：2027-01-02 14:58（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：提示框放在新手教學的卡片上面，不會被蓋住
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { splitTip, type Tip } from "./tip";

const DELAY_MS = 350;
/** 剛看完一個就移到下一個：不用再等。 */
const WARM_MS = 500;
const GAP = 6;
/** 比這個大的東西（波形、總覽條）提示跟著滑鼠，不跟著外框。 */
const BIG_PX = 260;

/**
 * 掛一次就好：任何帶 `title` 的元素，滑過去都顯示同一種提示框。
 *
 * 顯示期間把 `title` 暫時拿掉，不然瀏覽器自己的提示會再疊一個上來；離開時放回去。
 */
export default function TooltipHost() {
  const [cur, setCur] = useState<{ tip: Tip; rect: DOMRect } | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let el: Element | null = null;
    let text = "";
    let timer = 0;
    let alive = 0;
    let shown = false;
    let hiddenAt = -WARM_MS;
    let x = 0;
    let y = 0;

    const hide = () => {
      window.clearTimeout(timer);
      window.clearInterval(alive);
      if (shown) hiddenAt = performance.now();
      shown = false;
      setCur(null);
    };
    const show = () => {
      if (!el?.isConnected || !text) return;
      const r = el.getBoundingClientRect();
      const big = r.width > BIG_PX || r.height > BIG_PX;
      shown = true;
      setCur({ tip: splitTip(text), rect: big ? new DOMRect(x, y, 0, 14) : r });
      window.clearInterval(alive);
      // 選單關掉、列被刪掉時滑鼠沒動，不會有離開事件
      alive = window.setInterval(() => {
        if (!el?.isConnected) hide();
      }, 250);
    };
    const later = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(show, performance.now() - hiddenAt < WARM_MS ? 40 : DELAY_MS);
    };
    // 滑鼠停著的時候 React 換了 title（播放 → 暫停）：接過來，提示跟著換。
    // 換成空的（總覽條上滑出章節）就收起來，之後又有字（滑進下一個章節）再顯示。
    // 本來就有字、只是被點擊或按鍵收掉的，換字也不再跳出來（按播放、拖標記時 title 一直在變）。
    // 拿不到屬性（null）是我們自己剛拿掉的那一次，不管它。
    const watch = new MutationObserver(() => {
      const next = el?.getAttribute("title");
      if (!el || next == null) return;
      const was = text;
      text = next;
      if (!next) return hide();
      el.removeAttribute("title");
      if (shown) show();
      else if (!was) later();
    });
    const leave = () => {
      watch.disconnect();
      if (el && !el.hasAttribute("title")) el.setAttribute("title", text);
      el = null;
      hide();
    };
    const enter = (e: Element) => {
      const s = e.getAttribute("title");
      if (s === null) return;
      // 現在是空的也先看著：滑鼠在裡面移動時才有字的（總覽條上的章節名）就接得到
      el = e;
      text = s;
      watch.observe(e, { attributes: true, attributeFilter: ["title"] });
      if (!s) return;
      e.removeAttribute("title");
      later();
    };

    const onOver = (e: PointerEvent) => {
      if (e.pointerType === "touch" || !(e.target instanceof Element)) return;
      const next = e.target.closest("[title]");
      if (el?.contains(e.target) && !(next && el.contains(next))) return;
      if (el) leave();
      // 按著（正在拖東西）滑過去的不算在看它
      if (next && !e.buttons) enter(next);
    };
    const onMove = (e: PointerEvent) => {
      x = e.clientX;
      y = e.clientY;
    };
    const onFocus = (e: FocusEvent) => {
      if (el || !(e.target instanceof Element) || !e.target.matches(":focus-visible")) return;
      if (e.target.hasAttribute("title")) enter(e.target);
    };

    const root = document.documentElement;
    document.addEventListener("pointerover", onOver);
    document.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("pointerdown", hide, true);
    document.addEventListener("keydown", hide, true);
    document.addEventListener("wheel", hide, { capture: true, passive: true });
    document.addEventListener("focusin", onFocus);
    document.addEventListener("focusout", leave);
    root.addEventListener("pointerleave", leave);
    return () => {
      leave();
      document.removeEventListener("pointerover", onOver);
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerdown", hide, true);
      document.removeEventListener("keydown", hide, true);
      document.removeEventListener("wheel", hide, true);
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("focusout", leave);
      root.removeEventListener("pointerleave", leave);
    };
  }, []);

  useLayoutEffect(() => {
    const box = ref.current;
    if (!cur || !box) return setPos(null);
    const { width, height } = box.getBoundingClientRect();
    const { rect } = cur;
    const below = rect.bottom + GAP;
    const top = below + height > window.innerHeight - 4 ? rect.top - GAP - height : below;
    const left = rect.left + rect.width / 2 - width / 2;
    setPos({ left: Math.round(Math.max(4, Math.min(left, window.innerWidth - width - 4))), top: Math.round(Math.max(4, top)) });
  }, [cur]);

  if (!cur) return null;
  return (
    <div
      ref={ref}
      role="tooltip"
      className={`glass pointer-events-none fixed z-[206] w-max max-w-[260px] rounded border border-fg/12 px-2 py-1 text-xs leading-5 text-fg shadow-e3 ${pos ? "fade-in" : ""}`}
      style={pos ?? { left: 0, top: 0, visibility: "hidden" }}
    >
      <div className="flex items-center gap-2">
        <span className="min-w-0 break-words">{cur.tip.name}</span>
        {cur.tip.keys && <kbd className="mono shrink-0 rounded-xs border border-fg/15 px-1 text-[11px] leading-4 text-fg/60">{cur.tip.keys}</kbd>}
      </div>
      {cur.tip.more && <div className="whitespace-pre-line break-words text-[11px] leading-4 text-fg/55">{cur.tip.more}</div>}
    </div>
  );
}
