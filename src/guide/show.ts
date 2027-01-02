// 最後更新：2027-01-02 14:21（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：示範的時候按卡片上的大鍵帽
import { capsOf } from "../commands/shortcut";
import { useDrill } from "./drill";
import type { Box } from "./place";

/** 示範到一半被叫停。 */
export class Stopped extends Error {}
let act: { dead: boolean } | null = null;
/** 換課、離開練習場的時候叫停：後面的動作都是對著「現在開著的專案」做，不停會剪到真正的錄音。 */
export function stopShow(): void {
  if (act) act.dead = true;
}
/** 演一次。中途被叫停就不往下做，也不復原。回有沒有演完。 */
export async function show(fn: () => Promise<void>): Promise<boolean> {
  const mine = { dead: false };
  act = mine;
  try {
    await fn();
    return !mine.dead;
  } catch (e) {
    if (e instanceof Stopped) return false;
    throw e;
  } finally {
    if (act === mine) act = null;
  }
}

/** 等一下。等的時候被叫停了就從這裡離開。 */
export async function wait(ms: number): Promise<void> {
  const mine = act;
  await new Promise<void>((r) => setTimeout(r, ms));
  if (mine?.dead) throw new Stopped();
}

/** 畫面中間跳出一顆鍵，像有人按下去。 */
export async function press(label: string): Promise<void> {
  // 卡片上已經有大鍵帽：按那幾顆就好，不用另外跳一顆
  const { on } = useDrill.getState();
  if (on) {
    await wait(500);
    useDrill.setState({ down: capsOf(on.key) });
    try {
      await wait(260);
    } finally {
      useDrill.setState({ down: [] });
    }
    return wait(160);
  }
  const k = document.createElement("div");
  k.className = "guide-key";
  k.textContent = label;
  document.body.append(k);
  try {
    await wait(650);
    k.classList.add("down");
    await wait(220);
  } finally {
    setTimeout(() => k.remove(), 500);
  }
}

const mid = (b: Box) => ({ x: b.left + b.width / 2, y: b.top + b.height / 2 });

/** 一個小手從這裡拖到那裡。 */
export async function glide(from: Box, to: Box): Promise<void> {
  const a = mid(from);
  const z = mid(to);
  const h = document.createElement("div");
  h.className = "guide-hand";
  h.style.left = `${a.x}px`;
  h.style.top = `${a.y}px`;
  document.body.append(h);
  try {
    await wait(350);
    h.classList.add("down");
    await wait(250);
    h.style.transform = `translate(${z.x - a.x}px, ${z.y - a.y}px)`;
    await wait(950);
    h.classList.remove("down");
  } finally {
    setTimeout(() => h.remove(), 450);
  }
}
