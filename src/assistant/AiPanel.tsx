// 最後更新：2027-01-02 15:01（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：輸入框多一顆麥克風，說的話變成文字
// AI 對話窗格：跟自己接的 AI（Claude、ChatGPT、Gemini、API 金鑰）聊這一集，也能請它動手剪。
// 預設開在最右邊，跟其他面板一樣可以拖走或浮著。右上角的機器人就是它的開關。
//
// 操作：Enter 送出、Shift+Enter 換行；AI 還在回的時候可以按停，也可以先打下一句排著；
// 回覆一路跟到最下面，往上捲去看前面的就不再自動捲；AI 做的修改是一張小卡，可以整則復原（Reply.tsx）。
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { ArrowDown, ArrowRight, ArrowUp, Bot, Bug, ChevronDown, Ear, Lock, LockOpen, type LucideIcon, MessageSquareText, Scissors, Square, SquarePen, Star, Wallet, X } from "lucide-react";
import { errMessage } from "../api";
import AiBackendSettings from "../dialogs/AiBackendSettings";
import { addSpoken, deskRecognizer } from "../dictate/desk";
import MicButton, { MicStatus, useDictation } from "../dictate/MicButton";
import { isPlaying, pause } from "../engine/player";
import { useT } from "../i18n";
import { aiLabel, choiceOf, EFFORT_LABEL } from "../llm/models";
import { DockFrame, DockHeader, PinButton } from "../shell/DockPanel";
import { byRounds, useChat, who } from "../store/chat";
import { useHear } from "../store/hear";
import { usePlayback } from "../store/playback";
import { selectActiveMedia, useProject } from "../store/project";
import { SHARED_ID } from "../llm/shared";
import { aiName, aiState, useSettings, type AiState } from "../store/settings";
import { useTranscript } from "../store/transcript";
import { useUi } from "../store/ui";
import { BrandIcon, brandOf, Button, Icon, IconButton, Switch } from "../ui/index";
import MenuPanel from "../ui/MenuPanel";
import { hearerOf } from "./hear";
import { splitQuotes, withQuotes, type Quote } from "./quote";
import { handovers, sameAi, textOf, type Handover, type Msg } from "./record";
import Reply, { BUBBLE, CARD } from "./Reply";

const close = () => useUi.getState().setAiOpen(false);
const NO_MSGS: Msg[] = [];
const NO_QUEUE: string[] = [];
const NO_QUOTES: Quote[] = [];
/** 離最下面這麼近就算「在最下面」，新的字進來會跟著捲。 */
const NEAR_END = 48;
const BOX_MAX = 200;
/** 輸入框左右的留白，加上跟按鈕中間的那一格。 */
const LINE_PAD = 17;
/** 送出、停止：中性色（粉紅實心只給輸出和自動調整）。大小跟著 `.ai-ask` 的 --u。 */
const ROUND = "grid h-[var(--u)] w-[var(--u)] shrink-0 place-items-center rounded-full";
const ROUND_SEND = `${ROUND} bg-fg/90 text-app transition-opacity hover:opacity-85 aria-disabled:cursor-default aria-disabled:opacity-25`;
/** 選的 AI 不能用的時候，輸入框直接說為什麼。 */
const WHY: Partial<Record<AiState, string>> = { login: "{ai} 還沒登入", missing: "{ai} 還沒安裝", unset: "還沒填 API 金鑰", blocked: "{ai} 現在不能用" };

/** 輸入框的提示字：放得下哪一句就用哪一句（一行，14px 的字）。 */
const HINTS = { idle: ["問這一集，或請它動手剪", "問它，或請它剪", "問 AI"], busy: ["可以先打下一句，Enter 排著", "可以先打下一句", "下一句"] };
const widthOf = (s: string) => [...s].reduce((n, c) => n + (c.charCodeAt(0) > 0x2e80 ? 14 : 7.6), 0);
const fitting = (list: readonly string[], room: number) => list.find((s) => widthOf(s) <= room) ?? list[list.length - 1];

