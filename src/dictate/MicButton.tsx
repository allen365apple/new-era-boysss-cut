// 最後更新：2027-01-02 17:23（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：第一次按麥克風卡一下時，按一下不會被當成按住
// 輸入框的麥克風：一顆按鈕，加上輸入框上方的一行狀態。
// 按一下開始、再按一下結束；或按住說、放開結束；Esc 取消。
import { useEffect, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from "react";
import { CircleCheck, Download, Mic, MicOff, Square, X } from "lucide-react";
import { useT } from "../i18n";
import { Button, Icon, IconButton, Spinner } from "../ui/index";
import { BARS, createDictation, isLive, MAX_MS, micOff, type Dictation, type DictationHost, type DictationState, type Need, type Trouble } from "./dictation";

/** 按這麼久才放開，算「按住說」；比這個短是「按一下」。 */
const HOLD_MS = 450;
/** 剩這麼久就開始倒數。 */
const LAST_MS = 15_000;

/** 畫面拿走時（收起窗格、換頁）一定要放掉麥克風。 */
export function useDictation(host: DictationHost): Dictation {
  const now = useRef(host);
  now.current = host;
  const [d] = useState(() => createDictation(() => now.current));
  useEffect(() => () => d.cancel(), [d]);
  return d;
}

const useDictationState = (d: Dictation): DictationState => useSyncExternalStore(d.subscribe, d.get);

export default function MicButton({ dictation: d, disabled = false }: { dictation: Dictation; disabled?: boolean }) {
  const t = useT();
  const s = useDictationState(d);
  const live = isLive(s);
  const off = micOff(s, disabled);
  const downAt = useRef(0);

  useEffect(() => {
    if (!live) return;
    // 搶在別人前面：這時候的 Esc 是「不要錄了」，不是關掉窗格或取消選取
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      d.cancel();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [live, d]);

  const onDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button || off) return;
    downAt.current = live ? 0 : e.timeStamp;
    // 手指滑出按鈕才放開也要收得到
    e.currentTarget.setPointerCapture(e.pointerId);
    d.toggle();
  };
  // 用手指真的放開的時間。第一次開麥克風會卡住畫面半秒，照處理到的時間算，按一下會變成按住
  const onUp = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const held = downAt.current && e.timeStamp - downAt.current > HOLD_MS;
    downAt.current = 0;
    if (held) d.stop();
  };

  const rec = s.phase === "recording";
  const label = rec ? t("說完了") : live ? t("取消") : t("用說的");
  return (
    <button
      type="button"
      disabled={off}
      onPointerDown={onDown}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      // 游標留在輸入框
      onMouseDown={(e) => e.preventDefault()}
      // 滑鼠已經在上面處理了；這裡只收鍵盤按的（detail 是 0）
      onClick={(e) => e.detail === 0 && d.toggle()}
      aria-label={label}
      aria-pressed={live}
      title={live ? `${label}\n${t("Esc 取消")}` : `${label}\n${t("按一下開始，再按一下結束\n也可以按住說，放開結束\n說的話會變成文字放進輸入框，不會直接送出\n在這台電腦上辨識，聲音不上傳、不留檔")}`}
      className={`grid h-[var(--u)] w-[var(--u)] shrink-0 place-items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-accent/60 disabled:cursor-default disabled:opacity-40 ${rec ? "bg-danger/20 text-danger-ink hover:bg-danger/30" : live ? "bg-fg/10 text-fg" : "text-fg/65 enabled:hover:bg-fg/10 enabled:hover:text-fg"}`}
      data-testid="mic"
      data-phase={s.phase}
    >
      {rec ? <Icon icon={Square} size={13} className="fill-current" /> : live ? <Spinner size={15} className="text-fg/70" /> : <Icon icon={Mic} size={17} />}
    </button>
  );
}

const clock = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

/** 說了多久；快到上限時改成還剩幾秒。 */
function Clock({ since }: { since: number }) {
  const t = useT();
  const [ms, setMs] = useState(0);
  useEffect(() => {
    const beat = () => setMs(Date.now() - since);
    beat();
    const timer = setInterval(beat, 250);
    return () => clearInterval(timer);
  }, [since]);
  const left = MAX_MS - ms;
  return <span className={`shrink-0 tabular-nums text-xs ${left < LAST_MS ? "text-warning" : "text-fg/70"}`}>{left < LAST_MS ? t("還剩 {n} 秒", { n: Math.max(0, Math.ceil(left / 1000)) }) : clock(ms)}</span>;
}

