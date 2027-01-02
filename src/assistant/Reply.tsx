// 最後更新：2027-01-02 06:51（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：錯誤訊息的紅字讀得清楚
// 怎麼拆在 bubbles.ts。回到一半時一則一則出現，中間是「正在輸入」；打開舊對話、窗格收起來再打開，直接全部顯示。
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowRight, Check, ChevronDown, ChevronRight, Copy, Ear, Reply as ReplyIcon, RotateCcw, Terminal, X } from "lucide-react";
import type { CutRange } from "../analysis/cuts";
import { heardMs, pause, playRange, seek } from "../engine/player";
import { useT } from "../i18n";
import { canRedo, canUndo, offerOf, spotsOf, useChat, whyStuck } from "../store/chat";
import { useEdits } from "../store/edits";
import { useHear } from "../store/hear";
import { usePlayback } from "../store/playback";
import { copyToClipboard, toast } from "../ui";
import { Icon, IconButton } from "../ui/index";
import { itemsOf, madeUp, typingMs, type Item, type Step } from "./bubbles";
import PickList from "./PickList";
import { replyTo } from "./quote";
import { textOf, type Msg, type Part } from "./record";
import ReportCard from "./ReportCard";
import Rich from "./Rich";
import { goTo } from "./screen";

export const BUBBLE = "w-fit max-w-[86%] break-words rounded-[18px] px-[13px] py-2 text-[14px] leading-[1.55]";
/** 對話裡的小卡：改了剪輯、勾選清單、回報、要不要傳聲音。 */
export const CARD = "rounded-2xl border border-fg/12 bg-fg/[0.03]";
/** 等這麼久還沒有字，就把秒數寫出來。 */
const SLOW_S = 10;

/** 一則一則出現：現在該顯示到第幾個。`paced` 關掉就全部顯示。 */
function useReveal(items: readonly Item[], paced: boolean): number {
  const [shown, setShown] = useState(items.length);
  const at = useRef(Date.now());
  const total = items.length;
  const wait = shown < total ? typingMs(items[shown]) : 0;
  useEffect(() => {
    if (shown > total) return setShown(total);
    if (shown === total) return;
    if (!paced) return setShown(total);
    // 真的等 AI 打了那麼久的，不用再多等
    const id = setTimeout(
      () => {
        at.current = Date.now();
        setShown((n) => n + 1);
      },
      Math.max(0, at.current + wait - Date.now()),
    );
    return () => clearTimeout(id);
  }, [shown, total, paced, wait]);
  return paced ? Math.min(shown, total) : total;
}

interface Props {
  m: Msg;
  /** AI 還在回這一則。 */
  live: boolean;
  /** 是不是最後一則：後面已經有新的話了就不用再慢慢出現。 */
  last: boolean;
  startedAt: number;
  mediaId: string;
  onRetry?: () => void;
  /** 多出現一則：讓對話跟著捲到最下面。 */
  onGrow: () => void;
}

