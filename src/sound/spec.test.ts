// 最後更新：2027-01-02 14:51（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：測整集偏小聲是不是只因為配樂
import { describe, expect, it } from "vitest";
import { RIDE_FROM_DB, RIDE_FULL_DB } from "../analysis/loudness/ride";
import { EQ_PRESETS, eqPresetOf, FLATTEST_DB, levelsOfLift, LIFT_RANGE, liftOf, LIMITS, missesTarget, outlook, ownComp, packSound, PARAM_LEN, readSound, sameBands, savedSound, START, suggest, TONE_MAX_DB, TONE_NORMAL, toneAdvice, toneOff, withAim, withRange, voiceOnTarget } from "./spec";

it("手動的總音量偏離目標才提醒；還沒量到就只說不會自動調", () => {
  const last = { gain_db: 6, lufs: -17, target: -14, auto: false };
  expect(missesTarget(6, last, -14)).toEqual({ lufs: -17 });
  expect(missesTarget(null, last, -14)).toBe(false);
  expect(missesTarget(8.8, last, -14)).toBe(false);
  // 錄音已經對準，整集比較大聲是配樂：改成自動也一樣，不提醒
  expect(missesTarget(6, { ...last, lufs: -13.2, voice_lufs: -14 }, -14)).toBe(false);
  expect(missesTarget(6, undefined, -14)).toEqual({ lufs: null });
});

it("整集偏小聲是不是只因為配樂", () => {
  const last = { gain_db: 9.9, lufs: -16, voice_lufs: -14.1, target: -14, auto: true };
  expect(voiceOnTarget(null, last, -14)).toBe(-14.1);
  // 手動的、換了目標還沒重量、說話自己也沒到、沒有配樂：都不算
  expect(voiceOnTarget(9.9, last, -14)).toBeNull();
  expect(voiceOnTarget(null, last, -16)).toBeNull();
  expect(voiceOnTarget(null, { ...last, voice_lufs: -15 }, -14)).toBeNull();
  expect(voiceOnTarget(null, { ...last, lufs: -14.1 }, -14)).toBeNull();
  expect(voiceOnTarget(null, undefined, -14)).toBeNull();
});

