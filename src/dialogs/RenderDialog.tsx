// 最後更新：2027-01-02 14:51（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：輸出完的音量說明分得出是不是配樂的關係
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Folder, FolderOpen, TriangleAlert, Volume1, Volume2 } from "lucide-react";
import { api, errMessage, type RenderProgress } from "../api";
import type { CutRange } from "../analysis/cuts";
import type { AudioEffect } from "../analysis/effects";
import { isEpisode } from "../analysis/shownotes";
import {
  LOUDNESS_TARGETS,
  allPresets,
  matchPreset,
  parseUserPresets,
  removeUserPreset,
  saveUserPreset,
  toStored,
  type ExportDraft,
} from "../analysis/exportPresets";
import { effectiveBitDepth } from "../analysis/convertPlan";
import { FORMATS, hasRates, rateKbps, RATES, RENDER_FORMATS, type BitDepth, type Rate } from "../analysis/formats";
import { alreadyRepaired, repairsForQc, type RepairPlan } from "../analysis/fx/repairs";
import { loudnessNote, lufsText, TRUE_PEAK_DBTP, type LoudnessNote } from "../analysis/loudness/compliance";
import { hasBlocker, loudTracks, preflight, type PreflightFinding, maybeShow } from "../analysis/preflight";
import { showSongs } from "../pipeline/showSongs";
import { openPublish, recognizeRest } from "../commands/appActions";
import { withUndoToast } from "../commands/undoToast";
import { pause } from "../engine/player";
import { useT } from "../i18n";
import { NotesOption } from "../journal/NotesShare";
import { readKeep, rememberKeep, saveNotes, type SavedNotes } from "../journal/save";
import { useShare } from "../journal/share";
import { qcFor } from "../pipeline/audioQc";
import { readClips, useClips } from "../pipeline/clips";
import { buildRenderPlan, defaultOutPath, runRender, withSuffix, type RenderFormat } from "../pipeline/render";
import { readSrt, rememberSrt, saveSrt, srtOf } from "../pipeline/subtitles";
import { renderStems, stemsOf, type StemProgress } from "../pipeline/stems";
import { fileSafe } from "../project/format";
import { missesTarget, outlook, START, voiceOnTarget } from "../sound/spec";
import type { Pending } from "../takes/join";
import { useEdits } from "../store/edits";
import { useJobs } from "../store/jobs";
import { useProject } from "../store/project";
import { useSettings } from "../store/settings";
import { usePublish } from "../store/shownotes";
import { useSound } from "../store/sound";
import { useSoundPanel } from "../store/soundPanel";
import { useTranscript } from "../store/transcript";
import { formatMs } from "../time";
import { setTrack } from "../timeline/actions";
import { editTimeline, useDerived } from "../tracks/current";
import * as ops from "../tracks/ops";
import { pickSaveFile, toast, uiPrompt } from "../ui";
import { ExportIcon, PublishIcon } from "../ui/actionIcons";
import { Button, Field, FormGrid, Icon, Input, Modal, Segmented, Select } from "../ui/index";
import { isWeb } from "../web/env";
import RenderChecks from "./RenderChecks";
import RenderResult from "./RenderResult";
import { estimateBytes, failHelp, QUALITIES, sizeText, splitPath } from "./renderText";

const NONE: Pending[] = [];

/** 輸出什麼：聲音加字幕、只有聲音、只有字幕。 */
type Want = "both" | "audio" | "srt";

const NO_EFFECTS: AudioEffect[] = [];
const CANCELED = "已取消";

const WANTS: [Want, string][] = [["both", "聲音＋字幕"], ["audio", "只有聲音"], ["srt", "只有字幕"]];
const RATE_LABEL: Record<Rate, string> = { standard: "標準", small: "檔案小", best: "最高" };
/** 位元深度寫給人看的樣子。 */
const depthText = (b: BitDepth) => (b === 32 ? "32-bit float" : `${b}-bit`);

const clock = (ms: number) => formatMs(ms, { millis: false });

