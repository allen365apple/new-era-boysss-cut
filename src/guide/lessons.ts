// 最後更新：2027-01-02 20:21（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：放錄音之前先問剪過了沒，剪過的從時間軸檔開始；配樂那課講明音樂已經內建
import { AudioLines, Bot, Captions, Keyboard, LifeBuoy, ListChecks, ListOrdered, Mic, Music, PanelsTopLeft, Scissors, SlidersHorizontal, TextSelect, type LucideIcon } from "lucide-react";
import { REPORT_SAY } from "../assistant/starters";
import { command, runCommand } from "../commands/registry";
import { formatShortcut } from "../commands/shortcut";
import { shuttle } from "../commands/appActions";
import { seek, pause, isPlaying } from "../engine/player";
import { t } from "../i18n";
import { useChat } from "../store/chat";
import { useCuePlace } from "../store/cuePlace";
import { openDialog, useDialogs, type DialogId } from "../store/dialogs";
import { docked, useDock, type PanelId } from "../store/dock";
import { useEdits, type Patch } from "../store/edits";
import { useIntake } from "../store/intake";
import { useJobs } from "../store/jobs";
import { outlineOf } from "../store/outline";
import { usePlayback } from "../store/playback";
import { useProject } from "../store/project";
import { agentBackend, aiState, useSettings } from "../store/settings";
import { useSound } from "../store/sound";
import { useSoundPanel } from "../store/soundPanel";
import { useTimeline } from "../store/timeline";
import { useTranscript } from "../store/transcript";
import { TEXT_GAP, TEXT_SIZE, useUi } from "../store/ui";
import { addXfadeAt, applyDraft, cutRanges, setSection, setXfade, trimToPlayhead } from "../timeline/actions";
import { timelineOf } from "../tracks/current";
import { endOf, type CueKind } from "../tracks/model";
import { cueOf } from "../tracks/cues";
import { cancelPlace } from "../timeline/cueActions";
import { setLap } from "../tracks/ops";
import { ExportIcon } from "../ui/actionIcons";
import { XfadeIcon } from "../ui/icons";
import { sourceMs } from "../tracks/current";
import { useDrill, type Drill } from "./drill";
import { practiceMedia } from "./practice";
import { useGuide, type Road } from "./progress";
import type { Box, Side } from "./place";
import { glide, press, wait } from "./show";
import { isSoundcheck } from "./material";
import { paceText } from "../transcript/pace";
import { byText, clipBox, el, jointBox, laps, main, onTrack } from "./where";

type Spot = Element | Box | null;

/** 進這一步的時候是什麼樣子，做到了沒跟它比。 */
export interface Base {
  /** 復原清單那時候最上面的那一筆。 */
  top: Patch | undefined;
  /** 準備好的時候有幾筆（enter 自己剪的也算進去）。 */
  len: number;
  at: number;
  note: unknown;
}

export interface Step {
  id: string;
  title: string;
  /** 一句話。⟦ ⟧ 裡的畫成按鍵。 */
  text?: string;
  /** 亮起來的那一個。 */
  at: () => Spot;
  /** 第二個亮起來的（拖到哪裡）。 */
  also?: () => Spot;
  /** 卡片靠著誰，沒有就是 at。 */
  by?: () => Spot;
  side?: Side;
  /** 進這一步先準備好。回傳的東西之後給 done 比。rep：同一步第幾次（從 0 算）。 */
  enter?: (rep: number) => unknown;
  done: (b: Base, rep: number) => boolean;
  /** 練快捷鍵：卡片上畫大鍵帽，要用鍵盤按、按好幾次。 */
  drill?: Drill;
  /** 看完按一下就好的那種：按鈕上的字。 */
  next?: string;
  /** 機器在做，等它。 */
  busy?: () => { title?: string; text: string; pct: number | null } | null;
  /** 做一次給他看。做完會自己退回去。 */
  demo?: () => Promise<void>;
  /** demo 動到的不是剪輯的話，怎麼退。 */
  back?: (rep: number) => void;
  /** 卡片裡畫一張示範用的回報卡片（按不動，不會送出）。 */
  sample?: boolean;
  /** 幾條路選一條：卡片上一條一顆按鈕。 */
  choices?: { id: string; label: string; go: () => void }[];
  /** 可以只跳過這一步。 */
  skip?: boolean;
  /** 剪到一半的地方：可以把教學收起來慢慢剪。 */
  slow?: boolean;
}

export interface Lesson {
  id: string;
  road: Road;
  icon: LucideIcon;
  name: () => string;
  /** 照現在的狀態決定在第幾步（關掉重開、跳著做都對得上）；不是的話一步一步來。 */
  live?: boolean;
  /** 現在的程式做得到嗎；做不到就整課不出現。 */
  can?: () => boolean;
  /** 來之前就做好了。 */
  already?: () => boolean;
  start?: () => void;
  /** 這一課做完先停下來給總整理，不直接接下一課。 */
  end?: boolean;
  steps: () => Step[];
}

// ---- 現在的狀態 ----

const id = () => useProject.getState().activeMediaId;
const aiReady = () => aiState(agentBackend(), useSettings.getState()) === "ready";
const transcript = () => (id() ? useTranscript.getState().byMedia[id()!] : undefined);
const outline = () => (id() ? outlineOf(id()!) : null);
const tuned = () => !!id() && !!useEdits.getState().sounds[id()!];
const job = (kind: string) => useJobs.getState().jobs.filter((j) => j.kind === kind && j.mediaId === id()).pop();
const working = (kind: string) => {
  const j = job(kind);
  return j && (j.status === "running" || j.status === "queued") ? j : null;
};
/** 時間軸上有沒有放好的開頭／中場配樂（show-music 那兩顆按鈕會做記號）。 */
const cue = (kind: CueKind) => !!id() && !!cueOf(timelineOf(id()!), kind);
const takes = () => el("[data-testid=media]")?.dataset;

// ---- 看他做了什麼 ----

const past = () => useEdits.getState().past;
/** 進這一步之後新做的那幾筆。 */
const since = (b: Base): Patch[] => past().slice(b.top ? past().lastIndexOf(b.top) + 1 : 0);
const clips = (x: Patch["before"]) => x.timeline?.tracks[0].clips ?? [];
/** 進這一步之後剪過東西了。 */
const cutIn = (b: Base) => since(b).some((p) => p.before.timeline !== p.after.timeline);
/** 剪掉的是片段的頭還是尾。 */
const trimmed = (b: Base, end: "head" | "tail") =>
  since(b).some((p) => clips(p.before).some((c) => clips(p.after).some((x) => x.id === c.id && (end === "head" ? x.inMs > c.inMs + 20 : x.outMs < c.outMs - 20))));
