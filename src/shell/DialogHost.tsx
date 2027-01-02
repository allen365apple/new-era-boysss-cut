// 最後更新：2027-01-02 20:20（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新視窗：匯入別的軟體的剪接
import { useEffect, type ComponentType } from "react";
import { selectActiveMedia, useProject } from "../store/project";
import { useDialogs, type DialogId } from "../store/dialogs";
import lazyOverlay from "../ui/lazyOverlay";

/**
 * 依 dialogs store 的堆疊掛載對話框。每個對話框各自 code-split（開了才抓 chunk）。
 *
 * `needs: "media"` 的對話框在 active media 消失時自動關掉 —— 以前是 JSX 裡 `{open && active && …}`，
 * 現在集中在這裡。
 */
type Needs = "none" | "media";

type HostProps = { mediaId: string | null; onClose: () => void } & Record<string, unknown>;
type AnyComp = ComponentType<HostProps>;

/** 各對話框的 props 形狀不同（有的 mediaId 是 string、有的沒有）；由 REG 的 needs 保證掛載時型別成立。 */
function dlg<P extends object>(load: () => Promise<{ default: ComponentType<P> }>): AnyComp {
  return lazyOverlay(load) as unknown as AnyComp;
}

const REG: Record<DialogId, { comp: AnyComp; needs: Needs }> = {
  settings: { comp: dlg(() => import("../dialogs/SettingsDialog")), needs: "none" },
  about: { comp: dlg(() => import("../dialogs/AboutDialog")), needs: "none" },
  shortcuts: { comp: dlg(() => import("../dialogs/ShortcutsHelp")), needs: "none" },
  palette: { comp: dlg(() => import("./CommandPalette")), needs: "none" },
  render: { comp: dlg(() => import("../dialogs/RenderDialog")), needs: "media" },
  captions: { comp: dlg(() => import("../dialogs/CaptionsDialog")), needs: "none" },
  effect: { comp: dlg(() => import("../dialogs/EffectDialog")), needs: "media" },
  introOutro: { comp: dlg(() => import("../dialogs/IntroOutroDialog")), needs: "media" },
  convert: { comp: dlg(() => import("../dialogs/ConvertDialog")), needs: "none" },
  merge: { comp: dlg(() => import("../dialogs/MergeDialog")), needs: "none" },
  versions: { comp: dlg(() => import("../dialogs/VersionsDialog")), needs: "media" },
  report: { comp: dlg(() => import("../dialogs/ReportDialog")), needs: "none" },
  fixBug: { comp: dlg(() => import("../dialogs/FixBugDialog")), needs: "none" },
  importTimeline: { comp: dlg(() => import("../dialogs/ImportTimelineDialog")), needs: "none" },
  aiPick: { comp: dlg(() => import("../dialogs/AiPickDialog")), needs: "media" },
  glossary: { comp: dlg(() => import("../dialogs/HotwordsDialog")), needs: "none" },
  glossaryCheck: { comp: dlg(() => import("../dialogs/GlossaryCheckDialog")), needs: "media" },
  speechModels: { comp: dlg(() => import("../dialogs/SpeechModelsDialog")), needs: "none" },
};

export default function DialogHost() {
  const stack = useDialogs((s) => s.stack);
  const close = useDialogs((s) => s.close);
  const active = useProject(selectActiveMedia);
  const activeId = active?.id ?? null;

  useEffect(() => {
    if (activeId) return;
    for (const e of useDialogs.getState().stack) if (REG[e.id].needs === "media") close(e.id);
  }, [activeId, close]);

  return (
    <>
      {stack.map((e) => {
        const { comp: C, needs } = REG[e.id];
        if (needs === "media" && !activeId) return null;
        return <C key={e.key} mediaId={activeId} {...e.props} onClose={() => close(e.id)} />;
      })}
    </>
  );
}
