// 最後更新：2027-01-02 20:21（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：卡片可以放幾條路讓人選
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, GraduationCap, X } from "lucide-react";
import { useT } from "../i18n";
import { useCommandTick } from "../commands/registry";
import { SampleReport } from "../assistant/ReportCard";
import { useEdits } from "../store/edits";
import { useTimeline } from "../store/timeline";
import { useUi } from "../store/ui";
import { Button, IconButton, Spinner } from "../ui/index";
import { capsOf } from "../commands/shortcut";
import { ShortcutTable } from "../dialogs/ShortcutsHelp";
import { useJobs } from "../store/jobs";
import KeyCaps, { KeyWall } from "../ui/KeyCaps";
import Icon from "../ui/Icon";
import { usePractice } from "./flag";
import { lessonOf, lessonsOf, PRACTICE_ICON, type Base, type Lesson, type Step } from "./lessons";
import { missed, nextRep, setDrill, useDrill, watchKeys, type Drill } from "./drill";
import { placeCard, type Box, type Spot } from "./place";
import { ack, useGuide, type Road } from "./progress";
import { endGuide, finishLesson, go, skip, start } from "./run";
import { show, wait } from "./show";
import { el } from "./where";

const TICK_MS = 120;
/** 做到了，打勾停一下再往下。 */
const CHEER_MS = 650;
/** 練完那八個鍵大約幾分鐘。 */
const PRACTICE_MIN = 3;
/** 示範完讓他看清楚，再退回去。 */
const LOOK_MS = 1300;

/** 按了不搶焦點：接著按空白鍵、L 才會是剪輯台收到，不是這顆按鈕。 */
const keepFocus = (e: MouseEvent) => e.preventDefault();

const boxOf = (x: Element | Box | null | undefined): Box | null => {
  if (!x) return null;
  const r = x instanceof Element ? x.getBoundingClientRect() : x;
  return r.width > 0 && r.height > 0 ? { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) } : null;
};
const same = (a: Box | null, b: Box | null) => a === b || (!!a && !!b && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height);

/** 浮著的 AI 視窗蓋住它了嗎（接 AI、遇到問題那兩課要按的就在裡面，不算）。 */
function covered(b: Box | null): boolean {
  const r = boxOf(el('[data-panel="ai"][data-place="float"]'));
  if (!b || !r || ["ai", "help"].includes(useGuide.getState().lesson ?? "")) return false;
  return b.left < r.left + r.width && b.left + b.width > r.left && b.top < r.top + r.height && b.top + b.height > r.top;
}

/** ⟦ ⟧ 裡的字畫成按鍵。 */
function Keys({ text }: { text: string }) {
  // 鍵後面的標點跟著鍵，不會自己掉到下一行
  return text.split(/(⟦[^⟧]*⟧[，。、：]?)/).map((x, i) =>
    i % 2 ? (
      <span key={i} className="whitespace-nowrap">
        <kbd>{x.slice(1, x.indexOf("⟧"))}</kbd>
        {x.slice(x.indexOf("⟧") + 1)}
      </span>
    ) : (
      <Fragment key={i}>{x}</Fragment>
    ),
  );
}

const blankBase = (): Base => {
  const { past } = useEdits.getState();
  return { top: past[past.length - 1], len: past.length, at: Date.now(), note: undefined };
};

/** 練鍵的時候沒照著按：按到別的鍵而且剪到東西了，或是做到了但不是用這個鍵。順便記下要提醒什麼。 */
function strayed(step: Step, base: Base | null): boolean {
  if (!step.drill || !base) return false;
  const { hitAt, mouseAt, miss, rep } = useDrill.getState();
  const over = step.done(base, rep);
  if (!over) return !!miss && useEdits.getState().past.length !== base.len;
  if (hitAt >= base.at) return false;
  // 聲音自己播完也會「停下來」：那不是他按錯，不用提醒
  if (!miss && mouseAt >= base.at) missed({ by: "mouse" });
  return true;
}