const key = (cmd: string, n = 0) => `⟦${formatShortcut(command(cmd)?.shortcuts?.[n] ?? "")}⟧`;
/** 鍵盤上印的是 Delete，不是 ⌦；兩顆刪除鍵按哪顆都行。 */
const DEL = "⟦Delete⟧";
const shortcut = (cmd: string) => command(cmd)?.shortcuts?.[0] ?? "";
const keyName = (cmd: string, n = 0) => formatShortcut(command(cmd)?.shortcuts?.[n] ?? "");

/** 播放線放到第 i 段的幾分之幾。 */
function park(i: number, at: number): void {
  const c = main()?.clips[i];
  if (isPlaying()) pause();
  if (c) seek(c.startMs + (endOf(c) - c.startMs) * at);
}
/** 播放線底下那一段，到播放線為止（或播放線之後）。就是等一下會不見的地方。 */
function going(side: "before" | "after"): Box | null {
  const at = usePlayback.getState().outMs;
  const c = main()?.clips.find((x) => x.startMs <= at && endOf(x) > at);
  return c ? (side === "before" ? onTrack(c.startMs, at) : onTrack(at, endOf(c))) : null;
}
const stop = () => {
  if (usePlayback.getState().shuttle.dir) shuttle("K", { slow: false });
  else pause();
};

const raise = (p: PanelId) => useDock.getState().raise(p);
const handle = (p: PanelId) => el(`[data-dock-handle="${p}"]`) ?? el(`[data-dock-tab="${p}"]`);

// ---- 帶我做第一集 ----