export default function RenderDialog({
  mediaId,
  onClose,
  range: marks = null,
  draft,
}: {
  mediaId: string;
  onClose: () => void;
  /** 入點、出點標出來的那一段（剪完之後的時間）。預設就輸出它，可以改回整集。短的（不算這一集）檔名多加 _clip。 */
  range?: CutRange | null;
  /** 先設好的選項（AI 助手幫忙設的）。每一樣都還可以改，輸出還是人按。 */
  draft?: ExportDraft;
}) {
  const t = useT();
  const d = useDerived(mediaId);
  // 標到的剛好是全部，就是整集
  const marked = marks && (marks.startMs > 0 || marks.endMs < d.outMs) ? marks : null;
  const [part, setPart] = useState(!!marked && !draft?.whole);
  const range = part ? marked : null;
  /** 輸出的是這一集：整集，或用入出點框住正片。只剪一小段出去用的不算。 */
  const episode = !range || isEpisode(range, d.outMs);
  const medias = useProject((s) => s.media);
  const media = medias.find((m) => m.id === mediaId) ?? null;
  const ceiling = useEdits((s) => s.sounds[mediaId]?.ceilingDb) ?? TRUE_PEAK_DBTP;
  const projectName = useProject((s) => s.name);
  const settings = useSettings((s) => s.s);

  // 一打開的樣子：MP3，響度和逐段平衡照這個專案的。進階裡跟它不一樣的，收起來也要看得到
  const [base] = useState(() => ({ target: useProject.getState().targetLufs || settings.target_lufs || -16, leveling: useProject.getState().leveling }));
  const [format, setFormat] = useState<RenderFormat>(draft?.format ?? QUALITIES[0].format);
  const [rate, setRate] = useState<Rate>(draft?.rate ?? "standard");
  const [bits, setBits] = useState<BitDepth>(draft?.bitDepth ?? 16);
  /** 這個格式實際會用的位元深度；有損的是 null。 */
  const depth = effectiveBitDepth(format, bits);
  const [target, setTarget] = useState<number>(draft?.targetLufs ?? base.target);
  const [leveling, setLeveling] = useState(draft?.leveling ?? base.leveling);
  // 預設關：多數 podcast 要的是「打到目標」，被壓一點無所謂。
  // 訪談 / 有音樂的節目才會寧可小聲也要保住動態。
  const [preserveDynamics, setPreserveDynamics] = useState(draft?.preserveDynamics ?? false);
  const [stems, setStems] = useState(draft?.stems ?? false);
  const [more, setMore] = useState(false);
  // 只有一條軌有聲音的話沒有東西可以分
  const stemNames = useMemo(() => stemsOf(d.tl).slice(1).map((x) => x.label), [d.tl]);
  const canSplit = stemNames.length > 0 && !range;

  // 輸出預設集：格式、響度、逐段平衡、分軌的固定組合
  const userPresets = useMemo(() => parseUserPresets(settings.export_presets), [settings.export_presets]);
  const presets = useMemo(() => allPresets(userPresets), [userPresets]);
  const shape = { format, targetLufs: target, leveling, stems, rate, bitDepth: depth ?? 16 };
  const active = matchPreset(shape, userPresets);
  /** 自己選了哪個預設：這時檔名才加平台的名字，同一集輸出兩個版本不會互相蓋掉。 */
  const [picked, setPicked] = useState<string | null>(draft?.preset ?? null);
  const suffix = active && active.id === picked ? (active.suffix ?? "") : "";
  const applyPreset = (id: string) => {
    const p = presets.find((x) => x.id === id);
    if (!p) return;
    setPicked(id);
    setFormat(p.format);
    setRate(p.rate ?? "standard");
    setBits(p.bitDepth ?? 16);
    setTarget(p.targetLufs);
    setLeveling(p.leveling);
    setStems(p.stems && canSplit);
  };

  // 檔名和位置：沒動過就用算好的
  const [typed, setTyped] = useState<string | null>(draft?.name ?? null);
  const [folder, setFolder] = useState<string | null>(null);
  const auto = splitPath(media ? withSuffix(defaultOutPath(media, format, settings.output_dir, projectName), `${suffix}${episode ? "" : "_clip"}`) : "");
  const dir = folder ?? auto.dir;
  const stem = fileSafe(typed ?? auto.stem);
  // 輸出什麼。沒有逐字稿就只有聲音
  const hasWords = useTranscript((s) => (s.byMedia[mediaId]?.sentences.length ?? 0) > 0);
  const [want, setWant] = useState<Want>(() => draft?.what ?? (readSrt() ? "both" : "audio"));
  /** 接上之後還沒辨識的那幾段。 */
  const pending = useProject((s) => s.analysis[mediaId]?.pending as Pending[] | undefined) ?? NONE;
  const filling = useProject((s) => s.media.find((m) => m.id === mediaId)?.analysis === "analyzing");
  const what: Want = hasWords ? want : "audio";
  const onlySrt = what === "srt";
  const ext = onlySrt ? "srt" : format;
  const outPath = stem ? `${dir}${dir ? auto.sep : ""}${stem}.${ext}` : "";
  // 成品絕對不能蓋掉原始錄音
  const clash = medias.some((m) => m.path.toLowerCase() === outPath.toLowerCase());

  // 那裡已經有同名的檔：會換掉它，先講
  const [taken, setTaken] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<RenderProgress | null>(null);
  const [stemStep, setStemStep] = useState<StemProgress | null>(null);
  const job = useJobs((s) => (busy ? s.jobs.find((j) => j.kind === "render" && j.mediaId === mediaId && j.status === "running") : undefined));
  const [done, setDone] = useState<{ path: string; outMs: number; stems: string[]; episode: boolean; srt: string | null; loud: LoudnessNote | null } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // 剪輯經驗：要不要傳（不能傳的電腦是要不要存；每台電腦記得上次的選擇）、這次存出來的那一份。
  // 能不能傳要問主程式，晚一點才知道，所以兩種的選擇分開放：等的時候按的不會變成「要傳」
  const [kept, setKept] = useState({ send: readKeep(true), save: readKeep(false) });
  const canSend = useShare((s) => s.on);
  const loadShare = useShare((s) => s.load);
  useEffect(() => void loadShare(), [loadShare]);
  const [notes, setNotes] = useState<SavedNotes | null>(null);
  // 這一集輸出好了、也有逐字稿：下一步就是上架（只剪一小段出去用的不算）
  const next = isWeb() && !!done?.episode && hasWords;

  useEffect(() => {
    // 字幕檔自己會避開別人的同名檔
    if (!outPath || onlySrt || busy) return;
    let on = true;
    const wait = setTimeout(() => void api.pathsExist([outPath]).then(([yes]) => on && setTaken(yes ? outPath : ""), () => {}), 150);
    return () => {
      on = false;
      clearTimeout(wait);
    };
  }, [outPath, onlySrt, busy, done]);

  const built = useMemo(
    () => (media ? buildRenderPlan(mediaId, { format, rate, bitDepth: depth ?? 16, outPath, leveling, targetLufs: target, rangeMs: range }) : null),
    [media, mediaId, format, rate, depth, outPath, leveling, target, range, d], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const sound = useEdits((s) => s.sounds[mediaId]);
  // 輸出前可以先聽的地方：忽大忽小、破音、長空白這些，逐字稿看不出來
  // 波形可能這時候才算好，算好了就補上
  const waves = useTranscript((s) => s.local);
  const clips = useClips();
  const storedEffects = useEdits((s) => s.effects[mediaId] ?? NO_EFFECTS);
  // 沒查過的查一次；加了修復，修過的地方再查一次
  useEffect(() => void readClips(mediaId), [mediaId, storedEffects]);
  const qc = useMemo(() => qcFor(mediaId, { leveling, targetLufs: target, preserveDynamics }), [mediaId, d, waves, sound, leveling, target, preserveDynamics, clips, storedEffects]); // eslint-disable-line react-hooks/exhaustive-deps
  // 點了聽到的就是輸出的聲音
  useEffect(() => useSound.setState({ asExport: { leveling } }), [leveling]);
  useEffect(() => () => useSound.setState({ asExport: null }), []);
  // 自己拖進來的音樂，哪些就是節目的開頭、中場
  const maybe = useMemo(() => maybeShow(d).join(), [d]);
  const [show, setShow] = useState<ReadonlySet<string> | null>(null);
  useEffect(() => {
    let on = true;
    void showSongs(maybe ? maybe.split(",") : []).then(
      (x) => on && setShow(x),
      () => on && setShow(new Set()),
    );
    return () => void (on = false);
  }, [maybe]);
  const findings = useMemo(() => preflight(d, qc?.all ?? null, range, what === "audio" ? [] : pending, show), [d, qc, range, what, pending, show]);
  const blocked = hasBlocker(findings);
  // 聲音體檢的一鍵修：削波 → 去削波效果、DC → 整檔 DC 修正（輸出時才套，可 undo）
  const repairPlans = useMemo(() => (qc ? repairsForQc(qc.all, media?.probe?.duration_ms ?? 0) : []), [qc, media]);
  const applyRepair = (plan: RepairPlan) =>
    void withUndoToast(t("已加修復：{label}（輸出時套用）", { label: plan.label }), () => useEdits.getState().addEffects(mediaId, plan.effects, plan.label));
  // 忽大忽小：逐段平衡關著、打開真的會變少，才給一鍵修（先算過，不是按了才知道）；其他的要用聽的調，帶去聲音面板
  const jumps = (o: { leveling: boolean }) => qcFor(mediaId, { ...o, targetLufs: target, preserveDynamics })?.all.filter((f) => f.kind === "level_jump").length ?? 0;
  const jumpsNow = findings.find((f) => f.id === "qc-jump")?.spots.length ?? 0;
  const jumpsLeveled = useMemo(() => (jumpsNow && !leveling ? jumps({ leveling: true }) : null), [jumpsNow, leveling, qc]); // eslint-disable-line react-hooks/exhaustive-deps
  const fixOf = (id: PreflightFinding["id"]) => {
    if (id === "no-words")
      return {
        done: filling,
        label: t(filling ? "辨識中…" : "去辨識"),
        run: () => {
          onClose();
          void recognizeRest();
        },
      };
    if (id === "muted") return { done: false, label: t("取消靜音"), run: () => void withUndoToast(t("主要錄音有聲音了"), () => setTrack(d.tl.tracks[0].id, { muted: false }, "靜音音軌")) };
    if (id === "duck")
      return {
        done: false,
        label: t("幫我調好"),
        run: () => void withUndoToast(t("有人說話時，配樂會自動變小聲"), () => void editTimeline(mediaId, "自動變小聲", (tl) => loudTracks(d, show ?? undefined).reduce((x, k) => ops.setTrack(x, k, { duck: true }), tl))),
      };
    if (id === "qc-jump") {
      if (jumpsLeveled !== null && jumpsLeveled < jumps({ leveling: false }))
        return {
          done: false,
          run: () => {
            setLeveling(true);
            toast.undo(jumpsLeveled ? t("打開逐段平衡了，還剩 {n} 處", { n: jumpsLeveled }) : t("打開逐段平衡了，忽大忽小都不見了"), () => setLeveling(false));
          },
        };
      return {
        done: false,
        label: t("去聲音面板調"),
        run: () => {
          onClose();
          useSoundPanel.getState().show("sound");
        },
      };
    }
    const plan = repairPlans.find((p) => p.kind === (id === "qc-clipping" ? "clipping" : id === "qc-dc" ? "dc_offset" : null));
    return plan ? { done: alreadyRepaired(plan.kind, plan, storedEffects), run: () => applyRepair(plan) } : null;
  };
  const gainDb = sound?.gainDb ?? null;
  const manual = gainDb !== null;
  const fit = useSound((s) => s.fits[mediaId]);
  const { lufs } = outlook(gainDb, fit, target);
  const miss = missesTarget(gainDb, fit, target);
  /** 總音量改回自動。按了才改，⌘Z 或提示上的「復原」都退得回來。 */
  const aim = () =>
    void withUndoToast(t("總音量改成自動，對準 {target}", { target: lufsText(target) }), () => {
      const edits = useEdits.getState();
      edits.commit(mediaId, "補償", { sound: { ...(edits.sounds[mediaId] ?? START), gainDb: null } }, false);
    });

  const gainRange = useMemo(() => {
    if (!built?.levels.length) return null;
    const gs = built.levels.map((g) => g.gainDb);
    return [Math.min(...gs), Math.max(...gs)] as const;
  }, [built]);

  const ready = !!built && !blocked && !!outPath && !clash;

  /** 只存字幕：不用混音，馬上就好。 */
  const startSrt = async () => {
    if (!ready || !built) return;
    setFailed(null);
    setNotes(null);
    const text = srtOf(mediaId, range);
    if (!text) return void toast.info(t("這一段沒有人說話，沒有存字幕檔"));
    try {
      setDone({ path: await saveSrt(outPath, text), outMs: built.outMs, stems: [], episode: false, srt: null, loud: null });
    } catch (e) {
      setFailed(errMessage(e));
    }
  };

  /** 說話對準了沒。量的是整集、照平常的做法，所以只輸出一段、不壓縮，或跟輸出時開的音量對不上就不說。 */
  const voiceNow = (gain: number | null) => {
    const now = useSound.getState().fits[mediaId];
    return range || preserveDynamics || gain === null || !now || Math.abs(now.gain_db - gain) > 1 ? null : voiceOnTarget(gainDb, now, target);
  };

  const start = async () => {
    if (!ready || !built) return;
    setBusy(true);
    setDone(null);
    setFailed(null);
    setNotes(null);
    useShare.getState().reset();
    pause();
    try {
      // 還沒問到能不能傳就按了輸出：等一下（問自己電腦上的程式，很快），不然會漏傳
      if (!useShare.getState().known) await loadShare();
      const sends = useShare.getState().on;
      const keep = episode && (sends ? kept.send : kept.save);
      const opts = { format, rate, bitDepth: depth ?? 16, outPath, leveling, targetLufs: target, rangeMs: range, preserveDynamics };
      // 這一刻的內容：輸出要一陣子，字幕要跟按下去的時候一樣
      const captions = what === "both" ? srtOf(mediaId, range) : null;
      const split = stems && canSplit ? await renderStems(mediaId, d.tl, opts, setStemStep) : null;
      const r = split?.done ?? (await runRender(mediaId, opts, setProgress));
      if (!r.ok) {
        // 自己按取消的，回到原本的畫面就好
        if (r.error !== CANCELED) setFailed(r.error ?? t("未知錯誤"));
        return;
      }
      let srtFile: string | null = null;
      // 字幕存不成功不算輸出失敗
      if (r.out_path && captions) srtFile = await saveSrt(r.out_path, captions).catch((e) => (toast.error(t("字幕檔沒有存成功：{why}", { why: errMessage(e) })), null));
      else if (captions === "") toast.info(t("這一段沒有人說話，沒有存字幕檔"));
      setDone({
        path: r.out_path ?? "",
        outMs: built.outMs,
        stems: split?.labels.slice(1) ?? [],
        episode,
        srt: srtFile,
        loud: loudnessNote({ outputLufs: r.output_lufs, outputTp: r.output_tp, targetLufs: target, truePeakDbtp: ceiling, manual, voiceLufs: voiceNow(r.gain_db) }),
      });
      // 這一集的成品：記下在哪裡、是哪一段。上架台帶人去找檔案，也只讀那一段
      if (r.out_path && episode) usePublish.getState().setOutput(mediaId, { path: r.out_path, at: new Date().toISOString(), outMs: d.outMs, ...(range ? { range } : {}) });
      // 這一集輸出好了才存剪輯經驗，只算輸出的那一段；存不成功不算輸出失敗
      if (r.out_path && keep) {
        try {
          const saved = await saveNotes(mediaId, r.out_path, range);
          setNotes(saved);
          // 不等它傳完：成品已經好了，傳得怎麼樣在下面自己顯示
          if (sends) void useShare.getState().send(saved.text);
        } catch (e) {
          toast.error(t("剪輯經驗沒有存成功：{why}", { why: errMessage(e) }));
        }
      }
    } catch (e) {
      setFailed(errMessage(e));
    } finally {
      setBusy(false);
      setProgress(null);
      setStemStep(null);
    }
  };

  const openOut = () => void api.openPath(done?.path ?? "").catch(() => toast.error(t("成品檔不在原來的位置了。")));
  const pickPlace = async () => {
    const p = await pickSaveFile(outPath || `${dir}${auto.sep}${auto.stem}.${ext}`, [{ name: ext.toUpperCase(), extensions: [ext] }]);
    if (!p) return;
    const at = splitPath(p.replace(/\.srt$/i, ""));
    setFolder(at.dir);
    setTyped(at.stem);
  };

  const summary = media && built && (
    <div
      className="flex items-baseline gap-2"
      data-testid="render-summary"
      title={[
        t("剪掉 {s} 秒、{n} 刀", { s: (d.cuts.reduce((s, c) => s + c.endMs - c.startMs, 0) / 1000).toFixed(1), n: d.cuts.length }),
        ...(gainRange ? [t("響度平衡：{n} 段，增益 {a} ~ {b} dB", { n: built.levels.length, a: gainRange[0].toFixed(1), b: gainRange[1].toFixed(1) })] : []),
      ].join("\n")}
    >
      <span className="text-fg/60">{t("成品長度")}</span>
      <span className="mono text-base font-medium tabular-nums text-fg">{clock(built.outMs)}</span>
      <span className="ml-auto text-xs tabular-nums text-fg/50">
        {range
          ? t("只輸出標起來的這一段")
          : d.cuts.length
            ? t("原本 {len}，剪了 {n} 刀", { len: clock(media.probe?.duration_ms ?? 0), n: d.cuts.length })
            : t("原本 {len}", { len: clock(media.probe?.duration_ms ?? 0) })}
      </span>
    </div>
  );

  const quality = QUALITIES.find((q) => q.format === format && (!hasRates(format) || q.rate === rate) && (depth ?? 16) === 16);
  const about = (f: RenderFormat, r: Rate, b: BitDepth = 16) => (built ? `（${t("約 {size}", { size: sizeText(estimateBytes(f, built.outMs, built.plan.channels, b, r)) })}）` : "");
  /** 進階裡自己配的格式和音質。 */
  const custom = [FORMATS[format].label, ...(hasRates(format) ? (rate === "standard" ? [] : [t(RATE_LABEL[rate])]) : depth && depth !== 16 ? [depthText(depth)] : [])].join("　");
  const pickQuality = (id: string) => {
    const q = QUALITIES.find((x) => x.id === id);
    if (!q) return;
    setFormat(q.format);
    setRate(q.rate);
    setBits(16);
  };
  const targetText = `${String(target).replace("-", "−")} LUFS`;
  /** 進階裡改過的，收起來時列在旁邊。 */
  const changed = [
    ...(quality ? [] : [custom]),
    ...(target !== base.target && !manual ? [targetText] : []),
    ...(leveling !== base.leveling ? [leveling ? t("逐段音量平衡") : t("沒有逐段平衡")] : []),
    ...(preserveDynamics ? [t("不壓縮")] : []),
    ...(stems && canSplit ? [t("另存分軌")] : []),
  ];

  const form = (): ReactNode => (
    <div className="space-y-4 text-sm">
      {failed !== null && (
        <div role="alert" className="flex gap-2 rounded-md border border-danger/40 px-3 py-2" data-testid="render-failed">
          <Icon icon={TriangleAlert} size={14} className="mt-[3px] shrink-0 text-danger" />
          <div className="min-w-0 space-y-0.5">
            <div className="font-medium text-danger-ink">{t("沒有輸出成功")}</div>
            <div className="text-fg/85">{t(failHelp(failed))}</div>
            <div className="select-text break-words text-xs text-fg/45">{failed}</div>
          </div>
        </div>
      )}
      {marked && (
        <Segmented
          full
          ariaLabel={t("輸出範圍")}
          value={part ? "marks" : "all"}
          onChange={(v) => setPart(v === "marks")}
          options={[
            { value: "marks", label: `${draft?.span ? t("指定的這一段") : t("入點到出點")}　${clock(marked.startMs)}–${clock(marked.endMs)}` },
            { value: "all", label: `${t("整集")}　${clock(d.outMs)}` },
          ]}
        />
      )}
      <Segmented
        full
        ariaLabel={t("輸出什麼")}
        value={what}
        onChange={(v) => {
          setWant(v);
          // 只有字幕是偶爾一次，不記：下次打開照樣會有聲音
          if (v !== "srt") rememberSrt(v === "both");
        }}
        options={WANTS.map(([value, label]) => ({ value, label: t(label), disabled: value !== "audio" && !hasWords, title: value === "audio" ? undefined : t(hasWords ? "字幕存成 .srt，時間照剪完的算，剪掉的話不會出現\n上架時可以給 AI 看，也能傳到 YouTube" : "還沒有逐字稿") }))}
      />
      {summary}
      <RenderChecks sound={!onlySrt} findings={onlySrt ? findings.filter((f) => f.id === "no-words" || f.blocker) : findings} checked={!!qc} clips={qc?.clips ?? "ok"} outMs={d.outMs} fix={fixOf} onClose={onClose} />
      {/* 目標響度收在「進階」，總音量是手動的時候它不管用：會差多少要在外面看得到 */}
      {!onlySrt && miss && (
        <div className="flex items-center gap-2 rounded-md border border-warning/40 py-1.5 pl-3 pr-1.5" data-testid="render-off-target">
          <Icon icon={miss.lufs !== null && miss.lufs > target ? Volume2 : Volume1} size={14} className="shrink-0 text-warning" />
          <span className="min-w-0 flex-1 text-fg/85">
            {miss.lufs === null || range
              ? t("總音量是手動的，不會自動調到 {target}", { target: lufsText(target) })
              : t(miss.lufs > target ? "這一集會是 {lufs}，比 {target} 大聲（總音量是手動的）" : "這一集會是 {lufs}，比 {target} 小聲（總音量是手動的）", { lufs: lufsText(miss.lufs), target: lufsText(target) })}
          </span>
          <Button variant="accent" className="shrink-0" onClick={aim} data-testid="render-aim">
            {t("改成 {target}", { target: lufsText(target) })}
          </Button>
        </div>
      )}
      {!onlySrt && (
        <Field label={t("音質")}>
          <Select value={quality?.id ?? ""} onChange={(e) => pickQuality(e.target.value)} aria-label={t("音質")} data-testid="render-quality">
            {!quality && <option value="">{`${custom}${about(format, rate, depth ?? 16)}`}</option>}
            {QUALITIES.map((q) => (
              <option key={q.id} value={q.id}>
                {`${t(q.label)}${about(q.format, q.rate)}`}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Field label={t("檔名")} error={clash ? t("這是原始錄音的檔名，換一個才不會蓋掉它") : undefined} hint={taken === outPath && !onlySrt ? <span data-testid="render-taken">{t("這裡已經有同名的檔，輸出會換掉它")}</span> : undefined}>
        <div className="flex items-center gap-2">
          <Input value={typed ?? auto.stem} onChange={(e) => setTyped(e.target.value)} invalid={!stem || clash} className="min-w-0 flex-1" spellCheck={false} aria-label={t("檔名")} data-testid="render-name" />
          <span className="mono text-xs text-fg/50">.{ext}</span>
          <Button variant="secondary" icon={Folder} title={`${dir}\n${t("按一下換位置")}`} onClick={() => void pickPlace()} data-testid="render-place">
            <span className="max-w-40 truncate">{dir ? t("存到「{name}」", { name: splitPath(dir).stem || dir }) : t("換位置")}</span>
          </Button>
        </div>
      </Field>
      {!onlySrt && (
        <NotesOption
          on={canSend ? kept.send : kept.save}
          setOn={(v) => {
            setKept({ ...kept, [canSend ? "send" : "save"]: v });
            rememberKeep(canSend, v);
          }}
          off={episode ? undefined : t(canSend ? "只輸出一小段，不會傳" : "只輸出一小段，不會存")}
        />
      )}
      {!onlySrt && (
        <div>
          <button type="button" aria-expanded={more} onClick={() => setMore(!more)} className="flex h-7 max-w-full items-center gap-1.5 text-fg/70 hover:text-fg" data-testid="render-more">
            <Icon icon={more ? ChevronDown : ChevronRight} size={14} />
            {t("進階")}
            {!more && changed.length > 0 && <span className="truncate text-xs text-accent">{t("改過：{what}", { what: changed.join("、") })}</span>}
          </button>
          {more && (
            <div className="mt-2 space-y-4 border-l border-fg/10 pl-4" data-testid="render-advanced">
              <Field label={t("輸出預設")} hint={active?.note ? t(active.note) : undefined}>
                <div className="flex gap-2">
                  <div className="min-w-0 flex-1">
                    <Select value={active?.id ?? ""} onChange={(e) => e.target.value && applyPreset(e.target.value)} aria-label={t("輸出預設")}>
                      {!active && <option value="">{t("自訂")}</option>}
                      {presets.map((p) => (
                        <option key={p.id} value={p.id}>
                          {t(p.label)}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <Button
                    variant="ghost"
                    title={t("把目前的格式、音質、響度、逐段平衡、分軌存成一個預設")}
                    onClick={async () => {
                      const name = await uiPrompt(t("預設名稱"), { defaultValue: active ? "" : t("我的預設") });
                      if (name == null) return;
                      const saved = saveUserPreset(userPresets, name, shape);
                      if (saved === userPresets) {
                        toast.error(t("名稱空白或跟內建的重複"));
                        return;
                      }
                      void useSettings.getState().save({ export_presets: saved.map(toStored) });
                      toast.success(t("已存成預設「{name}」", { name: name.trim() }));
                    }}
                  >
                    {t("另存")}
                  </Button>
                  {active && !active.builtin && (
                    <Button
                      variant="ghost"
                      onClick={() => {
                        void useSettings.getState().save({ export_presets: removeUserPreset(userPresets, active.id).map(toStored) });
                        toast.info(t("已刪除預設「{name}」", { name: active.label }));
                      }}
                    >
                      {t("刪除")}
                    </Button>
                  )}
                </div>
              </Field>
              <FormGrid className="grid-cols-2">
                <Field label={t("格式")} hint={t(FORMATS[format].note)}>
                  <Select value={format} onChange={(e) => setFormat(e.target.value as RenderFormat)} aria-label={t("格式")}>
                    {RENDER_FORMATS.map((f) => (
                      <option key={f} value={f}>
                        {FORMATS[f].label}
                      </option>
                    ))}
                  </Select>
                </Field>
                {hasRates(format) ? (
                  <Field label={t("位元率")}>
                    <Select value={rate} onChange={(e) => setRate(e.target.value as Rate)} aria-label={t("位元率")} data-testid="render-rate">
                      {RATES.map((r) => (
                        <option key={r} value={r}>
                          {[t(RATE_LABEL[r]), ...(r === "standard" ? [] : [`${rateKbps(format, r, built?.plan.channels ?? 2)} kbps`])].join("　")}
                        </option>
                      ))}
                    </Select>
                  </Field>
                ) : (
                  <Field label={t("位元深度")}>
                    <Select value={depth ? String(depth) : ""} onChange={(e) => setBits(Number(e.target.value) as BitDepth)} disabled={!depth} aria-label={t("位元深度")} data-testid="render-depth">
                      {!depth && <option value="">{t("這個格式不用選")}</option>}
                      {FORMATS[format].bitDepths.map((b) => (
                        <option key={b} value={b}>
                          {depthText(b)}
                        </option>
                      ))}
                    </Select>
                  </Field>
                )}
                <Field label={t("目標響度")}>
                  {/* 增益是手動的就照它輸出，選目標沒有用 */}
                  <Select value={manual ? "" : String(target)} onChange={(e) => setTarget(Number(e.target.value))} disabled={manual} aria-label={t("目標響度")}>
                    {manual ? (
                      <option value="">{Number.isFinite(lufs) ? `${t("手動增益")}　${lufs.toFixed(1).replace("-", "−")}` : t("手動增益")}</option>
                    ) : (
                      <>
                        {!LOUDNESS_TARGETS.some((x) => x.value === target) && <option value={String(target)}>{targetText}</option>}
                        {LOUDNESS_TARGETS.map((x) => (
                          <option key={x.value} value={x.value}>
                            {t(x.label)}
                          </option>
                        ))}
                      </>
                    )}
                  </Select>
                </Field>
              </FormGrid>
              <div className="space-y-2">
                <label className="flex items-center gap-2" title={t("把忽大忽小的段落拉齊，再整體調到目標響度")}>
                  <input type="checkbox" checked={leveling} onChange={(e) => setLeveling(e.target.checked)} />
                  {t("逐段音量平衡")}
                </label>
                <label className="flex items-center gap-2" title={t("到不了目標時寧可小聲一點，也不把尖峰壓下來")}>
                  <input type="checkbox" checked={preserveDynamics} onChange={(e) => setPreserveDynamics(e.target.checked)} />
                  {t("不壓縮")}
                </label>
                <label className={`flex items-center gap-2 ${canSplit ? "" : "opacity-45"}`} title={stemNames.length ? stemNames.join("、") : t("只有一條軌有聲音，沒有東西可以分軌")}>
                  <input type="checkbox" checked={stems && canSplit} onChange={(e) => setStems(e.target.checked)} disabled={!canSplit} />
                  {t("另存分軌")}
                </label>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );

  const STAGE: Record<RenderProgress["stage"], string> = { cut: t("混合聲音"), fx: t("套用效果"), measure: t("調整音量"), encode: t("存成檔案") };
  // 調整音量要把整集聽一遍，中途不回報進度：畫成跑動的條，不要停住像當掉
  const waiting = !stemStep && (!progress || (progress.stage === "measure" && progress.pct <= 0));
  const pct = job?.pct ?? 0;
  const working = (): ReactNode => (
    <div className="space-y-3 py-4 text-sm" data-testid="render-busy" role="status">
      <div className="flex items-baseline gap-2">
        <span className="font-medium text-fg">{t("正在輸出")}</span>
        <span className="min-w-0 truncate text-fg/60">{`${stem ?? ""}.${format}`}</span>
        {!waiting && <span className="mono ml-auto tabular-nums text-fg/70">{pct}%</span>}
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-fg/10">
        {waiting ? (
          <div className="progress-track h-full">
            <div className="progress-thumb" />
          </div>
        ) : (
          <div className="h-full bg-accent" style={{ width: `${pct}%` }} />
        )}
      </div>
      <div className="text-xs text-fg/55">
        {stemStep ? t("分軌輸出 {i}/{n}：{label}", { i: stemStep.index + 1, n: stemStep.total, label: stemStep.label }) : progress ? STAGE[progress.stage] : t("準備中…")}
      </div>
    </div>
  );

  const footer = busy ? (
    <Button variant="ghost" onClick={() => job?.cancel?.()} disabled={!job?.cancel} data-testid="render-cancel">
      {t("取消")}
    </Button>
  ) : done ? (
    <>
      <Button variant="ghost" className="mr-auto" onClick={() => setDone(null)} data-testid="render-again">
        {t("再輸出一次")}
      </Button>
      <Button variant="ghost" onClick={onClose}>
        {t("關閉")}
      </Button>
      {next && (
        <Button
          icon={PublishIcon}
          title={t("成品存好了。下一步：寫標題、簡介、章節和貼文")}
          onClick={() => {
            onClose();
            void openPublish();
          }}
          data-testid="render-publish"
        >
          {t("去上架")}
        </Button>
      )}
      <Button variant="primary" icon={FolderOpen} onClick={openOut} data-testid="render-open">
        {t("打開輸出位置")}
      </Button>
    </>
  ) : (
    <>
      <Button variant="ghost" onClick={onClose}>
        {t("關閉")}
      </Button>
      <Button variant="primary" onClick={() => void (onlySrt ? startSrt() : start())} disabled={!ready} data-testid="render-go">
        {t("輸出")}
      </Button>
    </>
  );

  return (
    <Modal open onClose={busy ? () => {} : onClose} title={t("輸出")} icon={ExportIcon} size="md" footer={footer}>
      {busy ? (
        working()
      ) : done ? (
        <RenderResult path={done.path} outMs={done.outMs} stems={done.stems} srt={done.srt} notes={notes} loud={done.loud} />
      ) : (
        form()
      )}
    </Modal>
  );
}
