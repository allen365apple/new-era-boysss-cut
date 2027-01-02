// 最後更新：2027-01-02 13:51（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：兩份錄音各有配樂：開頭和中場重開專案都留著空白
// 壞掉的專案檔不能讓時間軸靜靜地壞掉：每一條都對應一種進了 store 才發作、而且離原因很遠的資料。
import { describe, expect, it } from "vitest";
import { emptyReport, sanitizeEffects, sanitizeMarkers, sanitizeTimeline } from "./sanitize";

describe("sanitizeEffects", () => {
  it("kind 不在列舉裡的丟掉", () => {
    const r = emptyReport();
    expect(sanitizeEffects([{ id: "x", kind: "explode", startMs: 0, endMs: 10 }], r)).toEqual([]);
  });

  it("**壞掉的 db 變成 undefined 而不是 NaN**（NaN 增益會讓整段變無聲）", () => {
    const out = sanitizeEffects([{ id: "x", kind: "gain", startMs: 0, endMs: 10, db: "loud" }], emptyReport());
    expect(out[0].db).toBeUndefined();
  });

  it("正常的 db 留著", () => {
    expect(sanitizeEffects([{ id: "x", kind: "gain", startMs: 0, endMs: 10, db: -6 }], emptyReport())[0].db).toBe(-6);
  });
});

describe("sanitizeMarkers", () => {
  it("時間壞掉的丟掉；標題不是字串時補成空字串", () => {
    const r = emptyReport();
    const out = sanitizeMarkers([{ id: "a", ms: 0, title: 42 }, { id: "b", ms: Number.NaN, title: "x" }, { ms: 5 }], r);
    expect(out).toEqual([{ id: "a", ms: 0, title: "" }]);
    expect(r.dropped.markers).toBe(2);
  });

  it("依時間排序；備註與顏色留著，舊檔案的類別欄位不要", () => {
    const out = sanitizeMarkers([{ id: "b", ms: 900, kind: "chapter", title: "b" }, { id: "a", ms: 100.4, title: "a", note: "補音效", color: 3 }], emptyReport());
    expect(out).toEqual([{ id: "a", ms: 100, title: "a", note: "補音效", color: 3 }, { id: "b", ms: 900, title: "b" }]);
  });
});