/** 常用指令：按鈕上只寫短的，按下去放進輸入框的是完整的那一段（可以先改再送）。 */
const STARTERS: { icon: LucideIcon; label: string; say: string }[] = [
  {
    icon: Scissors,
    label: "思考如何精簡節目長度",
    say: "這一集有哪裡可以更精簡？列勾選項目給我。\n\n先把整集逐字稿讀完再挑，符合其中一項就可以：\n・重複：同一件事講了不只一次，留講得最好的那一次\n・離題：跟這一集的主題無關，拿掉也不影響後面\n・太拖：鋪陳太長、一直繞，重點很晚才出來\n・錄音狀況：試錄、找東西、講錯重來、被打斷\n\n笑點、有來有往的反應、後面會再提到的事先留著。每一段從完整的句子開始和結束，剪掉之後前後要接得起來。理由寫它符合哪一項；最建議剪的那一段，理由最前面寫「首選」。",
  },
  {
    icon: Star,
    label: "找哪段適合當開頭精華",
    say: "請推薦適合放在節目最開頭的精華，開勾選項目給我。\n\n先把整集逐字稿讀完再挑，符合其中一項就可以：\n・有笑點：有鋪陳、有反應，沒聽過前面也會笑\n・有趣：故事、比喻或反應出乎意料，讓人想聽下去\n・有意義：講出一個觀點或體悟，聽完有收穫\n・金句：最能代表這一集的一兩句話\n\n每一段最好在一分鐘以內，從話題開頭開始，在笑點或重點講完的地方結束，單獨拿出來聽也聽得懂。挑 5 到 8 段；節目短、合適的不到 5 段就少挑幾段，並在回答裡講一句為什麼比較少。理由寫它符合哪一項、好在哪裡；最推薦的那一段，理由最前面寫「首選」。",
  },
  // 說到一半的句子放最後：游標會停在那裡，直接接著打
  { icon: Bug, label: "回報 Bug", say: "我要回報剪輯台的 Bug。請幫我整理成回報卡片，我看過再送出；缺了重要的就先問我。\n\n發生什麼事：" },
];

