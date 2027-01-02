// 最後更新：2027-01-02 14:11（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：註解跟著改名「搬移」
import { useCallback, useMemo, useRef, useState } from "react";
import { ArchiveRestore, Copy, Pencil, ScanText, Scissors } from "lucide-react";
import { coverage } from "../analysis/cuts";
import { blocksOf, COPY_AT, originOf, pickBetween, shownOf } from "../transcript/copies";
import { correctAll, correctWord, occurrences } from "../analysis/correct";
import { addHotword, parseHotwords, serializeHotwords } from "../analysis/hotwords";
import type { TextHit } from "../analysis/textSearch";
import { analyzeWithPreflight, importTranscript, recognizeRest } from "../commands/appActions";
import { formatShortcut } from "../commands/shortcut";
import { seek, seekSrc } from "../engine/player";
import { useT } from "../i18n";
import { askAi } from "../assistant/ask";
import { quoteOf } from "../assistant/quote";
import { usePlayback } from "../store/playback";
import { useJobs } from "../store/jobs";
import { selectActiveMedia, useProject } from "../store/project";
import { useSettings } from "../store/settings";
import { useEdits } from "../store/edits";
import type { AudioEffect } from "../analysis/effects";
import { useTimeline } from "../store/timeline";
import { useTranscript } from "../store/transcript";
import { useUi } from "../store/ui";
import { useRightClick } from "../ui/rightClick";
import WaveContextMenu, { type MenuItem } from "../timeline/WaveContextMenu";
import { copyWithText, deleteSelected, markedInText, nudgeCut, restoreRange, restoreSelected } from "../timeline/actions";
import { derivedOf, useDerived } from "../tracks/current";
import { menuOf } from "../commands/menuModel";
import { outRuns } from "../tracks/derive";
import { orderOf, type Order } from "../transcript/order";
import MoveBar from "../transcript/MoveBar";
import { picked, type CutRun } from "../transcript/paragraphs";
import TextViewBar from "../transcript/TextViewBar";
import TranscriptEditor from "../transcript/TranscriptEditor";
import TranscriptPlaceholder from "../transcript/TranscriptPlaceholder";
import TranscriptSearch from "../transcript/TranscriptSearch";
import { toast, uiPrompt } from "../ui";
import Icon from "../ui/Icon";
import { withOrigin } from "../journal/store";

/** 播放線移到逐字稿的某個時間。 */
const seekShown = (ms: number) => (ms >= COPY_AT ? seek(ms - COPY_AT) : seekSrc(ms));

/** 正片搬動過：點在第 at 個字縫，播放線要到成品的哪裡。 */
function movedTo(o: Order, at: number): number {
  const i = o.pos[Math.min(Math.floor(at), o.ids.length - 1)];
  // 點在字的右半邊：到下一個字的開頭
  return at > Math.floor(at) && i + 1 < o.ids.length ? o.from[i + 1] : o.from[i];
}

/** 選著的字從逐字稿的哪個時間開始；選的不是字回 null。 */
const pickedText = () => (useTimeline.getState().words || useTimeline.getState().range?.word ? markedInText() : null);

const NO_EFFECTS: AudioEffect[] = [];

/**
 * 逐字稿區：標題與檢視列、搜尋列、逐字稿本體（或還沒有逐字稿時的佔位）、字的右鍵。
 */
