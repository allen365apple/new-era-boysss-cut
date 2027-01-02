// 最後更新：2027-01-02 14:49（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：存好了一直寫著「已儲存」
import { Check } from "lucide-react";
import { commandLabel } from "../commands/menuModel";
import { command, runCommand, useCommandTick } from "../commands/registry";
import { formatShortcut } from "../commands/shortcut";
import type { Command } from "../commands/types";
import { STUDIO_LOGO, STUDIO_NAME } from "../brand";
import { useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { NAME_MAX } from "../project/format";
import { useEdits } from "../store/edits";
import { usePractice } from "../guide/flag";
import { useProject } from "../store/project";
import Icon from "../ui/Icon";
import { Input } from "../ui/Input";
import MenuBar from "./MenuBar";
import ModelMenu from "./ModelMenu";
import { saveState, type SaveState } from "./saveState";
import { PANEL_OFF, PANEL_ON, PANEL_SWITCH } from "./toolbarStyle";
import { useProbeLoop } from "./StatusBar";

/** 不同類的按鈕中間那條小灰線。 */
const LINE = <span className="mx-1 h-5 w-px shrink-0 bg-fg/10" aria-hidden />;

const BOX = "relative grid h-8 w-9 shrink-0 place-items-center rounded-md transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-accent/60";

const SAVE_TEXT: Record<SaveState, string> = { saving: "暫存中", unsaved: "未儲存", draft: "已自動暫存", saved: "已儲存" };
const SAVE_BOX = "col-start-1 row-start-1 flex shrink-0 items-center gap-1 whitespace-nowrap px-1.5 py-1 text-[11px]";

/** 存檔狀態：沒存到前面有警示點，存好了有小勾勾。 */
function SaveMark({ state }: { state: SaveState }) {
  const t = useT();
  return (
    <>
      {state === "unsaved" && <span className="h-1.5 w-1.5 rounded-full bg-warning" aria-hidden />}
      {state === "saved" && <Icon icon={Check} size={12} />}
      {t(SAVE_TEXT[state])}
    </>
  );
}

/** 檔名去掉副檔名。 */
const bare = (name: string) => name.replace(/\.[A-Za-z0-9]{2,5}$/, "");

/** 上方工具列：全部從指令註冊表長出來，沒有 props。 */
export default function Toolbar() {
  const t = useT();
  useCommandTick();
  useProbeLoop();
  const practice = usePractice((s) => s.on);
  const path = useProject((s) => s.path);
  const state = useProject((s) => saveState(s, practice));
  // 這一集的名字：現在開著的那個音檔
  const episode = useProject((s) => s.media.find((m) => m.id === s.activeMediaId)?.name);
  // 專案名稱：自己取過就用取的，沒有就是音檔的名字
  const named = useProject((s) => s.name);
  const shown = named ?? (episode ? bare(episode) : "");
  // 接下來會復原／重做哪一個動作
  const undo = useEdits((s) => s.past[s.past.length - 1]?.label);
  const redo = useEdits((s) => s.future[s.future.length - 1]?.label);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const cancelled = useRef(false);
  useEffect(() => {
    if (editing) field.current?.select();
  }, [editing]);
  const rename = () => {
    cancelled.current = false;
    setDraft(shown);
    setEditing(true);
  };
  /** 改好了：跟音檔的名字一樣、或清空，都當成沒取名。 */
  const commit = () => {
    setEditing(false);
    if (cancelled.current) return;
    const v = draft.replace(/\s+/g, " ").trim();
    useProject.getState().setName(!v || (episode && v === bare(episode)) ? null : v);
  };

  const tipOf = (c: Command): string => {
    const en = c.enabled();
    const key = c.shortcuts?.length ? `（${formatShortcut(c.shortcuts[0])}）` : "";
    if (!en.ok) return `${commandLabel(c)}${key}\n${t(en.why)}`;
    const what = c.id === "edit.undo" ? undo : c.id === "edit.redo" ? redo : undefined;
    if (c.id !== "file.save") return `${commandLabel(c)}${what ? `：${t(what)}` : ""}${key}`;
    const more = state === "saved" ? path : state && t(SAVE_TEXT[state]);
    return `${commandLabel(c)}${key}${more ? `\n${more}` : ""}`;
  };

  /** 開面板的開關：樣子跟旁邊的 AI 對話那顆一樣。 */
  const panel = (id: string) => {
    const c = command(id);
    if (!c?.icon) return null;
    const ok = c.enabled().ok;
    const on = ok && !!c.checked?.();
    return (
      <button key={id} type="button" aria-disabled={!ok} aria-pressed={on} aria-label={commandLabel(c)} title={tipOf(c)} data-cmd={id} onClick={() => void runCommand(id, "toolbar")} className={`${PANEL_SWITCH} ${!ok ? "cursor-default text-fg/60 opacity-40" : on ? PANEL_ON : PANEL_OFF}`}>
        <Icon icon={c.icon} size={17} />
      </button>
    );
  };

  const button = (id: string) => {
    const c = command(id);
    if (!c?.icon) return null;
    const ok = c.enabled().ok;
    return (
      <button
        key={id}
        type="button"
        // 不用 disabled：滑過去要看得到為什麼不能按，按下去 runCommand 也會說
        aria-disabled={!ok}
        aria-label={commandLabel(c)}
        title={tipOf(c)}
        data-cmd={id}
        onClick={() => void runCommand(id, "toolbar")}
        className={`${BOX} ${ok ? "text-fg/65 hover:bg-fg/10 hover:text-fg active:bg-fg/[0.14]" : "cursor-default text-fg/65 opacity-40"} ${ok && c.checked?.() ? "bg-fg/10" : ""}`}
      >
        <Icon icon={c.icon} size={18} />
      </button>
    );
  };

  /** 最右邊兩顆粉紅實心的：輸出、上架。 */
  const main = (id: string, label: string) => {
    const c = command(id);
    if (!c?.icon) return null;
    const ok = c.enabled().ok;
    return (
      <button type="button" aria-disabled={!ok} aria-label={commandLabel(c)} title={tipOf(c)} data-cmd={id} onClick={() => void runCommand(id, "toolbar")} className={`ml-1 flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-accent pl-2.5 pr-3 text-[13px] font-semibold text-on-accent transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-accent/60 ${ok ? "hover:bg-accent/90 active:bg-accent/80" : "cursor-default opacity-40"}`}>
        <Icon icon={c.icon} size={16} />
        {label}
      </button>
    );
  };

  const save = command("file.save");

  return (
    <div data-area="top" className="flex h-11 shrink-0 items-center gap-1 border-b border-fg/10 bg-bar px-1.5">
      {/* 左邊照順序：選單、logo、剪輯台的名字；開了音檔才在後面接專案名稱（點一下改名）、存檔狀態（按它＝存檔）、復原和重做。開檔在媒體那一塊的「＋」和選單裡，這裡不重複 */}
      <MenuBar />
      <span className="flex shrink-0 items-center gap-2 pl-0.5 pr-1" data-testid="brand">
        <img src={STUDIO_LOGO} alt="" draggable={false} className="h-7 w-7 shrink-0 rounded-md" />
        {/* 視窗很窄時先讓名字，右邊的輸出、上架要一直都在 */}
        <span className="hidden whitespace-nowrap text-[13px] font-semibold text-fg md:inline">{STUDIO_NAME}</span>
      </span>
      {episode && save && (
        <>
          {LINE}
          {editing ? (
            <Input
              ref={field}
              value={draft}
              maxLength={NAME_MAX}
              spellCheck={false}
              aria-label={t("專案名稱")}
              data-testid="episode-input"
              className="!w-[22rem] min-w-0 shrink"
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commit}
              onKeyDown={(e) => {
                // 中文輸入法選字時按的 Enter 不算
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Enter") e.currentTarget.blur();
                else if (e.key === "Escape") {
                  e.stopPropagation();
                  cancelled.current = true;
                  e.currentTarget.blur();
                }
              }}
            />
          ) : (
            <button type="button" title={t("點一下改專案名稱\n輸出的檔名也會用這個名字")} aria-label={`${t("專案名稱")} · ${shown}`} data-testid="episode" onClick={rename} className="min-w-0 max-w-[22rem] cursor-text truncate rounded-md px-1.5 py-1 text-left text-[13px] text-fg/85 transition-colors duration-150 hover:bg-fg/10 hover:text-fg focus-visible:outline-2 focus-visible:outline-accent/60">
              {shown}
            </button>
          )}
          {/* 存檔狀態會換字、會消失：位子固定留最長的那麼寬，後面的復原、重做才不會跑來跑去 */}
          <span className="grid shrink-0 items-center justify-items-start">
            {(Object.keys(SAVE_TEXT) as SaveState[]).map((x) => (
              <span key={x} aria-hidden className={`invisible ${SAVE_BOX}`}>
                <SaveMark state={x} />
              </span>
            ))}
            {state && (
              <button type="button" title={tipOf(save)} aria-label={`${t(SAVE_TEXT[state])} · ${commandLabel(save)}`} data-cmd="file.save" data-testid="save-state" onClick={() => void runCommand("file.save", "toolbar")} className={`${SAVE_BOX} rounded-md transition-colors duration-150 hover:bg-fg/10 active:bg-fg/[0.14] focus-visible:outline-2 focus-visible:outline-accent/60 ${state === "unsaved" ? "text-warning" : "text-fg/55"}`}>
                <SaveMark state={state} />
              </button>
            )}
          </span>
          {button("edit.undo")}
          {button("edit.redo")}
        </>
      )}
      <span className="ml-auto flex shrink-0 items-center gap-1">
        {/* 開面板的一組包在一起；小視窗自己一顆；輸出和上架是主要動作，照順序放最右邊 */}
        <span className="flex items-center gap-0.5 rounded-md bg-inset p-0.5" data-testid="panel-switches">
          {panel("view.sound")}
          {panel("view.effects")}
          {panel("view.railToggle")}
          <ModelMenu />
        </span>
        {LINE}
        {button("view.webWindow")}
        {main("file.export", t("輸出"))}
        {main("file.publish", t("上架"))}
      </span>
    </div>
  );
}
