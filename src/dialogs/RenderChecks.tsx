// 最後更新：2027-01-02 06:51（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：剪接處的雜音講平常聽不出來；錯誤訊息讀得清楚
import { useEffect, useRef, useState } from "react";
import { Check, Headphones, MoveRight, Play, Square, TriangleAlert } from "lucide-react";
import { cleared, firstSpots, type PreflightFinding, type Spot } from "../analysis/preflight";
import { heardMs, pause, playRange, seek } from "../engine/player";
import { useT } from "../i18n";
import type { ClipState } from "../pipeline/clips";
import { usePlayback } from "../store/playback";
import { formatMs } from "../time";
import { Button } from "../ui/index";
import Icon from "../ui/Icon";

/** 試聽：前面多聽一點才聽得出差別。 */
const BEFORE_MS = 2000;
const AFTER_MS = 3000;

/** 沒有列出破音不等於沒有：還沒查完、查不成、查不準要講。 */
const CLIPS: Record<ClipState, string> = {
  ok: "",
  busy: "正在查有沒有破音…",
  fail: "破音這次沒有查成，自己聽一下",
  unsure: "MP3、M4A 這類檔案的破音查不準，自己聽一下",
};

const clock = (ms: number) => formatMs(ms, { millis: false });

/**
 * 輸出前可以先聽的地方。點了就在視窗裡播那幾秒，視窗不關、播放線聽完回原位；
 * 想去改才按「到時間軸」。fix：那一項的一鍵修（沒有就不顯示）。
 */
