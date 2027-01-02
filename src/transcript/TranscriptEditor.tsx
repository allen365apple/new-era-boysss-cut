// 最後更新：2027-01-02 14:11（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：「搬到…」改成「搬移」圖示：點一下挑位置，按住拖可以放到句子中間
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LocateFixed, Play } from "lucide-react";
import { coverage, type Cut } from "../analysis/cuts";
import { effectLabel, type AudioEffect } from "../analysis/effects";
import type { Sentence, Transcript } from "../analysis/types";
import { isPlaying, pause, playRange, seek, togglePlayback } from "../engine/player";
import { t, useLang } from "../i18n";
import { usePlayback } from "../store/playback";
import { useUi } from "../store/ui";
import { useTimeline } from "../store/timeline";
import { wordIndexAt } from "../store/transcript";
import ChapterChip from "../timeline/ChapterChip";
import { moveSelected } from "../timeline/moveTo";
import { formatMs } from "../time";
import { derivedOf } from "../tracks/current";
import type { Derived } from "../tracks/derive";
import CutBar, { type CutBarInfo, type NudgeCut } from "./CutBar";
import { blocksOf, COPY_AT, nowInShown, type Shown } from "./copies";
import { orderOf, startOf, wordBefore, wordNow } from "./order";
import { around, caretAt, cutRuns, idsOf, keepOpen, lineHeight, lines, peek, picked, spaced, stillOpen, type CutRun, type Marked, type Para } from "./paragraphs";
import { sameRow, type FxMark, type RowProps } from "./rowEquals";
import { hearRange, seamOf } from "./seam";
import PickBar from "./PickBar";
import { useFollow } from "./useFollow";
import { useWordDrag } from "./useWordDrag";
import { useMoveDrag } from "./useMoveDrag";
import { topOf, useVirtual } from "../ui/useVirtual";
import { IconButton } from "../ui/index";

/** 換字級、換排法的時候眼睛停在哪：現在這句看得到就是它，不然是畫面上第一句。 */
function spotIn(box: HTMLElement | null, now: string | null): { sid: string; y: number } | null {
  if (!box) return null;
  const top = topOf(box);
  const at = (el: Element | null) => (el?.getClientRects().length ? topOf(el) - top : -1);
  const seen = (y: number) => y >= 0 && y < box.clientHeight;
  const mine = now === null ? -1 : at(box.querySelector(`[data-sid="${now}"]`));
  if (now !== null && seen(mine)) return { sid: now, y: mine };
  for (const el of box.querySelectorAll<HTMLElement>("[data-sid]")) if (seen(at(el))) return { sid: el.dataset.sid!, y: at(el) };
  return null;
}

/** 蓋到全部的這麼多就算整集的效果。 */
const WHOLE = 0.9;
/** 每個字加了什麼效果。同一個字有好幾個就都寫。 */
function fxOf(transcript: Transcript, effects: readonly AudioEffect[]): ReadonlyMap<number, FxMark> {
  const out = new Map<number, FxMark>();
  const { words } = transcript;
  if (!effects.length || !words.length) return out;
  const all = words[words.length - 1].endMs - words[0].startMs;
  const some = effects.filter((e) => e.endMs - e.startMs < all * WHOLE);
  let was = "";
  for (const w of some.length ? words : []) {
    const mid = (w.startMs + w.endMs) / 2;
    const name = [...new Set(some.filter((e) => e.startMs <= mid && mid < e.endMs).map((e) => t(effectLabel(e))))].join("、");
    if (name) out.set(w.id, { name, head: name !== was });
    was = name;
  }
  return out;
}

/** 這一段在成品的哪裡開始。開頭的字剪掉了，就從第一個留著的字算。 */
const rowStart = (d: Derived, s: Shown, p: Para): number =>
  p.copy ? p.startMs - COPY_AT : startOf(d, s.body, p.sentences.flatMap((x) => x.wordIds), orderOf(s.body, d));

/** 拉桿停手多久之後，畫面就不用再固定在那一句。 */
const HOLD_MS = 300;

