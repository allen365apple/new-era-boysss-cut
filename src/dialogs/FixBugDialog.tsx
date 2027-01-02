// 最後更新：2027-01-02 15:59（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新檔：自己修 Bug：整段話給他複製，貼到自己的 Claude Code 或 Codex
import { Copy, Wrench } from "lucide-react";
import { useT } from "../i18n";
import { FIX_PROMPT } from "../report/fixPrompt";
import { copyToClipboard } from "../ui";
import { Button, Modal } from "../ui/index";

/** 剪輯台裡的 AI 助手只碰得到這一集，改不了程式，所以這一段是貼到別的地方用的。 */
export default function FixBugDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  return (
    <Modal
      title={t("自己修 Bug")}
      icon={Wrench}
      size="md"
      onClose={onClose}
      bodyClassName="space-y-3 px-5 py-4"
      footer={
        <Button icon={Copy} onClick={() => void copyToClipboard(t(FIX_PROMPT), t("已複製"))} data-testid="fix-copy">
          {t("複製")}
        </Button>
      }
    >
      <p className="text-[13px] leading-relaxed text-fg/80">{t("貼到你電腦上的 Claude Code 或 Codex，它會一步一步帶你修好、送出去。")}</p>
      <div className="max-h-[46vh] overflow-auto whitespace-pre-wrap break-words rounded-md bg-inset px-3.5 py-3 text-xs leading-[1.7] text-fg/75" tabIndex={0} data-testid="fix-prompt">
        {t(FIX_PROMPT)}
      </div>
    </Modal>
  );
}