describe("聲音設定", () => {
  it("給運算核心的順序固定，關掉的歸零", () => {
    expect(packSound(START)).toHaveLength(PARAM_LEN);
    expect(packSound(START).slice(0, 4)).toEqual([0, 0, 0, 0]);
    const on = { ...START, denoise: { on: true, db: 12, rumbleHz: 80, deess: 0.3 }, comp: { ...START.comp, on: true }, eq: { ...START.eq, on: true } };
    expect(packSound(on)).toEqual([80, 12, 0.3, 1, -18, 3, 10, 200, 1, 120, 0, 0.7, 300, -2, 1, 3500, 2, 0.8, 10_000, 0, 0.7]);
  });

  it("自動：臨界值比平穩的段落低 2 dB；忽大忽小 4:1、平穩 2:1；越吵降噪越多，夠乾淨就不降", () => {
    const s = suggest({ floor_db: -70, voice_db: -28, steady_db: -16, spread_db: 12 });
    expect(s.comp).toEqual({ on: true, threshold: -18, ratio: 4, attackMs: 10, releaseMs: 200 });
    expect(s.denoise.db).toBe(8);
    const steady = suggest({ floor_db: -50, voice_db: -28, steady_db: -14, spread_db: 3 });
    expect([steady.comp.ratio, steady.comp.threshold, steady.denoise.db]).toEqual([2, -16, 18]);
    expect(suggest({ floor_db: -90, voice_db: -20, steady_db: -16, spread_db: 3 }).denoise).toEqual({ on: true, db: 0, rumbleHz: 80, deess: 0.3 });
    expect(suggest({ floor_db: -75, voice_db: -28, steady_db: -16, spread_db: 3 }).denoise.db).toBe(3);
  });

  it("還沒量完先推算：動增益整集跟著差一樣多，按回自動就是目標", () => {
    const last = { gain_db: 9, lufs: -14.2, target: -14, auto: true };
    // 沒動過就是量到的，不自己修正那 0.2
    expect(outlook(null, last, -14)).toEqual({ gain: 9, lufs: -14.2 });
    expect(outlook(8, last, -14)).toEqual({ gain: 8, lufs: -15.2 });
    expect(outlook(null, last, -16).gain).toBeCloseTo(7.2);
    expect(outlook(null, { gain_db: 8, lufs: -15.2, target: -14, auto: false }, -14)).toEqual({ gain: 9.2, lufs: -14 });
    // 外加的音樂讓整集大了 0.5：總音量只看錄音
    const bed = { gain_db: 9, lufs: -13.5, voice_lufs: -14, target: -14, auto: true };
    expect(outlook(null, bed, -14)).toEqual({ gain: 9, lufs: -13.5 });
    expect(outlook(null, bed, -16)).toEqual({ gain: 7, lufs: -15.5 });
    expect(outlook(null, undefined, -14)).toEqual({ gain: 0, lufs: -Infinity });
    expect(outlook(3, undefined, -14)).toEqual({ gain: 3, lufs: -Infinity });
  });

  it("讀檔：缺的補、離譜的夾回來、不是設定的不要", () => {
    expect(readSound(START)).toEqual(START);
    expect(readSound({ comp: { on: true, threshold: 99, ratio: NaN }, eq: { bands: [{ db: -99 }] }, gainDb: 999 })).toMatchObject({ comp: { on: true, threshold: 0, ratio: 3 }, eq: { on: false, bands: [{ hz: 120, db: -12 }, {}, {}, {}] }, gainDb: 36 });
    // 限制器的上限：舊專案沒有這一格就是 −2；最高只到 −1
    expect(readSound({})?.ceilingDb).toBe(-2);
    expect(readSound({ ceilingDb: 3 })?.ceilingDb).toBe(-1);
    expect(readSound({ ceilingDb: -4.5 })?.ceilingDb).toBe(-4.5);
    for (const bad of [null, undefined, 3, "x", []]) expect(readSound(bad)).toBeNull();
    expect(savedSound(undefined, undefined)).toBeNull();
  });

  it("EQ 的現成設定：第一個就是打開 EQ 的起點；每個都在滑桿範圍裡、彼此不一樣；拉過就不算", () => {
    expect(eqPresetOf(START.eq.bands)).toBe("voice");
    expect(EQ_PRESETS[0].bands).toEqual(START.eq.bands);
    expect(new Set(EQ_PRESETS.map((p) => p.id)).size).toBe(EQ_PRESETS.length);
    for (const p of EQ_PRESETS) {
      expect(eqPresetOf(p.bands), p.id).toBe(p.id);
      expect(p.bands).toHaveLength(4);
      for (const b of p.bands) {
        expect(b.hz >= LIMITS.hz[0] && b.hz <= LIMITS.hz[1] && Math.abs(b.db) <= LIMITS.db[1] && b.q >= LIMITS.q[0] && b.q <= LIMITS.q[1], p.id).toBe(true);
        // 滑桿一格 0.5 dB：對不上格子的話，拉一下再拉回來就再也對不回這個設定
        expect(Number.isInteger(b.db * 2), p.id).toBe(true);
      }
      // 存檔再讀回來還認得
      expect(eqPresetOf(readSound({ eq: { on: true, bands: p.bands } })!.eq.bands), p.id).toBe(p.id);
    }
    expect(eqPresetOf(START.eq.bands.map((b, i) => (i ? b : { ...b, db: 1 })))).toBeNull();
    expect(eqPresetOf([])).toBeNull();
  });
});