export interface TranscriptEditorProps {
  transcript: Transcript;
  /** 正片的字，加上複製出來的那幾份。下面的字縫、字的編號都是照這裡的。 */
  shown: Shown;
  d: Derived;
  /** 加過的效果；整集都蓋到的不標。 */
  effects: readonly AudioEffect[];
  /** 從第 from 個字縫拖到第 to 個字縫（往左拖 to 比較小）；第 n 個字縫＝第 n 個字的前面。 */
  onSelect: (from: number, to: number) => void;
  /** 拖完放開。 */
  onSelectEnd: () => void;
  /** 點在第 at 個字的前面；shift = 從上次點的地方選到這裡。 */
  onCaret: (at: number, shift: boolean) => void;
  onWordMenu: (wordId: number, x: number, y: number) => void;
  /** 選一整句（連點兩下）或一整段（點左邊的時間）。 */
  onPickRange: (from: number, to: number) => void;
  onRestore: (r: CutRun) => void;
  /** 剪的開頭或結尾早一點、晚一點；回傳調完的那一刀，沒動到回 null。 */
  onNudge: (r: CutRun, side: "start" | "end", dir: 1 | -1) => Cut | null;
  /** 目前的時間選取（標出落在範圍內的字）。 */
  selection: Marked | null;
  /** 搜尋命中的字（畫底色）；目前跳到的那一筆另外標起來。 */
  hitWordIds?: Set<number>;
  activeHitWordIds?: Set<number>;
  /** 每變一次，就把目前那一筆捲進畫面。 */
  showHit?: number;
  /** 有給就在選取旁邊放「問 AI」。 */
  onAsk?: () => void;
}