/** 最新的在最右邊；窄的時候舊的從左邊不見。 */
function Bars({ levels }: { levels: readonly number[] }) {
  const all = [...new Array<number>(Math.max(0, BARS - levels.length)).fill(0), ...levels];
  return (
    <span className="flex h-5 min-w-0 flex-1 items-center justify-end gap-[2px] overflow-hidden" aria-hidden data-testid="mic-bars">
      {all.map((v, i) => (
        <span key={i} className="w-[3px] shrink-0 rounded-full bg-danger" style={{ height: `${Math.round(2 + v * 18)}px`, opacity: v ? 0.9 : 0.35 }} />
      ))}
    </span>
  );
}

const inBrowser = () => !/Tauri/i.test(navigator.userAgent) && location.hostname === "localhost";
const onMac = () => /Mac/.test(navigator.userAgent);

/** 出了什麼事、怎麼辦。 */
function troubleText(t: ReturnType<typeof useT>, why: Trouble, detail?: string): string {
  const system = onMac() ? t("這台 Mac 沒讓瀏覽器用麥克風。到「系統設定 → 隱私權與安全性 → 麥克風」打開它，再按一次。") : t("這台電腦沒讓瀏覽器用麥克風。到系統設定的「麥克風」打開它，再按一次。");
  switch (why) {
    case "blocked":
      return inBrowser() ? t("麥克風沒開放。按網址列最左邊的圖示，把麥克風改成「允許」，再按一次。") : system;
    case "system":
      return system;
    case "dismissed":
      return t("還沒允許用麥克風。再按一次麥克風，跳出來的視窗選「允許」。");
    case "none":
      return t("找不到麥克風。接上一支，再按一次。");
    case "busy":
      return t("麥克風打不開，可能正被別的程式用。關掉那個程式，再按一次。");
    case "unsupported":
      return t("這個瀏覽器不能錄音。請改用 Chrome。");
    case "short":
      return t("太短了。按一下開始說，說完再按一下；或按住說完再放開。");
    case "silent":
      return t("沒聽到聲音。看看麥克風是不是靜音，或系統設定裡選到別支。");
    case "unheard":
      return t("沒聽清楚。靠近一點再說一次。");
    case "failed":
      return detail || t("辨識失敗，再說一次試試。");
  }
}

function needText(t: ReturnType<typeof useT>, { engine, model_mb: mb }: Need): string {
  if (!mb) return t("用說的要先裝語音辨識程式，只裝一次。");
  return engine ? t("用說的要先下載語音辨識（程式和 {n} MB 的模型），只下載一次。", { n: mb }) : t("用說的要先下載語音模型（{n} MB），只下載一次。", { n: mb });
}

/** 輸入框上方的一行：平常沒有，用到麥克風才出現。 */
export function MicStatus({ dictation: d }: { dictation: Dictation }) {
  const t = useT();
  const s = useDictationState(d);
  if (s.phase === "idle") return null;
  const line = "min-w-0 flex-1 text-xs leading-relaxed text-fg/80";
  return (
    <div className="mb-1.5 flex min-h-8 items-center gap-2 rounded-lg border border-fg/15 bg-fg/[0.04] py-1 pl-2.5 pr-1" role={s.phase === "trouble" ? "alert" : "status"} data-testid="mic-status" data-phase={s.phase} data-why={s.phase === "trouble" ? s.why : undefined}>
      {s.phase === "asking" && <span className={line}>{t("等瀏覽器開麥克風，問的話選「允許」")}</span>}
      {s.phase === "recording" && (
        <>
          <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-danger" aria-label={t("正在聽")} />
          <Bars levels={s.levels} />
          <Clock since={s.since} />
        </>
      )}
      {s.phase === "working" && <span className={line}>{t("正在變成文字…")}</span>}
      {s.phase === "need" && (
        <>
          <span className={line}>{needText(t, s.need)}</span>
          <Button variant="secondary" onClick={d.setup} data-testid="mic-setup">
            <Icon icon={Download} size={13} />
            {t("下載")}
          </Button>
        </>
      )}
      {s.phase === "setup" && (
        <>
          <Spinner size={13} className="shrink-0 text-fg/60" />
          <span className={line}>{s.step.what === "engine" ? t("正在裝語音辨識程式…") : t("正在下載語音模型 {n}%", { n: s.step.pct ?? 0 })}</span>
        </>
      )}
      {s.phase === "ready" && (
        <>
          <Icon icon={CircleCheck} size={14} className="shrink-0 text-fg/60" />
          <span className={line}>{t("好了，按麥克風開始說。")}</span>
        </>
      )}
      {s.phase === "trouble" && (
        <>
          <Icon icon={MicOff} size={14} className="shrink-0 text-warning" />
          <span className={line}>{troubleText(t, s.why, s.detail)}</span>
        </>
      )}
      <IconButton icon={X} label={isLive(s) ? t("取消（Esc）") : s.phase === "setup" ? t("取消") : t("關閉")} iconSize={13} box="h-6 w-6" onClick={d.cancel} data-testid="mic-cancel" />
    </div>
  );
}
