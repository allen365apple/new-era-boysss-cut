// 最後更新：2027-01-02 20:25（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：測試：更多種路徑寫法、照 Premiere 樣子寫的 XML
import { describe, expect, it } from "vitest";
import { drt, xmeml } from "./fixtures";
import { E_DRT, E_EMPTY, E_FCPX, E_UNKNOWN, ForeignError, pathOfUrl, readForeign, type Foreign } from "./foreign";

const F = 1000 / 24;
const FILES = { "REC001.WAV": 1000, "REC002.WAV": 800 };
const read = (text: string) => readForeign([{ name: "t.xml", text }], "備用名");
/** 每一段：[用到來源的第幾格到第幾格, 放在時間軸第幾格]，換回格數好讀。 */
const frames = (f: Foreign, track = 0) => f.tracks[track].clips.map((c) => [Math.round(c.inMs / f.frameMs), Math.round(c.outMs / f.frameMs), Math.round(c.startMs / f.frameMs)]);
/** 每條軌的淡化：[從第幾格, 到第幾格]。 */
const fadesOf = (f: Foreign) => f.tracks.map((t) => t.fades.map((x) => [Math.round(x.startMs / f.frameMs), Math.round(x.endMs / f.frameMs)]));
const fail = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof ForeignError ? [e.message, e.args] : ["別的錯", String(e)];
  }
  return ["沒有丟錯"];
};

