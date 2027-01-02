// 最後更新：2027-01-02 14:19（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：「開頭」「中場」按一下就放在播放線那裡，再按一次是搬過去；停在最前面才自動找
import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, ChevronLeft, ChevronRight, MoveHorizontal, Music, Music4, RefreshCw, RotateCcw, Sparkles, Trash2, X } from "lucide-react";
import { commandLabel } from "../commands/menuModel";
import { command, runCommand, useCommandTick } from "../commands/registry";
import { useT } from "../i18n";
import { cueName, ownMusic } from "../pipeline/showMusic";
import { useCuePlace } from "../store/cuePlace";
import { useProject } from "../store/project";
import { useTimeline } from "../store/timeline";
import { formatDuration } from "../time";
import { useDerived } from "../tracks/current";
import { cueOf } from "../tracks/cues";
import type { CueKind } from "../tracks/model";
import { Button, IconButton } from "../ui/index";
import MenuPanel, { type MenuItem } from "../ui/MenuPanel";
import { useRightClick } from "../ui/rightClick";
import { cancelPlace, confirmPlace, dropCue, moveCue, spotName, stepPlace, swapMusic } from "./cueActions";
import { Line } from "./SelectionBar";

/** 按一下放在播放線那裡；放過了再按是搬過去。換位置、換音樂、拿掉在旁邊的小箭頭，或按右鍵。 */
function CueButton({ kind, icon }: { kind: CueKind; icon: boolean }) {
  const t = useT();
  useCommandTick();
  const d = useDerived(useProject((s) => s.activeMediaId));
  const busy = useCuePlace((s) => s.busy === kind);
  const placing = useCuePlace((s) => s.now?.kind === kind);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const on = !!cueOf(d.tl, kind);
  const items: MenuItem[] = [
    ...(on ? [{ label: t("換位置"), icon: MoveHorizontal, onClick: () => moveCue(kind) }] : []),
    { label: t("換音樂…"), icon: RefreshCw, onClick: () => void swapMusic(kind) },
    ...(ownMusic(kind) ? [{ label: t("換回內建的"), icon: RotateCcw, onClick: () => void swapMusic(kind, true) }] : []),
    ...(on ? [{ separator: true }, { label: t("拿掉"), icon: Trash2, onClick: () => void dropCue(kind) }] : []),
  ];
  useRightClick(`cue-${kind}`, { where: t("時間軸上面的「{name}」鈕上", { name: kind === "opening" ? t("開頭") : t("中場") }), items: () => items, el: () => ref.current });
  const c = command(`music.${kind}`);
  if (!c) return null;
  const en = c.enabled();
  const how = on ? t("再按一次：搬到播放線那裡") : `${t("放在播放線那裡，後面自動往後讓")}\n${t("播放線在最前面：自動找位置")}`;
  return (
    <span ref={ref} className="flex shrink-0">
      <Button
        variant="ghost"
        icon={icon ? (kind === "opening" ? Music : Music4) : undefined}
        loading={busy}
        aria-label={commandLabel(c)}
        aria-disabled={!en.ok || undefined}
        title={`${commandLabel(c)}\n${en.ok ? how : t(en.why)}`}
        data-cmd={c.id}
        data-on={on || undefined}
        className={`!px-2 !text-xs ${on ? "!rounded-r-none !pr-1" : ""} ${en.ok ? "" : "opacity-40"} ${on || placing ? "!bg-accent/15 !text-accent" : ""}`}
        onClick={() => void runCommand(c.id, "toolbar")}
        onContextMenu={(e) => {
          e.preventDefault();
          if (en.ok) setOpen(true);
        }}
      >
        {kind === "opening" ? t("開頭") : t("中場")}
      </Button>
      {on && (
        <IconButton
          icon={ChevronDown}
          iconSize={12}
          box="h-7 w-4"
          label={`${cueName(kind)}\n${t("換位置、換音樂、拿掉")}`}
          aria-label={`${cueName(kind)}：${t("換位置、換音樂、拿掉")}`}
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={!en.ok}
          onClick={() => setOpen((v) => !v)}
          className="!rounded-l-none !bg-accent/15 !text-accent"
          data-testid={`cue-more-${kind}`}
        />
      )}
      {open && ref.current && <MenuPanel anchor={{ rect: ref.current.getBoundingClientRect(), side: "bottom" }} items={items} onClose={() => setOpen(false)} minWidthClass="min-w-[132px]" />}
    </span>
  );
}