describe("小聲拉大（畫面上的講法）跟存著的數字", () => {
  const talk = { restDb: 9.7, flatDb: 3.6 };
  const all = Array.from({ length: LIFT_RANGE[1] + 1 }, (_, i) => i);

  it("前幾格是收緊大小聲差距，每格 1 dB；存著的數字跟以前一樣", () => {
    expect(levelsOfLift(2, { restDb: 8.4, flatDb: 3 })).toEqual({ rangeDb: 6, rideDb: 0 });
    expect(all.slice(1, 8).map((v) => levelsOfLift(v, talk))).toEqual([9, 8, 7, 6, 5, 4, 3].map((rangeDb) => ({ rangeDb, rideDb: 0 })));
  });

  it("0 就是不指定", () => {
    expect(levelsOfLift(0, talk)).toEqual({ rangeDb: 0, rideDb: 0 });
    expect(liftOf({ rangeDb: 0, rideDb: 0 }, talk)).toBe(0);
  });

  it("收到底之後往上補，一格比一格多，最後一格補滿", () => {
    const up = all.slice(8).map((v) => levelsOfLift(v, talk));
    expect(up.every((x) => x.rangeDb === FLATTEST_DB)).toBe(true);
    expect(up.map((x) => x.rideDb)).toEqual([8.8, 11.6, 14.4, 17.2, RIDE_FULL_DB]);
    expect(levelsOfLift(99, talk)).toEqual(up[up.length - 1]);
  });

  it("每一集都是 0 到 12，每一格存的都不一樣，讀回來是同一格", () => {
    for (const base of [talk, { restDb: 14.5, flatDb: 5.3 }, { restDb: 13.3, flatDb: 5.0 }, { restDb: 2.2, flatDb: 1.5 }, { restDb: 25, flatDb: 3 }]) {
      const saved = all.map((v) => levelsOfLift(v, base));
      expect(new Set(saved.map((x) => JSON.stringify(x))).size).toBe(all.length);
      expect(saved.map((x) => liftOf(x, base))).toEqual(all);
    }
  });

  it("壓縮器最平只收得到 5：到那裡就換成往上補，不留拉了沒變化的格子", () => {
    const base = { restDb: 13.3, flatDb: 5.2 };
    expect(levelsOfLift(8, base)).toEqual({ rangeDb: 5, rideDb: 0 });
    expect(levelsOfLift(9, base).rideDb).toBeGreaterThan(RIDE_FROM_DB);
    // 以前存過更平的：聲音照舊，畫面上停在收到底那一格
    expect(liftOf({ rangeDb: 3, rideDb: 0 }, base)).toBe(8);
  });

  it("舊草稿設得比不另外拉時還寬：畫面上是 0", () => {
    expect(liftOf({ rangeDb: 12, rideDb: 0 }, talk)).toBe(0);
  });

  it("沒存過往上補的舊專案讀進來是 0；離譜的夾回範圍", () => {
    expect(readSound({ rangeDb: 7 })).toMatchObject({ rangeDb: 7, rideDb: 0 });
    expect(readSound({ rangeDb: 3, rideDb: 99 })?.rideDb).toBe(RIDE_FULL_DB);
  });

  it("往上補跟著差距一起設；差距回到不指定就一起歸零", () => {
    const s = withRange(START, 3, 14.4);
    expect([s.rangeDb, s.rideDb]).toEqual([3, 14.4]);
    expect(withRange(s, 6).rideDb).toBe(0);
    expect(withRange(s, 0, 14.4).rideDb).toBe(0);
  });
});

