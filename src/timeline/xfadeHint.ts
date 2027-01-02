// 最後更新：2027-01-02 06:51（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新檔：第一次加交叉淡化時，說明它在做什麼、怎麼調、怎麼拿掉
import { practicing } from "../guide/flag";
import { t } from "../i18n";
import { toast } from "../ui";

const KEY = "aicut:seen:xfade";

/** 這台電腦第一次加上交叉淡化才講，只講一次。練習場自己會教，不算。 */
export function explainXfadeOnce(): void {
  if (practicing()) return;
  try {
    if (localStorage.getItem(KEY)) return;
    localStorage.setItem(KEY, "1");
  } catch {
    return; // 記不住就不講，不然每加一個都講一次
  }
  toast.info(t("加好了：前一段慢慢變小、後一段慢慢變大。拉它的邊邊調長短，不要就點它按 Delete"), { label: t("知道了"), onClick: () => {} });
}