/** 沒有別的視窗、也沒有在輸出。 */
function useClear(): boolean {
  const [clear, setClear] = useState(false);
  useEffect(() => {
    const look = () =>
      setClear(!useJobs.getState().jobs.some((j) => j.kind === "render" && (j.status === "running" || j.status === "queued")) && ![...document.querySelectorAll("[role=dialog][aria-modal=true]")].some((x) => !x.closest(".guide")));
    look();
    const timer = setInterval(look, 300);
    return () => clearInterval(timer);
  }, []);
  return clear;
}

interface View {
  key: string;
  step: Step;
  index: number;
  of: number;
  at: Box | null;
  also: Box | null;
  by: Box | null;
  busy: { title?: string; text: string; pct: number | null } | null;
  /** 別的視窗開著，先讓開。 */
  away: boolean;
  modal: boolean;
}

/** 每隔一下看一次：做到了沒、要亮的東西在哪。東西會重畫、會被拖走，所以用看的，不用等通知。 */
function useLesson(lesson: Lesson | undefined, on: boolean) {
  const run = useGuide((s) => s.run);
  const [view, setView] = useState<View | null>(null);
  const [cheer, setCheer] = useState<string | null>(null);
  const showing = useRef(false);
  const bases = useRef(new Map<string, Base>());
  const now = useRef<Base | null>(null);

  const begin = useCallback((step: Step, rep: number) => {
    const base = blankBase();
    bases.current.set(step.id, base);
    now.current = base;
    // 按錯鍵選到的片段先放掉，不然下一次會剪到選起來的
    if (step.drill) useTimeline.getState().clearSelection();
    base.note = step.enter?.(rep);
    base.len = useEdits.getState().past.length;
  }, []);
  /** 把這一步做的退掉，回到準備好的樣子。 */
  const again = useCallback(
    (step: Step) => {
      const { rep } = useDrill.getState();
      const len = now.current?.len ?? Infinity;
      for (let i = 0; useEdits.getState().past.length > len && i < 5; i++) useEdits.getState().undo();
      step.back?.(rep);
      begin(step, rep);
    },
    [begin],
  );

  useEffect(() => {
    bases.current.clear();
    setView(null);
    setCheer(null);
    if (!lesson || !on) return;
    let current = "";
    let resting = 0;
    const blank = blankBase;
    let aside = false;
    // 有視窗跳出來：不管是在打勾還是示範，馬上讓開
    const yieldTo = (step: Step): { away: boolean; modal: boolean } => {
      const open = [...document.querySelectorAll<HTMLElement>("[role=dialog][aria-modal=true]")].pop();
      // 視窗自己就在講進度：教學卡不用再講一次
      const inside = !!open && !step.busy?.() && [step.at(), step.by?.()].some((x) => x instanceof Element && open.contains(x));
      return { away: !!open && !inside, modal: inside };
    };
    const look = () =>
      setView((v) => {
        if (!v) return v;
        const y = yieldTo(v.step);
        return y.away === v.away && y.modal === v.modal ? v : { ...v, ...y };
      });
    const tick = () => {
      look();
      if (showing.current || Date.now() < resting) return;
      const { acks, step: at, patch, fresh } = useGuide.getState();
      const steps = lesson.steps();
      const over = (s: Step) => acks.includes(s.id) || s.done(bases.current.get(s.id) ?? blank(), 0);
      const i = lesson.live ? steps.findIndex((s) => !over(s)) : at;
      const step = steps[i];
      if (!step) return void finishLesson("done");
      if (step.id !== current) {
        if (current && fresh) patch({ fresh: false });
        current = step.id;
        setDrill(step.drill ?? null);
        begin(step, 0);
        aside = false;
      } else if (!lesson.live && strayed(step, now.current)) {
        // 按到別的鍵、用滑鼠做的：退回去，同一次再來
        again(step);
      } else if (!lesson.live && step.done(now.current!, useDrill.getState().rep)) {
        const rep = useDrill.getState().rep + 1;
        setCheer(step.id);
        resting = Date.now() + CHEER_MS;
        setTimeout(() => {
          setCheer(null);
          // 停的這一下他可能自己換課了
          if (useGuide.getState().run !== run) return;
          if (rep < (step.drill?.times ?? 1)) {
            nextRep(rep);
            return begin(step, rep);
          }
          if (i + 1 < steps.length) patch({ step: i + 1 });
          else void finishLesson("done");
        }, CHEER_MS);
        return;
      }
      const target = step.at();
      const near = step.by?.() ?? target;
      // AI 視窗浮著、剛好蓋住要按的東西：收起來一次。之後他自己再打開就不管
      if (target && !aside) {
        aside = true;
        if (covered(boxOf(target))) useUi.getState().setAiOpen(false);
      }
      const next: View = {
        key: step.id,
        step,
        index: i,
        of: steps.length,
        at: boxOf(target),
        also: boxOf(step.also?.()),
        by: boxOf(near),
        busy: step.busy?.() ?? null,
        ...yieldTo(step),
      };
      setView((v) =>
        v && v.key === next.key && v.step.title === step.title && v.step.text === step.text && same(v.at, next.at) && same(v.also, next.also) && same(v.by, next.by) && v.busy?.text === next.busy?.text && v.busy?.pct === next.busy?.pct && v.away === next.away && v.modal === next.modal
          ? v
          : next,
      );
    };
    tick();
    const timer = setInterval(tick, TICK_MS);
    // 視窗一開就讓開，不等下一次看
    const modals = new MutationObserver(look);
    modals.observe(document.body, { attributes: true, attributeFilter: ["data-modal-count"] });
    return () => {
      clearInterval(timer);
      modals.disconnect();
      setDrill(null);
    };
  }, [lesson, on, run, begin, again]);

  const demo = useCallback(async (step: Step) => {
    if (showing.current || !step.demo) return;
    showing.current = true;
    try {
      const over = await show(async () => {
        await step.demo!();
        await wait(LOOK_MS);
      });
      // 中途離開了：手上已經是別的專案，不能照復原清單退
      if (!over) return;
      again(step);
    } finally {
      showing.current = false;
    }
  }, [again]);
  return { view, cheer, demo };
}

