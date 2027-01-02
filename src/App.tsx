// 最後更新：2027-01-02 14:07（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：掛上放錄音時的進度視窗
import { askStudio } from "./web/studioBack";
import { lookAtLink } from "./web/studioLink";
import { useEffect } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { errMessage } from "./api";
import { installCommands } from "./commands";
import * as A from "./commands/appActions";
import { hideBootSplash } from "./bootSplash";
import { installHotkeys } from "./hotkeys";
import { installAutosave } from "./pipeline/persist";
import PublishPage from "./publish/PublishPage";
import DialogHost from "./shell/DialogHost";
import ProShell from "./shell/ProShell";
import { installPlayer } from "./engine/player";
import { installChat } from "./store/chat";
import { installHistory } from "./store/history";
import { useProject } from "./store/project";
import { useSettings } from "./store/settings";
import { useUi } from "./store/ui";
import { applyAppTheme, useTheme } from "./theme";
import { installTimelineSync } from "./timeline/sync";
import { toast, UiHost } from "./ui";
import { TooltipHost } from "./ui/index";
import { installWebDrop, zoneUnder } from "./web/drop";
import { isWeb } from "./web/env";
import { isPublishPage } from "./web/publish";
import { installWebSession, lastSession } from "./web/session";
import { installTabs } from "./web/tabs";
import { loadTeamDefaults } from "./web/team";
import { checkForUpdate } from "./web/update";
import { installPlace, restorePlayhead, settled } from "./web/window";
import IntakeProgress from "./shell/IntakeProgress";
import AutoSteps from "./sound/panel/AutoSteps";
import { loadGuide } from "./journal/guide";
import WebStatus from "./web/WebStatus";
import Guide from "./guide/Guide";
import { welcomeFirstTime } from "./guide/run";

let webSessionResumed = false;

/** 同一個網站有兩頁：剪輯台，和網址帶記號、另外開的上架台。一頁從頭到尾只會是其中一種。 */
export default function App() {
  return isPublishPage() ? <PublishPage /> : <Editor />;
}

/**
 * 剪輯台的根：啟動效果 + 選一個殼。所有「動作」在 commands/（指令註冊表），所有對話框在 DialogHost。
 */
function Editor() {
  // 指令註冊表 + 反應性訂閱（冪等，StrictMode 跑兩次沒關係）
  useEffect(() => installCommands(), []);
  // 時間軸要先更新長度，播放引擎再讀
  useEffect(() => installTimelineSync(), []);
  useEffect(() => installPlayer(), []);
  // AI 對話：開始聽 AI 的回覆、登記它能用的剪輯工具（整個程式一次）
  useEffect(() => installChat(), []);
  useEffect(() => installHistory(), []);

  // 啟動：套主題、載設定並探測工具狀態。
  useEffect(() => {
    applyAppTheme(useTheme.getState().themeId);
    void useSettings.getState().load().then(async () => {
      void loadTeamDefaults();
      void loadGuide();
      checkForUpdate();
      void lookAtLink();
      if (!isWeb() || webSessionResumed) return;
      webSessionResumed = true;
      // 分頁重新整理之後回到剛才剪的地方
      const last = await lastSession().catch(() => null);
      if (last && !useProject.getState().media.length) {
        await A.loadProject(last).catch((e) => toast.error(errMessage(e)));
        restorePlayhead(last);
      }
      void welcomeFirstTime(last).catch(() => {});
    });
    hideBootSplash();
  }, []);

  // 工作台可能是在別的地方裝好或解除的：切回來時再看一次
  useEffect(() => {
    const back = () => void (document.visibilityState === "visible" && askStudio());
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, []);

  // 自動儲存：專案已有路徑且 dirty → 2 秒後靜默存檔（含逐字稿 / 決策）。
  useEffect(() => installAutosave(), []);

  useEffect(() => installWebSession(), []);
  // 更新、重新整理之後從同一個地方接著剪
  useEffect(() => installPlace(), []);
  // 上架台那一頁要接手、或請這一頁接回去的時候，靠這個講話
  useEffect(() => installTabs("editor", () => settled(A.flushProject)), []);

  // 拖放音檔 / 專案檔。
  useEffect(() => {
    if (isWeb()) return installWebDrop((paths, zone) => void (zone ? A.addTo(zone, paths) : A.openPaths(paths)));
    let un: (() => void) | undefined;
    getCurrentWebview()
      .onDragDropEvent((ev) => {
        const ui = useUi.getState();
        if (ev.payload.type === "enter" || ev.payload.type === "over") {
          if (!ui.dragOver) ui.setDragOver(true);
          return;
        }
        ui.setDragOver(false);
        if (ev.payload.type !== "drop") return;
        const paths = ev.payload.paths.filter((p) => A.isAudioPath(p) || p.endsWith(".aicut.json"));
        const { x, y } = ev.payload.position.toLogical(window.devicePixelRatio);
        const zone = zoneUnder(document.elementFromPoint(x, y));
        if (paths.length) void (zone ? A.addTo(zone, paths) : A.openPaths(paths));
      })
      .then((f) => {
        un = f;
      })
      .catch(() => {});
    return () => un?.();
  }, []);

  // 快捷鍵：絕大多數由指令註冊表派發；只有 JKL 與方向鍵手寫。
  useEffect(() => installHotkeys({ shuttle: A.shuttle, nudge: A.nudge }), []);

  return (
    <div className="h-full flex flex-col">
      <ProShell />
      <DialogHost />
      <AutoSteps />
      <IntakeProgress />
      <UiHost />
      <TooltipHost />
      <WebStatus />
      <Guide />
    </div>
  );
}
