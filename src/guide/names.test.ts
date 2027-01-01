// 最後更新：2027-01-02 07:01（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新增：教學裡提到的按鈕名稱，每種語言都要跟畫面上的字一樣
import { describe, expect, it } from "vitest";
import en from "../locales/en";
import ja from "../locales/ja";
import hans from "../locales/zh-Hans";
import source from "./lessons.ts?raw";

// 教學裡的句子：提到「按鈕」、而且那個按鈕名自己也有翻譯
const lines = [...source.matchAll(/"((?:[^"\\\n]|\\.)*「[^"\n]*)"/g)].map((m) => m[1]).filter((k) => k in en);

describe("教學提到的按鈕名稱", () => {
  it.each([["英文", en], ["日文", ja], ["簡中", hans]] as const)("%s跟畫面上一樣", (_, table) => {
    expect(lines.length).toBeGreaterThan(3);
    const wrong = lines.flatMap((k) =>
      [...k.matchAll(/「([^」]+)」/g)].filter(([, name]) => name in table && !String(table[k]).toLowerCase().includes(String(table[name]).toLowerCase())).map(([, name]) => `${table[k]}（按鈕是 ${table[name]}）`),
    );
    expect(wrong).toEqual([]);
  });
});