/** 新手教學整套。沒在教的時候什麼都不畫。 */
export default function Guide() {
  useCommandTick();
  const { screen, road, folded, due } = useGuide();
  useEffect(() => watchKeys(), []);
  const key = useGuide((s) => s.lesson);
  const lesson = lessonOf(key);
  const practice = usePractice((s) => s.on);
  const { view, cheer, demo } = useLesson(screen ? undefined : lesson, !folded);

  return createPortal(
    <div className="guide" onContextMenu={(e) => e.preventDefault()}>
      {due && !road && !screen && <Recommend />}
      {screen === "practice-end" && <Done />}
      {screen === "where" && <Where />}
      {road && lesson && !screen && <Pill road={road} lesson={lesson} practice={practice} />}
      {view && !view.away && !folded && !screen && lesson && <Point view={view} lesson={lesson} cheer={cheer === view.key} onDemo={demo} />}
    </div>,
    document.body,
  );
}

// ---- 亮框和說明卡 ----

function Point({ view, lesson, cheer, onDemo }: { view: View; lesson: Lesson; cheer: boolean; onDemo: (s: Step) => Promise<void> }) {
  const t = useT();
  const [demoing, setDemoing] = useState(false);
  const fresh = useGuide((s) => s.fresh);
  const { step, at, also, by, busy } = view;
  const drill = step.drill;
  const last = view.index === view.of - 1;
  const head = busy ? <Spinner size={16} /> : <Icon icon={cheer ? Check : lesson.icon} size={17} className={cheer ? "text-success" : lesson.id === "ai" ? "text-ai" : ""} />;
  return (
    <>
      {at && !busy && !view.modal && lesson.road === "first" && !step.slow && <div className="guide-hole" style={at} />}
      {at && !busy && !cheer && !demoing && <div className="point-ring" data-point-ring style={{ left: at.left - 4, top: at.top - 4, width: at.width + 8, height: at.height + 8 }} />}
      {also && !busy && !cheer && !demoing && <div className="point-ring" data-point-ring style={{ left: also.left - 4, top: also.top - 4, width: also.width + 8, height: also.height + 8 }} />}
      <Card at={by} want={step.side ?? "bottom"} id="guide-card" step={step.id} big={!!drill}>
        <IconButton icon={X} label={t("先收起來")} iconSize={14} box="h-6 w-6" className="absolute right-2 top-2" onMouseDown={keepFocus} onClick={() => useGuide.getState().patch({ folded: true })} data-testid="guide-fold" />
        {drill && <DrillKeys drill={drill} ok={cheer} />}
        {fresh && !busy && <p className="guide-eyebrow">{t("跟著做，剪出第一集")}</p>}
        <p className="guide-title">
          {(!drill || busy) && head}
          <span>
            <Keys text={busy?.title ?? step.title} />
          </span>
        </p>
        {(busy?.text ?? step.text) && (
          <p className="guide-text">
            <Keys text={busy?.text ?? step.text!} />
          </p>
        )}
        {step.choices && !busy && (
          <div className="mt-3 flex flex-col gap-1.5">
            {step.choices.map((x) => (
              <Button key={x.id} size="md" full className="guide-choice" onMouseDown={keepFocus} onClick={x.go} data-testid={`guide-choice-${x.id}`}>
                {x.label}
              </Button>
            ))}
          </div>
        )}
        {step.sample && !busy && <SampleReport />}
        {busy?.pct != null && (
          <div className="mt-2.5 h-1 overflow-hidden rounded-full bg-fg/15">
            <div className="h-full rounded-full bg-fg/80 transition-[width]" style={{ width: `${Math.max(2, Math.min(100, busy.pct))}%` }} />
          </div>
        )}
        {drill && <DrillHint drill={drill} ok={cheer} />}
        {!busy && (!cheer || drill) && (
          <div className="mt-3 flex items-center gap-1.5">
            <span className="mr-auto flex gap-1" aria-hidden>
              {view.of > 1 && Array.from({ length: view.of }, (_, i) => <i key={i} className={`guide-dot ${i === view.index ? "now" : i < view.index ? "ok" : ""}`} />)}
            </span>
            {!step.next && (
              <Button variant="ghost" onMouseDown={keepFocus} disabled={demoing || cheer} onClick={() => skip(step, last)} data-testid="guide-skip">
                {step.skip ? t("跳過這一步") : t("跳過")}
              </Button>
            )}
            {step.slow && (
              <Button onMouseDown={keepFocus} onClick={() => useGuide.getState().patch({ folded: true })} data-testid="guide-edit">
                {t("我先慢慢剪")}
              </Button>
            )}
            {drill?.quiz && (
              <Button onMouseDown={keepFocus} onClick={() => useDrill.setState({ shown: true })} data-testid="guide-answer">
                {t("看答案")}
              </Button>
            )}
            {step.demo && (
              <Button
                onMouseDown={keepFocus}
                loading={demoing}
                disabled={cheer}
                onClick={() => {
                  setDemoing(true);
                  void onDemo(step).finally(() => setDemoing(false));
                }}
                data-testid="guide-demo"
              >
                {t("幫我示範")}
              </Button>
            )}
            {step.next && (
              <Button className="guide-go" onMouseDown={keepFocus} onClick={() => (lesson.live ? ack(step.id) : last ? void finishLesson("done") : useGuide.getState().patch({ step: view.index + 1 }))} data-testid="guide-next">
                {step.next}
              </Button>
            )}
          </div>
        )}
        {fresh && !busy && (
          <button type="button" className="guide-quiet" onMouseDown={keepFocus} onClick={() => void endGuide(true)} data-testid="guide-later">
            {t("先自己看看")}
          </button>
        )}
      </Card>
    </>
  );
}

