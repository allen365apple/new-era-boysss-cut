// 最後更新：2027-01-02 15:59（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：說明裡多一個「自己修 Bug…」
import { ArrowLeftFromLine, ArrowRightFromLine, Unlink2, ArchiveRestore, PanelBottom, ArrowLeftToLine, BookMarked, Bot, Bug, ListChecks, ArrowRightToLine, AppWindow, PanelTop, Captions, ChevronsLeft, ChevronsRight, Cog, Crop, FileInput, FileMusic, FilePlus, FileText, Flag, Dumbbell, GraduationCap, FolderOpen, History, Info, Keyboard, Languages, Layers, LayoutPanelTop, ListOrdered, MoveHorizontal, MoveVertical, Mic, Music, Palette, Play, Redo2, Save, Scissors, Search, Copy, CopyPlus, ClipboardPaste, ArrowUpToLine, ArrowDownToLine, ListPlus, SkipBack, SkipForward, Slice, SquareDashed, Undo2, Volume2, ScanText, Wrench, ZoomIn, ZoomOut, AudioLines, Music4 } from "lucide-react";
import { ExportIcon, PublishIcon } from "../ui/actionIcons";
import { LANGUAGES, useLang } from "../i18n";
import { importTimeline } from "../interchange/import";
import { playAround, playRange, seek, togglePlayback } from "../engine/player";
import { useEdits } from "../store/edits";
import { openDialog, useDialogs } from "../store/dialogs";
import { usePlayback } from "../store/playback";
import { useProject } from "../store/project";
import { useSettings } from "../store/settings";
import { activeRange, hasMarks, useTimeline, ZOOM_STEP } from "../store/timeline";
import { timelineOf } from "../tracks/current";
import { flipPanel, inFront, useDock } from "../store/dock";
import { useUi, type Density } from "../store/ui";
import { useTheme } from "../theme";
import { THEMES } from "../themes";
import * as T from "../timeline/actions";
import { addCue, cueNow } from "../timeline/cueActions";
import { movingRuns } from "../timeline/moveTo";
import { toast } from "../ui";
import { JoinIcon, SnapIcon, XfadeIcon } from "../ui/icons";
import { isWeb } from "../web/env";
import { canSwitchWindow, isAppWindow } from "../web/window";
import { t } from "../i18n";
import * as A from "./appActions";
import { openGuide, openPractice } from "../guide/progress";
import { withUndoToast } from "./undoToast";
import { needsAnalysis, needsClips, needsHistory, needsIdle, needsMedia, needsNotAnalyzing, needsAnyPick, needsClipsOrRange, needsSelection, needsStems } from "./guards";
import { OK } from "./registry";
import type { Command, Enabled } from "./types";

/** 上架台是另一頁，開過去這一頁就停住：要有逐字稿、手上沒有工作在跑。 */
const needsPublish = (): Enabled => {
  if (!isWeb()) return { ok: false, why: "上架台要在瀏覽器版才能開" };
  const a = needsAnalysis();
  return a.ok ? needsIdle() : a;
};

/** 配樂要把後面往後推，主軌鎖著就做不到。 */
const needsCue = (): Enabled => {
  const a = needsMedia();
  if (!a.ok) return a;
  return timelineOf(useProject.getState().activeMediaId!).tracks[0].locked ? { ok: false, why: "主軌鎖住了，先解鎖才能改" } : a;
};

/**
 * 核心指令表：檔案 / 編輯 / 選取 / 播放 / 檢視 / 工具 / AI / 說明。
 *
 * 每一條的 title 是 zh key（會 t() 過），所以這個檔案在 scripts/check-i18n.mjs 的 TABLE_SOURCES 裡。
 * 快捷鍵寫在這裡就是唯一的一份：hotkeys.ts 派發、ShortcutsHelp 列表、tooltip 都從這裡讀。
 */

function baseName(p: string): string {
  return p.split(/[\\/]/).pop() ?? p;
}


const DENSITIES: { id: Density; title: string }[] = [
  { id: "compact", title: "緊湊" },
  { id: "normal", title: "標準" },
  { id: "comfortable", title: "寬鬆" },
];