export default function TranscriptArea() {
  const t = useT();
  const active = useProject(selectActiveMedia);
  const mediaId = active?.id ?? null;
  const transcript = useTranscript((s) => (mediaId ? s.byMedia[mediaId] ?? null : null));
  const pending = useProject((s) => !!mediaId && !!(s.analysis[mediaId]?.pending as unknown[] | undefined)?.length);
  /** 上一次辨識沒成：提示條要換字，不然看起來像按了沒反應。 */
  const failed = useJobs((s) => s.jobs.filter((j) => j.kind === "analyze" && j.mediaId === mediaId).pop()?.status === "error");
  const d = useDerived(mediaId);
  const words = useTimeline((s) => s.words);
  const clips = useTimeline((s) => s.clips);
  const range = useTimeline((s) => s.range);
  const moving = useTimeline((s) => s.moving);
  // 時間軸上選一段，逐字稿也標出來；跳著選好幾段的不標
  const selection = useMemo(markedInText, [words, clips, range, d]);
  const searchOpen = useUi((s) => s.transcriptSearch);
  const setSearchOpen = useUi((s) => s.setTranscriptSearch);
  // handler 要穩住識別，所以讀 ref 而不是把這兩個放進依賴
  const transcriptRef = useRef(transcript);
  transcriptRef.current = transcript;
  const shown = useMemo(() => (transcript ? shownOf(transcript, d) : null), [transcript, d]);
  const effects = useEdits((s) => (mediaId ? s.effects[mediaId] : undefined)) ?? NO_EFFECTS;
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const mediaIdRef = useRef(mediaId);
  mediaIdRef.current = mediaId;
  const anchorWord = useRef<number | null>(null);
  const [wordMenu, setWordMenu] = useState<{ id: number; x: number; y: number } | null>(null);
  const [searchHits, setSearchHits] = useState<{ hits: TextHit[]; at: number; show: number }>({ hits: [], at: 0, show: 0 });
  const hitWordIds = useMemo(() => new Set(searchHits.hits.flatMap((h) => h.wordIds)), [searchHits]);
  const activeHitWordIds = useMemo(() => new Set(searchHits.hits[searchHits.at]?.wordIds ?? []), [searchHits]);

  // 這幾個 handler **一定要穩住識別**：逐字稿的每一段都是 memo 的，收到新函式就全部失效 ——
  // 父元件在播放線每動一次就會重繪，實測 57 分鐘的節目拖十次播放線就是 22800 次列重繪。
  /** 從第 from 個字縫選到第 to 個字縫。 */
  const selectWords = useCallback((from: number, to: number) => {
    const id = mediaIdRef.current;
    const p = id && shownRef.current ? pickBetween(shownRef.current, derivedOf(id), from, to) : null;
    const s = useTimeline.getState();
    if (!p) s.clearSelection();
    else if ("words" in p) s.setWords(p.words);
    else s.setRange(p.out, true);
  }, []);
  const onSelect = useCallback(
    (from: number, to: number) => {
      anchorWord.current = from;
      selectWords(from, to);
    },
    [selectWords],
  );
  // 跟在波形上拖一段一樣：停著的時候播放線跟到開頭，按空白鍵就從這一段開始聽
  const toStart = useCallback(() => {
    if (usePlayback.getState().playing) return;
    const { words, range } = useTimeline.getState();
    const id = mediaIdRef.current;
    if (words) {
      const first = id ? outRuns(derivedOf(id), words)[0] : null;
      if (first) seek(first.startMs);
      else seekSrc(words.startMs);
    }
    else if (range?.word) seek(range.startMs);
  }, []);
  const onCaret = useCallback(
    (gap: number, shift: boolean) => {
      const w = shownRef.current?.words;
      if (!w?.length) return;
      if (shift && anchorWord.current != null) {
        selectWords(anchorWord.current, gap);
        toStart();
        return;
      }
      anchorWord.current = gap;
      const order = mediaIdRef.current ? orderOf(shownRef.current!.body, derivedOf(mediaIdRef.current)) : null;
      if (order && gap < order.ids.length) {
        seek(movedTo(order, gap));
        useTimeline.getState().clearSelection();
        return;
      }
      const at = Math.ceil(gap);
      // 一份的最後面沒有下一個字：停在最後一個字
      seekShown((w[at] && originOf(shownRef.current!, at) >= 0 ? w[at] : w[Math.min(at, w.length) - 1]).startMs);
      useTimeline.getState().clearSelection();
    },
    [selectWords, toStart],
  );
  const onPickRange = useCallback(
    (from: number, to: number) => {
      anchorWord.current = from;
      selectWords(from, to + 0.5);
      toStart();
    },
    [selectWords, toStart],
  );
  const onRestore = useCallback((r: CutRun) => {
    if (mediaIdRef.current) withOrigin("words", () => restoreRange(mediaIdRef.current!, r, { words: true }));
  }, []);
  const onNudge = useCallback((r: CutRun, side: "start" | "end", dir: 1 | -1) => (mediaIdRef.current ? nudgeCut(mediaIdRef.current, r, side, dir) : null), []);
  const onWordMenu = useCallback(
    (id: number, x: number, y: number) => {
      const w = shownRef.current?.words[id];
      // 右鍵點在選取外面：先選那一整句，看得到剪掉、搬移會動到哪些字
      if (w && !picked(w, pickedText())) {
        const [tr, m] = [transcriptRef.current, mediaIdRef.current];
        // 照畫面上的句子：一句被搬成兩邊的，只算點到的那一邊
        const s = tr && m ? blocksOf(tr, shownRef.current!, derivedOf(m)).flatMap((p) => p.sentences).find((x) => x.wordIds.includes(id)) : null;
        if (s) selectWords(s.wordIds[0], s.wordIds[s.wordIds.length - 1] + 0.5);
        else selectWords(id, id + 0.5);
      }
      setWordMenu({ id, x, y });
    },
    [selectWords],
  );
  const onAsk = useCallback(() => {
    const id = mediaIdRef.current;
    const sel = pickedText();
    const q = id && sel && transcriptRef.current ? quoteOf(transcriptRef.current, derivedOf(id), sel) : null;
    if (id) askAi(id, q);
  }, []);
  const onSearchHits = useCallback((hits: TextHit[], at: number, show: number) => setSearchHits({ hits, at, show }), []);

  /**
   * 修正辨識錯誤。**只改文字不動時間軸** —— 字的起訖是辨識器對出來的，
   * 改文字不代表那段聲音變了，所以剪輯完全不受影響。
   */
  const applyCorrection = async (at: number, all: boolean) => {
    if (!mediaId || !transcript || !shown) return;
    // 精華那一份的字也是改原本那個字，兩邊一起變
    const wordId = originOf(shown, at);
    const w = transcript.words.find((x) => x.id === wordId);
    if (!w) return;
    const next = await uiPrompt(t("這個字實際上是什麼？"), { defaultValue: w.text.trim() });
    if (next == null) return;
    const r = all ? correctAll(transcript, wordId, next) : correctWord(transcript, wordId, next);
    if (!r.changed) return;
    useTranscript.getState().setTranscript(mediaId, r.transcript);
    useProject.getState().markDirty();
    const n = r.count;
    toast.success(t("已改成「{w}」（{n} 處）", { w: next.trim(), n }));
    // 修正是這一次，領域詞是下一次 —— 兩件事接起來才不用改第二遍
    const words = parseHotwords(useSettings.getState().s.hotwords);
    if (!words.some((x) => x.toLowerCase() === next.trim().toLowerCase())) {
      void useSettings.getState().save({ hotwords: serializeHotwords(addHotword(words, next)) });
      toast.info(t("順便加進詞表，下一次辨識器就認得了"));
    }
  };

  /** sample：只是要講「選單裡有什麼」，不是真的點了哪個字。 */
  const wordMenuItems = (wordId: number, sample = false): MenuItem[] => {
    const n = transcript && shown ? occurrences(transcript, originOf(shown, wordId)) : 0;
    const cut = selection ? coverage(d.cuts, selection) : 0;
    // 選著的是整句，所以寫出要改的是哪個字
    const w = shown?.words[wordId]?.text.trim() ?? "";
    return [
      { label: t("複製"), icon: Copy, shortcut: formatShortcut("Ctrl+C"), onClick: copyWithText },
      ...(cut < 0.999 ? [{ label: t("剪掉"), icon: Scissors, shortcut: "Delete", onClick: () => void deleteSelected() } as MenuItem] : []),
      ...(cut < 0.999 ? menuOf("edit.moveTo") : []),
      ...(cut > 0 ? [{ label: t("放回來"), icon: ArchiveRestore, shortcut: "R", onClick: () => void restoreSelected() } as MenuItem] : []),
      { separator: true },
      { label: sample || !w ? t("修正這個字…") : t("修正這個字「{w}」…", { w }), icon: Pencil, onClick: () => void applyCorrection(wordId, false) },
      ...(n > 1 ? [{ label: t("整份都改掉（{n} 處）…", { n }), icon: Pencil, onClick: () => void applyCorrection(wordId, true) } as MenuItem] : []),
    ];
  };

  const at = useRef<() => MenuItem[]>(() => []);
  at.current = () => (transcript && shown ? wordMenuItems(transcript.words[0]?.id ?? 0, true) : []);
  useRightClick("word", active && transcript ? { where: t("逐字稿的字上"), items: () => at.current(), el: () => document.querySelector('[data-panel="transcript"] [data-testid="transcript"]') } : null);

  if (!active) return null;

  return (
    <>
      <div className="relative shrink-0">
        <TextViewBar bare={!transcript} />
        {transcript && moving && <MoveBar />}
      </div>
      {transcript && pending && active?.analysis !== "analyzing" && (
        <button type="button" data-testid="transcribe-rest" onClick={() => void recognizeRest()} className="flex h-8 w-full shrink-0 items-center justify-center gap-1.5 border-b border-fg/10 bg-fg/5 text-xs text-fg/75 hover:bg-fg/10 hover:text-fg">
          <Icon icon={ScanText} size={14} />
          {t(failed ? "剛剛沒有辨識成功，按這裡再試一次" : "接上的那一段還沒有逐字稿，按這裡辨識")}
        </button>
      )}
      {transcript && searchOpen && mediaId && (
        <TranscriptSearch mediaId={mediaId} transcript={transcript} onHits={onSearchHits} onClose={() => setSearchOpen(false)} />
      )}
      {transcript && shown ? (
        <TranscriptEditor
          transcript={transcript}
          shown={shown}
          d={d}
          effects={effects}
          selection={selection}
          onSelect={onSelect}
          onSelectEnd={toStart}
          onCaret={onCaret}
          onWordMenu={onWordMenu}
          onPickRange={onPickRange}
          onRestore={onRestore}
          onNudge={onNudge}
          hitWordIds={hitWordIds}
          activeHitWordIds={activeHitWordIds}
          showHit={searchHits.show}
          onAsk={words || range?.word ? onAsk : undefined}
        />
      ) : (
        <TranscriptPlaceholder mediaId={mediaId} onAnalyze={() => analyzeWithPreflight()} onImport={() => void importTranscript()} />
      )}
      {wordMenu && <WaveContextMenu x={wordMenu.x} y={wordMenu.y} items={wordMenuItems(wordMenu.id)} onClose={() => setWordMenu(null)} />}
    </>
  );
}