describe("大小聲差距跟壓縮器", () => {
  const mine = { ...START, comp: { ...START.comp, on: true, threshold: -16, ratio: 2 } };
  const key = (s: typeof START) => ({ on: s.comp.on, threshold: s.comp.threshold, ratio: s.comp.ratio });
  const aim = { threshold: -30, ratio: 4 };

  it("設了差距：記下壓縮器原本的樣子，照算出來的改", () => {
    const s = withAim(withRange(mine, 6), aim);
    expect(s.rangeDb).toBe(6);
    expect(s.compWas).toEqual(key(mine));
    expect(key(s)).toEqual({ on: true, ...aim });
    // 啟動、釋放不是它管的
    expect([s.comp.attackMs, s.comp.releaseMs]).toEqual([mine.comp.attackMs, mine.comp.releaseMs]);
  });
  it("6 → 0：壓縮器回到原本的樣子，原本關著的也回到關著", () => {
    expect(key(withRange(withAim(withRange(mine, 6), aim), 0))).toEqual(key(mine));
    const off = withRange(withAim(withRange(START, 6), aim), 0);
    expect([key(off), off.rangeDb, off.compWas]).toEqual([key(START), 0, null]);
  });
  it("6 → 20（逐段平衡自己就到了）：壓縮器回到原本的樣子，不是一律關掉", () => {
    const s = withAim(withRange(withAim(withRange(mine, 6), aim), 20), null);
    expect(key(s)).toEqual(key(mine));
    expect(s.rangeDb).toBe(20);
    // 之後再調小，還是從同一個原本的樣子算起
    expect(withAim(withRange(s, 8), aim).compWas).toEqual(key(mine));
  });
  it("連續拉滑桿：記的一直是最早那個原本的樣子", () => {
    const s = withAim(withRange(withAim(withRange(mine, 6), aim), 4), { threshold: -34, ratio: 6 });
    expect(s.compWas).toEqual(key(mine));
  });
  it("設了差距之後人自己改壓縮器：差距不再管它，拉到 20、拉回 0 都不動", () => {
    const hand = ownComp(withAim(withRange(START, 6), aim), { on: true, ratio: 5 });
    expect(hand.compWas).toBeNull();
    expect(key(withAim(hand, null))).toEqual(key(hand));
    expect(key(withAim(hand, { threshold: -40, ratio: 8 }))).toEqual(key(hand));
    expect(key(withRange(hand, 0))).toEqual(key(hand));
    // 再拉一次滑桿才又接手，原本的樣子是他手動調的那一組
    const again = withAim(withRange(hand, 20), null);
    expect([again.compWas, key(again)]).toEqual([key(hand), key(hand)]);
  });
  it("只改啟動、釋放不算接手", () => {
    expect(ownComp(withRange(mine, 6), { attackMs: 20 }).compWas).toEqual(key(mine));
  });
  it("算不出來（還沒分析完）、沒設差距：不動，回同一個物件", () => {
    const s = withRange(mine, 6);
    expect(withAim(s, undefined)).toBe(s);
    expect(withAim(mine, aim)).toBe(mine);
    const same = withAim(s, { threshold: mine.comp.threshold, ratio: mine.comp.ratio });
    expect(same).toBe(s);
  });
  it("範圍：四捨五入、夾在 0 到 20", () => {
    expect([withRange(START, 6.4).rangeDb, withRange(START, 99).rangeDb, withRange(START, -3).rangeDb]).toEqual([6, 20, 0]);
  });
  it("存檔讀得回來；舊檔沒有就是不指定", () => {
    const s = withAim(withRange(mine, 6), aim);
    expect(readSound(JSON.parse(JSON.stringify(s)))).toEqual(s);
    const old = JSON.parse(JSON.stringify(mine));
    delete old.rangeDb;
    delete old.compWas;
    expect(readSound(old)).toEqual(mine);
    expect(readSound({ ...mine, rangeDb: 99, compWas: { on: "x", threshold: 9, ratio: 0 } })).toMatchObject({ rangeDb: 20, compWas: { on: false, threshold: 0, ratio: 1 } });
  });
  it("自動調整的建議不帶差距", () => {
    expect([suggest({ floor_db: -60, voice_db: -20, steady_db: -14, spread_db: 3 }).rangeDb, suggest({ floor_db: -60, voice_db: -20, steady_db: -14, spread_db: 3 }).compWas]).toEqual([0, null]);
  });
});