const FIRST: Lesson[] = [
  {
    id: "ai",
    road: "first",
    icon: Bot,
    name: () => t("接 AI"),
    live: true,
    already: aiReady,
    steps: () => [
      { id: "ai.open", title: t("先接上 AI"), text: t("分章節、找哪裡可以剪，都靠它。"), at: () => el("[data-testid=ai-toggle]"), side: "bottom", done: () => useUi.getState().aiOpen || aiReady() },
      { id: "ai.menu", title: t("用你自己的帳號"), text: t("Claude、ChatGPT、Gemini，有哪個就接哪個。"), at: () => el("[data-testid=ai-connect]") ?? el("[data-testid=ai-picker]"), by: () => el('[data-panel="ai"]'), side: "left", done: () => useUi.getState().aiMenu || aiReady() },
      { id: "ai.login", title: t("選一個，照畫面登入"), text: t("登入好了會自己往下。"), at: () => null, by: () => el("[data-testid=ai-picker-menu]"), side: "left", done: aiReady },
    ],
  },
  {
    id: "record",
    road: "first",
    icon: Mic,
    name: () => t("放錄音"),
    live: true,
    start: () => {
      useUi.getState().setAiOpen(false);
      way = null;
    },
    steps: () => [
      {
        id: "record.ask",
        title: t("這集剪過了嗎？"),
        at: () => null,
        by: () => el("[data-testid=timeline-empty] [data-zone=voice]"),
        side: "top",
        choices: [
          { id: "raw", label: t("只有錄音檔，還沒剪"), go: () => void (way = "raw") },
          {
            id: "cut",
            label: t("在 DaVinci 或別的軟體剪了一些"),
            go: () => {
              way = "cut";
              openDialog("importTimeline", {});
            },
          },
        ],
        done: () => {
          // 自己把時間軸檔拖進來的，也算選了那條路
          if (shown("importTimeline")) way = "cut";
          // 匯入的視窗關掉了、什麼都沒放進來：回來再問一次
          if (way === "cut" && !shown("importTimeline") && !placed() && !useIntake.getState().running) way = null;
          return way !== null || !!id() || useIntake.getState().running > 0;
        },
      },
      ...(way === "cut" ? importSteps() : rawSteps()),
    ],
  },
  {
    id: "words",
    road: "first",
    icon: Captions,
    name: () => t("逐字稿"),
    live: true,
    already: () => !!transcript(),
    steps: () => [
      {
        id: "words.run",
        title: t("把聲音變成字"),
        text: t("之後剪字就是剪聲音。全部在你的電腦上做，不會上傳。"),
        at: () => byText('[data-panel="transcript"]', t("載入逐字稿"), t("安裝並辨識"), t("語音辨識"), t("重試"), t("下載並辨識（{size}）", { size: "" }).slice(0, 5)),
        side: "bottom",
        busy: () => {
          const j = working("analyze");
          return j && { title: t("正在聽寫"), text: [paceText(j, useProject.getState().media.find((m) => m.id === j.mediaId)?.probe?.duration_ms), t("等的時候可以先按 {k} 聽。", { k: key("playback.toggle") })].filter(Boolean).join("\n"), pct: j.pct };
        },
        done: () => !!transcript(),
      },
    ],
  },
  {
    id: "chapters",
    road: "first",
    icon: ListOrdered,
    name: () => t("分章節"),
    live: true,
    already: () => !!outline(),
    start: () => {
      useUi.getState().setRailOpen(true);
      raise("chapters");
    },
    steps: () =>
      aiReady() || outline() || working("outline")
        ? [
            { id: "chapters.run", title: t("讓 AI 分章節"), text: t("它讀完整集，幫你分好段、取好名字。"), at: () => byText('[data-panel="chapters"]', t("分析章節"), t("照顏色分析章節")), side: "left", done: () => !!useDialogs.getState().stack.find((d) => d.id === "aiPick") || !!working("outline") || !!outline() },
            { id: "chapters.go", title: t("照預設就好"), text: t("有想交代的再寫，沒有就直接開始。"), at: () => el("[data-testid=ai-pick-start]"), side: "right", done: () => !!working("outline") || !!outline() },
            { id: "chapters.wait", title: t("AI 在讀整集"), at: () => null, by: () => el('[data-panel="chapters"]'), side: "left", busy: () => ({ text: t("大約一分鐘。可以先看逐字稿，不用盯著它。"), pct: null }), done: () => !!outline() },
          ]
        : [{ id: "chapters.ai", title: t("這一步要 AI"), text: t("先接上，或跳過這一步、之後自己塗顏色分。"), at: () => el("[data-testid=ai-toggle]"), side: "bottom", done: aiReady }],
  },
  {
    id: "trim",
    road: "first",
    icon: Scissors,
    name: () => t("剪章節"),
    live: true,
    can: () => !!outline() || !id(),
    steps: () => [
      { id: "trim.len", title: t("每一章多長，看右邊"), text: t("太長的、離題的，就是可以先剪的地方。點一章會跳過去聽。"), at: () => el("[data-block^=part-]")?.parentElement ?? null, side: "left", next: t("知道了"), done: () => false },
      soundcheck()
        ? { id: "trim.cut", title: t("開錄前的試音，按剪刀剪掉"), text: t("整章不要的都這樣剪。剪錯按 {k} 就回來。", { k: key("edit.undo") }), at: soundcheck, by: () => beside('[data-panel="chapters"]', soundcheck()), side: "left", skip: true, done: cutIn }
        : // 第一章就是正片的開場：不圈，照著亮框按會把開場剪掉
          { id: "trim.cut", title: t("整章不要，就按它的剪刀"), text: t("每一章右邊都有一把。剪錯按 {k} 就回來。", { k: key("edit.undo") }), at: () => null, by: () => el('[data-panel="chapters"]'), side: "left", next: t("知道了"), done: cutIn },
    ],
  },
  {
    id: "cut",
    road: "first",
    icon: TextSelect,
    name: () => t("剪字"),
    live: true,
    can: () => !!transcript() || !id(),
    start: () => {
      snipped = heard = nudged = false;
      picked = null;
      old = new Set(past());
      stale = openBar();
    },
    steps: () => [
      {
        id: "cut.pick",
        title: t("框起不要的幾個字"),
        text: t("按住滑過去就好，例如「那個」「然後」。整句也可以。"),
        // 不圈哪幾個字：圈了會以為就是要剪那裡
        at: () => null,
        by: () => el('[data-panel="transcript"]'),
        side: "right",
        done: (b) => snipped || useTimeline.getState().words !== null || cutIn(b),
        demo: frameWords,
        back: () => useTimeline.getState().clearSelection(),
      },
      {
        id: "cut.go",
        title: t("按 {k}，聲音也剪掉了", { k: DEL }),
        text: t("按這把剪刀也可以。"),
        at: () => {
          picked = useTimeline.getState().words?.startMs ?? picked;
          return el("[data-testid=pick-cut]");
        },
        by: () => el("[data-testid=pick-bar]") ?? el('[data-panel="transcript"]'),
        side: "bottom",
        done: (b) => (snipped ||= cutIn(b)),
      },
      ...joinSteps(),
    ],
  },
  {
    id: "sound",
    road: "first",
    icon: SlidersHorizontal,
    name: () => t("聲音"),
    live: true,
    steps: () => [
      { id: "sound.open", title: t("打開聲音"), text: t("整集的音量、雜音都在這裡。"), at: () => el('[data-cmd="view.sound"]'), side: "bottom", done: () => useSoundPanel.getState().sound || tuned() },
      {
        id: "sound.auto",
        title: t("按這顆就好"),
        text: t("下面那些先不用動，它聽完整集會幫你調。"),
        at: () => el("[data-testid=sound-auto]"),
        side: "left",
        enter: () => raise("tools"),
        busy: () => (useSound.getState().step === null ? null : { title: t("正在聽整集"), text: t("雜音變少、每個人差不多大聲。"), pct: null }),
        by: () => (useSound.getState().step === null ? el("[data-testid=sound-auto]") : el("[data-testid=auto-steps]")),
        done: () => tuned() && useSound.getState().step === null,
      },
      { id: "sound.hear", title: t("調好了"), text: t("按 {k} 播放，邊聽邊換「處理前」「處理後」。", { k: key("playback.toggle") }), at: () => byText('[data-panel="tools"]', t("處理前"))?.parentElement ?? null, side: "left", next: t("知道了"), done: () => false },
      // 逐段平衡關著的時候拉不動，就不教這一步
      ...(useProject.getState().leveling || !tuned()
        ? [
            {
              id: "sound.lift",
              title: t("小聲的地方還是太小聲？"),
              text: t("按 {k} 播放，把「小聲拉大」往右拉。", { k: key("playback.toggle") }),
              at: () => el("[data-testid=sound-range]"),
              side: "left" as const,
              // 停在「處理前」的話，拉了聽不出差別
              enter: () => (raise("tools"), useSound.setState({ dry: false })),
              next: t("這樣就好"),
              done: () => false,
            },
          ]
        : []),
    ],
  },
  {
    id: "music",
    road: "first",
    icon: Music,
    name: () => t("配樂"),
    live: true,
    can: () => !!command("music.opening"),
    steps: () => [
      placing("opening") ?? { id: "music.opening", title: t("按「開頭」，加片頭音樂"), text: t("音樂已經內建，按一下就加好，不用自己找檔案。"), at: () => cueButton("opening"), side: "top", skip: true, enter: toFront, done: () => cue("opening") },
      placing("break") ?? { id: "music.break", title: t("按「中場」，加中間的音樂"), text: t("這段也內建好了，會幫你找換話題的地方。"), at: () => cueButton("break"), side: "top", skip: true, enter: toFront, done: () => cue("break") },
    ],
  },
  {
    id: "export",
    road: "first",
    icon: ExportIcon,
    name: () => t("輸出"),
    live: true,
    // 配樂挑到一半就跳過的：預覽收掉
    start: () => {
      cancelPlace();
      exported = false;
    },
    steps: () => [
      { id: "export.open", title: t("剪好了，按輸出"), at: () => el('[data-cmd="file.export"]'), side: "bottom", slow: true, done: () => exported || useDialogs.getState().stack.some((d) => d.id === "render") || !!working("render") },
      { id: "export.go", title: t("照預設就好"), text: t("聲音和字幕會一起存好。"), at: () => el("[data-testid=render-go]"), by: () => el("[data-testid=render-go]") ?? el("[data-testid=render-busy]"), side: "right", busy: () => (working("render") ? { title: t("正在輸出"), text: t("等一下就好。"), pct: working("render")!.pct } : null), done: () => (exported ||= !!el("[data-testid=render-open]")) },
      // 沒有逐字稿就沒有上架那顆按鈕，改指檔案在哪裡
      !el("[data-testid=render-publish]") && el("[data-testid=render-open]")
        ? { id: "export.publish", title: t("檔案在這裡"), text: t("想寫標題和簡介，先做逐字稿，再去上架台。"), at: () => el("[data-testid=render-open]"), side: "bottom", next: t("知道了"), done: closed }
        : { id: "export.publish", title: t("接著去上架台"), text: t("在那裡寫標題、簡介和貼文。"), at: () => el("[data-testid=render-publish]"), side: "bottom", next: t("知道了"), done: closed },
    ],
  },
  {
    id: "help",
    road: "first",
    icon: LifeBuoy,
    name: () => t("遇到問題"),
    live: true,
    start: () => {
      asked = formed = fixing = false;
    },
    steps: helpSteps,
  },
];

// ---- 放錄音：只有錄音檔，或從剪到一半的時間軸檔開始 ----

/** 他說剪過了沒。還沒說是 null。 */
let way: "raw" | "cut" | null = null;
const placed = () => !!id() && !useIntake.getState().running;
const getting = () => (useIntake.getState().running ? { title: t("錄音收到了"), text: t("正在準備，馬上就好。"), pct: null } : null);

