// 最後更新：2027-01-02 15:01（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：接錄音時標題講接錄音，算波形寫在小字
import { useCallback, useEffect, useRef, useState } from "react";
import { TriangleAlert } from "lucide-react";
import { openMedia, analyzeWithPreflight } from "../commands/appActions";
import { useT } from "../i18n";
import { ensureLocalAnalysis } from "../pipeline/waveform";
import { cancelNow, canWork, CLOSED, jobNow, leftMs, nextWin, useIntake, type Failure } from "../store/intake";
import { useJobs, type Job } from "../store/jobs";
import { useProject } from "../store/project";
import { paceText } from "../transcript/pace";
import { useUi } from "../ui";
import { Button, Icon, Modal, Spinner } from "../ui/index";

const TICK_MS = 150;

type T = ReturnType<typeof useT>;

/** 現在在做什麼，講給沒剪過的人聽。 */
function titleOf(t: T, j: Job | null): string {
  if (!j) return t("正在讀錄音");
  if (j.kind === "analyze") return t("正在把聲音變成字");
  if (j.kind === "waveform") return t("正在畫出聲音的波形");
  return j.step;
}

function leftText(t: T, ms: number): string {
  return ms < 60_000 ? t("大約還要 {n} 秒", { n: Math.ceil(ms / 10_000) * 10 }) : t("大約還要 {n} 分鐘", { n: Math.ceil(ms / 60_000) });
}

/**
 * 分軌、接錄音、算波形、聽寫的時候，畫面中間講現在在做什麼。左下角那一列小，第一次用的人看不到，會以為壞了。
 * 進度來源就是左下角的工作清單，一個步驟接一個步驟都在同一個視窗。
 */
export default function IntakeProgress() {
  const t = useT();
  const jobs = useJobs((s) => s.jobs);
  const main = useProject((s) => s.activeMediaId);
  const { open, folded, failed } = useIntake();
  const asking = useUi((s) => !!(s.confirmReq || s.pickReq || s.promptReq));
  const win = useRef(CLOSED);
  const [, beat] = useState(0);
  /** 兩個步驟中間的空檔照講上一件，字不會跳來跳去。 */
  const last = useRef<Job | null>(null);
  const phase = useRef({ key: "", at: 0 });

  useEffect(() => {
    const timer = setInterval(() => {
      const now = Date.now();
      const s = useIntake.getState();
      const { jobs } = useJobs.getState();
      const job = jobNow(jobs, useProject.getState().activeMediaId);
      const ui = useUi.getState();
      const busy = s.running > 0 || !!job;
      const was = win.current;
      // 正在講的那一件失敗了：在這裡講，不用去左下角找
      const gone = was.open && last.current && jobs.find((j) => j.id === last.current!.id);
      if (gone && gone.status === "error" && !s.folded) {
        useIntake.setState({ failed: [...s.failed, { what: gone.kind === "analyze" ? "words" : gone.kind === "waveform" ? "wave" : "add", why: gone.error ?? "" }] });
        last.current = null;
      }
      win.current = nextWin(was, { busy, asking: !!(ui.confirmReq || ui.pickReq || ui.promptReq) }, now);
      if (job) {
        last.current = job;
        const key = `${job.id}:${job.step}`;
        if (phase.current.key !== key) phase.current = { key, at: now };
      }
      if (!win.current.open) {
        last.current = null;
        if (s.folded && !busy) useIntake.setState({ folded: false });
      }
      const show = (win.current.open && !s.folded) || useIntake.getState().failed.length > 0;
      if (show !== s.open) useIntake.setState({ open: show });
      if (show) beat((n) => n + 1);
    }, TICK_MS);
    return () => clearInterval(timer);
  }, []);

  const fold = useCallback(() => canWork() && useIntake.setState({ folded: true, open: false }), []);
  const clear = useCallback(() => useIntake.setState({ failed: [] }), []);

  if (!open || asking) return null;
  const job = jobNow(jobs, main);
  if (failed.length && !job && !useIntake.getState().running) return <Failed list={failed} onClose={clear} />;
  if (folded) return null;

  const say = job ?? last.current;
  const pct = job?.pct ?? null;
  const dur = useProject.getState().media.find((m) => m.id === main)?.probe?.duration_ms;
  const left = job && (job.kind === "stems" || job.kind === "waveform") ? leftMs(Date.now() - phase.current.at, pct) : null;
  const note = job?.kind === "analyze" ? paceText(job, dur) || job.step : left ? leftText(t, left) : (job?.detail ?? "");
  const free = canWork();
  return (
    <Modal
      onClose={fold}
      size="sm"
      zClass="z-[105]"
      className="!w-[360px]"
      dismissOnBackdrop={false}
      footer={
        <>
          <Button variant="ghost" size="md" disabled={!job?.cancel} onClick={() => job && cancelNow(job.id)} data-testid="intake-cancel">
            {t("取消")}
          </Button>
          {free && (
            <Button size="md" onClick={fold} data-testid="intake-fold">
              {t("先收起來")}
            </Button>
          )}
        </>
      }
    >
      <div data-testid="intake" data-kind={say?.kind ?? "read"}>
        <h2 className="flex items-center gap-2.5 text-[15px] font-medium text-fg" aria-live="polite">
          <Spinner size={16} className="text-fg/70" />
          <span className="min-w-0 flex-1">{titleOf(t, say)}</span>
          {pct != null && <span className="mono text-sm text-fg/60">{Math.round(pct)}%</span>}
        </h2>
        <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-fg/12">
          {pct == null ? (
            <div className="progress-track h-full">
              <div className="progress-thumb !h-full !bg-fg/80" />
            </div>
          ) : (
            <div className="h-full rounded-full bg-fg/80 transition-[width]" style={{ width: `${Math.max(2, Math.min(100, pct))}%` }} />
          )}
        </div>
        {/* 會講還要多久的那幾種先留好位置，字出來時視窗不會跳 */}
        {(note || job?.kind === "stems" || job?.kind === "analyze" || (job?.kind === "merge" && job.mediaId)) && <p className="mt-2.5 min-h-5 text-xs tabular-nums text-fg/60">{note}</p>}
      </div>
    </Modal>
  );
}