describe("Final Cut Pro 7 XML", () => {
  it("基本：名字、格數換毫秒、來源檔（第二次出現只有代號）", () => {
    const f = read(xmeml({ files: FILES, tracks: [[{ file: "REC001.WAV", start: 0, end: 48, in: 100, out: 148 }, { file: "REC001.WAV", start: 48, end: 120, in: 200, out: 272 }, { file: "REC002.WAV", start: 120, end: 920, in: 0, out: 800 }]] }));
    expect([f.from, f.name, f.frameMs]).toEqual(["xmeml", "第一集 (Resolve)", F]);
    expect(frames(f)).toEqual([[100, 148, 0], [200, 272, 48], [0, 800, 120]]);
    const c = f.tracks[0].clips[1];
    expect([Object.keys(c).sort(), c.source, Math.round(c.inMs), Math.round(c.outMs), Math.round(c.startMs)]).toEqual([["inMs", "outMs", "source", "startMs"], "REC001.WAV 1", 8333, 11333, 2000]);
    expect(f.sources).toEqual([
      { id: "REC001.WAV 1", name: "REC001.WAV", path: "/rec/第一集/REC001.WAV", durMs: (1000 * 1000) / 24 },
      { id: "REC002.WAV 1", name: "REC002.WAV", path: "/rec/第一集/REC002.WAV", durMs: (800 * 1000) / 24 },
    ]);
  });

  it("淡接旁邊寫 -1 的片段：接點算在淡接中間，跟沒加淡接的那條軌一模一樣（DaVinci 的寫法）", () => {
    const withFades = [
      { file: "REC001.WAV", start: 0, end: -1, in: 100, out: 148 },
      { fade: [46, 50] as [number, number] },
      // in 指的是淡接開始那一格（46）；out 只是 in 加上原本的長度，不能信
      { file: "REC001.WAV", start: -1, end: -1, in: 198, out: 270 },
      { fade: [118, 122] as [number, number] },
      { file: "REC001.WAV", start: -1, end: 200, in: 398, out: 478 },
    ];
    const plain = [
      { file: "REC001.WAV", start: 0, end: 48, in: 100, out: 148 },
      { file: "REC001.WAV", start: 48, end: 120, in: 200, out: 272 },
      { file: "REC001.WAV", start: 120, end: 200, in: 400, out: 480 },
    ];
    const f = read(xmeml({ files: FILES, tracks: [withFades, plain] }));
    expect(frames(f, 0)).toEqual([[100, 148, 0], [200, 272, 48], [400, 480, 120]]);
    expect(frames(f, 0)).toEqual(frames(f, 1));
    expect(fadesOf(f)).toEqual([[[46, 50], [118, 122]], []]);
  });

  it("照規格寫的（片段一路算到淡接結束）也得到同一個接點", () => {
    const f = read(xmeml({ files: FILES, tracks: [[{ file: "REC001.WAV", start: 0, end: -1, in: 100, out: 150 }, { fade: [46, 50] }, { file: "REC001.WAV", start: -1, end: 120, in: 198, out: 272 }]] }));
    expect(frames(f)).toEqual([[100, 148, 0], [200, 272, 48]]);
  });

  it("開頭的淡入、結尾的淡出：接點在淡接的頭和尾", () => {
    const f = read(xmeml({ files: FILES, tracks: [[{ fade: [0, 10], alignment: "start-black" }, { file: "REC001.WAV", start: -1, end: -1, in: 100, out: 200 }, { fade: [90, 100], alignment: "end-black" }]] }));
    expect(frames(f)).toEqual([[100, 200, 0]]);
  });

  it("29.97 格、片段自己的格數跟時間軸不同", () => {
    const f = read(xmeml({ fps: 30, ntsc: true, files: FILES, tracks: [[{ file: "REC001.WAV", start: 30, end: 60, in: 60, out: 120, rate: 60 }]] }));
    const c = f.tracks[0].clips[0];
    expect(f.frameMs).toBeCloseTo(33.3667, 3);
    expect([c.startMs, c.inMs, c.outMs - c.inMs].map((v) => Math.round(v))).toEqual([1001, 1001, 1001]);
    expect(c.warp).toBeUndefined();
  });

  it("音量、關掉的片段、變速", () => {
    const f = read(
      xmeml({
        files: FILES,
        tracks: [[{ file: "REC001.WAV", start: 0, end: 48, in: 0, out: 48, level: 0.5 }, { file: "REC001.WAV", start: 48, end: 96, in: 48, out: 96, enabled: false }, { file: "REC001.WAV", start: 96, end: 144, in: 96, out: 192 }, { file: "REC001.WAV", start: 144, end: 192, in: 192, out: 240, level: 1.0001 }]],
      }),
    );
    expect(f.tracks[0].clips.map((c) => [c.gainDb, c.off, c.warp])).toEqual([[-6, undefined, undefined], [undefined, true, undefined], [undefined, undefined, true], [undefined, undefined, undefined]]);
  });

  it("沒有名字就用備用的；整個檔只有 sequence 也讀", () => {
    const text = xmeml({ name: "", files: FILES, tracks: [[{ file: "REC001.WAV", start: 0, end: 48, in: 0, out: 48 }]] });
    expect(read(text).name).toBe("備用名");
    expect(read(text.replace(/<xmeml[^>]*>|<\/xmeml>/g, "")).tracks[0].clips).toHaveLength(1);
  });

  it("讀不懂的：講清楚是哪一種", () => {
    expect(fail(() => read(`<fcpxml version="1.10"><resources/></fcpxml>`))).toEqual([E_FCPX, {}]);
    expect(fail(() => read(`<html><body/></html>`))).toEqual([E_UNKNOWN, {}]);
    expect(fail(() => read(`{"tracks":[]}`))).toEqual([E_UNKNOWN, {}]);
    expect(fail(() => read(`<xmeml version="5"><sequence><name>x</name></sequence></xmeml>`))).toEqual([E_UNKNOWN, {}]);
    expect(fail(() => read(xmeml({ files: FILES, tracks: [[]] })))).toEqual([E_EMPTY, {}]);
    // 少了欄位的片段跳過；整條都跳過就是沒有片段
    expect(fail(() => read(xmeml({ files: FILES, tracks: [[{ file: "REC001.WAV", start: -1, end: 48, in: 0, out: 48 }]] })))).toEqual([E_EMPTY, {}]);
  });

  it("file:// 網址換成路徑", () => {
    expect(pathOfUrl("file://localhost/a%20b/%E9%8C%84%E9%9F%B3.wav")).toBe("/a b/錄音.wav");
    expect(pathOfUrl("file:///C:/x/y.wav")).toBe("C:/x/y.wav");
    expect(pathOfUrl("file:///a/100%.wav")).toBe("/a/100%.wav");
    expect(pathOfUrl("https://example.com/a.wav")).toBeUndefined();
    // Premiere 在 Windows 上的寫法、沒編碼的、區域網路、直接寫路徑的
    expect(pathOfUrl("file://localhost/C%3a/rec/a%20b.wav")).toBe("C:/rec/a b.wav");
    expect(pathOfUrl("file:///D:\\rec\\a.wav")).toBe("D:/rec/a.wav");
    expect(pathOfUrl("file://C:/rec/a.wav")).toBe("C:/rec/a.wav");
    expect(pathOfUrl("file://nas/show/%E9%8C%84%E9%9F%B3.wav")).toBe("//nas/show/錄音.wav");
    expect(pathOfUrl("D:\\rec\\a.wav")).toBe("D:\\rec\\a.wav");
    // 檔名裡本來就有 %，其他的照樣解開
    expect(pathOfUrl("file:///a%20b/100%/%E9%8C%84.wav")).toBe("/a b/100%/錄.wav");
  });

  it("照 Premiere 的樣子寫的：29.97 格、立體聲拆成兩條一樣的軌、包著另一條時間軸的片段算少了一段", () => {
    const rate = "<rate><timebase>30</timebase><ntsc>TRUE</ntsc></rate>";
    const file = `<file id="file-1"><name>a b.wav</name><pathurl>file://localhost/C%3a/rec/a%20b.wav</pathurl>${rate}<duration>1800</duration></file>`;
    const item = (n: number, start: number, end: number, body: string) => `<clipitem id="clipitem-${n}" premiereChannelType="stereo"><masterclipid>m1</masterclipid><name>改過的片段名</name><enabled>TRUE</enabled><duration>1800</duration>${rate}<start>${start}</start><end>${end}</end><in>300</in><out>${300 + end - start}</out><pproTicksIn>1</pproTicksIn>${body}</clipitem>`;
    const track = (i: number, body: string) => `<track currentExplodedTrackIndex="${i}" totalExplodedTrackCount="2" premiereTrackType="Stereo">${body}<enabled>TRUE</enabled></track>`;
    const nest = '<sequence id="sequence-2"><name>片頭</name></sequence>';
    const f = read(`<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE xmeml><xmeml version="4"><sequence id="sequence-1"><name>集</name>${rate}<media><video/><audio><numOutputChannels>2</numOutputChannels>${track(0, item(1, 0, 300, file) + item(2, 300, 600, nest))}${track(1, item(3, 0, 300, '<file id="file-1"/>') + item(4, 300, 600, nest))}</audio></media></sequence></xmeml>`);
    expect(f.sources.map((s) => [s.name, s.path, Math.round(s.durMs!)])).toEqual([["a b.wav", "C:/rec/a b.wav", 60_060]]);
    expect(f.tracks.map((x) => x.clips.map((c) => [Math.round(c.inMs), Math.round(c.outMs), !!c.warp]))).toEqual(Array(2).fill([[10_010, 20_020, false], [0, 10_010, true]]));
  });
});