/** 視窗裡自己有寫要做什麼，這裡只指下一個要按的。 */
function importSteps(): Step[] {
  const box = el("[data-testid=import-timeline]");
  const by = () => el("[data-testid=import-timeline]")?.closest("[role=dialog]") ?? null;
  const [missing, odd] = [Number(box?.dataset.missing ?? 0), Number(box?.dataset.odd ?? 0)];
  const ready = () => !!el("[data-testid=import-go]");
  return [
    { id: "record.pick", title: t("選你剪到一半的時間軸檔"), text: t("還沒匯出的話，照視窗裡的三步做。"), at: () => el("[data-testid=import-pick]"), by, side: "right", done: () => ready() || placed() || !!getting() },
    missing && el("[data-testid=import-folder]")
      ? { id: "record.bring", title: t("還缺幾個錄音檔"), text: box?.dataset.some === undefined ? t("選它們在的資料夾。換過電腦、放在外接硬碟都沒關係。") : t("選它們在的資料夾。真的找不到，就「先匯入找到的」。"), at: () => el("[data-testid=import-folder]"), by, side: "right", busy: getting, done: placed }
      : odd
        ? { id: "record.bring", title: t("有檔案長度不一樣"), text: t("可能選到別的檔。按「選檔案」換一個，確定是它就「還是匯入」。"), at: () => el("[data-testid=import-file]"), by, side: "right", busy: getting, done: placed }
        : { id: "record.bring", title: t("錄音都找到了，按匯入"), text: t("帶得過來、帶不過來的都列在這裡。"), at: () => el("[data-testid=import-go]"), by, side: "right", busy: getting, done: placed },
  ];
}

function rawSteps(): Step[] {
  return [
    {
      id: "record.add",
      title: t("把錄音拖進來"),
      text: t("也可以點一下選檔。分成好幾段錄的，一起選，會接成一個。"),
      at: () => el("[data-testid=timeline-empty] [data-zone=voice] > *") ?? el("[data-testid=timeline-empty] [data-zone=voice]"),
      side: "top",
      // 已經放進來、還在處理：不要再叫他拖一次
      busy: getting,
      done: placed,
    },
    {
      id: "record.more",
      title: takes()?.takes === "missing" ? t("好像少了幾段") : t("同一場還有別段嗎？"),
      text: takes()?.takes === "missing" ? t("從這裡把少的那幾段加進來，會接在對的位置。") : t("有就從這裡加，會自動接在後面。"),
      at: () => el("[data-testid=add-take]"),
      side: "right",
      next: t("沒有了"),
      // 沒有這顆按鈕、或已經接好幾段了，就不用問
      done: () => !el("[data-testid=add-take]") || (takes()?.takes === "joined" && takes()?.busy === undefined),
    },
  ];
}

// ---- 遇到問題 ----

/** 選過「回報 Bug」了、打開過回報視窗了、打開過「自己修 Bug」了。之後關掉也不倒退。 */
let asked = false;
let formed = false;
let fixing = false;
const draft = () => (id() ? (useChat.getState().drafts[id()!] ?? "") : "");
const chose = () => (asked ||= draft().includes(t(REPORT_SAY)));
const shown = (d: DialogId) => useDialogs.getState().isOpen(d);
/** ☰ → 說明 裡的某一項：選單開到哪，就亮哪。 */
const inHelp = (cmd: string) => el(`[data-cmd="${cmd}"]`) ?? byText("[role=menu]", t("說明")) ?? el("[data-testid=menubar]");

/**
 * 先教回報，再教自己修。接了 AI 的從常用指令，沒接的從「說明」選單。
 * 都停在送出之前：這一課裡就算按了送出，report/send.ts 也會擋下來。
 */
function helpSteps(): Step[] {
  // 沒有開錄音的時候，AI 窗格裡沒有常用指令
  const ai = aiReady() && !!id();
  const report: Step[] = ai
    ? [
        { id: "help.open", title: t("遇到問題，跟 AI 說"), text: t("哪裡壞了、怪怪的，都可以。"), at: () => el("[data-testid=ai-toggle]"), side: "bottom", done: () => chose() || useUi.getState().aiOpen },
        { id: "help.cmds", title: t("打開「常用指令」"), at: () => el("[data-testid=ai-commands]"), side: "left", done: () => chose() || !!el('[data-cmd="ai.report"]') },
        { id: "help.pick", title: t("選「回報 Bug」"), at: () => el('[data-cmd="ai.report"]'), side: "left", done: chose },
        { id: "help.report", title: t("寫一句，它會整理成這樣"), text: t("你看過、按「送出」才會送。送出後是公開的，誰都看得到。這次先不用送。"), at: () => el("[data-ai-box]"), side: "left", sample: true, next: t("知道了"), done: () => false },
      ]
    : [
        { id: "help.menu", title: t("遇到問題就回報"), text: t("☰ → 說明 →「回報問題…」"), at: () => inHelp("help.report"), side: el("[role=menu]") ? "right" : "bottom", done: () => (formed ||= shown("report")) },
        { id: "help.report", title: t("寫一句發生什麼事"), text: t("按「送出」才會送。送出後是公開的，誰都看得到。這次先不用送。"), at: () => el("[data-testid=report-title]"), by: () => el("[data-testid=report-title]")?.closest("[role=dialog]") ?? null, side: "right", next: t("知道了"), done: () => formed && !shown("report") },
      ];
  const fix: Step = {
    id: "help.fix",
    title: t("想自己修，也可以"),
    text: ai ? t("再打開「常用指令」，選「自己修 Bug」。不想就跳過。") : t("☰ → 說明 →「自己修 Bug…」。不想就跳過。"),
    at: () => (ai ? (el('[data-cmd="ai.fix"]') ?? el("[data-testid=ai-commands]") ?? el("[data-testid=ai-toggle]")) : inHelp("help.fix")),
    side: ai ? "left" : el("[role=menu]") ? "right" : "bottom",
    skip: true,
    enter: () => {
      // 練習留下來的收乾淨：回報視窗關掉，輸入框裡沒改過的那一段拿掉
      useDialogs.getState().close("report");
      const say = t(REPORT_SAY);
      if (id() && draft().endsWith(say)) useChat.getState().setDraft(id()!, draft().slice(0, -say.length).trimEnd());
    },
    done: () => (fixing ||= shown("fixBug")),
  };
  const copy: Step = { id: "help.copy", title: t("整段複製，貼給你的 AI"), text: t("貼到 Claude Code 或 Codex。修好你試過，它才會送出去。"), at: () => el("[data-testid=fix-copy]"), by: () => el("[data-testid=fix-copy]")?.closest("[role=dialog]") ?? null, side: "right", next: t("完成"), done: () => fixing && !shown("fixBug") };
  return useGuide.getState().acks.includes("help.fix") && !fixing ? [...report, fix] : [...report, fix, copy];
}