const TITLE: Record<Failure["what"], string> = { add: "錄音沒有放成功", split: "麥克風沒有分開", words: "沒有聽寫成功", wave: "波形沒有畫出來" };
const NEXT: Record<Failure["what"], string> = {
  add: "原本的錄音檔沒有動。再選一次，或換一個檔試試。",
  split: "先當成一般錄音放進來了，照樣可以剪。",
  words: "錄音還在，可以再試一次。",
  wave: "錄音還在，可以再試一次。",
};

function Failed({ list, onClose }: { list: readonly Failure[]; onClose: () => void }) {
  const t = useT();
  const { what } = list[list.length - 1];
  const again = () => {
    onClose();
    const id = useProject.getState().activeMediaId;
    if (what === "add") void openMedia();
    else if (id && what === "words") analyzeWithPreflight(id);
    else if (id) void ensureLocalAnalysis(id).catch(() => {});
  };
  return (
    <Modal
      onClose={onClose}
      size="sm"
      zClass="z-[105]"
      className="!w-[380px]"
      footer={
        <>
          <Button variant="ghost" size="md" onClick={onClose}>
            {t("關閉")}
          </Button>
          {what !== "split" && (
            <Button size="md" onClick={again} data-testid="intake-again">
              {what === "add" ? t("重新選檔") : t("再試一次")}
            </Button>
          )}
        </>
      }
    >
      <div role="alert" data-testid="intake-failed">
        <h2 className="flex items-center gap-2.5 text-[15px] font-medium text-fg">
          <Icon icon={TriangleAlert} size={17} className="text-danger" />
          {t(TITLE[what])}
        </h2>
        {list.map((x, i) => (
          <p key={i} className="mt-3 break-words text-sm text-danger-ink">
            {x.why}
          </p>
        ))}
        <p className="mt-3 text-sm text-fg/70">{t(NEXT[what])}</p>
      </div>
    </Modal>
  );
}