/** 卡片最上面那一排大鍵帽。複習的時候先蓋起來。 */
function DrillKeys({ drill, ok }: { drill: Drill; ok: boolean }) {
  const { down, shown } = useDrill();
  const caps = capsOf(drill.key);
  const hide = !!drill.quiz && !shown && !ok;
  return (
    <div className="guide-keys">
      <KeyCaps size="lg" caps={hide ? caps.map(() => "?") : caps} down={hide ? [] : down} ok={ok} />
    </div>
  );
}

/** 做了幾次，還有按錯的時候講按到什麼。位置先留好，字出來卡片不會跳。 */
function DrillHint({ drill, ok }: { drill: Drill; ok: boolean }) {
  const t = useT();
  const { rep, miss, shown } = useDrill();
  const of = drill.taps?.of ?? drill.times;
  const did = ok ? (drill.taps ? of : rep + 1) : (drill.taps?.now() ?? rep);
  const want = `⟦${capsOf(drill.key).join(" ")}⟧`;
  const more = rep > 0 && !ok && !miss && !drill.taps;
  const say = !miss || ok ? "" : drill.quiz && !shown ? t("不是這個，再想一下") : miss.by === "mouse" ? t("這次用鍵盤，按 {k}", { k: want }) : t("剛剛按到 {x}，要按 {k}", { x: `⟦${miss.caps.join(" ")}⟧`, k: want });
  return (
    <div className="guide-reps" aria-live="polite">
      {of > 1 && (
        <span className="flex gap-1.5" aria-label={t("第 {n} 次，共 {of} 次", { n: Math.min(of, did + 1), of })}>
          {Array.from({ length: of }, (_, i) => (
            <i key={i} className={`guide-rep ${i < did ? "ok" : ""}`} />
          ))}
        </span>
      )}
      {say && (
        <span className="guide-miss" data-testid="guide-miss">
          <Keys text={say} />
        </span>
      )}
      {more && <span className="text-fg/70">{t("再一次")}</span>}
      {ok && <span className="text-success">{t("對了")}</span>}
    </div>
  );
}