describe("聽過再調 EQ", () => {
  /** 低、中低、中高、高四段比中段多多少 dB。 */
  const heard = (rel: number[]) => ({ floor_db: -70, voice_db: -28, steady_db: -16, spread_db: 5, tone_db: [rel[0], rel[1], 0, rel[2], rel[3]].map((v) => v + 30) });
  const dbs = (h: Parameters<typeof suggest>[0]) => suggest(h).eq.bands.map((b) => b.db);

  it("一般的人聲：就是「人聲清楚」，沒什麼好說的", () => {
    const h = heard([...TONE_NORMAL]);
    expect(toneOff(h)!.map((v) => Math.abs(v) < 1e-9)).toEqual([true, true, true, true]);
    expect(eqPresetOf(suggest(h).eq.bands)).toBe("voice");
    expect(toneAdvice(toneOff(h)!).words).toEqual([]);
    // 人跟人差一點點不算
    expect(dbs(heard([-5, 3.5, -13.5, -13]))).toEqual([0, -2, 2, 0]);
  });

  it("中低那段太多：偏悶，300 Hz 多減", () => {
    const h = heard([-2.5, 9, -12, -15]);
    expect(dbs(h)).toEqual([0, -5, 2, 0]);
    expect(toneAdvice(toneOff(h)!).words).toEqual(["偏悶"]);
  });

  it("高音本來就亮：少補一點，不是照樣加", () => {
    const h = heard([-2.5, 1.9, -7.5, -10.7]);
    expect(dbs(h)).toEqual([0, -2, 1, -1]);
    expect(toneAdvice(toneOff(h)!).words).toEqual(["中高音偏亮", "高音偏亮"]);
  });

  it("太薄、不清楚、沒高音：往回補", () => {
    const a = toneAdvice([-9, -8, -8, -8.5]);
    expect(a.bands.map((b) => b.db)).toEqual([2.5, 1.5, 4, 2]);
    expect(a.words).toEqual(["低音偏少", "偏薄", "不夠清楚", "高音不足"]);
  });

  it("差再多，每個點也只比「人聲清楚」多動 4 dB；中高音總共最多加 4、高音最多加 2", () => {
    expect(toneAdvice([40, 40, 40, 40]).bands.map((b) => b.db)).toEqual([-4, -6, -2, -4]);
    expect(toneAdvice([-40, -40, -40, -40]).bands.map((b) => b.db)).toEqual([4, 2, 4, 2]);
    expect(TONE_MAX_DB).toBe(4);
  });

  it("舊的主程式沒量音色、或量壞了：照舊用「人聲清楚」", () => {
    const old = { floor_db: -70, voice_db: -28, steady_db: -16, spread_db: 5 };
    expect(toneOff(old)).toBeNull();
    expect(toneOff({ ...old, tone_db: [1, 2, NaN, 4, 5] })).toBeNull();
    expect(toneOff({ ...old, tone_db: [1, 2, 3] })).toBeNull();
    // 不像人在說話的聲音（差太多）也不照它調
    expect(toneOff(heard([40, 2, -12, -15]))).toBeNull();
    expect(toneOff(heard([-2.5, 2, -12, -34]))).toBeNull();
    expect(toneOff(heard([-2.5, 2, -12, -30]))).not.toBeNull();
    expect(eqPresetOf(suggest(old).eq.bands)).toBe("voice");
  });

  it("EQ 還是不是它給的那一組", () => {
    const a = toneAdvice([0, 7, 0, 0]).bands;
    expect(sameBands(a, a.map((b) => ({ ...b })))).toBe(true);
    expect(sameBands(a, a.map((b, i) => (i === 1 ? { ...b, db: b.db + 0.5 } : b)))).toBe(false);
    expect(sameBands(a, a.slice(1))).toBe(false);
  });
});
