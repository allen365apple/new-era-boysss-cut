// 最後更新：2027-01-02 14:11（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新檔：按住「搬移」拖到兩個字中間
import { useEffect, useRef, useState } from "react";
import { t } from "../i18n";
import { useProject } from "../store/project";
import { useTimeline } from "../store/timeline";
import { dropGaps } from "../timeline/dropGap";
import { edgePull, hold, type Point } from "../timeline/hold";
import { moveSelected, movingHead, movingRuns } from "../timeline/moveTo";
import { derivedOf } from "../tracks/current";
import { toast } from "../ui";
import { gapAt } from "./useWordDrag";

/** 滑鼠離逐字稿左右這麼遠就不算要放在這裡。 */
const AWAY_PX = 48;

export interface Lift {
  /** 開始拖的時候滑鼠在哪。之後小牌子自己跟。 */
  at: Point;
  /** 搬的是哪一段：前幾個字。 */
  text: string;
  /** 放開會落在哪裡（逐字稿裡面的位置）；null：放在這裡沒有差。 */
  line: { left: number; top: number; height: number } | null;
}

/** 從「搬移」按住拖。沒動就是點一下，交給按鈕自己。drop：把真正的搬動包起來，畫面才不會跳走。 */
export function useMoveDrag(scrollRef: React.RefObject<HTMLElement>, drop: (run: () => void) => void) {
  const [lift, setLift] = useState<Lift | null>(null);
  const on = useRef(false);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  const press = (e: React.PointerEvent) => {
    // Mac 的 Ctrl＋點是右鍵
    if (e.button !== 0 || e.ctrlKey) return;
    const id = useProject.getState().activeMediaId;
    if (!id) return;
    let find: ReturnType<typeof dropGaps> = () => null;
    let was = { d: derivedOf(id), ...useTimeline.getState() };
    // 拖到一半內容或選取變了（AI 剛好剪了別的）：已經不是同一段，這次不搬
    const same = () => {
      const s = useTimeline.getState();
      return useProject.getState().activeMediaId === id && derivedOf(id) === was.d && s.words === was.words && s.range === was.range && s.clips === was.clips;
    };
    const under = (p: Point) => {
      const box = scrollRef.current;
      if (!box || !same()) return null;
      const r = box.getBoundingClientRect();
      if (p.clientX < r.left - AWAY_PX || p.clientX > r.right + AWAY_PX) return null;
      const hit = gapAt(box, Math.max(r.left, Math.min(r.right, p.clientX)), Math.max(r.top + 4, Math.min(r.bottom - 4, p.clientY)));
      const to = hit && find(hit.gap);
      return to ? { to, line: { left: hit.x - r.left + box.scrollLeft, top: hit.rect.top - r.top + box.scrollTop, height: hit.rect.height } } : null;
    };
    stop.current = hold(e, {
      start: () => {
        const runs = movingRuns();
        if (typeof runs === "string") {
          toast.info(t(runs));
          return false;
        }
        if (!runs.length) return false;
        useTimeline.getState().setMoving(false);
        was = { d: derivedOf(id), ...useTimeline.getState() };
        find = dropGaps(id, runs);
        on.current = true;
        return true;
      },
      move: (at) => {
        const line = under(at)?.line ?? null;
        setLift((x) => (x && x.line?.left === line?.left && x.line?.top === line?.top && x.line?.height === line?.height ? x : { at: x?.at ?? at, text: x?.text ?? movingHead(), line }));
      },
      scroll: (p) => {
        const box = scrollRef.current;
        if (!box) return false;
        const r = box.getBoundingClientRect();
        const top = box.scrollTop;
        box.scrollTop += edgePull(p.clientY, r.top, r.bottom);
        return box.scrollTop !== top;
      },
      end: (ok, p) => {
        const to = ok ? under(p)?.to : undefined;
        on.current = false;
        setLift(null);
        if (to) drop(() => void moveSelected(to(), { quiet: true }));
      },
    });
  };
  return { lift, press, dragging: () => on.current };
}