export function CueButtons({ icon }: { icon: boolean }) {
  return (
    <>
      <Line />
      <CueButton kind="opening" icon={icon} />
      <CueButton kind="break" icon={icon} />
    </>
  );
}

/** 剛放在播放線那裡：不合意就改放自動找的位置。不擋路，做了別的事、選了別的東西就收起來。 */
export function CueAfter({ room }: { room: number }) {
  const t = useT();
  const mediaId = useProject((s) => s.activeMediaId);
  const d = useDerived(mediaId);
  const just = useCuePlace((s) => s.just);
  const picked = useTimeline((s) => !!(s.clips.length || s.range || s.words || s.gap || s.lane));
  if (!just || just.mediaId !== mediaId || just.tl !== d.tl || picked) return null;
  const word = t("改放建議的位置");
  return (
    <div className="flex min-w-0 items-center gap-0.5 overflow-hidden text-xs whitespace-nowrap" data-testid="cue-after">
      <Line />
      <Button variant="ghost" icon={Sparkles} className="!h-7 min-w-0 !px-2 !text-xs !text-fg/85" aria-label={word} title={`${word}\n${t("自動找，左右可以換")}`} onClick={() => moveCue(just.kind, true)} data-testid="cue-suggest">
        {room >= 170 && word}
      </Button>
      <IconButton icon={X} iconSize={14} label={t("就放這裡")} onClick={() => useCuePlace.setState({ just: null })} />
    </div>
  );
}

/** 窄的時候先收「放這裡」三個字，再窄收章節名，時間一直看得到。 */
const ROOMY = { how: 360, word: 320, name: 190 };

/** 挑位置：時間軸已經畫出放下去的樣子，← → 換下一個、Enter 放、Esc 不放。 */
export function CuePicker({ room }: { room: number }) {
  const t = useT();
  const now = useCuePlace((s) => s.now);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.target instanceof HTMLElement && e.target.closest("input, textarea, [contenteditable=true], [role=menu], [role=dialog]"))) return;
      const act = { ArrowLeft: () => stepPlace(-1), ArrowRight: () => stepPlace(1), Enter: () => void confirmPlace(), Escape: cancelPlace }[e.key];
      if (!act) return;
      e.preventDefault();
      e.stopPropagation();
      act();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, []);
  if (!now) return null;
  const spot = now.spots[now.i];
  const many = now.spots.length > 1;
  const at = cueOf(now.d.tl, now.kind)?.clip.startMs ?? 0;
  const how = t("後面往後讓");
  return (
    <div className="flex min-w-0 items-center gap-0.5 overflow-hidden text-xs whitespace-nowrap" data-testid="cue-picker" role="group" aria-label={cueName(now.kind)}>
      <Line />
      <IconButton icon={ChevronLeft} label={`${t("前一個位置")}（←）`} disabled={!many} onClick={() => stepPlace(-1)} />
      <span className="flex min-w-0 text-fg/85" title={spotName(spot)} data-testid="cue-spot">
        {room >= ROOMY.name && <span className="mr-1.5 min-w-0 truncate">{spotName(spot)}</span>}
        <span className="shrink-0 tabular-nums text-fg/55">{formatDuration(at)}</span>
      </span>
      <IconButton icon={ChevronRight} label={`${t("後一個位置")}（→）`} disabled={!many} onClick={() => stepPlace(1)} />
      {room >= ROOMY.how && <span className="ml-1.5 text-fg/55" data-testid="cue-how">{how}</span>}
      <Button variant="accent" icon={Check} className="ml-1 !h-6 shrink-0 !px-2 !text-xs" aria-label={t("放在這裡")} title={`${t("放在這裡")}（Enter）\n${how}`} onClick={() => void confirmPlace()} data-testid="cue-ok">
        {room >= ROOMY.word && t("放這裡")}
      </Button>
      <IconButton icon={X} label={`${t("不放了")}（Esc）`} onClick={cancelPlace} data-testid="cue-cancel" />
    </div>
  );
}