export default function AiPanel() {
  const t = useT();
  const media = useProject(selectActiveMedia);
  const mediaId = media?.id ?? null;
  const messages = useChat((s) => (mediaId ? (s.threads[mediaId]?.messages ?? NO_MSGS) : NO_MSGS));
  const running = useChat((s) => s.running);
  const queue = useChat((s) => (mediaId ? (s.queue[mediaId] ?? NO_QUEUE) : NO_QUEUE));
  const quotes = useChat((s) => (mediaId ? (s.quotes[mediaId] ?? NO_QUOTES) : NO_QUOTES));
  const backend = useSettings((x) => x.s.agent_backend || "claude");
  const ai = useSettings((x) => aiState(backend, x));
  const ready = ai === "ready";
  // 共用的 API 用到一半不能用了（斷線、額度用完、要重新登入）：對話留著，講清楚為什麼
  const halted = backend === SHARED_ID && (ai === "blocked" || ai === "login");
  const why = useSettings((x) => x.shared);
  const hasText = useTranscript((s) => !!(mediaId && s.byMedia[mediaId]?.sentences.length));
  const busy = !!running && running.mediaId === mediaId;
  // 換了 AI 的地方（畫面上的小提示，不存進對話）
  const changed = useMemo(() => new Map(handovers(messages).map((h) => [h.at, h])), [messages]);
  // 選了別的 AI 但還沒送下一句：先在最下面講一聲
  useSettings((x) => x.s);
  useSettings((x) => x.models[backend]);
  const last = [...messages].reverse().find((m) => m.role === "assistant" && m.by);
  const next: Handover | null = last?.by && !busy && ready && !sameAi({ by: last.by, ai: last.ai }, { by: who(backend), ai: backend }) ? { at: "", from: { by: last.by, ai: last.ai }, to: { by: who(backend), ai: backend } } : null;
  // ChatGPT、Gemini 用哪個模型要問它們的程式才知道：窗格一開就先問，不等人打開選單
  const probeAi = useSettings((x) => x.probeAi);
  useEffect(() => {
    if (byRounds(backend) && !useSettings.getState().models[backend]) void probeAi();
  }, [backend, probeAi]);
  const draft = useChat((s) => (mediaId ? (s.drafts[mediaId] ?? "") : ""));
  const setDraft = (text: string) => mediaId && useChat.getState().setDraft(mediaId, text);
  const box = useRef<HTMLTextAreaElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [away, setAway] = useState(false);

  // 新的內容進來：人在最下面才跟著捲
  useLayoutEffect(() => {
    const el = list.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages, busy, queue.length, next?.to.by, halted]);
  // 換了一個錄音：回到最下面
  useLayoutEffect(() => {
    stick.current = true;
    setAway(false);
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [mediaId]);
  // 輸入框跟著內容長高；窗格拉寬拉窄會重新折行，也要再量一次
  const [boxWidth, setBoxWidth] = useState(0);
  // 一行放不下就讓文字用整個寬度，按鈕排在下面；不然用說的一長串會擠成左邊窄窄一條
  const row = useRef<HTMLDivElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const [lineRoom, setLineRoom] = useState(999);
  const tall = draft.includes("\n") || widthOf(draft) > lineRoom;
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const seen = new ResizeObserver(() => {
      setBoxWidth(el.clientWidth);
      if (row.current && controls.current) setLineRoom(row.current.clientWidth - controls.current.offsetWidth - LINE_PAD);
    });
    for (const x of [el, row.current, controls.current]) if (x) seen.observe(x);
    return () => seen.disconnect();
  }, [mediaId]);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(BOX_MAX, el.scrollHeight)}px`;
  }, [draft, boxWidth, tall]);

  // 從逐字稿引用一段進來：直接就能打字
  const had = useRef(NO_QUOTES);
  useEffect(() => {
    if (quotes.length && quotes.length >= had.current.length && quotes !== had.current) box.current?.focus({ preventScroll: true });
    had.current = quotes;
  }, [quotes, ready]);

  const onScroll = () => {
    const el = list.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_END;
    stick.current = near;
    setAway(!near);
  };
  /** 多出現一則：人在最下面才跟著捲。 */
  const follow = () => {
    const el = list.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  };
  const toEnd = () => {
    const el = list.current;
    if (!el) return;
    stick.current = true;
    setAway(false);
    el.scrollTop = el.scrollHeight;
  };

  const send = (text = draft) => {
    // 斷線、額度用完之後按「再試一次」：讓它真的再問一次，通了就恢復
    if (!mediaId || !(ready || (halted && text !== draft))) return;
    const ask = text.trim();
    // 空的時候按送出：把排著的那一句送出去
    if (!ask) {
      if (!busy && queue.length) {
        const next = queue[0];
        useChat.getState().unqueue(mediaId, 0);
        useChat.getState().send(mediaId, next);
      }
      return;
    }
    stick.current = true;
    if (text !== draft) return useChat.getState().send(mediaId, ask);
    useChat.getState().send(mediaId, withQuotes(quotes, ask));
    quotes.forEach(() => useChat.getState().unquote(mediaId, 0));
    setDraft("");
  };

  /** 常用指令放進輸入框，可以先改再送。前一個常用指令換掉；自己打的字留著，接在它後面。 */
  const fill = (say: string) => {
    const mine = STARTERS.reduce((s, x) => s.replace(t(x.say), "\n"), draft).trim();
    setDraft(mine ? `${mine}\n${say}` : say);
    toTail();
  };
  /** 等文字放進去再把游標移到最後，直接接著改。 */
  const toTail = () =>
    requestAnimationFrame(() => {
      const el = box.current;
      el?.focus();
      el?.setSelectionRange(el.value.length, el.value.length);
      if (el) el.scrollTop = el.scrollHeight;
    });

  // 用說的：變成文字放進輸入框，看過再自己送出。說到一半換了錄音，字還是放回原本那一個
  const spokeTo = useRef(mediaId);
  const mic = useDictation({
    recognizer: deskRecognizer,
    messageOf: (e) => errMessage(e),
    onStart: () => {
      spokeTo.current = mediaId;
      if (isPlaying()) pause();
    },
    onText: (said) => {
      const to = spokeTo.current;
      if (!to) return;
      const chat = useChat.getState();
      chat.setDraft(to, addSpoken(chat.drafts[to] ?? "", said));
      toTail();
    },
  });
  // 說到一半按了播放：當作說完了，不然會把播出來的聲音也錄進去
  useEffect(() => usePlayback.subscribe((s, was) => void (s.playing && !was.playing && mic.stop())), [mic]);

  const onKey = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    // 注音、拼音選字時的 Enter 是「選這個字」，不是送出
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    send();
  };

  const frame = { label: t("AI 助手"), testid: "ai" } as const;
  const lastAsk = (i: number) => textOf(messages[i - 1] ?? { parts: [] });

  return (
    <DockFrame {...frame}>
      <DockHeader id="ai" icon={Bot} title={t("AI 助手")} onClose={close} closeLabel={t("收起\n對話和打到一半的字都會留著")}>
        {mediaId && messages.length > 0 && <IconButton icon={SquarePen} label={t("新對話\n清掉這一串，從頭開始")} iconSize={15} onClick={() => useChat.getState().clear(mediaId)} data-testid="ai-new" />}
        <PinButton id="ai" />
      </DockHeader>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={list} onScroll={onScroll} role="log" aria-label={t("對話")} className="flex min-h-0 flex-1 flex-col overflow-y-auto p-3.5" data-testid="ai-list">
          {!ready && !(halted && messages.length) ? (
            <div className="px-1 pt-6 text-center">
              <p className="text-[13px] leading-relaxed text-fg/65">{halted && why?.note && why.problem !== "login" ? t(why.note, { n: why.minutes }) : t("還沒接上 AI。接上你自己的 Claude、ChatGPT 或 Gemini 就能開始。")}</p>
              <Button variant="accent" className="mt-3" onClick={() => useUi.getState().setAiMenu(true)} data-testid="ai-connect">
                {ai === "blocked" ? t("換 AI") : t("接上 AI")}
              </Button>
            </div>
          ) : !mediaId ? (
            <p className="px-1 pt-6 text-center text-[13px] leading-relaxed text-fg/65">{t("先開一個錄音，就能跟 AI 聊這一集、請它動手剪。")}</p>
          ) : !messages.length ? (
            <p className="mx-auto mt-auto max-w-[19rem] px-1 pb-2 text-center text-[12.5px] leading-relaxed text-fg/65" data-testid="ai-empty">
              {hasText ? t("它看得到逐字稿和章節。它做的每個修改都能復原。") : t("這個錄音還沒有逐字稿，AI 看不到內容；先轉出逐字稿。")}
            </p>
          ) : (
            <ol className="mt-auto flex flex-col gap-1">
              {messages.map((m, i) => (
                <Fragment key={m.id}>
                  {changed.has(m.id) && <Handoff h={changed.get(m.id)!} />}
                  {m.role === "user" ? (
                    <li className={`mb-2 flex justify-end ${i ? "mt-3" : ""}`} data-testid="ai-user">
                      <Asked text={textOf(m)} />
                    </li>
                  ) : (
                    <Reply m={m} live={busy && running?.msgId === m.id} last={i === messages.length - 1} startedAt={running?.startedAt ?? 0} mediaId={mediaId} onGrow={follow} onRetry={i === messages.length - 1 && !busy && lastAsk(i) ? () => send(lastAsk(i)) : undefined} />
                  )}
                </Fragment>
              ))}
              {next && <Handoff h={next} pending />}
              {halted && !busy && (
                <li className="mt-3 text-center text-[12.5px] leading-relaxed text-fg/65" data-testid="ai-halted">
                  {why?.note && !messages[messages.length - 1].error && <p>{t(why.note, { n: why.minutes })}</p>}
                  <Button variant="accent" size="sm" className="mt-2" onClick={() => useUi.getState().setAiMenu(true)}>
                    {t("換 AI")}
                  </Button>
                </li>
              )}
              {/* 還在回的時候又送出的：排在最後面，淡一點；不想送了按 ✕ */}
              {queue.map((q, i) => (
                <li key={`${i}-${q}`} className="mb-1 mt-2 flex items-center justify-end gap-1" data-testid="ai-queue">
                  <IconButton icon={X} label={t("不送這一句")} iconSize={13} box="w-6 h-6" onClick={() => useChat.getState().unqueue(mediaId, i)} />
                  <Asked text={q} waiting />
                </li>
              ))}
            </ol>
          )}
        </div>
        {away && (
          <button type="button" onClick={toEnd} title={t("回到最新的")} aria-label={t("回到最新的")} className="absolute bottom-2 left-1/2 grid h-8 w-8 -translate-x-1/2 place-items-center rounded-full border border-fg/15 bg-elevated text-fg/70 shadow-e2 hover:text-fg">
            <Icon icon={ArrowDown} size={15} />
          </button>
        )}
      </div>
      {mediaId && (
        <div className="shrink-0 px-3 pb-2.5 pt-1.5">
          {busy && <HearAsk />}
          <MicStatus dictation={mic} />
          {/* 常用指令自己一顆；打字、哪一家 AI、送出在同一個框裡。字打多了框往上長高，按鈕留在最下面 */}
          <div className="ai-ask">
            <div className="flex items-end gap-1.5">
              <Commands disabled={!ready} onPick={fill} />
              <div data-ai-box className="min-w-0 flex-1 rounded-[calc((var(--u)+9px)/2)] border border-fg/25 p-[3.5px] transition-colors focus-within:border-fg/50">
                {quotes.length > 0 && (
                  <ul className="mx-2.5 mb-0.5 mt-1.5 space-y-1" data-testid="ai-quotes">
                    {quotes.map((q, i) => (
                      <li key={`${q.from}-${q.to}-${i}`} className="flex items-start gap-1.5 border-l-2 border-fg/40 pl-2 text-xs leading-snug text-fg/65" title={q.text}>
                        <span className="line-clamp-2 min-w-0 flex-1 break-words">
                          <span className="mr-1.5 tabular-nums text-fg/60">{t(q.at)}</span>
                          {q.text}
                        </span>
                        <IconButton icon={X} label={q.reply ? t("不回覆這一則") : t("不引用這段")} iconSize={13} box="w-5 h-5" onClick={() => useChat.getState().unquote(mediaId, i)} />
                      </li>
                    ))}
                  </ul>
                )}
                <div ref={row} className={`flex items-end gap-1 ${tall ? "flex-wrap" : ""}`}>
                  <textarea
                    ref={box}
                    value={draft}
                    rows={1}
                    disabled={!ready}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={onKey}
                    placeholder={ready ? fitting(HINTS[busy ? "busy" : "idle"].map((s) => t(s)), (boxWidth || 999) - 13) : t(WHY[ai] ?? "先接上 AI", { ai: t(aiName(backend)) })}
                    aria-label={t("跟 AI 說的話")}
                    className={`block max-h-[200px] min-h-[var(--u)] ${tall ? "w-full flex-none pr-2.5" : "min-w-0 flex-1 pr-0.5"} resize-none bg-transparent py-[calc((var(--u)-21px)/2)] pl-2.5 text-[14px] leading-[21px] text-fg outline-none placeholder:overflow-hidden placeholder:text-ellipsis placeholder:whitespace-nowrap placeholder:text-fg/70 disabled:cursor-not-allowed`}
                    data-testid="ai-input"
                  />
                  <div ref={controls} className="ml-auto flex shrink-0 items-end gap-1">
                    <MicButton dictation={mic} disabled={!ready} />
                    <AiPicker />
                    {/* 還在回：空著，送出的位置就是停止；打了下一句，兩顆都在 */}
                    {busy && (
                      <button type="button" onClick={() => useChat.getState().stop()} title={t("停止")} aria-label={t("停止")} className={draft.trim() ? `${ROUND} bg-fg/10 text-fg/80 transition-colors hover:bg-fg/15 hover:text-fg` : ROUND_SEND} data-testid="ai-stop">
                        <Icon icon={Square} size={13} className="fill-current" />
                      </button>
                    )}
                    {(!busy || !!draft.trim()) && (
                      <button
                        type="button"
                        onClick={() => send()}
                        aria-disabled={!ready || (!draft.trim() && !queue.length)}
                        title={`${busy ? t("排在後面送出") : t("送出")}\n${t("Enter 送出\nShift+Enter 換行")}`}
                        aria-label={busy ? t("排在後面送出") : t("送出")}
                        className={ROUND_SEND}
                        data-testid="ai-send"
                      >
                        <Icon icon={ArrowUp} size={17} />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
      {!mediaId && (
        <div className="ai-ask shrink-0 px-3 pb-3">
          <AiPicker />
        </div>
      )}
    </DockFrame>
  );
}

/** 使用者說的話；引用的逐字稿畫在上面。 */
function Asked({ text, waiting = false }: { text: string; waiting?: boolean }) {
  const t = useT();
  const { quotes, ask } = useMemo(() => splitQuotes(text), [text]);
  return (
    <div className={`${BUBBLE} rounded-br-[5px] bg-fg/90 text-app ${waiting ? "opacity-50" : "bubble-in"}`} title={waiting ? t("排著，等它說完就送出") : undefined}>
      {quotes.map((q, i) => (
        <blockquote key={i} className="mb-1 line-clamp-3 break-words border-l-2 border-app/50 pl-2 text-xs leading-snug text-app/75" title={q.text}>
          <span className="mr-1.5 tabular-nums">{t(q.at)}</span>
          {q.text}
        </blockquote>
      ))}
      <p className="whitespace-pre-wrap">{ask}</p>
    </div>
  );
}

/** 輸入框外面左邊的「常用指令」：按了往上展開，選一個放進輸入框（不直接送出）。 */
function Commands({ disabled, onPick }: { disabled: boolean; onPick: (say: string) => void }) {
  const t = useT();
  const [at, setAt] = useState<{ btn: HTMLElement; rect: DOMRect } | null>(null);
  // 收起來時焦點回到這顆鈕，鍵盤才接得下去；選了指令的話，onPick 會再移到輸入框
  const close = useCallback(() => {
    at?.btn.focus({ preventScroll: true });
    setAt(null);
  }, [at]);
  return (
    <>
      <IconButton
        icon={MessageSquareText}
        label={t("常用指令")}
        iconSize={17}
        box="h-[var(--u)] w-[var(--u)]"
        className={`mb-[4.5px] !rounded-full ${at ? "ring-[1.5px] ring-fg/60" : "bg-fg/10"}`}
        active={!!at}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={!!at}
        onClick={(e) => (at ? close() : setAt({ btn: e.currentTarget, rect: e.currentTarget.getBoundingClientRect() }))}
        data-testid="ai-commands"
      />
      {at &&
        createPortal(
          <MenuPanel
            anchor={{ rect: at.rect, side: "top" }}
            items={STARTERS.map((s) => ({ icon: s.icon, label: t(s.label), onClick: () => onPick(t(s.say)) }))}
            minWidthClass="min-w-40"
            autoFocus
            onClose={close}
          />,
          document.body,
        )}
    </>
  );
}

/** 換了 AI 的小提示：從誰換到誰。pending＝選好了、下一句才開始。 */
function Handoff({ h, pending = false }: { h: Handover; pending?: boolean }) {
  const t = useT();
  const side = (x: Handover["from"]) => (
    <span className="flex min-w-0 items-center gap-1">
      {brandOf(x.ai) && <BrandIcon id={brandOf(x.ai)!} size={11} tint className="shrink-0" />}
      <span className="truncate">{x.by}</span>
    </span>
  );
  return (
    <li
      className={`flex items-center gap-2 py-1 text-[11px] ${pending ? "text-fg/65" : "text-fg/55"}`}
      title={pending ? t("下一句開始換它回答，前面的對話會交給它") : t("從這裡換了 AI，前面的對話已經交給它")}
      data-testid="ai-handoff"
    >
      <span className="h-px min-w-3 flex-1 bg-fg/10" aria-hidden />
      {side(h.from)}
      <Icon icon={ArrowRight} size={11} className="shrink-0" />
      {side(h.to)}
      <span className="h-px min-w-3 flex-1 bg-fg/10" aria-hidden />
    </li>
  );
}

/** AI 想聽聲音、這一家還沒說過可以：問一次。沒按之前什麼都不會傳。 */
function HearAsk() {
  const t = useT();
  const backend = useHear((s) => s.asking);
  const { answer } = useHear.getState();
  if (!backend) return null;
  return (
    <div className={`${CARD} bubble-in mb-2 px-[13px] py-2.5`} role="group" aria-label={t("AI 想聽聲音")} data-testid="ai-hear-ask">
      <p className="flex items-start gap-1.5 text-xs leading-relaxed text-fg/80">
        <Icon icon={Ear} size={13} className="mt-[3px] shrink-0" />
        <span>{t("要把這一段剪好的聲音傳給 {ai} 聽嗎？只傳這一段，不傳整集。", { ai: t(aiName(backend)) })}</span>
      </p>
      <div className="mt-2 flex justify-end gap-1.5">
        <Button variant="secondary" onClick={() => answer(false)} data-testid="ai-hear-no">
          {t("不要")}
        </Button>
        <Button variant="accent" onClick={() => answer(true)} title={t("之後這一家就不再問。要關掉：按送出旁邊的 AI 標誌")} data-testid="ai-hear-yes">
          {t("可以")}
        </Button>
      </div>
    </div>
  );
}

/** 送出旁邊那一顆：現在跟哪一家講話，只畫它的標誌。按了才看得到模型和推理強度，也在那裡換；換了之後下一句就是跟新的那一個講，前文會交給它。 */
function AiPicker() {
  const t = useT();
  const backend = useSettings((x) => x.s.agent_backend || "claude");
  const s = useSettings((x) => x.s);
  const live = useSettings((x) => x.models[backend]);
  const state = useSettings((x) => aiState(backend, x));
  const open = useUi((x) => x.aiMenu);
  const setOpen = useUi((x) => x.setAiMenu);
  const chip = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top?: number; bottom?: number; width: number } | null>(null);
  const save = useSettings((x) => x.save);
  const wide = !!s.ai_open_tools;
  const wideTip = `${t("關（預設）：AI 只看得到逐字稿、只能動剪輯。")}\n${t("開：Claude 還能執行指令、讀寫檔案、用你在 Claude Code 接的連接器。照你 Claude Code 的允許清單直接做，不會再問你；這些事「復原」收不回來。每一句也會慢很多。")}\n${t("只管 Claude，ChatGPT、Gemini 不受影響。")}`;
  const { model, effort } = choiceOf(backend, s, live);
  const ears = !!hearerOf(backend);
  const hearOk = useHear((x) => !!x.ok[backend]);
  const hearTip = `${t("開：你請它聽的時候，直接把那一段剪好的聲音傳給它。")}\n${t("關：每次要傳之前先問你。")}\n${t("只傳那一段，不傳整集。")}`;
  const picked = aiLabel(t(aiName(backend)), model?.name, effort ? t(EFFORT_LABEL[effort] ?? effort) : null);

  useLayoutEffect(() => {
    if (!open) return setAt(null);
    const place = () => {
      const r = chip.current?.getBoundingClientRect();
      if (!r) return;
      const width = Math.min(416, window.innerWidth - 16);
      // 右邊跟輸入框切齊，開在整個框的上面；還沒有輸入框時對著這顆鈕的左邊
      const b = chip.current?.closest("[data-ai-box]")?.getBoundingClientRect();
      const left = Math.max(8, Math.min(b ? b.right - width : r.left, window.innerWidth - width - 8));
      const top = b?.top ?? r.top;
      // 上面放得下就往上開（輸入框在最下面），放不下才往下
      setAt(top > 360 ? { left, bottom: window.innerHeight - top + 8, width } : { left, top: (b?.bottom ?? r.bottom) + 8, width });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const el = e.target as Node;
      if (!menu.current?.contains(el) && !chip.current?.contains(el)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, setOpen]);

  return (
    <>
      <button
        ref={chip}
        type="button"
        onClick={() => setOpen(!open)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${t("選 AI")} ${picked}${state === "login" ? ` ${t("要登入")}` : ""}`}
        title={`${picked}${state === "login" ? `\n${t("要登入")}` : ""}\n${t("換了之後下一句就是跟新的那一個講，前面聊的會交給它")}${byRounds(backend) ? `\n${t("ChatGPT、Gemini 的回答是整段出現，不會一個字一個字跑")}` : ""}${wide && backend === "claude" ? `\n${t("Claude 現在可以用這台電腦上的工具")}` : ""}`}
        className={`flex h-[var(--u)] w-[calc(var(--u)*1.3)] shrink-0 items-center justify-center gap-0.5 rounded-full transition-colors ${open ? "bg-fg/10 text-fg" : "text-fg/65 hover:bg-fg/10 hover:text-fg"}`}
        data-testid="ai-picker"
      >
        {/* 提醒疊在標誌的角落，不佔寬度 */}
        <span className="relative grid shrink-0 place-items-center">
          <span className={state === "ready" || state === "checking" ? "" : "opacity-40"}>{brandOf(backend) ? <BrandIcon id={brandOf(backend)!} size={18} tint /> : <Icon icon={backend === SHARED_ID ? Wallet : Bot} size={18} />}</span>
          {state !== "ready" && state !== "checking" && <span className="absolute -right-1 -top-1 h-1.5 w-1.5 rounded-full bg-warning" aria-hidden />}
        </span>
        <Icon icon={ChevronDown} size={11} className="shrink-0 text-fg/70" />
      </button>
      {open &&
        at &&
        createPortal(
          <div ref={menu} role="dialog" aria-label={t("選 AI")} style={at} className="fixed z-50 max-h-[80vh] overflow-y-auto rounded-md border border-fg/10 bg-elevated shadow-e3" data-testid="ai-picker-menu">
            <AiBackendSettings />
            {/* 聽得到聲音的模型才有 */}
            {ears && (
              <div className="flex items-center gap-2 border-t border-fg/8 px-3 py-2" title={hearTip} data-testid="ai-hear">
                <Icon icon={Ear} size={14} className="shrink-0 text-fg/50" />
                <span className="min-w-0 flex-1 text-xs text-fg/75">{t("讓 {ai} 聽聲音片段", { ai: t(aiName(backend)) })}</span>
                <Switch label={t("讓 {ai} 聽聲音片段", { ai: t(aiName(backend)) })} on={hearOk} onChange={(on) => useHear.getState().allow(backend, on)} title={hearTip} />
              </div>
            )}
            {/* 這個開關只管 Claude，選別家的時候不出現 */}
            {backend === "claude" && (
              <div className="flex items-center gap-2 border-t border-fg/8 px-3 py-2" title={wideTip} data-testid="ai-open-tools">
                <Icon icon={wide ? LockOpen : Lock} size={14} className={`shrink-0 ${wide ? "text-warning" : "text-fg/50"}`} />
                <span className="min-w-0 flex-1 text-xs text-fg/75">{t("讓 Claude 用這台電腦上的工具")}</span>
                <Switch label={t("讓 Claude 用這台電腦上的工具")} on={wide} onChange={(on) => void save({ ai_open_tools: on })} title={wideTip} />
              </div>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
