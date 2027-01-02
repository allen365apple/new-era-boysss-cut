// 最後更新：2027-01-02 17:43（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：寫明為什麼等手停才算壓縮器
// 聲音面板的動作：改設定、自動調整。每一次拖曳是一筆復原。
import { api, errMessage } from "../api";
import { withUndoToast } from "../commands/undoToast";
import { t } from "../i18n";
import { keepable, useEdits, type Side } from "../store/edits";
import { useProject } from "../store/project";
import { useSound } from "../store/sound";
import { useSoundPanel } from "../store/soundPanel";
import { toast } from "../ui";
import { aimFor, jobOf, levelOf, measureAll, rangeFor, readNoise } from "./live";
import { ownComp, START, suggest, toneAdvice, toneOff, withAim, withRange, type SoundSpec } from "./spec";

let grab = 0;
/** 開始一次新的拖曳（或打字）：之後的修改算另一筆復原。 */
export const regrab = (): void => void grab++;

/** 改聲音設定。label 是復原時看到的名稱；side 是復原時要一起放回去的別的東西。 */
export function tune(label: string, change: (s: SoundSpec) => SoundSpec, side?: Side): void {
  const id = useProject.getState().activeMediaId;
  if (!id) return;
  const edits = useEdits.getState();
  edits.commit(id, label, { sound: change(edits.sounds[id] ?? START) }, false, `sound:${label}:${grab}`, side);
}

/** 改其中一塊。 */
export const tuneDenoise = (label: string, p: Partial<SoundSpec["denoise"]>): void => tune(label, (s) => ({ ...s, denoise: { ...s.denoise, ...p } }));
/** 人自己改壓縮器。改了開關、臨界值、比率，大小聲差距就不再管它。 */
export const tuneComp = (label: string, p: Partial<SoundSpec["comp"]>): void => tune(label, (s) => ownComp(s, p));
export const tuneBand = (i: number, p: Partial<SoundSpec["eq"]["bands"][number]>): void =>
  tune("EQ", (s) => ({ ...s, eq: { ...s.eq, bands: s.eq.bands.map((b, k) => (k === i ? { ...b, ...p } : b)) } }));

let aiming: ReturnType<typeof setTimeout> | undefined;
/**
 * 設「小聲拉大」：大小聲差距和再往上補多少（levelsOfLift 算好的兩個數字）。逐段平衡馬上照著算；壓縮器要把整集試算十幾遍才知道該多用力（兩小時約 0.3 秒，一格畫不完），等手停下來再算。
 * 兩步是同一筆復原（中間沒有別的修改的話），所以 ⌘Z 一次回到設之前。0 = 不指定，壓縮器還原。
 */
export function setLift({ rangeDb, rideDb }: Pick<SoundSpec, "rangeDb" | "rideDb">): void {
  const id = useProject.getState().activeMediaId;
  if (!id) return;
  tune("小聲拉大", (s) => withRange(s, rangeDb, rideDb));
  clearTimeout(aiming);
  aiming = setTimeout(() => {
    if (useProject.getState().activeMediaId !== id) return;
    const s = useEdits.getState().sounds[id] ?? START;
    const next = withAim(s, aimFor(id));
    if (next !== s) tune("小聲拉大", () => next);
  }, 300);
}

/** 全部拿掉，回到原本的聲音。 */
export function clearSound(): void {
  const id = useProject.getState().activeMediaId;
  if (id) useEdits.getState().commit(id, "拿掉聲音處理", { sound: null }, false);
}

/** 讓畫面先畫出新的一步，再做會卡住畫面的計算。 */
const paint = () => new Promise((r) => setTimeout(r, 40));
let run = 0;
/** 逐段平衡是整個專案的開關、不在剪輯內容裡：替他打開的話，復原這一筆時一起關回去。 */
const levelSide = (): Side => {
  const level = (on: boolean) => () => useProject.getState().setLeveling(on);
  return { undo: level(false), redo: level(true), keep: () => ({ kind: "leveling", data: null }) };
};
keepable("leveling", levelSide);
/** 還沒套用就停掉時，要放回去的東西。 */
let putBack: (() => void) | null = null;

/** 關掉進度視窗。還沒套用就是不調了，什麼都不留；已經套用的只是不看。 */
export function stopAuto(): void {
  run++;
  putBack?.();
  putBack = null;
  useSound.setState({ step: null });
}

/** 聽一遍整集，給一組設定。每一步跟 AutoSteps.tsx 的清單對著。 */
export async function autoSound(): Promise<void> {
  const { activeMediaId: id, leveling: was } = useProject.getState();
  if (!id || useSound.getState().step !== null) return;
  useSoundPanel.getState().show("sound");
  const mine = ++run;
  const on = () => mine === run;
  useSound.setState({ step: 0 });
  // 逐段平衡也歸它管：先打開再聽，壓縮器的臨界值才是照拉齊之後的音量抓的。
  // 沒調成（聽不到人聲、出錯、取消、中途換了節目）就放回原本的樣子
  putBack = was ? null : () => useProject.getState().setLeveling(false);
  if (!was) useProject.getState().setLeveling(true);
  try {
    await readNoise(id);
    if (!on()) return;
    useSound.setState({ step: 1 });
    const heard = await api.soundListen(jobOf(id, { params: [], level: levelOf(id, 0) }));
    if (!on()) return;
    if (!heard) return void toast.error(t("聽不到人聲，沒辦法自動調整"));
    useSound.setState({ step: 2 });
    await paint();
    if (!on() || useProject.getState().activeMediaId !== id) return;
    regrab();
    // 記下它聽到的音色：EQ 旁邊那一句從這裡來
    const off = toneOff(heard);
    useSound.setState((s) => {
      const { [id]: _old, ...rest } = s.tones;
      return { tones: off ? { ...rest, [id]: { ...toneAdvice(off), off } } : rest };
    });
    // 大小聲差距也由它挑：照整集量到的，夠平就不指定，不夠就指定一個聽起來平穩的差距。
    // 建議的壓縮器當成原本的樣子，再照差距算該多用力
    const apply = () =>
      tune("自動調整聲音", (s) => {
        const base = { ...suggest(heard), ceilingDb: s.ceilingDb };
        const next = withRange(base, rangeFor(id, base));
        return withAim(next, aimFor(id, next));
      }, was ? undefined : levelSide());
    putBack = null;
    // 蓋掉手動調過的才講，而且一按就回得去；第一次用不必吵人。
    // 替他打開逐段平衡的話也要講
    if (!was) void withUndoToast(t("聲音換成自動的設定了，逐段平衡也打開了"), apply);
    else if (useEdits.getState().sounds[id]) void withUndoToast(t("聲音換成自動的設定了"), apply);
    else apply();
    // 總音量量好才算完：不然視窗關了，聲音還會再變一次大小
    useSound.setState({ step: 3 });
    await measureAll();
    if (!on()) return;
    // 全部打勾停一下再收掉
    useSound.setState({ step: 4 });
    await new Promise((r) => setTimeout(r, 500));
  } catch (e) {
    if (on()) toast.error(errMessage(e));
  } finally {
    if (on()) stopAuto();
  }
}