/** 第一章是開錄前的試音：它的剪刀。是正片的開場就沒有。 */
const soundcheck = () => {
  const p = outline()?.parts[0];
  return p && isSoundcheck(p.title) ? byLabel(`[data-block="part-${p.from}"]:not([data-gone])`, t("剪掉整段"), t("剪掉")) : null;
};
/** 這次輸出成功過了；之後把視窗關掉、或按了「去上架」，就是做完，不要倒退回「按輸出」。 */
let exported = false;
const closed = () => exported && !el("[data-testid=render-open]");
/** 這一課剪過字了；按復原放回來也算學會，不用重來。 */
let snipped = false;
/** 按過播放聽接點了、按過小箭頭了。 */
let heard = false;
let nudged = false;
/** 開始之前就有的：再做一次的時候，上次挪過的、上次點開的都不算。 */
let old = new Set<Patch>();
let stale: string | null = null;
/** 剛剛框的那幾個字從哪裡開始（錄音上的毫秒）。 */
let picked: number | null = null;
/** 逐字稿裡現在看得到的，捲到外面的不算。 */
const onPage = (q: string): HTMLElement[] => {
  const box = el("[data-testid=transcript]")?.getBoundingClientRect();
  if (!box) return [];
  return [...document.querySelectorAll<HTMLElement>(`[data-testid=transcript] ${q}`)].filter((x) => {
    const r = x.getBoundingClientRect();
    return r.width > 0 && r.top >= box.top && r.bottom <= box.bottom;
  });
};
/** 剛剛剪掉的那幾個字收成的記號。 */
const struck = (): HTMLElement | null => {
  const words = transcript()?.words ?? [];
  const marks = onPage("[data-cut]");
  return marks.filter((x) => (words[Number(x.dataset.cut)]?.startMs ?? 0) <= (picked ?? Infinity)).pop() ?? marks[0] ?? null;
};
/** 記號點開之後，下面那一列：聽接點、小箭頭、放回來。 */
const bar = () => onPage("[data-cutbar]")[0] ?? null;
const openBar = () => document.querySelector<HTMLElement>("[data-testid=transcript] [data-cutbar]")?.dataset.cutbar ?? null;
const barOpen = () => {
  const now = openBar();
  // 上次那一列收起來過了：之後再點開就是這次點的
  if (now !== stale) stale = null;
  return now !== null && now !== stale;
};
/** 從第一個小箭頭到最後一個。 */
const arrows = (): Box | null => {
  const all = [...(bar()?.querySelectorAll("[data-nudge]") ?? [])].map((x) => x.getBoundingClientRect());
  return all.length ? { left: all[0].left, top: all[0].top, width: all[all.length - 1].right - all[0].left, height: all[0].height } : null;
};

/** 剪完之後：點開記號，聽接得順不順，再用小箭頭挪一下。 */
function joinSteps(): Step[] {
  const mark = struck();
  const inside = t("點開它，可以聽、可以挪，也能放回來。");
  const passed = useGuide.getState().acks.includes("cut.open");
  // 剛剪的捲到外面去了、又放回來了：沒有東西可以點，講一聲就好，不要卡在這裡
  if (snipped && !passed && !nudged && !mark && !barOpen()) return [{ id: "cut.back", title: t("剪掉的字會收成「⋯」"), text: inside, at: () => null, by: () => el('[data-panel="transcript"]'), side: "right", next: t("知道了"), done: () => false }];
  const open: Step = {
    id: "cut.open",
    // 剪掉一整句的，記號上寫的是那一句的開頭，不是「⋯」
    title: !mark || mark.textContent === "⋯" ? t("剪掉的字收進「⋯」了") : t("劃掉的字就是剪掉的"),
    text: inside,
    at: struck,
    by: () => struck() ?? el('[data-panel="transcript"]'),
    side: "bottom",
    skip: true,
    done: () => nudged || barOpen(),
  };
  // 沒點開就跳過的，裡面的也不用教
  return passed && !nudged && !barOpen() ? [open] : [open, nudgeStep()];
}

function nudgeStep(): Step {
  const row = bar();
  const step = {
    id: "cut.nudge",
    by: () => bar() ?? el('[data-panel="transcript"]'),
    side: "bottom" as const,
    // 一定要真的按過小箭頭；按過了再讓他自己說好了，想多按幾下也可以
    done: () => {
      heard ||= usePlayback.getState().preview !== null;
      nudged ||= past().some((p) => !old.has(p) && p.merge?.startsWith("nudge:"));
      return false;
    },
  };
  const hear = () => bar()?.querySelector("[data-hear]") ?? null;
  if (nudged) return { ...step, title: t("挪好了，就是這樣"), text: t("每按一下都會再播一次。不滿意按 {k} 就回來。", { k: key("edit.undo") }), at: arrows, next: t("知道了") };
  // 前後兩段沒有直接連著的接點（seam.ts）沒有小箭頭
  if (row && !row.querySelector("[data-nudge]")) return { ...step, title: t("聽聽看接得順不順"), text: t("按播放聽。這個接點不能挪，其他的點開會有小箭頭。"), at: hear, next: t("知道了") };
  if (!heard) return { ...step, title: t("聽聽看接得順不順"), text: t("按播放，會播前後各兩秒。"), at: hear, skip: true };
  return { ...step, title: t("切到字了，就挪一點"), text: t("按一下小箭頭試試：往左是早一點，往右是晚一點。"), at: arrows, skip: true };
}

/** 示範：小手從一個字滑到後面幾個字，框起來。 */
async function frameWords(): Promise<void> {
  const words = transcript()?.words ?? [];
  const seen = onPage("[data-wid]:not(.word-chip--cut)").filter((x) => words[Number(x.dataset.wid)]);
  const top = (x: HTMLElement) => Math.round(x.getBoundingClientRect().top);
  // 從中間開始找同一行、連著的三個字
  const from = [...seen.keys()].slice(Math.floor(seen.length / 3)).concat([...seen.keys()]);
  const i = from.find((n) => [1, 2].every((k) => seen[n + k] && top(seen[n + k]) === top(seen[n]) && Number(seen[n + k].dataset.wid) === Number(seen[n].dataset.wid) + k));
  if (i === undefined) return;
  const three = seen.slice(i, i + 3);
  const at = three.map((x) => words[Number(x.dataset.wid)]);
  const box = (x: HTMLElement) => x.getBoundingClientRect();
  await Promise.all([
    glide(box(three[0]), box(three[2])),
    (async () => {
      await wait(600);
      for (const w of at) {
        useTimeline.getState().setWords({ startMs: at[0].startMs, endMs: w.endMs });
        await wait(300);
      }
    })(),
  ]);
}

