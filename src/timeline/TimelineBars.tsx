// 最後更新：2027-01-02 14:19（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：剛放好配樂時，留一個「改放建議的位置」
import { useLayoutEffect, useRef, useState } from "react";
import { Ellipsis, FastForward, Rewind } from "lucide-react";
import { commandToMenuItem } from "../commands/menuModel";
import { command, useCommandTick } from "../commands/registry";
import { setShuttle } from "../engine/player";
import { useT } from "../i18n";
import { nextShuttle } from "../preview/shuttle";
import { MonitorControls, PlayControls } from "../preview/TransportBar";
import { dragHandle, Grip } from "../shell/DockPanel";
import { useCuePlace } from "../store/cuePlace";
import { usePlayback } from "../store/playback";
import { IconButton } from "../ui/index";
import MenuPanel, { type MenuItem } from "../ui/MenuPanel";
import { CueAfter, CueButtons, CuePicker } from "./CueTools";
import SelectionBar, { Line } from "./SelectionBar";
import { EditTools, ViewTools } from "./TimelineToolbar";

/**
 * 時間軸那一塊多寬，決定哪些按鈕留在列上。只看寬度，不看有沒有選東西、是不是在快轉：
 * 選取、播放的時候版面不會變，按鈕不會跑。越少用的越先收：
 * 縮放拉桿 → 縮小／放大 → 磁吸、自動接合、畫面跟隨 → 響度表 → 倒退、快轉 → 總長。
 * 切、交叉淡化、上色、播放、時間、符合畫面一直都在。
 */
export const TIERS = { slider: 1400, zoom: 1240, toggles: 1090, meter: 960, skip: 650, total: 575, cue: 700 } as const;

/** 選取之後接出來的那排：位置比這個窄，就先把字收掉、按鈕留著。 */
const SELECTION_ROOMY = 360;

/** 收進「…」的那幾個指令。 */
const MORE = { cue: ["music.opening", "music.break"], zoom: ["view.zoomOut", "view.zoomIn"], toggles: ["view.snap", "edit.autoJoin", "view.follow"] } as const;

/** 「…」：列上放不下的那幾顆。在列上看得到的不會出現在這裡。 */
function More({ ids, skip }: { ids: readonly string[]; skip: boolean }) {
  const t = useT();
  useCommandTick();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const items = ids.map((id) => command(id)).flatMap((c) => (c ? [commandToMenuItem(c)] : [])).filter((x): x is MenuItem => !!x);
  if (skip) {
    const go = (key: "J" | "L") => () => setShuttle(nextShuttle(usePlayback.getState().shuttle, key));
    items.unshift({ label: t("倒退"), icon: Rewind, shortcut: "J", onClick: go("J") }, { label: t("快轉"), icon: FastForward, shortcut: "L", onClick: go("L") });
  }
  if (!items.length) return null;
  return (
    <span ref={ref} className="flex shrink-0" data-testid="transport-more">
      <IconButton icon={Ellipsis} label={t("更多")} active={open} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)} />
      {open && ref.current && <MenuPanel anchor={{ rect: ref.current.getBoundingClientRect(), side: "bottom" }} items={items} onClose={() => setOpen(false)} />}
    </span>
  );
}

/** 時間軸上面那一列，固定一行：最左邊播放和時間，接著剪輯（選了東西接在後面），右邊響度與縮放。 */
export default function TimelineBars() {
  const ref = useRef<HTMLDivElement>(null);
  const slot = useRef<HTMLSpanElement>(null);
  const [w, setW] = useState(Infinity);
  const [room, setRoom] = useState(Infinity);
  useLayoutEffect(() => {
    const [el, s] = [ref.current, slot.current];
    if (!el || !s) return;
    const measure = () => {
      setW(el.clientWidth);
      setRoom(s.clientWidth);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    ro.observe(s);
    return () => ro.disconnect();
  }, []);
  const show = { slider: w >= TIERS.slider, zoom: w >= TIERS.zoom, toggles: w >= TIERS.toggles, meter: w >= TIERS.meter, skip: w >= TIERS.skip, total: w >= TIERS.total, cue: w >= TIERS.cue };
  const placing = useCuePlace((s) => !!s.now);
  const more = [...(show.cue ? [] : MORE.cue), ...(show.zoom ? [] : MORE.zoom), ...(show.toggles ? [] : MORE.toggles)];
  return (
    <div ref={ref} {...dragHandle("timeline")} className="flex h-10 shrink-0 items-center gap-0.5 overflow-hidden border-b border-fg/10 bg-panel pl-1 pr-2" data-testid="transport" data-one-row>
      <Grip />
      <div className="flex shrink-0 items-center gap-1" data-testid="transport-play">
        <PlayControls total={show.total} skip={show.skip} />
      </div>
      <Line />
      <EditTools />
      {show.cue && <CueButtons icon={show.meter} />}
      {/* 寬度算 0、再撐滿剩下的：選了什麼都不會推到別的按鈕 */}
      <span ref={slot} className="flex w-0 min-w-0 flex-1 overflow-hidden">
        {placing ? (
          <CuePicker room={room} />
        ) : (
          <>
            <SelectionBar compact={room < SELECTION_ROOMY} />
            <CueAfter room={room} />
          </>
        )}
      </span>
      <span className="flex shrink-0 items-center gap-1">
        <MonitorControls meter={show.meter} follow={show.toggles} />
      </span>
      {(show.meter || show.toggles) && <Line />}
      <ViewTools toggles={show.toggles} zoom={show.zoom} slider={show.slider} />
      <More ids={more} skip={!show.skip} />
    </div>
  );
}
