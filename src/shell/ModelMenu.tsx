// 最後更新：2027-01-02 14:39（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：選單多一種 AI：共用的 Gemini 付費 API
// 工具列右上角的機器人：開關最右邊的 AI 對話窗格。小圓點是現在選的 AI 能不能用。
// 選哪一家、哪個模型在窗格裡送出旁邊的標誌（assistant/AiPanel.tsx）。
import { Bot } from "lucide-react";
import { useT } from "../i18n";
import { aiLabel, choiceOf, EFFORT_LABEL } from "../llm/models";
import { aiName, aiState, useSettings } from "../store/settings";
import { useChat } from "../store/chat";
import { flipPanel, useDock } from "../store/dock";
import { useUi } from "../store/ui";
import { Icon } from "../ui/index";
import { PANEL_OFF, PANEL_ON, PANEL_SWITCH } from "./toolbarStyle";

const DOT = { ready: "bg-success", login: "bg-warning", missing: "bg-danger", unset: "bg-danger", blocked: "bg-danger", checking: "bg-fg/30" } as const;

export default function ModelMenu() {
  const t = useT();
  const backend = useSettings((x) => x.s.agent_backend || "claude");
  const state = useSettings((x) => aiState(backend, x));
  const s = useSettings((x) => x.s);
  const live = useSettings((x) => x.models[backend]);
  const on = useUi((x) => x.aiOpen);
  // 開著、但被同一欄別的分頁蓋住：不算亮著，按一下是翻到前面
  const open = useDock((x) => on && !x.back.includes("ai"));
  // 收起來的時候它還在回：小圓點閃著，才知道沒有停
  const busy = useChat((x) => !!x.running) && !open;
  const { model, effort } = choiceOf(backend, s, live);
  return (
    <button
      type="button"
      onClick={() => flipPanel("ai", on, useUi.getState().setAiOpen)}
      aria-pressed={open}
      aria-label={t("AI 助手")}
      title={`${t("AI 助手")}\n${t("跟你接的 AI 聊這一集，或請它動手剪")}\n${aiLabel(t(aiName(backend)), model?.name, effort ? t(EFFORT_LABEL[effort] ?? effort) : null)}`}
      className={`${PANEL_SWITCH} ${open ? PANEL_ON : PANEL_OFF}`}
      data-testid="ai-toggle"
    >
      <Icon icon={Bot} size={17} className="text-ai" />
      <span className={`absolute right-1.5 top-1 h-1.5 w-1.5 rounded-full ${DOT[state]} ${busy ? "animate-pulse" : ""}`} aria-hidden />
    </button>
  );
}