/** 配樂放在播放線那裡：前面幾課播放線早就移走了，先回最前面，讓它自己找位置。 */
const toFront = () => seek(0);
/** 配樂的按鈕；時間軸太窄的時候收在「更多」裡。 */
const cueButton = (kind: CueKind) => el(`[data-testid=transport] [data-cmd="music.${kind}"]`) ?? el("[data-testid=transport-more]");
/** 音樂先畫在時間軸上讓他看：等他換位置、放下。 */
const placing = (kind: CueKind): Step | null =>
  useCuePlace.getState().now?.kind === kind
    ? { id: `music.${kind}.place`, title: t("放這裡可以嗎？"), text: t("左右箭頭換位置，好了按 ⟦Enter⟧。"), at: () => el("[data-testid=cue-ok]"), side: "top", done: () => false }
    : null;

/** 靠在整個面板旁邊，高度對著裡面那一個：卡片才不會蓋住同一個面板裡的東西。 */
function beside(panel: string, x: Element | null): Box | null {
  const [p, r] = [el(panel)?.getBoundingClientRect(), x?.getBoundingClientRect()];
  return p && r ? { left: p.left, top: r.top, width: p.width, height: r.height } : null;
}

/** 一列裡寫著這個名字（提示）的按鈕。 */
function byLabel(row: string, ...names: string[]): HTMLElement | null {
  for (const r of document.querySelectorAll<HTMLElement>(row)) {
    const b = [...r.querySelectorAll<HTMLElement>("button")].find((x) => names.includes((x.getAttribute("aria-label") ?? "").split("\n")[0]) && x.getBoundingClientRect().width > 0);
    if (b) return b;
  }
  return null;
}

// ---- 練習場 ----

/** 示範聲音裡的幾個字：第三句開頭。 */
const fewWords = () => {
  const w = transcript()?.sentences[2]?.wordIds.slice(0, 3).map((i) => transcript()!.words[i]);
  return w?.length ? { startMs: w[0].startMs, endMs: w[w.length - 1].endMs } : null;
};

const mine = () => practiceMedia() ?? "";
const sections = () => useEdits.getState().sections[mine()] ?? [];
const strip = (i: number) => el(`[data-section="${sections()[i]?.id}"]`);
const tag = () => el("[data-testid=chapter-strip] [role=dialog]");
/** 改章節的小視窗沒開著就打開（跳過前一步的時候）。 */
const openTag = () => {
  if (!tag()) useTimeline.getState().setNaming(sections()[1]?.id ?? null);
};
const layoutKey = () => {
  const { areas, floating } = useDock.getState().layout;
  return JSON.stringify([areas, floating]);
};
const stacked = () => useDock.getState().layout.groups.some((g) => g.includes("chapters"));

/** 靠著整條時間軸，不指哪一塊。 */
const onLine = { at: () => null, by: () => el("[data-testid=timeline-panel]"), side: "top" } as const;
const last = () => Math.max(1, (main()?.clips.length ?? 2) - 1);
const rewind = (at: number) => {
  stop();
  seek((useProject.getState().media.find((m) => m.id === mine())?.probe?.duration_ms ?? 0) * at);
};
/** 要按的那幾個鍵。練習和複習用同一套，差在複習先不給看是哪個鍵。 */
const KEYS = {
  play: () => ({
    title: useDrill.getState().rep ? t("再按一次，停下來") : t("播放"),
    text: t("最常用的一顆，播放和停都是它。"),
    at: () => el('[data-testid="play"]') ?? el('[data-testid="transport-play"]'),
    side: "top" as const,
    drill: { key: shortcut("playback.toggle"), times: 2 },
    done: (_: Base, rep: number) => usePlayback.getState().playing === (rep === 0),
    demo: async () => {
      await press(keyName("playback.toggle"));
      await runCommand("playback.toggle");
    },
    back: (rep: number) => {
      if (usePlayback.getState().playing !== (rep === 1)) void runCommand("playback.toggle");
    },
  }),
  fast: () => ({
    ...onLine,
    title: t("連按三下，快轉到兩倍"),
    text: t("邊快轉邊找要剪的地方，不用整集聽完。"),
    drill: { key: "L", times: 1, taps: { of: 3, now: () => (usePlayback.getState().shuttle.dir > 0 ? Math.min(3, Math.round((usePlayback.getState().shuttle.rate - 1) * 2) + 1) : 0) } },
    enter: () => rewind(0),
    done: () => usePlayback.getState().shuttle.dir > 0 && usePlayback.getState().shuttle.rate >= 2,
    demo: async () => {
      for (let i = 0; i < 4 && usePlayback.getState().shuttle.rate < 2; i++) {
        await press("L");
        shuttle("L", { slow: false });
      }
      await wait(900);
    },
    back: stop,
  }),
  stop: () => ({
    ...onLine,
    // 停過一次之後會自己再播，讓他再停一次：講清楚，不然會以為剛剛沒停成
    title: useDrill.getState().rep ? t("又開始播了，再停一次") : t("停下來"),
    text: t("⟦J⟧ 往回、⟦K⟧ 停、⟦L⟧ 往前，三顆排在一起。"),
    drill: { key: "K", or: [] as string[], times: 2 },
    enter: () => {
      if (usePlayback.getState().playing || usePlayback.getState().shuttle.dir) return;
      rewind(0.1);
      shuttle("L", { slow: false });
    },
    done: () => !usePlayback.getState().playing && !usePlayback.getState().shuttle.dir,
    demo: async () => {
      await press("K");
      stop();
    },
  }),
  reverse: () => ({
    ...onLine,
    title: t("往回聽"),
    text: t("聽過頭了就往回，不用拿滑鼠。"),
    drill: { key: "J", times: 2 },
    enter: () => rewind(0.6),
    done: () => usePlayback.getState().shuttle.dir < 0,
    demo: async () => {
      await press("J");
      shuttle("J", { slow: false });
      await wait(900);
    },
    back: stop,
  }),
  blade: () => ({
    title: t("切一刀"),
    text: t("切在播放線那裡，一段變兩段。"),
    at: () => {
      const ms = usePlayback.getState().outMs;
      const b = onTrack(ms, ms);
      return b && { ...b, left: b.left - 10, width: 20 };
    },
    side: "top" as const,
    drill: { key: shortcut("edit.blade"), times: 2 },
    // 第一刀之後後面的段數都加一
    enter: (rep: number) => park(Math.min(1 + rep * 2, last()), 0.4),
    done: (b: Base) => since(b).some((p) => clips(p.after).length > clips(p.before).length),
    demo: async () => {
      await press(keyName("edit.blade"));
      await runCommand("edit.blade");
    },
  }),
  head: () => ({
    title: t("剪掉前面"),
    text: t("亮著的這塊會不見：播放線往前，到上一刀為止。"),
    at: () => going("before"),
    side: "top" as const,
    drill: { key: shortcut("edit.trimStart"), times: 2 },
    enter: (rep: number) => park(Math.min(2 + rep, last()), 0.5),
    done: (b: Base) => trimmed(b, "head"),
    demo: async () => {
      await press(keyName("edit.trimStart"));
      trimToPlayhead("before");
    },
  }),
  tail: () => ({
    title: t("剪掉後面"),
    text: t("換另一邊：播放線往後，到下一刀為止。"),
    at: () => going("after"),
    side: "top" as const,
    drill: { key: shortcut("edit.trimEnd"), times: 2 },
    enter: (rep: number) => park(Math.max(0, last() - 1 - rep), 0.5),
    done: (b: Base) => trimmed(b, "tail"),
    demo: async () => {
      await press(keyName("edit.trimEnd"));
      trimToPlayhead("after");
    },
  }),
  undo: () => ({
    ...onLine,
    title: t("復原，剛剛剪的回來了"),
    text: t("剪錯都救得回來，原本的錄音不會動到。"),
    drill: { key: shortcut("edit.undo"), times: 2 },
    enter: () => {
      // 前面都跳過的話還沒有東西可以復原：先剪一下給他救
      if (!past().length) {
        park(1, 0.5);
        trimToPlayhead("before");
      }
      return useEdits.getState().future.length;
    },
    done: (b: Base) => useEdits.getState().future.length > (b.note as number),
    demo: async () => {
      await press(keyName("edit.undo"));
      await runCommand("edit.undo");
    },
    back: () => useEdits.getState().redo(),
  }),
};
/** 複習：只講要做什麼，不講按哪個鍵。停下來按空白鍵也對。 */
const quiz = (k: keyof typeof KEYS, title: string, or: string[] = []): Step => {
  const { demo: _demo, drill, ...x } = KEYS[k]();
  return { ...x, id: `review.${k}`, title, text: t("還記得按哪個鍵嗎？"), drill: { ...drill, or, times: 1, quiz: true } };
};