export default function Reply({ m, live, last, startedAt, mediaId, onRetry, onGrow }: Props) {
  const t = useT();
  const items = useMemo(() => itemsOf(m.parts, live), [m.parts, live]);
  const shown = useReveal(items, last);
  // 一打開就在的不用再跳出來一次
  const [old] = useState(items.length);
  const typing = live || shown < items.length;
  const said = textOf(m);
  const reply = useMemo(() => replyTo(m), [m]);
  useLayoutEffect(onGrow, [shown, typing]); // eslint-disable-line react-hooks/exhaustive-deps

  const seen = items.slice(0, shown);
  const tail = seen.map((x) => x.kind).lastIndexOf("say");
  const part = (x: Item, i: number) => {
    if (x.kind === "say")
      return (
        <div key={x.key} data-testid="ai-bubble" className={`${BUBBLE} ai-bubble text-fg/95 ${x.tokens.some((k) => k.type === "table") ? "!max-w-full" : ""} ${i === tail && !typing ? "rounded-bl-[5px]" : ""} ${i >= old ? "bubble-in" : ""}`}>
          <Rich tokens={x.tokens} />
        </div>
      );
    if (x.kind === "steps") return <Steps key={x.key} steps={x.steps} parts={m.parts} live={x.live} />;
    if (x.kind === "changes") return <Changes key={x.key} edits={x.edits} live={live} mediaId={mediaId} msgId={m.id} fresh={i >= old} />;
    if (x.kind === "undo") return <UndoAll key={x.key} part={x} live={live} mediaId={mediaId} msgId={m.id} fresh={i >= old} />;
    if (x.kind === "spots") return <Spots key={x.key} spots={x.spots} fresh={i >= old} />;
    return (
      <div key={x.key} className={`w-full max-w-[26rem] py-0.5 ${i >= old ? "bubble-in" : ""}`}>
        {x.kind === "pick" ? <PickList part={x} mediaId={mediaId} msgId={m.id} /> : <ReportCard part={x} mediaId={mediaId} msgId={m.id} />}
      </div>
    );
  };
  return (
    <li className="flex flex-col items-start gap-1" data-testid="ai-reply">
      {seen.map(part)}
      {typing && <Typing since={startedAt} live={live} quiet={shown > 0} />}
      {m.error && !typing && (
        <p className={`${BUBBLE} bg-danger/10 text-danger-ink`} data-testid="ai-error">
          {m.error}
        </p>
      )}
      {!typing && (
        <div className="flex min-h-7 items-center pl-1 text-[11.5px] text-fg/70" data-testid="ai-foot">
          <span className="mr-1 truncate">{[m.stopped ? t("已停止") : null, m.ms ? t("{n} 秒", { n: Math.max(1, Math.round(m.ms / 1000)) }) : null].filter(Boolean).join(" · ")}</span>
          {onRetry && (m.error || m.stopped) && <IconButton icon={RotateCcw} label={t("再問一次")} iconSize={13} onClick={onRetry} data-testid="ai-retry" />}
          {reply && <IconButton icon={ReplyIcon} label={t("回覆這一則")} iconSize={13} onClick={() => useChat.getState().quote(mediaId, reply)} data-testid="ai-reply-to" />}
          {said && <CopyButton text={said} />}
        </div>
      )}
    </li>
  );
}

function CopyButton({ text }: { text: string }) {
  const t = useT();
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const id = setTimeout(() => setDone(false), 1200);
    return () => clearTimeout(id);
  }, [done]);
  return <IconButton icon={done ? Check : Copy} label={t("複製")} iconSize={13} onClick={() => void copyToClipboard(text).then(() => setDone(true))} data-testid="ai-copy" />;
}

