// 最後更新：2027-01-02 16:05（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：沒送出的原因比較長時，按鈕的字不會被擠成兩行
import { useState } from "react";
import { Bug, Check, Copy, ExternalLink, Send } from "lucide-react";
import { api } from "../api";
import { TEAM_ISSUES_URL } from "../brand";
import { useT } from "../i18n";
import { bodyOf, extras, plain, TEXT_MAX, TITLE_MAX } from "../report/compose";
import { troubles } from "../report/log";
import { sendReport, thisMachine, useReporter } from "../report/send";
import { copyToClipboard } from "../ui";
import { Button, Field, Icon, Input, Modal, Textarea } from "../ui/index";

/** 不小心關掉，打到一半的還在；送出就清掉。 */
let draft = { title: "", text: "" };

/** 自己填的回報（說明選單）。接了 AI 的人也可以直接跟它講，由它填成卡片（assistant/ReportCard）。 */
export default function ReportDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [title, setTitle] = useState(draft.title);
  const [text, setText] = useState(draft.text);
  const [name, setName] = useReporter();
  const [errors] = useState(troubles);
  const [attach, setAttach] = useState(true);
  const [now] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<number | null>(null);
  const [why, setWhy] = useState("");

  const extra = extras({ ...thisMachine(), name, troubles: attach ? errors : [], now });
  const body = bodyOf(text, extra);
  const edit = (next: Partial<typeof draft>) => {
    draft = { title, text, ...next };
    if (next.title !== undefined) setTitle(next.title);
    if (next.text !== undefined) setText(next.text);
  };

  const send = async () => {
    setBusy(true);
    setWhy("");
    const r = await sendReport("bug", title.trim(), body);
    setBusy(false);
    if ("why" in r) return setWhy(r.why);
    draft = { title: "", text: "" };
    setSent(r.number);
  };

  if (sent !== null)
    return (
      <Modal title={t("回報問題")} icon={Bug} size="sm" onClose={onClose} footer={<Button onClick={onClose}>{t("關閉")}</Button>}>
        <div className="flex items-center gap-2 px-5 py-6 text-[13px] text-fg/85" role="status" data-testid="report-sent">
          <Icon icon={Check} size={16} className="text-success" />
          <span className="flex-1">{sent ? t("送出了，編號 #{n}", { n: sent }) : t("送出了")}</span>
          {sent > 0 && (
            <Button icon={ExternalLink} onClick={() => void api.openExternal(`${TEAM_ISSUES_URL}/${sent}`)}>
              {t("打開來看")}
            </Button>
          )}
        </div>
      </Modal>
    );

  return (
    <Modal
      title={t("回報問題")}
      icon={Bug}
      size="md"
      onClose={onClose}
      bodyClassName="max-h-[70vh] space-y-3 overflow-y-auto px-5 py-4"
      footer={
        <>
          {why && (
            <span className="mr-auto text-xs text-danger-ink" role="alert" data-testid="report-why">
              {t("沒有送出：{why}", { why })}
            </span>
          )}
          {why && (
            <Button variant="ghost" icon={Copy} className="shrink-0 whitespace-nowrap" onClick={() => void copyToClipboard(`${title.trim()}\n\n${body}`, t("已複製"))}>
              {t("複製整份")}
            </Button>
          )}
          <Button icon={Send} className="shrink-0 whitespace-nowrap" loading={busy} disabled={!title.trim() || !text.trim()} onClick={() => void send()} data-testid="report-send">
            {t("送出")}
          </Button>
        </>
      }
    >
      <p className="text-xs leading-relaxed text-warning" data-testid="report-public">
        {t("會公開在 GitHub，誰都看得到。不要寫還沒上架的內容。")}
      </p>
      <Field label={t("哪裡壞了")}>
        <Input value={title} maxLength={TITLE_MAX} autoFocus={!title} onChange={(e) => edit({ title: e.target.value })} placeholder={t("例如：按分割沒有反應")} data-testid="report-title" />
      </Field>
      <Field label={t("怎麼發生的")}>
        <Textarea value={text} maxLength={TEXT_MAX} rows={9} onChange={(e) => edit({ text: e.target.value })} placeholder={t("你做了什麼、看到什麼、本來應該怎樣")} data-testid="report-text" />
      </Field>
      <Field label={t("你的稱呼（可以不填）")}>
        <Input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} data-testid="report-name" />
      </Field>
      <div>
        <div className="mb-1 flex items-center justify-between text-xs text-fg/60">
          <span>{t("一起附上")}</span>
          {errors.length > 0 && (
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={attach} onChange={(e) => setAttach(e.target.checked)} data-testid="report-attach" />
              {t("最近的錯誤訊息")}
            </label>
          )}
        </div>
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md bg-inset px-3 py-2 text-xs leading-5 text-fg/70" data-testid="report-extra">
          {plain(extra)}
        </pre>
      </div>
    </Modal>
  );
}
