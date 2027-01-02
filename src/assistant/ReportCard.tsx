// 最後更新：2027-01-02 16:00（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：多一張示範用的回報卡片，給新手教學看
// 卡片上看到的就是會送出去的全部，按送出才會送。
import { useEffect, useState, type ReactNode } from "react";
import { Bug, Check, ExternalLink, Lightbulb, MessageSquareText, Minus, type LucideIcon } from "lucide-react";
import { api } from "../api";
import { TEAM_ISSUES_URL } from "../brand";
import { useT } from "../i18n";
import { bodyOf, plain, type ReportState } from "../report/compose";
import { sendReport, stateOf } from "../report/send";
import { useChat } from "../store/chat";
import { Button, Icon } from "../ui/index";
import type { Part } from "./record";

type Report = Extract<Part, { kind: "report" }>;
interface Props {
  part: Report;
  mediaId: string;
  msgId: string;
}

const AFTER: Record<ReportState, { icon: LucideIcon; title: string; text: string }> = {
  open: { icon: MessageSquareText, title: "謝謝回報", text: "做剪輯台的人會看。修好了這裡會告訴你。" },
  known: { icon: MessageSquareText, title: "這件事有人回報過了", text: "已經併到先前那一則，一起處理。" },
  done: { icon: Check, title: "這件事處理好了", text: "更新剪輯台就有。" },
};

export default function ReportCard(p: Props) {
  const t = useT();
  if (p.part.status === "pending") return <Offer {...p} />;
  if (p.part.status === "sent") return <Sent {...p} />;
  return (
    <p className="flex items-center gap-1.5 text-xs text-fg/60" data-testid="ai-report-declined">
      <Icon icon={Minus} size={12} />
      {t("沒有送出回報")}
    </p>
  );
}

function Offer({ part, mediaId, msgId }: Props) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState("");
  const settle = (done: Partial<Report>) => useChat.getState().report(mediaId, msgId, part.id, done);
  const idea = part.type === "idea";

  const send = async () => {
    setBusy(true);
    setWhy("");
    const r = await sendReport(part.type, part.title, bodyOf(part.text, part.extra));
    setBusy(false);
    if ("why" in r) setWhy(r.why);
    else settle({ status: "sent", number: r.number });
  };

  return (
    <Card icon={idea ? Lightbulb : Bug} title={idea ? t("有想法？送給做剪輯台的人") : t("發現問題？送出去讓人修好它")} testid="ai-report">
      <p className="text-xs leading-relaxed text-fg/60">{idea ? t("按「送出」後，下面這段話會放到公開的網頁（GitHub），誰都看得到。會附上剪輯台版本和電腦系統，沒有你的名字。") : t("按「送出」後，下面這段話會放到公開的網頁（GitHub），誰都看得到。會附上剪輯台版本、電腦系統和最近的錯誤訊息，沒有你的名字。")}</p>
      <blockquote className="max-h-72 space-y-1.5 overflow-y-auto border-l-2 border-fg/20 pl-3 leading-relaxed" data-testid="ai-report-quote">
        <strong className="block break-words font-medium text-fg">{part.title}</strong>
        <p className="whitespace-pre-wrap break-words text-fg/80">{part.text}</p>
        <p className="whitespace-pre-wrap break-words text-xs text-fg/60" data-testid="ai-report-extra">
          {plain(part.extra)}
        </p>
      </blockquote>
      {why && (
        <p role="alert" className="text-xs leading-relaxed text-danger-ink" data-testid="ai-report-why">
          {t("沒有送出：{why}", { why })}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" disabled={busy} onClick={() => settle({ status: "declined" })} data-testid="ai-report-no">
          {t("先不要")}
        </Button>
        <Button loading={busy} onClick={() => void send()} data-testid="ai-report-send">
          {t("送出")}
        </Button>
      </div>
    </Card>
  );
}

function Sent({ part, mediaId, msgId }: Props) {
  const t = useT();
  const state = part.state ?? "open";
  // 打開對話時看一下 GitHub 上處理到哪了；有結果的就不用再問
  useEffect(() => {
    if (!part.number || state !== "open") return;
    let live = true;
    void stateOf(part.number).then((s) => {
      if (live && s && s !== "open") useChat.getState().report(mediaId, msgId, part.id, { state: s });
    });
    return () => {
      live = false;
    };
  }, [part.number, part.id, state, mediaId, msgId]);
  const a = AFTER[state];
  return (
    <Card icon={a.icon} title={t(a.title)} testid="ai-report-sent" state={state}>
      <p className="break-words leading-relaxed text-fg/80">
        {part.title}
        {!!part.number && (
          <button
            type="button"
            title={t("在 GitHub 打開")}
            onClick={() => void api.openExternal(`${TEAM_ISSUES_URL}/${part.number}`)}
            className="ml-1.5 inline-flex items-center gap-0.5 text-fg/60 underline decoration-fg/30 underline-offset-2 hover:text-fg"
            data-testid="ai-report-link"
          >
            #{part.number}
            <Icon icon={ExternalLink} size={11} />
          </button>
        )}
      </p>
      <p className="text-xs leading-relaxed text-fg/60">{t(a.text)}</p>
    </Card>
  );
}

/** 新手教學給人看的樣子：按不動，也不會送出。 */
export function SampleReport() {
  const t = useT();
  return (
    // React 18 的型別還沒有 inert
    <div {...{ inert: "" }} className="mt-3" data-testid="ai-report-sample">
      <Card icon={Bug} title={t("發現問題？送出去讓人修好它")} testid="ai-report-demo">
        <blockquote className="space-y-1 border-l-2 border-fg/20 pl-3 text-xs leading-relaxed">
          <strong className="block font-medium text-fg">{t("按分割沒有反應")}</strong>
          <p className="text-fg/70">{t("播放線在片段中間，按了分割，片段沒有切開。")}</p>
        </blockquote>
        <div className="flex justify-end gap-2">
          <Button variant="ghost">{t("先不要")}</Button>
          <Button>{t("送出")}</Button>
        </div>
      </Card>
    </div>
  );
}

function Card({ icon, title, testid, state, children }: { icon: LucideIcon; title: string; testid: string; state?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="space-y-2.5 rounded-2xl border border-fg/12 bg-fg/[0.03] px-[13px] py-3 text-[13px]" data-testid={testid} data-state={state}>
      <h3 className="flex items-center gap-1.5 font-medium text-fg">
        <Icon icon={icon} size={14} className="shrink-0 text-fg/60" />
        {title}
      </h3>
      {children}
    </section>
  );
}