export const CORE_COMMANDS: Command[] = [
  // ---- 檔案 ----
  { id: "file.open", title: "開啟音檔", group: "file", section: "檔案", icon: FolderOpen, shortcuts: ["Ctrl+O"], surfaces: ["menu", "palette", "toolbar", "simple"], simple: true, keywords: ["open"], enabled: () => OK, run: () => A.openMedia() },
  { id: "file.addStems", title: "加入分軌錄音…", group: "file", section: "檔案", icon: AudioLines, surfaces: ["menu", "palette"], keywords: ["stems", "multitrack", "mic", "麥克風", "多軌"], enabled: needsMedia, run: () => A.addStems() },
  {
    id: "file.recent",
    title: "最近開啟",
    group: "file",
    section: "檔案",
    icon: History,
    enabled: () => (useSettings.getState().s.recent_projects.length ? OK : { ok: false, why: "還沒有最近開啟的檔案" }),
    children: () =>
      useSettings.getState().s.recent_projects.map<Command>((p, i) => ({
        id: `file.recent.${i}`,
        title: baseName(p),
        group: "file",
        enabled: () => OK,
        run: () => A.openMedia(p),
      })),
    run: () => {},
  },
  { id: "file.new", title: "新專案", group: "file", section: "檔案", icon: FilePlus, enabled: () => OK, run: () => A.newProject() },
  { id: "file.save", title: "儲存專案", group: "file", section: "檔案", icon: Save, shortcuts: ["Ctrl+S"], surfaces: ["menu", "palette", "toolbar"], badge: () => useProject.getState().dirty, enabled: () => OK, run: () => A.saveProject() },
  { id: "file.saveAs", title: "另存專案…", group: "file", section: "檔案", icon: Save, shortcuts: ["Ctrl+Shift+S"], enabled: () => OK, run: () => A.saveProject({ as: true }) },
  { id: "file.versions", title: "回到舊版本…", group: "file", section: "檔案", icon: History, surfaces: ["menu", "palette"], keywords: ["version", "history", "backup", "備份", "歷史"], enabled: needsMedia, run: () => openDialog("versions") },
  { id: "file.export", title: "輸出", group: "file", section: "輸出", icon: ExportIcon, shortcuts: ["Ctrl+E"], surfaces: ["menu", "palette", "toolbar", "simple"], simple: true, simpleLabel: "輸出 mp3", simpleHint: "把剪好的結果存成 mp3 檔", simpleOrder: 8, keywords: ["export", "render"], enabled: needsMedia, run: () => A.openRender() },
  { id: "file.convert", title: "轉檔・抽聲軌…", group: "file", section: "輸出", icon: FileMusic, surfaces: ["menu", "palette", "simple"], simple: true, simpleLabel: "轉檔", simpleHint: "把音檔或影片換成 mp3 / wav / flac…，幾個一起選就是批次", keywords: ["convert", "transcode", "extract", "batch", "flac", "opus"], enabled: () => OK, run: () => openDialog("convert", {}) },
  { id: "file.merge", title: "合併檔案…", group: "file", section: "輸出", icon: Layers, surfaces: ["menu", "palette", "simple"], simple: true, simpleLabel: "合併檔案", simpleHint: "把幾個音檔接成一個", keywords: ["merge", "join", "concat", "append"], enabled: () => OK, run: () => openDialog("merge") },
  {
    id: "export.leveling",
    title: "逐段音量平衡",
    group: "file",
    section: "輸出",
    icon: Volume2,
    surfaces: ["menu", "palette", "simple"],
    simple: true,
    simpleLabel: "音量弄整齊",
    simpleHint: "輸出時把每一段拉到一樣大聲（預設開）",
    simpleOrder: 3,
    checked: () => useProject.getState().leveling,
    enabled: needsMedia,
    run: () => {
      const p = useProject.getState();
      const next = !p.leveling;
      p.setLeveling(next);
      toast.info(next ? t("輸出時會逐段平衡音量") : t("輸出時不做逐段平衡"));
    },
  },
  { id: "file.importTranscript", title: "匯入逐字稿（SRT / VTT）…", group: "file", section: "檔案", icon: FileText, keywords: ["import", "srt", "vtt", "subtitle", "transcript"], enabled: needsNotAnalyzing, run: () => A.importTranscript() },
  {
    id: "file.importTimeline",
    title: "匯入別的軟體的剪接（XML / DRT）…",
    group: "file",
    section: "檔案",
    icon: FileInput,
    keywords: ["import", "davinci", "resolve", "premiere", "final cut", "xml", "drt", "timeline", "fcp"],
    enabled: needsMedia,
    run: () => void importTimeline(),
  },
  { id: "file.publish", title: "上架台：寫標題、簡介、章節與貼文", group: "file", section: "交付", icon: PublishIcon, surfaces: ["menu", "palette", "toolbar"], keywords: ["publish", "shownotes", "上架", "文案", "標題", "簡介", "貼文", "封面"], enabled: needsPublish, run: () => void A.openPublish() },
  { id: "file.captions", title: "字幕與逐字稿（SRT / VTT / Markdown）", group: "file", section: "交付", icon: Captions, enabled: needsAnalysis, run: () => openDialog("captions") },

  // ---- 編輯 ----
  { id: "edit.undo", title: "復原", group: "edit", section: "歷史", icon: Undo2, shortcuts: ["Ctrl+Z"], surfaces: ["menu", "palette", "simple"], simple: true, enabled: () => needsHistory("undo"), run: () => useEdits.getState().undo() },
  { id: "edit.redo", title: "重做", group: "edit", section: "歷史", icon: Redo2, shortcuts: ["Ctrl+Y", "Ctrl+Shift+Z"], simple: true, enabled: () => needsHistory("redo"), run: () => useEdits.getState().redo() },
  {
    id: "edit.cut",
    title: "剪掉",
    group: "edit",
    section: "剪輯",
    icon: Scissors,
    shortcuts: ["Delete", "Backspace"],
    surfaces: ["menu", "palette", "context", "simple"],
    simple: true,
    simpleLabel: "剪掉選的這段",
    // 說明是「按下去會怎樣」，不是「還缺什麼」—— 缺什麼由 enabled().why 講。
    // 這兩件事寫成同一句的話，使用者拖完選取之後這一行還在叫他去拖。
    simpleHint: "把拖選的那一段拿掉，後面的接上來",
    simpleOrder: 4,
    keywords: ["cut", "delete"],
    enabled: needsAnyPick,
    run: () => void T.deleteSelected(),
  },
  {
    id: "edit.restore",
    title: "放回來",
    group: "edit",
    section: "剪輯",
    icon: ArchiveRestore,
    shortcuts: ["R"],
    surfaces: ["menu", "palette", "context"],
    keywords: ["restore", "put back", "undelete"],
    enabled: () => {
      const m = needsMedia();
      if (!m.ok) return m;
      // 分軌其中一條的一段：放回來 = 那一條回到沒改過
      if (useTimeline.getState().lane) return OK;
      return T.selectionHasCut() ? OK : { ok: false, why: "先選一段剪掉的" };
    },
    run: () => A.restoreWithToast(),
  },
  {
    id: "edit.keepOnly",
    title: "只保留（頭尾剪掉）",
    group: "edit",
    section: "剪輯",
    icon: Crop,
    surfaces: ["menu", "palette", "context", "simple"],
    simple: true,
    simpleLabel: "只留選的這段",
    simpleHint: "頭尾都剪掉，只留下拖選的",
    simpleOrder: 5,
    enabled: needsClipsOrRange,
    run: () => withUndoToast(t("只留下選的這段"), () => void T.keepOnly()),
  },
  { id: "edit.blade", title: "在播放線切一刀", group: "edit", section: "剪輯", icon: Slice, shortcuts: ["Ctrl+B", "B", "S"], enabled: needsMedia, run: () => A.bladeWithToast() },
  { id: "edit.trimStart", title: "剪掉播放線前面（到上一刀）", group: "edit", section: "剪輯", icon: ArrowLeftToLine, shortcuts: ["Ctrl+[", "Q", "Ctrl+Shift+["], keywords: ["trim start", "ripple"], enabled: needsMedia, run: () => A.cutToEditPointWithToast("before") },
  { id: "edit.trimEnd", title: "剪掉播放線後面（到下一刀）", group: "edit", section: "剪輯", icon: ArrowRightToLine, shortcuts: ["Ctrl+]", "W", "Ctrl+Shift+]"], keywords: ["trim end", "ripple"], enabled: needsMedia, run: () => A.cutToEditPointWithToast("after") },
  { id: "edit.xfade", title: "在接點加上交叉淡化", group: "edit", section: "剪輯", icon: XfadeIcon, shortcuts: ["T"], keywords: ["crossfade", "transition"], enabled: needsMedia, run: () => T.addXfadeWithToast() },
  { id: "edit.copy", title: "複製", group: "edit", section: "剪輯", icon: Copy, shortcuts: ["Ctrl+C"], surfaces: ["menu", "palette", "context"], enabled: needsClipsOrRange, run: () => T.copyWithText() },
  { id: "edit.paste", title: "貼上", group: "edit", section: "剪輯", icon: ClipboardPaste, shortcuts: ["Ctrl+V"], surfaces: ["menu", "palette", "context"], enabled: () => (T.canPaste() ? needsMedia() : { ok: false, why: "還沒有複製東西" }), run: () => void T.pasteAtPlayhead() },
  { id: "edit.duplicate", title: "再放一份", group: "edit", section: "剪輯", icon: CopyPlus, shortcuts: ["Ctrl+D"], surfaces: ["menu", "palette", "context"], enabled: needsClipsOrRange, run: () => void T.duplicateSelected() },
  {
    id: "edit.moveTo",
    title: "搬移",
    group: "edit",
    section: "剪輯",
    icon: MoveVertical,
    surfaces: ["menu", "palette", "context"],
    keywords: ["move"],
    enabled: () => {
      const s = needsClipsOrRange();
      const runs = s.ok ? movingRuns() : null;
      return typeof runs === "string" ? { ok: false, why: runs } : s;
    },
    run: () => {
      const s = useTimeline.getState();
      // 正在挑位置的時候再按一次：不搬了
      if (s.moving) return s.setMoving(false);
      useDock.getState().raise("transcript");
      s.setMoving(true);
    },
  },
  { id: "edit.trackUp", title: "移到上一條軌", group: "edit", section: "軌道", icon: ArrowUpToLine, shortcuts: ["Alt+Up"], enabled: needsClips, run: () => void T.moveToTrack(-1) },
  { id: "edit.trackDown", title: "移到下一條軌", group: "edit", section: "軌道", icon: ArrowDownToLine, shortcuts: ["Alt+Down"], enabled: needsClips, run: () => void T.moveToTrack(1) },
  { id: "edit.addVoiceTrack", title: "新增錄音軌", group: "edit", section: "軌道", icon: Mic, enabled: needsMedia, run: () => T.addTrack(null, "voice") },
  { id: "edit.addTrack", title: "新增音軌", group: "edit", section: "軌道", icon: ListPlus, enabled: needsMedia, run: () => T.addTrack() },
  {
    id: "edit.autoJoin",
    title: "主軌自動接合",
    group: "edit",
    section: "軌道",
    icon: JoinIcon,
    checked: () => {
      const id = useProject.getState().activeMediaId;
      return !!id && timelineOf(id).autoJoin;
    },
    enabled: needsMedia,
    run: () => T.toggleAutoJoin(),
  },
  {
    id: "edit.unlinkLanes",
    title: "分軌拆開來修",
    group: "edit",
    section: "軌道",
    icon: Unlink2,
    shortcuts: ["U"],
    keywords: ["unlink", "detach", "link", "stems", "lane", "分離", "連結"],
    checked: () => useTimeline.getState().unlinked,
    enabled: needsStems,
    run: () => void A.toggleUnlinkLanes(),
  },
  { id: "edit.chapter", title: "上色分章節（沒選就塗到播放線）", group: "edit", section: "標記", icon: Palette, shortcuts: ["C"], keywords: ["chapter", "color", "colour", "section"], enabled: needsMedia, run: () => T.paintSelected() },
  { id: "edit.marker", title: "在播放線下標記", group: "edit", section: "標記", icon: Flag, shortcuts: ["M"], enabled: needsMedia, run: () => void T.addMarkerAtPlayhead() },

  // ---- 選取 ----
  { id: "select.all", title: "全選", group: "select", section: "選取", icon: SquareDashed, shortcuts: ["Ctrl+A"], simple: true, enabled: needsMedia, run: () => T.selectAll() },
  { id: "select.forward", title: "選取播放線後面的所有片段", group: "select", section: "選取", icon: ArrowRightFromLine, shortcuts: ["Y"], keywords: ["select forward"], enabled: needsMedia, run: () => T.selectFromPlayhead(1) },
  { id: "select.backward", title: "選取播放線前面的所有片段", group: "select", section: "選取", icon: ArrowLeftFromLine, shortcuts: ["Shift+Y"], keywords: ["select backward"], enabled: needsMedia, run: () => T.selectFromPlayhead(-1) },
  { id: "select.clear", title: "清除選取", group: "select", section: "選取", icon: SquareDashed, shortcuts: ["Escape"], surfaces: ["menu", "palette", "context"], simple: true, enabled: needsAnyPick, run: () => (useTimeline.getState().moving ? useTimeline.getState().setMoving(false) : useTimeline.getState().clearSelection()) },
  { id: "select.zoom", title: "縮放到選取", group: "select", section: "選取", icon: ZoomIn, shortcuts: ["Z"], surfaces: ["menu", "palette", "context"], simple: true, enabled: () => (needsMedia().ok && useTimeline.getState().lane ? OK : needsSelection()), run: () => useTimeline.getState().zoomToSelection() },
  { id: "select.markIn", title: "標入點", group: "select", section: "入出點", icon: SquareDashed, shortcuts: ["I"], enabled: needsMedia, run: () => A.markIn() },
  { id: "select.markOut", title: "標出點", group: "select", section: "入出點", icon: SquareDashed, shortcuts: ["O"], enabled: needsMedia, run: () => A.markOut() },
  { id: "select.gotoIn", title: "跳到入點", group: "select", section: "入出點", icon: SkipBack, shortcuts: ["Shift+I"], enabled: () => (hasMarks() ? needsMedia() : needsSelection()), run: () => A.gotoIn() },
  { id: "select.gotoOut", title: "跳到出點", group: "select", section: "入出點", icon: SkipForward, shortcuts: ["Shift+O"], enabled: () => (hasMarks() ? needsMedia() : needsSelection()), run: () => A.gotoOut() },
  { id: "select.clearIn", title: "清除入點", group: "select", section: "入出點", icon: SquareDashed, shortcuts: ["Alt+I"], enabled: needsMedia, run: () => useTimeline.getState().clearMark("in") },
  { id: "select.clearOut", title: "清除出點", group: "select", section: "入出點", icon: SquareDashed, shortcuts: ["Alt+O"], enabled: needsMedia, run: () => useTimeline.getState().clearMark("out") },
  { id: "select.clearMarks", title: "清除入點和出點", group: "select", section: "入出點", icon: SquareDashed, shortcuts: ["Alt+X"], surfaces: ["menu", "palette", "context"], enabled: () => (hasMarks() ? needsMedia() : { ok: false, why: "還沒有標入點或出點" }), run: () => useTimeline.getState().clearMarks() },
  { id: "select.segment", title: "選取播放線所在的片段", group: "select", section: "入出點", icon: SquareDashed, shortcuts: ["X"], enabled: needsMedia, run: () => T.selectAtPlayhead() },
  { id: "select.prevEdit", title: "上一刀", group: "select", section: "導覽", icon: ChevronsLeft, shortcuts: ["Up"], enabled: needsMedia, run: () => T.stepEdit(-1) },
  { id: "select.nextEdit", title: "下一刀", group: "select", section: "導覽", icon: ChevronsRight, shortcuts: ["Down"], enabled: needsMedia, run: () => T.stepEdit(1) },
  { id: "select.prevMarker", title: "上一個標記", group: "select", section: "導覽", icon: Flag, shortcuts: ["Alt+[", "Shift+Up"], enabled: needsMedia, run: () => T.stepMarker(-1) },
  { id: "select.nextMarker", title: "下一個標記", group: "select", section: "導覽", icon: Flag, shortcuts: ["Alt+]", "Shift+Down"], enabled: needsMedia, run: () => T.stepMarker(1) },
  { id: "select.find", title: "在逐字稿裡找字", group: "select", section: "導覽", icon: Search, shortcuts: ["Ctrl+F"], keywords: ["find", "search"], enabled: needsAnalysis, run: () => useUi.getState().setTranscriptSearch(true) },

  // ---- 播放 ----
  { id: "playback.toggle", title: "播放 / 暫停", group: "playback", section: "播放", icon: Play, shortcuts: ["Space"], simple: true, enabled: needsMedia, run: () => togglePlayback() },
  {
    id: "playback.playSelection",
    title: "播放選取",
    group: "playback",
    section: "播放",
    icon: Play,
    shortcuts: ["Alt+/"],
    surfaces: ["menu", "palette", "context", "simple"],
    simple: true,
    simpleLabel: "播放這段",
    enabled: () => (needsMedia().ok && useTimeline.getState().lane ? OK : needsSelection()),
    run: () => {
      const sel = useTimeline.getState().lane ?? activeRange();
      if (sel) playRange(sel.startMs, sel.endMs);
    },
  },
  { id: "playback.around", title: "試聽播放線前後（各 2 秒）", group: "playback", section: "播放", icon: Play, shortcuts: ["/"], enabled: needsMedia, run: () => playAround() },
  { id: "playback.home", title: "跳到開頭", group: "playback", section: "跳轉", icon: SkipBack, shortcuts: ["Home"], enabled: needsMedia, run: () => seek(0) },
  { id: "playback.end", title: "跳到結尾", group: "playback", section: "跳轉", icon: SkipForward, shortcuts: ["End"], enabled: needsMedia, run: () => seek(Number.MAX_SAFE_INTEGER) },
  { id: "playback.shuttle", title: "轉盤：倒退 / 停 / 前進", group: "playback", section: "跳轉", icon: MoveHorizontal, shortcuts: ["J", "K", "L"], shortcutManual: true, surfaces: [], enabled: needsMedia, run: () => {} },

  // ---- 檢視 ----
  { id: "view.snap", title: "吸附", group: "view", section: "波形", icon: SnapIcon, shortcuts: ["N"], checked: () => useTimeline.getState().snap, enabled: () => OK, run: () => useTimeline.getState().toggleSnap() },
  { id: "view.skim", title: "滑過波形就聽得到（skimming）開關", group: "view", section: "波形", icon: Volume2, shortcuts: ["Shift+S"], checked: () => useTimeline.getState().skim, enabled: () => OK, run: () => useTimeline.getState().toggleSkim() },
  {
    id: "view.overview",
    title: "顯示總覽條",
    group: "view",
    section: "波形",
    icon: PanelBottom,
    keywords: ["overview", "minimap"],
    checked: () => useTimeline.getState().showOverview,
    // 整集都在一頁裡的時候總覽條本來就不出現
    enabled: () => (useTimeline.getState().pxPerSec === null ? { ok: false, why: "整集已經在一頁裡，放大時間軸才有總覽條" } : OK),
    run: () => useTimeline.getState().toggleOverview(),
  },
  { id: "view.loudness", title: "顯示響度（即時表 + 整集形狀）", group: "view", section: "波形", icon: Volume2, keywords: ["loudness", "lufs", "meter", "quiet"], checked: () => useTimeline.getState().showLoudness, enabled: () => OK, run: () => useTimeline.getState().toggleLoudness() },
  { id: "view.follow", title: "跟隨播放線：翻頁 / 置中 / 關", group: "view", section: "波形", icon: MoveHorizontal, enabled: () => OK, run: () => usePlayback.getState().cycleFollow() },
  { id: "view.zoomIn", title: "放大", group: "view", section: "縮放", icon: ZoomIn, shortcuts: ["Ctrl+=", "Ctrl+Shift+="], simple: true, enabled: needsMedia, run: () => useTimeline.getState().zoomBy(ZOOM_STEP) },
  { id: "view.zoomOut", title: "縮小", group: "view", section: "縮放", icon: ZoomOut, shortcuts: ["Ctrl+-"], simple: true, enabled: needsMedia, run: () => useTimeline.getState().zoomBy(1 / ZOOM_STEP) },
  { id: "view.zoomFit", title: "符合畫面", group: "view", section: "縮放", icon: ZoomOut, shortcuts: ["Ctrl+0", "Shift+Z"], simple: true, enabled: needsMedia, run: () => useTimeline.getState().toggleFit() },
  ...(canSwitchWindow()
    ? [
        {
          id: "view.webWindow",
          title: isAppWindow() ? "改回瀏覽器分頁" : "改用獨立視窗",
          group: "view",
          section: "視窗",
          icon: isAppWindow() ? PanelTop : AppWindow,
          keywords: ["window", "tab", "browser"],
          simple: true,
          enabled: needsIdle,
          run: () => A.switchWebWindow(),
        } satisfies Command,
      ]
    : []),
  { id: "view.railToggle", title: "章節", group: "view", section: "側欄", icon: ListOrdered, checked: () => inFront("chapters", useUi.getState().railOpen), enabled: () => OK, run: () => flipPanel("chapters", useUi.getState().railOpen, useUi.getState().setRailOpen) },
  { id: "view.ai", title: "AI 助手", group: "view", section: "側欄", icon: Bot, keywords: ["ai", "chat", "assistant", "claude", "chatgpt", "gemini"], checked: () => inFront("ai", useUi.getState().aiOpen), enabled: () => OK, run: () => flipPanel("ai", useUi.getState().aiOpen, useUi.getState().setAiOpen) },
  { id: "view.resetLayout", title: "版面回到預設", group: "view", section: "側欄", icon: LayoutPanelTop, keywords: ["layout", "reset", "panel", "dock"], enabled: () => OK, run: () => useDock.getState().reset() },
  ...DENSITIES.map<Command>((d) => ({
    id: `view.density.${d.id}`,
    title: d.title,
    group: "view",
    section: "介面密度",
    checked: () => useUi.getState().density === d.id,
    enabled: () => OK,
    run: () => useUi.getState().setDensity(d.id),
  })),
  {
    id: "view.lang",
    title: "語言",
    group: "view",
    section: "外觀",
    icon: Languages,
    enabled: () => OK,
    children: () =>
      LANGUAGES.map<Command>((l) => ({
        id: `view.lang.${l.id}`,
        title: l.label,
        group: "view",
        checked: () => useLang.getState().lang === l.id,
        enabled: () => OK,
        run: () => void useLang.getState().setLang(l.id),
      })),
    run: () => {},
  },
  {
    id: "view.theme",
    title: "主題",
    group: "view",
    section: "外觀",
    icon: Palette,
    enabled: () => OK,
    children: () =>
      THEMES.map<Command>((th) => ({
        id: `view.theme.${th.id}`,
        title: th.label,
        group: "view",
        checked: () => useTheme.getState().themeId === th.id,
        enabled: () => OK,
        run: () => useTheme.getState().setThemeId(th.id),
      })),
    run: () => {},
  },

  // ---- 工具 ----
  { id: "tool.glossary", title: "詞表（人名、專有名詞）", group: "tool", section: "設定", icon: BookMarked, keywords: ["glossary", "hotwords", "dictionary", "詞典", "領域詞", "錯字"], enabled: () => OK, run: () => openDialog("glossary") },
  { id: "tool.glossaryCheck", title: "照詞表檢查逐字稿", group: "tool", section: "設定", icon: ListChecks, keywords: ["glossary", "proofread", "校對", "錯字", "改字"], enabled: needsAnalysis, run: () => openDialog("glossaryCheck") },
  { id: "tool.settings", title: "設定", group: "tool", section: "設定", icon: Cog, shortcuts: ["Ctrl+,"], keywords: ["settings", "preferences"], enabled: () => OK, run: () => A.openSettings() },

  // ---- AI ----
  {
    id: "ai.analyze",
    title: "語音辨識",
    group: "file",
    section: "檔案",
    icon: ScanText,
    surfaces: ["menu", "palette", "simple"],
    simple: true,
    simpleLabel: "自動剪掉贅字",
    simpleHint: "找出嗯、呃、重講並剪掉；逐字稿劃線＝已剪，雙擊可還原",
    simpleOrder: 1,
    keywords: ["analyze", "transcribe"],
    enabled: needsNotAnalyzing,
    run: () => A.recognize(),
  },
  { id: "music.opening", title: "加開頭配樂", group: "edit", section: "聲音", icon: Music, surfaces: ["menu", "palette", "toolbar"], keywords: ["music", "opening", "intro", "片頭", "音樂"], checked: () => !!cueNow("opening"), enabled: () => needsCue(), run: () => addCue("opening") },
  { id: "music.break", title: "加中場配樂", group: "edit", section: "聲音", icon: Music4, surfaces: ["menu", "palette", "toolbar"], keywords: ["music", "break", "大哉問", "音樂"], checked: () => !!cueNow("break"), enabled: () => needsCue(), run: () => addCue("break") },
  {
    id: "ai.music.introOutro",
    title: "加片頭 / 片尾音樂",
    group: "edit",
    section: "聲音",
    icon: Music,
    surfaces: ["menu", "palette", "simple"],
    simple: true,
    simpleLabel: "加片頭 / 片尾音樂",
    simpleHint: "選一個音樂檔，放到開頭或結尾，會自動在講話時變小聲",
    simpleOrder: 6,
    keywords: ["intro", "outro", "music", "bgm"],
    enabled: needsMedia,
    run: () => openDialog("introOutro"),
  },

  // ---- 說明 ----
  {
    id: "help.palette",
    title: "搜尋指令",
    group: "help",
    section: "說明",
    icon: Search,
    shortcuts: ["Ctrl+K", "Ctrl+Shift+P"],
    global: true,
    keywords: ["palette", "command"],
    enabled: () => OK,
    run: () => {
      const d = useDialogs.getState();
      if (d.isOpen("palette")) d.close("palette");
      else d.open("palette");
    },
  },
  { id: "help.guide", title: "新手教學", group: "help", section: "說明", icon: GraduationCap, keywords: ["tutorial", "guide", "onboarding", "教學"], enabled: () => OK, run: () => openGuide() },
  { id: "help.practice", title: "練習快捷鍵", group: "help", section: "說明", icon: Dumbbell, keywords: ["practice", "shortcuts", "練習", "練習場"], enabled: () => OK, run: () => openPractice() },
  { id: "help.shortcuts", title: "快捷鍵", group: "help", section: "說明", icon: Keyboard, shortcuts: ["F1", "Shift+/"], global: true, enabled: () => OK, run: () => openDialog("shortcuts") },
  { id: "help.report", title: "回報問題…", group: "help", section: "說明", icon: Bug, keywords: ["bug", "issue", "report", "feedback"], enabled: () => OK, run: () => openDialog("report") },
  { id: "help.fix", title: "自己修 Bug…", group: "help", section: "說明", icon: Wrench, keywords: ["bug", "fix", "github", "pull request", "PR"], enabled: () => OK, run: () => openDialog("fixBug") },
  { id: "help.about", title: "關於", group: "help", section: "說明", icon: Info, enabled: () => OK, run: () => openDialog("about") },
];
