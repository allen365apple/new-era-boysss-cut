// 最後更新：2027-01-02 15:41（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新檔：拉六十格只寫一次、Esc、方向鍵
import { expect, it, vi } from "vitest";
import { Pull } from "./pull";

const make = () => {
  const log: string[] = [];
  const pull = new Pull({ show: (v) => log.push(v === null ? "收" : `看${v}`), commit: (v) => log.push(`寫${v}`) });
  return { pull, log };
};

it("拉六十格只寫一次，而且先寫再收（畫面不會閃回去）", () => {
  const { pull, log } = make();
  pull.press("pointer");
  for (let i = 1; i <= 60; i++) pull.move(-i / 2);
  expect(log).toHaveLength(60);
  expect(log.some((x) => x.startsWith("寫"))).toBe(false);
  pull.release();
  expect(log.slice(60)).toEqual(["寫-30", "收"]);
  pull.release();
  expect(log).toHaveLength(62);
});

it("按 Esc：不寫，到放開為止再怎麼動都不理；下一次照常", () => {
  const { pull, log } = make();
  pull.press("pointer");
  pull.move(3);
  expect(pull.cancel()).toBe(true);
  pull.move(5);
  pull.release();
  expect(log).toEqual(["看3", "收"]);
  expect(pull.cancel()).toBe(false);
  pull.press("pointer");
  pull.move(1);
  pull.release();
  expect(log.slice(2)).toEqual(["看1", "寫1", "收"]);
});

it("按著方向鍵不放也是放開才寫；上一次的放開漏掉了，換滑鼠按下去時先算完", () => {
  const { pull, log } = make();
  pull.press("key");
  pull.move(1);
  pull.move(2);
  pull.press("pointer");
  pull.move(7);
  pull.release();
  expect(log).toEqual(["看1", "看2", "寫2", "收", "看7", "寫7", "收"]);
});

it("只按一下沒動：什麼都不寫。沒按著就變了（輔助工具）：直接寫", () => {
  const commit = vi.fn();
  const pull = new Pull({ show: vi.fn(), commit });
  pull.press("pointer");
  pull.release();
  expect(commit).not.toHaveBeenCalled();
  pull.move(4);
  expect(commit).toHaveBeenCalledExactlyOnceWith(4);
});