/** 逐字稿：跟編輯文件一樣，按住拖過去選字，Delete 剪掉。剪掉的字收成一個記號，點開可以放回來。 */
export default function TranscriptEditor({
  transcript,
  shown,
  d,
  effects,
  selection,
  onSelect,
  onSelectEnd,
  onCaret,
  onWordMenu,
  onPickRange,
  onRestore,
  onNudge,
  hitWordIds,
  activeHitWordIds,
  showHit = 0,
  onAsk,
}: TranscriptEditorProps) {
  const currentMs = usePlayback((s) => nowInShown(shown, s.outMs, s.currentMs));
  const playing = usePlayback((s) => s.playing);
  const lang = useLang((s) => s.lang);
  /** 點開來看的那一段剪掉的字。 */
  const [opened, setOpened] = useState<ReadonlySet<number> | null>(null);
  /** 打開之後微調多了或少了的字。 */
  const nudged = useRef<Set<number>>(new Set());

  const { words } = shown;
  const { mediaId } = d;
  const cutWordIds = useMemo(() => new Set(d.cuts.flatMap((c) => c.wordIds)), [d.cuts]);
  // 播放中＝正在唸的字；停著＝游標後面的那個字
  const order = orderOf(transcript.words, d);
  // 搬動過：看成品時間，錄音上隔壁的字可能已經在別處
  const outMs = usePlayback((s) => (order && currentMs < COPY_AT ? s.outMs : -1));
  const activeIdx = useMemo(() => {
    if (order && currentMs < COPY_AT) return wordNow(order, outMs, playing);
    const i = wordIndexAt(words, currentMs);
    if (!playing) return caretAt(words, i, currentMs, cutWordIds);
    return i >= 0 && words[i].endMs + 300 >= currentMs ? i : -1;
  }, [words, currentMs, playing, cutWordIds, order, outMs]);
  const activeWordId = activeIdx >= 0 ? words[activeIdx].id : -1;

  const runs = useMemo(() => cutRuns(words, cutWordIds), [words, cutWordIds]);
  const marks = useMemo(() => new Map(runs.map((r) => [r.from, r])), [runs]);
  const hidden = useMemo(() => {
    const out = new Set<number>();
    for (const r of runs) {
      const inside = (id: number) => id >= r.from && id <= r.to;
      // 搜尋跳到剪掉的字：打開來才看得到
      if (stillOpen(r, opened) || (activeHitWordIds && [...activeHitWordIds].some(inside))) continue;
      for (let id = r.from; id <= r.to; id++) out.add(id);
    }
    return out;
  }, [runs, opened, activeHitWordIds]);

  // eslint-disable-next-line react-hooks/exhaustive-deps -- 換語言名字要跟著換
  const fx = useMemo(() => fxOf(transcript, effects), [transcript, effects, lang]);
  const bars = useMemo(() => new Map(runs.filter((r) => !hidden.has(r.from)).map((r): [number, CutBarInfo] => [r.from, { run: r, ...around(transcript.words, cutWordIds, r, order), nudge: !!seamOf(d, r) }])), [runs, hidden, transcript.words, cutWordIds, d, order]);

  // 復原、換檔之後那一段已經不在了：忘掉它，下次剪同一段才不會一剪就是打開的
  useEffect(() => {
    setOpened((o) => o && keepOpen(o, cutWordIds, nudged.current));
  }, [cutWordIds]);
  useEffect(() => setOpened(null), [d.mediaId]);

  const size = useUi((s) => s.textSize);
  const view = useUi((s) => s.textView);
  const gap = useUi((s) => s.textGap);
  // 沒搬過、也沒有複製的時候，剪一刀不用重排
  const still = !order && !shown.copies.length;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const blocks = useMemo(() => blocksOf(transcript, shown, d), [transcript.sentences, shown, order, still || d]);
  const paras = useMemo(() => (view === "para" ? blocks : lines(blocks)), [blocks, view]);
  const { sentenceOf, paraOf, sentenceBy } = useMemo(() => {
    const sentenceOf = new Map<number, number>();
    const sentenceBy = new Map<number, Sentence>();
    const paraOf = new Map<string, string>();
    for (const p of paras)
      for (const s of p.sentences) {
        paraOf.set(String(s.id), p.key);
        sentenceBy.set(s.id, s);
        for (const id of s.wordIds) sentenceOf.set(id, s.id);
      }
    return { sentenceOf, paraOf, sentenceBy };
  }, [paras]);
  const activeSentence = activeWordId >= 0 ? (sentenceOf.get(activeWordId) ?? -1) : -1;

  // 整段都剪掉、記號又在前一段的：不留一列空白
  const rows = useMemo(() => paras.filter((p) => p.sentences.some((s) => s.wordIds.some((id) => !hidden.has(id) || marks.has(id)))), [paras, hidden, marks]);

  // 逐字稿是會跟著節目長度一起長的清單：57 分鐘就有將近一萬五千個 DOM 節點，
  // 三小時的錄音會是它的三倍。只畫看得到的那幾段。
  const lineH = lineHeight(size, gap);
  const look = `${view === "para" ? "p" : "l"}${size}/${lineH}:`;
  const rowKeys = useMemo(() => rows.map((p) => look + p.key), [rows, look]);
  const held = useRef<{ sid: string; y: number; timer: number } | null>(null);
  const v = useVirtual(rowKeys, view === "para" ? lineH * Math.ceil(size / 7) + 16 : lineH + 4, view === "para" ? 3 : 8, held.current && { key: look + paraOf.get(held.current.sid), inner: `[data-sid="${held.current.sid}"]`, y: held.current.y });
  const win = rows.slice(v.start, v.end);
  // 選完字播放線會移到選取的開頭，拖很長的時候那裡已經捲出去了；點在打開來看的剪掉的字上，
  // 播放線會落到整段後面。手都還在這裡，畫面不要跟過去
  const quietJump = useRef(-1);
  const quietly = useCallback((run: () => void) => {
    const before = usePlayback.getState().jumps;
    run();
    const now = usePlayback.getState().jumps;
    if (now !== before) quietJump.current = now;
  }, []);
  const moving = useTimeline((s) => s.moving);
  /** 正在挑要搬到哪：點到的那一句（點在旁邊空白就是那一列的第一句）。 */
  const dropOn = (e: React.MouseEvent) => {
    if ((e.target as Element).closest("[data-pickbar]")) return;
    e.preventDefault();
    e.stopPropagation();
    const el = e.target as Element;
    const at = el.closest<HTMLElement>("[data-sid]") ?? el.closest("[data-pid]")?.querySelector<HTMLElement>("[data-sid]");
    const s = at ? sentenceBy.get(Number(at.dataset.sid)) : undefined;
    if (s) quietly(() => void moveSelected(s));
  };
  const drag = useWordDrag(v.scrollRef, {
    select: onSelect,
    done: () => quietly(onSelectEnd),
    caret: (at, shift) => quietly(() => onCaret(at, shift)),
  });

  const { lift, press: onLift, dragging: lifting } = useMoveDrag(v.scrollRef, quietly);

  const { scrollToKey } = v;
  const scrollToSentence = useCallback(
    (key: string, opts: { block: "center" | "page"; exact?: boolean }) => scrollToKey(look + (paraOf.get(key) ?? key), { ...opts, inner: `[data-sid="${key}"]` }),
    [scrollToKey, paraOf, look],
  );
  // 停頓的時候沒有正在唸的字：回到剛唸完的那一句
  const nowKey = () => {
    if (order && currentMs < COPY_AT) return String(sentenceOf.get(wordBefore(order, outMs)) ?? "") || null;
    const list = currentMs >= COPY_AT ? shown.copies.flatMap((p) => p.sentences) : transcript.sentences;
    const i = list.findIndex((s) => s.startMs > currentMs);
    const at = list[i < 0 ? list.length - 1 : Math.max(0, i - 1)];
    return at ? String(at.id) : null;
  };
  const nowSentence = activeSentence >= 0 ? String(activeSentence) : view === "focus" ? nowKey() : null;
  const follow = useFollow({ scrollRef: v.scrollRef, scrollTo: scrollToSentence }, activeSentence >= 0 ? String(activeSentence) : null, {
    dragging: () => drag.dragging() || lifting(),
    quietJump,
    nowKey,
    center: view === "focus",
  });
  // 在重畫之前先記下眼睛停在哪。拖著拉桿的時候一路都是同一句，不會愈拖愈偏
  const nowRef = useRef(nowKey);
  nowRef.current = () => (activeSentence >= 0 ? String(activeSentence) : nowKey());
  useEffect(
    () =>
      useUi.subscribe((s, was) => {
        if (s.textSize === was.textSize && s.textView === was.textView && s.textGap === was.textGap) return;
        const box = v.scrollRef.current;
        const now = nowRef.current();
        // 只亮現在這句：帶過去放中間，不然整片都是暗的
        const lit = s.textView === "focus" && was.textView !== "focus" && box && now !== null;
        const spot = lit ? { sid: now, y: (box.clientHeight - lineHeight(s.textSize, s.textGap)) / 2 } : (held.current ?? spotIn(box, now));
        if (!spot) return;
        window.clearTimeout(held.current?.timer);
        held.current = { ...spot, timer: window.setTimeout(() => (held.current = null), HOLD_MS) };
      }),
    [v.scrollRef],
  );

  const onParaClick = useCallback(
    (p: Para) => {
      const tail = p.sentences[p.sentences.length - 1].wordIds;
      quietly(() => onPickRange(p.sentences[0].wordIds[0], tail[tail.length - 1]));
    },
    [onPickRange, quietly],
  );
  // 每一列前面的小播放鈕：從那裡開始播，畫面留在原地
  const onPlayAt = useCallback(
    (p: Para) =>
      quietly(() => {
        seek(rowStart(derivedOf(mediaId), shown, p));
        if (!isPlaying()) togglePlayback();
      }),
    [quietly, mediaId, shown],
  );
  const reveal = useRef(-1);
  const onCutToggle = useCallback((r: CutRun) => {
    nudged.current = new Set();
    reveal.current = r.from;
    setOpened((o) => (stillOpen(r, o) ? null : new Set(idsOf(r))));
  }, []);
  // 記號在畫面最底下時，點開的小列會在畫面外：捲一點點讓它露出來。只有點開的那一下，之後放回幾個字不要捲
  const { scrollRef } = v;
  useEffect(() => {
    if (reveal.current >= 0) scrollRef.current?.querySelector(`[data-cutbar="${reveal.current}"]`)?.scrollIntoView({ block: "nearest" });
    reveal.current = -1;
  }, [opened, scrollRef]);
  // 搜尋跳到某一筆：把它帶進畫面。不靠「跟著播放走」，那個關掉的時候、或那一筆在剪掉的字裡（播放線落在接起來的地方）都帶不到
  useEffect(() => {
    const first: number | undefined = activeHitWordIds?.values().next().value;
    const sid = first === undefined ? undefined : sentenceOf.get(first);
    if (!showHit || sid === undefined) return;
    const box = scrollRef.current?.getBoundingClientRect();
    const hit = scrollRef.current?.querySelector(".word-chip--hit-active")?.getBoundingClientRect();
    // 已經整個看得到就不要動
    if (box && hit && hit.top >= box.top && hit.bottom <= box.bottom) return;
    scrollToSentence(String(sid), { block: "center" });
  }, [showHit]); // eslint-disable-line react-hooks/exhaustive-deps
  const onCutRestore = useCallback(
    (r: CutRun) => {
      setOpened(null);
      onRestore(r);
    },
    [onRestore],
  );

  // 聽剪掉之後接起來順不順：播前後幾秒，播完播放線停在接起來的地方。再按一次就停
  const preview = usePlayback((s) => s.preview);
  const [heard, setHeard] = useState<{ from: number; preview: object | null }>({ from: -1, preview: null });
  const hearingId = preview && heard.preview === preview ? heard.from : -1;
  const hear = useCallback(
    (r: CutRun) => {
      const x = hearRange(derivedOf(mediaId), r);
      quietly(() => playRange(x.startMs, x.endMs, () => quietly(() => seek(x.atMs))));
      setHeard({ from: r.from, preview: usePlayback.getState().preview });
    },
    [quietly, mediaId],
  );
  const onCutHear = useCallback(
    (r: CutRun) => {
      const x = hearRange(derivedOf(mediaId), r);
      const now = usePlayback.getState().preview;
      if (now && now.startMs === x.startMs && now.endMs === x.endMs) pause();
      else hear(r);
    },
    [hear, mediaId],
  );
  // 調一點就馬上放出來聽。旁邊的字可能跟著剪掉或回來，那一串照樣開著，才能接著調
  const onCutNudge = useCallback<NudgeCut>(
    (r, side, dir) => {
      const cut = onNudge(r, side, dir);
      if (!cut) return;
      const all = new Set(derivedOf(mediaId).cuts.flatMap((c) => c.wordIds));
      const now = cutRuns(words, all).find((x) => x.from <= cut.wordIds[0] && x.to >= cut.wordIds[0]);
      if (!now) return;
      const [a, b] = [new Set(idsOf(r)), new Set(idsOf(now))];
      for (const id of a) if (!b.has(id)) nudged.current.add(id);
      for (const id of b) if (!a.has(id)) nudged.current.add(id);
      setOpened((o) => new Set([...(o ?? []), ...b]));
      hear(now);
    },
    [onNudge, hear, words, mediaId],
  );

  const wordAt = (e: React.MouseEvent) => {
    const id = (e.target as Element).closest<HTMLElement>("[data-wid]")?.dataset.wid;
    return id == null ? null : Number(id);
  };

  // 同一份複製的包在一起，上面的標示才能一路留在頂端
  const groups: { copy: Para["copy"]; rows: Para[] }[] = [];
  for (const p of win) {
    const g = groups[groups.length - 1];
    if (g && g.copy?.n === p.copy?.n) g.rows.push(p);
    else groups.push({ copy: p.copy, rows: [p] });
  }
  const row = (p: Para) => {
    // **只把 activeWordId 傳給真的含有它的那一段。**
    // 傳給每一段的話，播放線每動一次、所有的 memo 全部失效 ——
    // 實測 57 分鐘的節目每格要 274 毫秒（3.7 fps），而真正需要重畫的只有兩段。
    const here = activeSentence >= 0 && paraOf.get(String(activeSentence)) === p.key ? activeWordId : -1;
    return (
      <ParaRow
        key={p.key}
        rowRef={v.measure(look + p.key)}
        para={p}
        size={size}
        lineH={lineH}
        dim={view === "focus" && nowSentence !== null && paraOf.get(nowSentence) !== p.key && ![...(selection?.parts ?? [selection]), selection?.also].some((x) => x && p.startMs < x.endMs && p.endMs > x.startMs)}
        atMs={rowStart(d, shown, p)}
        words={words}
        activeWordId={playing ? here : -1}
        caretWordId={playing || selection ? -1 : here}
        cutWordIds={cutWordIds}
        hidden={hidden}
        marks={marks}
        bars={bars}
        hearingId={hearingId}
        selection={selection}
        fx={fx}
        onParaClick={onParaClick}
        onPlayAt={onPlayAt}
        onCutToggle={onCutToggle}
        onCutRestore={onCutRestore}
        onCutHear={onCutHear}
        onCutNudge={onCutNudge}
        hitWordIds={hitWordIds}
        activeHitWordIds={activeHitWordIds}
      />
    );
  };

  return (
    <div
      key={lang}
      ref={v.scrollRef}
      onPointerDown={moving ? undefined : drag.onPointerDown}
      onClickCapture={moving ? dropOn : undefined}
      data-moving={moving || undefined}
      data-lifting={lift ? "" : undefined}
      onDoubleClick={(e) => {
        const id = wordAt(e);
        const s = id === null ? undefined : sentenceBy.get(sentenceOf.get(id) ?? -1);
        if (s) quietly(() => onPickRange(s.wordIds[0], s.wordIds[s.wordIds.length - 1]));
      }}
      onContextMenu={(e) => {
        const id = wordAt(e);
        if (id === null) return;
        e.preventDefault();
        onWordMenu(id, e.clientX, e.clientY);
      }}
      {...follow.on}
      data-testid="transcript"
      className={`relative flex-1 min-h-0 overflow-auto px-5 py-3 select-none ${moving ? "cursor-pointer" : "cursor-text"}`}
    >
      <div style={{ height: v.padTop }} />
      {groups.flatMap((g) =>
        g.copy
          ? [
              <div key={`copy${g.copy.n}`} data-copy={g.copy.n} className="relative">
                {g.rows.map(row)}
                <CopyLabel name={g.copy.name} />
              </div>,
            ]
          : g.rows.map(row),
      )}
      <div style={{ height: v.padBottom }} />
      {lift?.line && <div aria-hidden className="pointer-events-none absolute z-20 w-[3px] -translate-x-1/2 rounded-full bg-accent" style={{ ...lift.line }} data-testid="move-line" />}
      {lift && <ChapterChip at={lift.at} title={lift.text} to="" />}
      {onAsk && selection && !lift && <PickBar box={v.scrollRef} lineH={lineH} gone={coverage(d.cuts, selection) >= 0.999} stamp={`${selection.startMs}-${selection.endMs}/${v.start}-${v.end}/${v.padTop}/${look}/${hidden.size}`} dragging={drag.dragging} moving={moving} onLift={onLift} onAsk={onAsk} />}
      {follow.away && (
        // 晚一點才淡入：點一個字的時候也會放手一瞬間，不要閃一下
        <div className="sticky bottom-1 z-10 flex h-0 items-end justify-end [animation:modal-backdrop-in_.14s_.25s_both]">
          <IconButton
            icon={LocateFixed}
            iconSize={18}
            box="h-9 w-9"
            label={t("回到正在播的地方")}
            onMouseDown={keepFocus}
            onClick={follow.back}
            className="!rounded-full !bg-accent !text-on-accent shadow-e2 hover:brightness-110"
            data-testid="follow-back"
          />
        </div>
      )}
    </div>
  );
}