const PRACTICE: Lesson[] = [
  {
    id: "keys",
    road: "practice",
    icon: Keyboard,
    name: () => t("快捷鍵"),
    steps: () => (["play", "fast", "stop", "reverse", "blade", "head", "tail", "undo"] as const).map((k): Step => ({ id: `keys.${k}`, ...KEYS[k]() })),
  },
  {
    id: "review",
    road: "practice",
    icon: ListChecks,
    name: () => t("小複習"),
    end: true,
    steps: () => [
      quiz("blade", t("切一刀")),
      quiz("undo", t("切錯了，復原")),
      quiz("fast", t("快轉到兩倍")),
      quiz("stop", t("停下來"), [shortcut("playback.toggle")]),
      quiz("tail", t("剪掉後面")),
      quiz("head", t("剪掉前面")),
    ],
  },
  {
    id: "names",
    road: "practice",
    icon: ListOrdered,
    name: () => t("章節名稱和顏色"),
    steps: () => [
      { id: "names.open", title: t("點一下章節"), text: t("時間軸上面這一條，一格就是一章。"), at: () => strip(1), side: "top", enter: () => useTimeline.getState().setNaming(null), done: () => !!tag(), demo: async () => useTimeline.getState().setNaming(sections()[1]?.id ?? null), back: () => useTimeline.getState().setNaming(null) },
      {
        id: "names.color",
        title: t("換一個顏色"),
        text: t("同一章在時間軸、逐字稿和清單都是這個顏色。"),
        at: () => tag()?.querySelector(".grid") ?? strip(1),
        side: "left",
        enter: () => {
          openTag();
          return sections().map((s) => s.color).join();
        },
        done: (b) => sections().map((s) => s.color).join() !== b.note,
        demo: async () => {
          useTimeline.getState().setNaming(sections()[1]?.id ?? null);
          await wait(500);
          tag()?.querySelectorAll<HTMLElement>(".grid button")[6]?.click();
        },
      },
      {
        id: "names.title",
        title: t("打上名字，按 ⟦Enter⟧"),
        text: t("這個名字之後會變成節目的章節。"),
        at: () => tag()?.querySelector("input") ?? strip(1),
        side: "left",
        enter: () => {
          openTag();
          return sections().map((s) => s.title).join("\n");
        },
        done: (b) => sections().map((s) => s.title).join("\n") !== b.note,
        demo: async () => {
          const s = sections()[1];
          if (!s) return;
          useTimeline.getState().setNaming(null);
          await press("Enter");
          setSection(mine(), [s.id], { title: t("好聽的名字") });
        },
      },
    ],
  },
  {
    id: "fade",
    road: "practice",
    icon: XfadeIcon,
    name: () => t("交叉淡化"),
    steps: () => [
      {
        id: "fade.drag",
        title: t("把圖示拖到兩段中間"),
        text: t("前一段慢慢變小、後一段慢慢變大，接起來就不會突然跳。"),
        at: () => el('[data-cmd="edit.xfade"]'),
        also: () => jointBox(1),
        side: "top",
        done: (b) => since(b).some((p) => p.label === "加上交叉淡化"),
        demo: async () => {
          const [a, z] = [el('[data-cmd="edit.xfade"]')?.getBoundingClientRect(), jointBox(1)];
          if (a && z) await glide(a, z);
          addXfadeAt(main()?.clips[1]?.id ?? "");
        },
      },
      {
        id: "fade.long",
        title: t("抓著邊邊，拉長一點"),
        text: t("拉愈長，換得愈慢。不要了就點它，按 {k}。", { k: DEL }),
        at: () => jointBox(1, 20),
        side: "top",
        enter: () => {
          // 放大到淡化的地方，邊邊才抓得到
          const c = main()?.clips[1];
          // 上一步跳過的話這裡還沒有淡化可以拉
          if (c) addXfadeAt(c.id);
          const s = useTimeline.getState();
          if (c && s.pxPerSec === null) s.zoomBy(8, undefined);
          if (c) useTimeline.getState().setViewStart(Math.max(0, c.startMs - ((useTimeline.getState().viewWidth / 2) * 1000) / (useTimeline.getState().pxPerSec ?? 20)));
        },
        done: (b) => since(b).some((p) => p.label === "交叉淡化"),
        demo: async () => {
          const c = main()?.clips[1];
          const z = jointBox(1, 20);
          if (!c || !z) return;
          await glide({ ...z, left: z.left + z.width - 4, width: 4 }, { ...z, left: z.left + z.width + 50, width: 4 });
          const lap = laps().find((x) => x.i === 1);
          if (lap) applyDraft("交叉淡化", timelineOf(mine()), setLap(timelineOf(mine()), c.id, 1200, sourceMs), false);
          else setXfade(c.id, 1200);
        },
      },
      {
        id: "fade.lap",
        title: t("把這段往左拉，疊上去"),
        text: t("另一種做法：疊住前一段就放開，疊到的地方就是交叉淡化。"),
        at: () => clipBox(3),
        also: () => jointBox(3, 24),
        side: "top",
        enter: () => {
          const s = useTimeline.getState();
          if (s.pxPerSec !== null) s.toggleFit();
          return laps().length;
        },
        done: (b) => laps().length > (b.note as number),
        demo: async () => {
          const [c, z] = [main()?.clips[3], clipBox(3)];
          if (!c || !z) return;
          await glide({ ...z, width: 60 }, { ...z, left: z.left - 60, width: 60 });
          const tl = timelineOf(mine());
          const moved = { ...tl, tracks: tl.tracks.map((x, i) => (i ? x : { ...x, clips: x.clips.map((y) => (y.id === c.id ? { ...y, startMs: y.startMs - 1500 } : y)) })) };
          applyDraft("移動片段", tl, moved, false);
        },
      },
    ],
  },
  {
    id: "panels",
    road: "practice",
    icon: PanelsTopLeft,
    name: () => t("面板"),
    start: () => {
      useUi.getState().setRailOpen(true);
      useDock.getState().reset();
      useSoundPanel.getState().show("sound");
    },
    steps: () => [
      {
        id: "panels.out",
        title: t("抓著標題，拖出來"),
        text: t("每一塊都能拖到別的位置，也可以讓它浮著。"),
        at: () => handle("chapters"),
        side: "left",
        enter: layoutKey,
        done: (b) => layoutKey() !== b.note,
        demo: async () => {
          const r = handle("chapters")?.getBoundingClientRect();
          if (r) await glide({ left: r.left + 40, top: r.top, width: 20, height: r.height }, { left: r.left - 260, top: r.top + 180, width: 20, height: r.height });
          const tab = el('[data-panel="chapters"]');
          if (tab) useDock.getState().set((l) => ({ ...l, areas: { ...l.areas, top: l.areas.top.filter((p) => p !== "chapters") }, floating: [...l.floating.filter((p) => p !== "chapters"), "chapters"], home: { ...l.home, chapters: { area: "top", index: 2 } } }));
          await wait(500);
        },
        back: () => useDock.getState().reset(),
      },
      {
        id: "panels.stack",
        title: t("再疊到「聲音」上面"),
        text: t("拖到那一塊的標題上放開，兩塊就變成分頁。"),
        at: () => handle("chapters"),
        also: () => handle("tools"),
        side: "left",
        done: stacked,
        demo: async () => {
          const [a, z] = [handle("chapters")?.getBoundingClientRect(), handle("tools")?.getBoundingClientRect()];
          if (a && z) await glide({ left: a.left + 40, top: a.top, width: 20, height: a.height }, { left: z.left + 90, top: z.top, width: 20, height: z.height });
          const before = useDock.getState().layout;
          useDock.getState().set((l) => docked(l, "chapters", "right", 0, new Set<PanelId>(["tools", "chapters"]), "tools"));
          await wait(900);
          useDock.getState().set(() => before);
        },
        back: () => undefined,
      },
      { id: "panels.reset", title: t("亂掉也不怕"), text: t("☰ → 檢視 →「版面回到預設」，隨時可以還原。"), at: () => el("[data-testid=menubar]"), side: "bottom", next: t("知道了"), done: () => false },
    ],
  },
  {
    id: "text",
    road: "practice",
    icon: TextSelect,
    name: () => t("用字剪"),
    start: () => {
      useDock.getState().reset();
      useSoundPanel.getState().hide("sound");
      useUi.getState().setTextView("para");
    },
    steps: () => [
      {
        id: "text.pick",
        title: t("在字上面拖，選幾個字"),
        text: t("跟在文件裡選字一樣。"),
        at: () => el("[data-testid=transcript] [data-sid]"),
        side: "right",
        done: () => useTimeline.getState().words !== null,
        demo: frameWords,
        back: () => useTimeline.getState().clearSelection(),
      },
      {
        id: "text.cut",
        title: t("按 {k}，聲音也剪掉了", { k: DEL }),
        text: t("剪掉的字會收起來，時間軸也跟著變短。"),
        at: () => el("[data-testid=pick-cut]"),
        by: () => el("[data-testid=pick-bar]") ?? el("[data-testid=transcript]"),
        side: "bottom",
        enter: () => {
          const r = fewWords();
          if (r && !useTimeline.getState().words) useTimeline.getState().setWords(r);
        },
        done: cutIn,
        demo: async () => {
          const r = useTimeline.getState().words ?? fewWords();
          await press("Delete");
          if (r) cutRanges(mine(), [r]);
        },
      },
      { id: "text.view", title: t("換一種看法"), text: t("一段一段、一句一行，或只亮現在這一句。"), at: () => el("[data-testid=view-modes]"), side: "bottom", enter: () => useUi.getState().textView, done: (b) => useUi.getState().textView !== b.note, demo: async () => useUi.getState().setTextView("focus"), back: () => useUi.getState().setTextView("para") },
      { id: "text.size", title: t("把字放大一點"), text: t("點開，拉一下。"), at: () => el("[data-knob=size]"), by: () => el("[data-knob-panel=size]") ?? el("[data-knob=size]"), side: "bottom", enter: () => useUi.getState().textSize, done: (b) => useUi.getState().textSize !== b.note, demo: async () => useUi.getState().setTextSize(24), back: () => useUi.getState().setTextSize(TEXT_SIZE.normal) },
      { id: "text.gap", title: t("行距也可以調"), text: t("看起來舒服最重要。"), at: () => el("[data-knob=gap]"), by: () => el("[data-knob-panel=gap]") ?? el("[data-knob=gap]"), side: "bottom", enter: () => useUi.getState().textGap, done: (b) => useUi.getState().textGap !== b.note, demo: async () => useUi.getState().setTextGap(140), back: () => useUi.getState().setTextGap(TEXT_GAP.normal) },
    ],
  },
];

export const LESSONS: readonly Lesson[] = [...FIRST, ...PRACTICE];
export const lessonsOf = (road: Road): Lesson[] => LESSONS.filter((l) => l.road === road && (l.can?.() ?? true));
export const lessonOf = (key: string | null): Lesson | undefined => LESSONS.find((l) => l.id === key);
export const PRACTICE_ICON = AudioLines;