/** 靠在亮起來的東西旁邊；找不到那個東西就靠著上面的膠囊。 */
function Card({ at, want, id, step, big = false, children }: { big?: boolean; at: Box | null; want: "top" | "bottom" | "left" | "right"; id: string; step?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [spot, setSpot] = useState<Spot | null>(null);
  useLayoutEffect(() => {
    const me = ref.current;
    if (!me) return;
    const lay = () => {
      const size = { width: me.offsetWidth, height: me.offsetHeight };
      const view = { width: window.innerWidth, height: window.innerHeight };
      const next = placeCard(at ?? { left: view.width / 2, top: 30, width: 1, height: 1 }, size, view, at ? want : "bottom");
      setSpot((s) => (s && s.left === next.left && s.top === next.top && s.side === next.side && s.arrow === next.arrow ? s : next));
    };
    lay();
    const o = new ResizeObserver(lay);
    o.observe(me);
    window.addEventListener("resize", lay);
    return () => {
      o.disconnect();
      window.removeEventListener("resize", lay);
    };
  }, [at, want]);
  const tall = spot?.side === "left" || spot?.side === "right";
  return (
    <div ref={ref} role="status" className={`guide-card ${big ? "big" : ""}`} data-testid={id} data-step={step} style={spot ? { left: spot.left, top: spot.top } : { visibility: "hidden", left: 0, top: 0 }}>
      {at && spot && <span aria-hidden className="guide-arrow" data-side={spot.side} style={tall ? { top: spot.arrow } : { left: spot.arrow }} />}
      {children}
    </div>
  );
}

// ---- 上面的膠囊和清單 ----

function Pill({ road, lesson, practice }: { road: Road; lesson: Lesson; practice: boolean }) {
  const t = useT();
  const { marks, folded } = useGuide();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const list = lessonsOf(road);
  useEffect(() => setOpen(false), [lesson.id, folded]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("pointerdown", away, true);
    return () => window.removeEventListener("pointerdown", away, true);
  }, [open]);
  const row = (l: Lesson) => (
    <button key={l.id} type="button" className={`guide-item ${l.id === lesson.id ? "now" : ""}`} onMouseDown={keepFocus} onClick={() => void go(l.id)} data-lesson={l.id}>
      <Icon icon={l.icon} size={16} />
      <span className="flex-1 truncate">{l.name()}</span>
      {marks[l.id] === "done" && <Icon icon={Check} size={14} className="text-success" />}
    </button>
  );
  return (
    <div ref={box}>
      <div className="guide-pill" data-testid="guide-pill" data-road={road}>
        <button type="button" onMouseDown={keepFocus} aria-expanded={open} onClick={() => (folded ? useGuide.getState().patch({ folded: false }) : setOpen(!open))} data-testid="guide-pill-open">
          <span className="flex items-center gap-1" aria-hidden>
            {list.map((l) => (
              <i key={l.id} className={`guide-dot ${l.id === lesson.id ? "now" : marks[l.id] === "done" ? "ok" : marks[l.id] === "skip" ? "skip" : ""}`} />
            ))}
          </span>
          {folded ? t("接著做：{name}", { name: lesson.name() }) : lesson.name()}
        </button>
        {practice && (
          <button type="button" className="guide-leave" onMouseDown={keepFocus} onClick={() => void endGuide()} data-testid="guide-leave">
            {t("離開練習場")}
          </button>
        )}
      </div>
      {open && (
        <div className="guide-list" data-testid="guide-list">
          <p>{t("帶我做第一集")}</p>
          {lessonsOf("first").map(row)}
          <p>{t("練習場")}</p>
          {lessonsOf("practice").map(row)}
          <button type="button" className="guide-end" onMouseDown={keepFocus} onClick={() => void endGuide(true)} data-testid="guide-end">
            {t("結束教學")}
          </button>
        </div>
      )}
    </div>
  );
}