/** 按了不搶焦點：接著按空白鍵還是播放，不是再按一次這顆。 */
const keepFocus = (e: React.MouseEvent) => e.preventDefault();

/** 複製出來的那一份上面的標示。只有字：放複製的圖示會像「複製」按鈕。外面那層跟整份一樣高：標示捲到頂端就停住，到那一份的結尾才跟著走。-top-3 是抵掉外框上面的留白。 */
function CopyLabel({ name }: { name: string }) {
  return (
    <div className="pointer-events-none absolute -inset-x-2 inset-y-0 z-[5]">
      <div className="pointer-events-auto sticky -top-3 cursor-default bg-app" onPointerDown={(e) => e.stopPropagation()} data-testid="copy-label">
        <div className="flex h-7 items-center gap-1.5 bg-fg/[0.05] pl-[5.5rem] text-[11px]">
          <span className="shrink-0 font-medium text-fg/80">{t("此為複製片段")}</span>
          {name && <span className="min-w-0 truncate text-fg/55">{name}</span>}
        </div>
      </div>
    </div>
  );
}

const ParaRow = memo(function ParaRow({
  rowRef,
  para,
  size,
  lineH,
  dim,
  atMs,
  words,
  activeWordId,
  caretWordId,
  cutWordIds,
  hidden,
  marks,
  bars,
  hearingId,
  selection,
  fx,
  onParaClick,
  onPlayAt,
  onCutToggle,
  onCutRestore,
  onCutHear,
  onCutNudge,
  hitWordIds,
  activeHitWordIds,
}: RowProps) {
  const cutText = (r: CutRun) => {
    const text = words.slice(r.from, Math.min(r.to + 1, r.from + 60)).map((w, i, a) => spaced(w.text, a[i + 1]?.text)).join("");
    return r.to - r.from >= 60 ? `${text}…` : text;
  };
  const line = para.lead !== undefined;
  return (
    <div
      ref={rowRef}
      data-pid={para.id}
      // 複製出來的那一份墊一層底。淡下去的時候底也會跟著淡，所以先加深，整塊看起來才一樣
      className={`group relative flex gap-2 ${para.copy === undefined ? "" : dim ? "-mx-2 bg-fg/[0.14] px-2 hover:bg-fg/[0.05]" : "-mx-2 bg-fg/[0.05] px-2"} ${para.copy?.head ? "!pt-9" : ""} ${line ? (para.lead ? "pt-3 pb-0.5" : "py-0.5") : "py-2"} ${dim ? "opacity-35 hover:opacity-100" : ""}`}
    >
      <button
        type="button"
        onMouseDown={keepFocus}
        onClick={() => onParaClick(para)}
        style={{ paddingTop: lineH / 2 - 10 }}
        className={`mono w-12 shrink-0 cursor-pointer self-start text-right text-[11px] text-fg/55 tabular-nums hover:text-accent ${para.lead === false ? "opacity-0 group-hover:opacity-100 focus-visible:opacity-100" : ""}`}
        title={line ? t("選這一句") : t("選這一段")}
      >
        {formatMs(atMs, { millis: false })}
      </button>
      <IconButton
        icon={Play}
        label={t("從這裡播放")}
        iconSize={11}
        box="h-5 w-5"
        className="self-start !text-fg/40 hover:!text-accent"
        style={{ marginTop: lineH / 2 - 10 }}
        onMouseDown={keepFocus}
        onClick={() => onPlayAt(para)}
        data-play={para.id}
      />
      <div className={`min-w-0 flex-1 ${line ? "" : "max-w-[46rem]"}`}>
        <p className="break-words" style={{ fontSize: size, lineHeight: `${lineH}px` }}>
          {para.sentences.map((s) => {
            const shown = s.wordIds.filter((id) => words[id] && !hidden.has(id));
            const tail = shown[shown.length - 1];
            const nodes = s.wordIds.map((id) => {
              const w = words[id];
              if (!w) return null;
              const run = marks.get(id);
              const off = hidden.has(id);
              if (off && !run) return null;
              const cls = [
                "word-chip",
                id === tail ? "word-chip--end" : "",
                id === activeWordId ? "word-chip--active" : "",
                id === caretWordId ? "word-chip--caret" : "",
                cutWordIds.has(id) ? "word-chip--cut" : "",
                fx.has(id) ? "word-chip--fx" : "",
                picked(w, selection) ? "word-chip--sel" : "",
                activeHitWordIds?.has(id) ? "word-chip--hit word-chip--hit-active" : hitWordIds?.has(id) ? "word-chip--hit" : "",
              ]
                .filter(Boolean)
                .join(" ");
              return (
                <Fragment key={id}>
                  {run && (
                    <button
                      type="button"
                      data-cut={run.from}
                      aria-expanded={!off}
                      onMouseDown={keepFocus}
                      onClick={() => onCutToggle(run)}
                      className={`cut-mark ${off && picked(w, selection) ? "cut-mark--sel" : ""}`}
                      title={t("剪掉了 {len}：{text}", { len: formatMs(run.endMs - run.startMs, { millis: false }), text: cutText(run) })}
                    >
                      {off && peek(words, s, run) ? <s className="decoration-fg/40">{peek(words, s, run)}</s> : "⋯"}
                    </button>
                  )}
                  {!off && fx.get(id)?.head && (
                    <span className="mr-1 rounded-xs bg-info/20 px-1 py-0.5 align-middle text-[10px] text-fg/80" data-testid="fx-mark">
                      {fx.get(id)!.name}
                    </span>
                  )}
                  {!off && (
                    <span data-wid={id} className={cls}>
                      {spaced(w.text, id === tail ? undefined : words[id + 1]?.text)}
                    </span>
                  )}
                </Fragment>
              );
            });
            return (
              <span key={s.id} data-sid={s.id}>
                {nodes}
              </span>
            );
          })}
        </p>
        {para.sentences.flatMap((s) => s.wordIds.map((id) => bars.get(id))).map((bar) => bar && <CutBar key={bar.run.from} bar={bar} hearing={hearingId === bar.run.from} onHear={onCutHear} onNudge={onCutNudge} onRestore={onCutRestore} />)}
      </div>
    </div>
  );
}, sameRow);
