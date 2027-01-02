// 最後更新：2027-01-02 14:11（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：「搬到…」改成「搬移」圖示：點一下挑位置，按住拖可以放到句子中間
// 放在選取的最後一個字旁邊沒有字的地方（place.ts），跟著逐字稿一起捲。還在拖的時候不出現。
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent, type RefObject, type SyntheticEvent } from "react";
import { ArchiveRestore, Bot, Copy, MoveVertical, Scissors } from "lucide-react";
import { runCommand } from "../commands/registry";
import { formatShortcut } from "../commands/shortcut";
import { useT } from "../i18n";
import { Button, IconButton } from "../ui/index";
import { placeBar, type Box } from "./place";

/** 字的上下各有 4px 的反白邊，那裡沒有筆畫，可以靠近一點。 */
const PAD = 4;
const keepFocus = (e: MouseEvent) => e.preventDefault();
const hold = (e: SyntheticEvent) => e.stopPropagation();

/** stamp 變了就重算位置（選取、畫出來的段落、字級）。gone：選的整段都已經剪掉了，刪除換成放回來。moving：正在挑要搬到哪，只剩「搬移」可以按（再按一次就是取消）。onLift：從「搬移」按住，可能要拖。 */
export default function PickBar({ box, stamp, lineH, gone, dragging, moving, onLift, onAsk }: { box: RefObject<HTMLElement>; stamp: string; lineH: number; gone: boolean; dragging: () => boolean; moving: boolean; onLift: (e: PointerEvent) => void; onAsk: () => void }) {
  const t = useT();
  const me = useRef<HTMLDivElement>(null);
  // 一開始拖就有選取、這顆就掛上來了，那時候已經按著
  const [held, setHeld] = useState(dragging);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const down = (e: globalThis.PointerEvent) => {
      if (!me.current?.contains(e.target as Node)) setHeld(true);
    };
    const up = () => setHeld(false);
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, []);
  useEffect(() => {
    if (!box.current) return;
    const seen = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    seen.observe(box.current);
    return () => seen.disconnect();
  }, [box]);

  useLayoutEffect(() => {
    const el = box.current;
    const lit = el?.querySelectorAll(".word-chip--sel");
    const bar = me.current;
    if (held || !el || !bar || !lit?.length) return setAt(null);
    const b = el.getBoundingClientRect();
    const boxes = (e: Element): Box[] => [...e.getClientRects()].map((r) => ({ left: r.left, right: r.right, top: r.top + PAD, bottom: r.bottom - PAD }));
    const first = boxes(lit[0])[0];
    const last = boxes(lit[lit.length - 1]).slice(-1)[0];
    if (!first || !last) return setAt(null);
    const taken = [...el.querySelectorAll(".word-chip, [data-pid] button, [data-cutbar]")].flatMap(boxes);
    const view = { left: b.left + 8, top: b.top + 4, right: b.left + el.clientWidth - 12, bottom: b.bottom - 4 };
    const to = placeBar({ first, last, taken, view, lineH, w: bar.offsetWidth, h: bar.offsetHeight });
    setAt({ left: to.left - b.left, top: to.top - b.top + el.scrollTop });
  }, [box, stamp, lineH, gone, held, width]);

  return (
    <div ref={me} data-pickbar onPointerDown={hold} onDoubleClick={hold} className={`absolute z-20 flex w-max items-center gap-0.5 rounded-md border border-fg/10 bg-elevated p-0.5 shadow-e2 ${at ? "" : "invisible"}`} style={at ?? { left: 0, top: 0 }} data-testid="pick-bar">
      <IconButton
        icon={gone ? ArchiveRestore : Scissors}
        iconSize={14}
        box="h-6 w-7"
        label={`${gone ? t("放回來") : t("剪掉")}（${formatShortcut(gone ? "R" : "Delete")}）`}
        disabled={moving}
        onMouseDown={keepFocus}
        onClick={() => void runCommand(gone ? "edit.restore" : "edit.cut")}
        className={gone || moving ? "" : "!text-accent"}
        data-testid="pick-cut"
      />
      <IconButton icon={Copy} iconSize={14} box="h-6 w-7" label={`${t("複製")}（${formatShortcut("Ctrl+C")}）`} disabled={moving} onMouseDown={keepFocus} onClick={() => void runCommand("edit.copy")} data-testid="pick-copy" />
      {!gone && (
        <IconButton
          icon={MoveVertical}
          iconSize={14}
          box="h-6 w-7"
          label={`${t("搬移")}\n${moving ? t("再按一次取消") : t("點一下再選位置，或直接按住拖過去")}`}
          aria-label={t("搬移")}
          aria-pressed={moving}
          active={moving}
          onPointerDown={(e) => {
            e.stopPropagation();
            onLift(e);
          }}
          onMouseDown={keepFocus}
          onClick={() => void runCommand("edit.moveTo")}
          className="touch-none"
          data-testid="pick-move"
        />
      )}
      <Button variant="ghost" icon={Bot} className="!h-6 !px-2" disabled={moving} title={t("把選的這段交給 AI 助手，接著打字問它")} onMouseDown={keepFocus} onClick={onAsk} data-testid="ask-ai">
        {t("問 AI")}
      </Button>
    </div>
  );
}