export default function RenderChecks({ findings, checked, clips, outMs, fix, onClose, sound = true }: { findings: PreflightFinding[]; /** 聲音分析完了，檢查過了。 */ checked: boolean; clips: ClipState; outMs: number; fix: (id: PreflightFinding["id"]) => { done: boolean; run: () => void; label?: string } | null; onClose: () => void; /** false = 只輸出字幕：聲音的檢查不用講。 */ sound?: boolean }) {
  const t = useT();
  const [open, setOpen] = useState<string[]>([]);
  /** 最後試聽的是哪一項的哪裡。同一秒可能有兩項，光看時間分不出來。 */
  const [heard, setHeard] = useState<{ id: string; ms: number } | null>(null);
  const from = usePlayback((s) => (s.playing ? (s.preview?.startMs ?? null) : null));
  /** 開始試聽之前播放線在哪；還沒試聽過是 null。 */
  const home = useRef<number | null>(null);
  const startOf = (ms: number) => Math.max(0, ms - BEFORE_MS);
  const back = () => {
    if (home.current !== null) seek(home.current);
  };

  // 視窗關掉：試聽停下來，播放線回到原本的地方
  useEffect(
    () => () => {
      if (home.current === null) return;
      pause();
      seek(home.current);
    },
    [],
  );

  const listen = (id: string, ms: number) => {
    if (heard?.id === id && heard.ms === ms && from === startOf(ms)) {
      pause();
      return back();
    }
    home.current ??= heardMs();
    setHeard({ id, ms });
    playRange(startOf(ms), Math.min(outMs, ms + AFTER_MS), back);
  };
  const goTo = (ms: number) => {
    home.current = null;
    pause();
    seek(ms);
    onClose();
  };

  const stop = findings.find((f) => f.blocker);
  if (stop)
    return (
      <div role="alert" title={t(stop.detail)} className="flex items-center gap-2 rounded-md border border-danger/40 px-3 py-2 text-danger-ink">
        <Icon icon={TriangleAlert} size={14} />
        {t(stop.title)}
      </div>
    );
  const fine = checked ? cleared(findings, clips === "ok") : [];
  const note = checked ? CLIPS[clips] : "聲音還在分析，還沒檢查有沒有破音、忽大忽小";
  /** 沒問題的也講一聲：什麼都不寫，看起來像沒檢查。 */
  const rest = sound && (
    <>
      {fine.length > 0 && (
        <p className="flex items-start gap-1.5 leading-5 text-fg/55" data-testid="render-fine">
          <Icon icon={Check} size={14} className="mt-[3px] shrink-0 text-success" />
          <span>{t(findings.length ? "其他檢查過，沒有{list}" : "檢查過，沒有{list}", { list: fine.map((x) => t(x)).join(t("、")) })}</span>
        </p>
      )}
      {note && (
        <p className="leading-5 text-fg/50" data-testid="render-clips">
          {t(note)}
        </p>
      )}
    </>
  );
  if (!findings.length) return rest && <div className="flex flex-col gap-1 text-xs">{rest}</div>;

  const chip = (id: string, s: Spot) => {
    const last = heard?.id === id && heard.ms === s.ms;
    const on = last && from === startOf(s.ms);
    return (
      <button
        key={s.ms}
        type="button"
        title={s.tip ? t(s.tip, s.vars) : t("去聽")}
        aria-label={`${t("去聽")} ${clock(s.ms)}`}
        aria-pressed={on}
        onClick={() => listen(id, s.ms)}
        className={`mono inline-flex h-6 items-center gap-1 rounded px-1.5 tabular-nums ${on ? "bg-fg/15 text-fg" : last ? "bg-fg/10 text-fg/90" : "text-fg/65 hover:bg-fg/10 hover:text-fg"}`}
      >
        <Icon icon={on ? Square : Play} size={12} />
        {clock(s.ms)}
      </button>
    );
  };

  return (
    <section aria-label={t("輸出前檢查")} data-testid="render-checks" className="rounded-md border border-fg/10 px-3 py-2 text-xs">
      <div className="flex h-7 items-center gap-2">
        <Icon icon={Headphones} size={14} className="text-fg/55" />
        <span className="font-medium text-fg/85">{t("可以先聽一下")}</span>
        <span className="text-fg/45">{t("不處理也能輸出")}</span>
        {heard !== null && (
          <Button variant="ghost" iconRight={MoveRight} className="-mr-2 ml-auto !px-2 !text-xs" title={t("關掉視窗，播放線停在 {at}。改好再按輸出", { at: clock(heard.ms) })} onClick={() => goTo(heard.ms)} data-testid="render-goto">
            {t("去時間軸改")}
          </Button>
        )}
      </div>
      <div className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        {findings.map((f) => {
          const all = open.includes(f.id);
          const shown = all ? f.spots : firstSpots(f.spots);
          const more = f.spots.length - shown.length;
          const repair = fix(f.id);
          return (
            <div key={f.id} className="contents" data-check={f.id}>
              <span className="cursor-help leading-6 text-fg/75" title={t(f.detail)}>
                {t(f.title, f.vars)}
                {f.spots.length > 1 && <span className="ml-1.5 tabular-nums text-fg/45">{t("{n} 處", { n: f.spots.length })}</span>}
              </span>
              <div className={`flex min-w-0 flex-wrap items-center gap-x-0.5 ${all ? "max-h-32 overflow-auto" : ""}`}>
                {shown.map((s) => chip(f.id, s))}
                {f.id === "no-words" && <span className="px-1.5 text-fg/55">{t("字幕不會有這段")}</span>}
                {f.id === "qc-dc" && <span className="px-1.5 text-fg/55">{t("平常聽不出來")}</span>}
                {more > 0 && (
                  <button type="button" title={t("現在列的是最明顯的 {n} 處", { n: shown.length })} onClick={() => setOpen([...open, f.id])} className="h-6 rounded px-1.5 text-fg/55 hover:bg-fg/10 hover:text-fg">
                    {t("還有 {n} 處", { n: more })}
                  </button>
                )}
                {repair &&
                  (repair.done ? (
                    <span className="px-1.5 text-success">{repair.label ?? t("已加修復")}</span>
                  ) : (
                    <button type="button" className="h-6 rounded px-1.5 text-accent hover:bg-accent/10" onClick={repair.run} data-testid={`repair-${f.id}`}>
                      {repair.label ?? t("一鍵修")}
                    </button>
                  ))}
              </div>
            </div>
          );
        })}
      </div>
      {rest && <div className="mt-1.5 flex flex-col gap-1">{rest}</div>}
    </section>
  );
}