describe("DaVinci .drt", () => {
  const two = [
    { file: "REC001.WAV", start: 0, dur: 48, in: 100, sec: 41.5 },
    { file: "REC002.WAV", start: 48, dur: 72 },
  ];

  it("讀出每條軌的片段和淡化；In 是空的就是從頭", () => {
    const f = readForeign(drt({ tracks: [two, two], fades: [[[46, 4]], []] }), "我的時間軸");
    expect([f.from, f.name, f.frameMs]).toEqual(["drt", "我的時間軸", F]);
    expect(frames(f, 0)).toEqual([[100, 148, 0], [0, 72, 48]]);
    expect(frames(f, 1)).toEqual(frames(f, 0));
    expect(fadesOf(f)).toEqual([[[46, 50]], []]);
    expect(f.sources).toEqual([
      { id: "ref-REC001.WAV", name: "REC001.WAV", path: "/rec/第一集/REC001.WAV", durMs: 41500 },
      { id: "ref-REC002.WAV", name: "REC002.WAV", path: "/rec/第一集/REC002.WAV", durMs: 100000 },
    ]);
    expect(f.tracks[0].clips[0].warp).toBeUndefined();
  });

  it("跟同一條時間軸匯出的 XML 讀出來一樣", () => {
    const a = readForeign(drt({ tracks: [two] }));
    const b = read(xmeml({ files: FILES, tracks: [[{ file: "REC001.WAV", start: 0, end: 48, in: 100, out: 148 }, { file: "REC002.WAV", start: 48, end: 120, in: 0, out: 72 }]] }));
    expect(frames(a)).toEqual(frames(b));
  });

  it("變速的片段標出來；片段在檔案裡沒照順序也排好", () => {
    const f = readForeign(drt({ tracks: [[{ file: "REC002.WAV", start: 48, dur: 72, sec: null }, { file: "REC001.WAV", start: 0, dur: 48 }]] }));
    expect(f.tracks[0].clips.map((c) => [Math.round(c.startMs / F), !!c.warp])).toEqual([[0, false], [48, true]]);
  });

  it("樣子不對就明講（帶 DaVinci 的版本），不硬猜", () => {
    const odd = [E_DRT, { ver: "30.1.0" }];
    const docs = drt({ ver: "30.1.0", tracks: [two] });
    const twist = (from: string | RegExp, to: string) => [docs[0], { ...docs[1], text: docs[1].text.replace(from, to) }];
    expect(fail(() => readForeign(twist(/AudioTrackVec/g, "SoundTracks")))).toEqual(odd);
    expect(fail(() => readForeign(twist("<Start>0</Start>", "<Start>abc</Start>")))).toEqual(odd);
    expect(fail(() => readForeign(twist("<Duration>48</Duration>", "<Duration>0</Duration>")))).toEqual(odd);
    expect(fail(() => readForeign(twist(/<MediaFrameRate>[^<]*/, "<MediaFrameRate>zz")))).toEqual(odd);
    expect(fail(() => readForeign(drt({ ver: "30.1.0", tracks: [] })))).toEqual(odd);
    expect(fail(() => readForeign(drt({ tracks: [[]] })))).toEqual([E_EMPTY, { ver: "21.2.0.0006" }]);
  });
});