/** 查資料的過程：邊查邊一行一行列出來，查完收成一行，點了展開。用到剪輯台以外的工具、最後還是沒做成的，那幾行一直看得到。 */
function Steps({ steps, parts, live }: { steps: readonly Step[]; parts: readonly Part[]; live: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const looks = steps.filter((s) => !s.outside);
  const fold = !live && looks.length > 1;
  const bad = (s: Step) => !s.ok && !madeUp(s, parts);
  const rows = steps.filter((s) => !fold || open || s.outside || bad(s));
  return (
    <div className="max-w-[92%] px-1 pb-1 text-[12.5px] leading-[1.55] text-fg/65">
      {fold && (
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex min-h-6 items-center gap-1 hover:text-fg" data-testid="ai-looks">
          <Icon icon={ChevronRight} size={13} className={`transition-transform duration-150 motion-reduce:transition-none ${open ? "rotate-90" : ""}`} />
          {t("查了 {n} 次資料", { n: looks.length })}
        </button>
      )}
      {rows.length > 0 && (
        <ul>
          {rows.map((s, i) => (
            <li key={i} title={s.outside ? t("這一步是在剪輯台以外做的，「復原」收不回來") : undefined} className={`flex items-start gap-1.5 py-px ${s.outside && s.ok ? "text-fg/80" : ""}`} data-testid={s.outside ? "ai-outside" : "ai-look"}>
              <Icon icon={!s.ok ? (live || !bad(s) ? RotateCcw : X) : s.outside ? Terminal : s.ear ? Ear : Check} size={13} className={`mt-[3px] shrink-0 ${live || !bad(s) ? "" : "text-danger"}`} />
              <span className="min-w-0 break-words">{s.label}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const LINK = "min-h-7 shrink-0 rounded-md px-1.5 font-semibold text-fg hover:bg-fg/10";
/** 改了很多處時先列這幾個。 */
const LINES = 6;

/** 收起來的那幾行：要看得出來可以按。 */
function More({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className="-ml-1.5 mt-0.5 flex min-h-7 items-center gap-1 rounded-md px-1.5 text-[12.5px] font-semibold text-fg/85 hover:bg-fg/10 hover:text-fg" onClick={onClick} data-testid="ai-more">
      <Icon icon={ChevronDown} size={13} />
      {children}
    </button>
  );
}

/** 這一則改了剪輯：列出每一處。「復原」是整則一起。 */
function Changes({ edits, live, mediaId, msgId, fresh }: { edits: readonly Step[]; live: boolean; mediaId: string; msgId: string; fresh: boolean }) {
  const t = useT();
  const past = useEdits((s) => s.past);
  const [all, setAll] = useState(false);
  const undone = edits.every((s) => s.undone);
  const undoable = !live && !undone && canUndo(msgId, past);
  const redoable = !live && undone && canRedo(msgId, past);
  const stuck = !live && !undoable && !redoable ? whyStuck(msgId) : null;
  const spots = useMemo(() => (undoable ? spotsOf(mediaId, msgId) : []), [undoable, mediaId, msgId, past]); // eslint-disable-line react-hooks/exhaustive-deps
  const n = edits.length;
  const list = all || n <= LINES + 1 ? edits : edits.slice(0, LINES);
  return (
    <section aria-label={t("改了 {n} 處", { n })} className={`${CARD} my-0.5 w-[86%] px-[13px] py-[9px] text-[13px] leading-[1.55] ${fresh ? "bubble-in" : ""}`} data-testid="ai-changes" data-undone={undone || undefined}>
      <div className="flex min-h-7 flex-wrap items-center justify-between gap-x-2">
        <b className="font-semibold text-fg">{undone ? t("已復原 {n} 處", { n }) : t("改了 {n} 處", { n })}</b>
        <span className="-mr-1.5 flex items-center" onClick={(e) => (e.target as HTMLElement).closest("button")?.blur() /* 焦點留在鈕上的話，空白鍵會變成再按一次，不是播放 */}>
          {spots.length > 0 && <Listen spots={spots} />}
          {undoable && (
            <button type="button" className={LINK} title={t("把這一則做的修改全部復原")} onClick={() => useChat.getState().undo(mediaId, msgId)} data-testid="ai-undo">
              {n > 1 ? t("全部復原") : t("復原")}
            </button>
          )}
          {redoable && (
            <button type="button" className={LINK} title={t("把這一則做的修改全部套回去")} onClick={() => useChat.getState().redo(mediaId, msgId)} data-testid="ai-redo">
              {t("再套用")}
            </button>
          )}
          {stuck && <Stuck why={stuck} />}
        </span>
      </div>
      <ul className="text-[12.5px] text-fg/70">
        {list.map((s, i) => (
          <li key={i} className={`break-words ${s.undone ? "line-through decoration-fg/40" : ""}`} data-testid="ai-edit">
            {s.label}
          </li>
        ))}
      </ul>
      {list.length < n && (
        <More onClick={() => setAll(true)}>{t("展開其他 {n} 處", { n: n - list.length })}</More>
      )}
    </section>
  );
}

/** 「帶我去」：把那一顆亮給他看，不替他按。 */
function Spots({ spots, fresh }: { spots: readonly Extract<Part, { kind: "spot" }>[]; fresh: boolean }) {
  const t = useT();
  const go = async (s: (typeof spots)[number]) => {
    if (!(await goTo(s.key))) toast.info(t("「{name}」現在不在畫面上：{where}", { name: s.name, where: s.where }));
  };
  return (
    <ul className={`my-0.5 flex w-[86%] flex-col gap-1 ${fresh ? "bubble-in" : ""}`} data-testid="ai-spots">
      {spots.map((s) => (
        <li key={s.key}>
          <button type="button" className={`${CARD} flex w-full items-start gap-2 px-[13px] py-[9px] text-left text-[13px] leading-[1.5] transition-colors hover:bg-fg/[0.07]`} onClick={() => void go(s)} data-testid="ai-spot">
            <Icon icon={ArrowRight} size={14} className="mt-[3px] shrink-0 text-fg/70" />
            <span className="min-w-0 break-words">
              <b className="font-semibold text-fg">{t("帶我去：{name}", { name: s.name })}</b>
              <span className="block text-[12px] text-fg/60">{s.where}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** 舊卡片沒有「復原」是為什麼。 */
function Stuck({ why }: { why: "later" | "gone" }) {
  const t = useT();
  return (
    <span
      className="px-1.5 text-[12px] text-fg/70"
      title={why === "later" ? t("這之後還改過別的，要先復原後面的，才退得到這裡\n按 ⌘Z 會從最新的一步一步退") : t("太久以前，或換過瀏覽器，復原紀錄裡沒有這幾步了\n要回到更早的樣子，用選單「檔案」的「回到舊版本」")}
      data-testid="ai-stuck"
    >
      {why === "later" ? t("後面又改過，要退回請按左上角的復原") : t("不能復原了")}
    </span>
  );
}

/** 要退就會連他自己改的一起退：先列出是哪幾步，看過再按。退了還能全部拿回來。 */
function UndoAll({ part, live, mediaId, msgId, fresh }: { part: Extract<Part, { kind: "undo" }>; live: boolean; mediaId: string; msgId: string; fresh: boolean }) {
  const t = useT();
  const past = useEdits((s) => s.past);
  const [all, setAll] = useState(false);
  const can = live ? null : offerOf(msgId, past);
  const n = part.steps.length;
  // 新的在上面：按下去先退的就是最上面那一步
  const steps = [...part.steps].reverse();
  const list = all || n <= LINES + 1 ? steps : steps.slice(0, LINES);
  const done = can === "redo" || (can === null && !!part.done);
  return (
    <section aria-label={t("要一起退的 {n} 步", { n })} className={`${CARD} my-0.5 w-[86%] px-[13px] py-[9px] text-[13px] leading-[1.55] ${fresh ? "bubble-in" : ""}`} data-testid="ai-undo-all" data-undone={done || undefined}>
      <div className="flex min-h-7 flex-wrap items-center justify-between gap-x-2">
        <b className="font-semibold text-fg">{done ? t("已復原 {n} 步", { n }) : t("要一起退的 {n} 步", { n })}</b>
        {can && (
          <button type="button" className={`${LINK} -mr-1.5`} onClick={() => useChat.getState().undoMore(mediaId, msgId)} data-testid="ai-undo-more">
            {can === "undo" ? t("全部復原") : t("拿回來")}
          </button>
        )}
        {!can && !live && !done && <Stuck why="later" />}
      </div>
      <ul className="text-[12.5px] text-fg/70">
        {list.map((s, i) => (
          <li key={i} className={`break-words ${done ? "line-through decoration-fg/40" : ""}`}>
            {s.yours && <span className="mr-1 rounded-xs bg-warning/15 px-1 text-[11px] text-warning">{t("你改的")}</span>}
            {s.label}
          </li>
        ))}
      </ul>
      {list.length < n && (
        <More onClick={() => setAll(true)}>{t("展開其他 {n} 步", { n: n - list.length })}</More>
      )}
    </section>
  );
}

/** 一段接一段播改過的地方，播完回到原來的位置。 */
function Listen({ spots }: { spots: readonly CutRange[] }) {
  const t = useT();
  const [now, setNow] = useState<CutRange | null>(null);
  const playing = usePlayback((s) => s.preview);
  const on = !!now && playing?.startMs === now.startMs && playing.endMs === now.endMs;
  const play = () => {
    const back = heardMs();
    const step = (i: number) => {
      const r = spots[i];
      setNow(r ?? null);
      if (r) playRange(r.startMs, r.endMs, () => step(i + 1));
      else seek(back);
    };
    step(0);
  };
  return (
    <button type="button" className={LINK} title={spots.length > 1 ? t("聽改過的 {n} 個地方", { n: spots.length }) : t("聽改過的地方")} onClick={on ? pause : play} data-testid="ai-listen">
      {on ? t("停止") : t("試聽")}
    </button>
  );
}

/** 正在輸入。聽聲音、自動調整這種要等的，寫出它在做什麼；等得久就寫秒數，才知道沒有當掉。 */
function Typing({ since, live, quiet }: { since: number; live: boolean; quiet: boolean }) {
  const t = useT();
  const doing = useChat((s) => s.doing);
  const asking = useHear((s) => !!s.asking);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  // 在等他按「可以／不要」，不是在想
  if (live && asking) return null;
  const sec = Math.round((now - since) / 1000);
  const slow = live && sec >= SLOW_S;
  return (
    <div className="flex max-w-full flex-col items-start gap-1" data-testid="ai-thinking">
      {live && doing && <p className="px-1 text-[12.5px] text-fg/70">{doing}</p>}
      <span className={`flex items-center gap-2 ${quiet ? "" : "bubble-in"}`}>
        <span role="status" aria-label={t("正在輸入")} className="typing ai-bubble flex gap-1 rounded-[18px] px-[14px] py-[13px]">
          <i />
          <i />
          <i />
        </span>
        {slow && <span className="text-[11.5px] tabular-nums text-fg/60">{t("{n} 秒", { n: sec })}</span>}
      </span>
    </div>
  );
}