// ---- 整張的畫面 ----

function Sheet({ id, wide = false, children }: { id: string; wide?: boolean; children: ReactNode }) {
  return (
    <div className="guide-back" data-testid={id}>
      <div role="dialog" aria-modal="true" className={`guide-sheet ${wide ? "wide" : ""}`}>
        {children}
      </div>
    </div>
  );
}

/** 第一集做完，推薦他練快捷鍵。有別的視窗開著、還在輸出的時候先等，不疊上去。 */
function Recommend() {
  const t = useT();
  const clear = useClear();
  if (!clear) return null;
  return (
    <Sheet id="guide-recommend" wide>
      <h2>{t("第一集做完了，恭喜！")}</h2>
      <p className="guide-lead">{t("再花 {n} 分鐘練這八個鍵，之後剪起來快很多。", { n: PRACTICE_MIN })}</p>
      <KeyWall />
      <Button
        className="guide-go guide-big"
        icon={PRACTICE_ICON}
        onClick={() => {
          useGuide.getState().patch({ due: false });
          void start("practice");
        }}
        data-testid="guide-practice"
      >
        {t("練習快捷鍵")}
      </Button>
      <p className="guide-note">{t("用練習的聲音，剪壞沒關係。")}</p>
      <Button variant="ghost" className="mx-auto mt-2" onClick={() => useGuide.getState().patch({ due: false, later: true })} data-testid="guide-later">
        {t("之後再說")}
      </Button>
    </Sheet>
  );
}

/** 練完：八個鍵再看一次，下面是全部的。同一張從 ☰ → 說明 → 快捷鍵 也找得到。 */
function Done() {
  const t = useT();
  const marks = useGuide((s) => s.marks);
  const more = lessonsOf("practice").find((l) => l.id !== "keys" && l.id !== "review" && !marks[l.id]);
  return (
    <Sheet id="guide-finish" wide>
      <h2>{t("練完了！這八個最常用")}</h2>
      <div className="guide-scroll">
        <KeyWall />
        <p className="guide-note">{t("往下是全部的快捷鍵。之後忘了，從 ☰ → 說明 →「快捷鍵」再看。")}</p>
        <ShortcutTable />
      </div>
      <div className="mt-4 flex justify-center gap-2">
        {more && (
          <Button size="md" variant="ghost" onClick={() => void go(more.id)} data-testid="guide-more">
            {t("再練別的：{name}", { name: more.name() })}
          </Button>
        )}
        <Button size="md" className="guide-go" onClick={() => void endGuide()} data-testid="guide-close">
          {t("回去剪我的")}
        </Button>
      </div>
    </Sheet>
  );
}

/** 告訴他之後去哪裡再打開，幾秒後自己不見。 */
function Where() {
  const t = useT();
  const [at] = useState(() => boxOf(el("[data-testid=menubar]")));
  useEffect(() => {
    const timer = setTimeout(() => useGuide.getState().patch({ screen: null }), 7000);
    return () => clearTimeout(timer);
  }, []);
  return (
    <Card at={at} want="bottom" id="guide-where">
      <IconButton icon={X} label={t("關閉")} iconSize={14} box="h-6 w-6" className="absolute right-2 top-2" onClick={() => useGuide.getState().patch({ screen: null })} />
      <p className="guide-title">
        <Icon icon={GraduationCap} size={17} />
        <span>{t("想學再回來")}</span>
      </p>
      <p className="guide-text">{t("☰ → 說明 →「新手教學」")}</p>
    </Card>
  );
}