describe("sanitizeTimeline", () => {
  const clip = (id: string, inMs: unknown, outMs: unknown, startMs: unknown, more = {}) => ({ id, mediaId: "m", inMs, outMs, startMs, ...more });
  const tl = (main: unknown[], more: unknown[] = [], autoJoin = true) => ({ autoJoin, tracks: [{ id: "main", kind: "main", clips: main }, ...more] });

  it("剪掉之前的樣子留著；壞掉的那幾筆丟掉", () => {
    const good = { startMs: 1000, endMs: 2000, clips: [clip("a", 0, 5000, 0, { gainDb: -3 })], splits: [1500] };
    const out = sanitizeTimeline({ ...tl([clip("a", 0, 1000, 0), clip("b", 2000, 5000, 1000)]), removed: [good, { startMs: 5, endMs: 1, clips: [] }, "x", { startMs: 1, endMs: 5, clips: [{}] }] }, emptyReport())!;
    expect(out.removed).toHaveLength(1);
    expect(out.removed![0]).toMatchObject({ startMs: 1000, endMs: 2000, splits: [1500], clips: [{ inMs: 0, outMs: 5000, gainDb: -3 }] });
    expect(sanitizeTimeline(tl([clip("a", 0, 10, 0)]), emptyReport())).not.toHaveProperty("removed");
  });

  it("沒有就是沒有；整份看不懂也回 undefined", () => {
    const r = emptyReport();
    expect(sanitizeTimeline(undefined, r)).toBeUndefined();
    expect(r.total).toBe(0);
    expect(sanitizeTimeline("boom", r)).toBeUndefined();
    expect(sanitizeTimeline({ tracks: 3 }, r)).toBeUndefined();
    expect(r.dropped.timeline).toBe(2);
  });

  it("好的原樣留著，片段的設定都在", () => {
    const r = emptyReport();
    const more = { name: "精華", color: 0, gainDb: -3, fadeInMs: 100, fadeOutMs: 200, muted: true, join: { base: { startMs: 1, endMs: 2 }, reason: "順", hand: true } };
    const v = tl([clip("a", 0, 1000, 0), clip("b", 2000, 3000, 1000, more)], [{ id: "t", kind: "audio", name: "配樂", duck: true, locked: true, muted: true, gainDb: -6, clips: [{ ...clip("x", 0, 500, 200), mediaId: "bgm" }] }]);
    expect(sanitizeTimeline(v, r)).toEqual(v);
    expect(r.total).toBe(0);
  });

  it("時間壞掉、反過來、沒有來源的片段丟掉", () => {
    const r = emptyReport();
    const out = sanitizeTimeline(tl([clip("a", 0, 1000, 0), clip("b", Number.NaN, 10, 0), clip("c", 50, 10, 0), clip("d", 0, 10, -5), { ...clip("e", 0, 10, 0), mediaId: null }]), r)!;
    expect(out.tracks[0].clips.map((c) => c.id)).toEqual(["a"]);
    expect(r.dropped.clips).toBe(4);
  });

  it("沒有主軌就補一條；兩條主軌只算第一條；id 重複就換掉", () => {
    const a = sanitizeTimeline({ tracks: [{ id: "t", kind: "audio", clips: [clip("x", 0, 10, 0)] }] }, emptyReport())!;
    expect(a.tracks.map((t) => t.kind)).toEqual(["main", "audio"]);
    const b = sanitizeTimeline({ tracks: [{ id: "k", kind: "audio", clips: [clip("x", 0, 100, 0)] }, { id: "k", kind: "main", clips: [clip("x", 0, 100, 0)] }, { id: "z", kind: "main", clips: [] }] }, emptyReport())!;
    expect(b.tracks.map((t) => t.kind)).toEqual(["main", "audio", "audio"]);
    expect(new Set(b.tracks.map((t) => t.id)).size).toBe(3);
    expect(new Set(b.tracks.flatMap((t) => t.clips.map((c) => c.id))).size).toBe(2);
  });

  it("錄音軌讀得回來，而且排在音效配樂上面", () => {
    const out = sanitizeTimeline(tl([clip("a", 0, 1000, 0)], [{ id: "m1", kind: "audio", clips: [] }, { id: "v1", kind: "voice", clips: [clip("b", 0, 500, 0)] }, { id: "m2", kind: "audio", clips: [] }]), emptyReport())!;
    expect(out.tracks.map((x) => [x.id, x.kind])).toEqual([["main", "main"], ["v1", "voice"], ["m1", "audio"], ["m2", "audio"]]);
    // 再讀一次還是一樣
    expect(sanitizeTimeline(JSON.parse(JSON.stringify(out)), emptyReport())).toEqual(out);
  });
  it("分區之前存的檔：軌道、順序、位置、音量都不變", () => {
    const old = tl([clip("a", 0, 1000, 0)], [{ id: "m1", kind: "audio", name: "片頭", clips: [clip("b", 0, 500, 200, { gainDb: -3 })] }, { id: "m2", kind: "audio", duck: true, clips: [clip("d", 0, 900, 50)] }]);
    expect(sanitizeTimeline(old, emptyReport())).toEqual(old);
  });
  it("小數的時間變整數，自動接合開著就接起來", () => {
    const out = sanitizeTimeline(tl([clip("b", 2000, 3000.2, 5000), clip("a", 0.4, 1000, 0)]), emptyReport())!;
    expect(out.tracks[0].clips.map((c) => [c.id, c.inMs, c.outMs, c.startMs])).toEqual([["a", 0, 1000, 0], ["b", 2000, 3000, 1000]]);
  });

  it.each(["opening", "break"])("兩份錄音各有一首配樂（%s）：重開專案，兩塊空白都還在", (kind) => {
    const main = [{ id: "a", mediaId: "m", inMs: 0, outMs: 60_000, startMs: 9800 }, { id: "b", mediaId: "m", inMs: 60_000, outMs: 120_000, startMs: 79_600 }];
    const song = (id: string, startMs: number, cue: object) => ({ id, mediaId: "s", inMs: 0, outMs: 10_000, startMs, cue: { kind, leadMs: 9800, gapMs: 9800, ...cue } });
    const tl = { autoJoin: true, tracks: [{ id: "main", kind: "main", clips: main }, { id: "x", kind: "audio", clips: [song("s1", 0, { next: "a" }), song("s2", 69_800, { next: "b", extra: true })] }] };
    const back = sanitizeTimeline(JSON.parse(JSON.stringify(tl)), emptyReport())!;
    expect(back.tracks[0].clips.map((c) => c.startMs)).toEqual([9800, 79_600]);
    expect(back.tracks[1].clips.map((c) => c.cue?.extra)).toEqual([undefined, true]);
  });
  it("自己加的交叉淡化留著；壞掉的丟掉", () => {
    const keep = (xfade: unknown) => sanitizeTimeline(tl([clip("a", 0, 1000, 0), { ...clip("b", 2000, 3000, 1000), xfade }]), emptyReport())!.tracks[0].clips[1];
    expect(keep({ src: "m", out: 1000, in: 2000, ms: 400 }).xfade).toEqual({ src: "m", out: 1000, in: 2000, ms: 400 });
    expect(keep({ src: "m", out: 1000, in: 2000, ms: 0 }).xfade).toEqual({ src: "m", out: 1000, in: 2000, ms: 0 });
    for (const bad of [{ src: "m", out: 1000, in: 2000, ms: -5 }, { src: 3, out: 1000, in: 2000, ms: 400 }, { src: "m", out: "x", in: 2000, ms: 400 }, "yes", null]) expect(keep(bad)).not.toHaveProperty("xfade");
  });
});
