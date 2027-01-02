// 最後更新：2027-01-02 14:21（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：最上面多一排最常用的八個大鍵帽；表格跟練習場的總整理共用
import { Keyboard } from "lucide-react";
import { GROUP_LABEL, commandLabel } from "../commands/menuModel";
import { commandsWithShortcuts, useCommandTick } from "../commands/registry";
import { formatShortcut, keysInText } from "../commands/shortcut";
import type { CommandGroup } from "../commands/types";
import { Button, Modal, Hint } from "../ui/index";
import { KeyWall } from "../ui/KeyCaps";
import { useT } from "../i18n";

/**
 * 沒有登記成指令、由手寫程式或滑鼠手勢處理的那幾條。
 * 其餘全部從指令註冊表產生 —— 以前這張表是手抄的，漏了 Alt+X、Shift+I/O 之類的東西。
 */
const MANUAL_ROWS: [string, string][] = [
  ["J / K / L", "轉盤：倒退 / 停 / 前進，連按一次快 0.5 倍：1x → 1.5x → 2x … 5x，再按回到 1x（J 與 L 互相抵銷；按住 K 再點是 0.5x 慢速）"],
  ["← / →", "一格（1/30 秒；Shift：1 秒；Alt：微調 10 ms，Alt+Shift：1 ms）"],
  ["Ctrl+滾輪 / 滾輪", "以播放線為中心縮放 / 放大後水平捲動"],
  ["點或拖時間尺", "播放線到那裡；正在播就從那裡接著播"],
  ["拖片段", "換位置、換軌；按住 Alt 是複製一份"],
  ["拖片段邊緣", "修剪；兩段相連的地方是一起移"],
  ["拖空白處", "框選；按住 Ctrl 是加進去"],
  ["Ctrl+點 / Shift+點片段", "加入或移除 / 從上一個點的選到這一段"],
  ["Ctrl+Shift+點 / Ctrl+Alt+點片段", "從這一段往後 / 往前全選，按著就能整群拖（鎖住的不選）"],
  ["拖兩條軌中間", "改軌道高度；按兩下還原"],
  ["Shift+點逐字稿的字", "從上一個點的字選到這個字"],
];

const GROUP_ORDER: CommandGroup[] = ["playback", "edit", "select", "view", "effect", "repair", "file", "tool", "ai", "help"];

/** 全部的快捷鍵。練習場練完也用這一張。 */
export function ShortcutTable() {
  const t = useT();
  useCommandTick();
  const byGroup = new Map<CommandGroup, ReturnType<typeof commandsWithShortcuts>>();
  for (const c of commandsWithShortcuts()) {
    if (c.id === "playback.shuttle") continue; // MANUAL_ROWS 已經講得更清楚
    const arr = byGroup.get(c.group) ?? [];
    arr.push(c);
    byGroup.set(c.group, arr);
  }
  return (
    <table className="w-full text-left text-sm">
        <tbody>
          {GROUP_ORDER.map((g) => {
            const cmds = byGroup.get(g);
            if (!cmds?.length) return null;
            return [
              <tr key={`g-${g}`}>
                <td colSpan={2} className="pt-3 pb-1 text-[11px] text-fg/50">
                  {t(GROUP_LABEL[g])}
                </td>
              </tr>,
              ...cmds.map((c) => (
                <tr key={c.id} className="border-b border-fg/5">
                  <td className="py-1.5 pr-3 mono text-fg/80 whitespace-nowrap">{(c.shortcuts ?? []).map((x) => formatShortcut(x)).join(" / ")}</td>
                  <td className="py-1.5 text-fg/60">{commandLabel(c)}</td>
                </tr>
              )),
            ];
          })}
          <tr>
            <td colSpan={2} className="pt-3 pb-1 text-[11px] text-fg/50">
              {t("滑鼠與手勢")}
            </td>
          </tr>
          {MANUAL_ROWS.map(([k, v]) => (
            <tr key={k} className="border-b border-fg/5">
              <td className="py-1.5 pr-3 mono text-fg/80 whitespace-nowrap">{keysInText(t(k))}</td>
              <td className="py-1.5 text-fg/60">{keysInText(t(v))}</td>
            </tr>
          ))}
        </tbody>
      </table>
  );
}

export default function ShortcutsHelp({ onClose }: { onClose: () => void }) {
  const t = useT();
  return (
    <Modal open onClose={onClose} title={t("快捷鍵")} icon={Keyboard} size="md" footer={<Button variant="primary" onClick={onClose}>{t("關閉")}</Button>}>
      <Hint inTitle text={keysInText(t("找不到功能在哪？按 Ctrl+K 直接搜。"))} />
      <KeyWall />
      <ShortcutTable />
    </Modal>
  );
}
