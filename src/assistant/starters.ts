// 最後更新：2027-01-02 15:59（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新檔：常用指令的清單，最後兩個是「回報 Bug」「自己修 Bug」
import { Bug, Scissors, Star, Wrench, type LucideIcon } from "lucide-react";
import type { DialogId } from "../store/dialogs";

/** 按鈕上只寫短的，按下去放進輸入框的是完整的那一段（可以先改再送）。 */
interface Ask {
  id?: string;
  icon: LucideIcon;
  label: string;
  say: string;
}
/** 這裡的 AI 做不到的，開一個視窗。 */
interface Open {
  id?: string;
  icon: LucideIcon;
  label: string;
  open: DialogId;
}

export const STARTERS: (Ask | Open)[] = [
  {
    icon: Scissors,
    label: "思考如何精簡節目長度",
    say: "這一集有哪裡可以更精簡？列勾選項目給我。\n\n先把整集逐字稿讀完再挑，符合其中一項就可以：\n・重複：同一件事講了不只一次，留講得最好的那一次\n・離題：跟這一集的主題無關，拿掉也不影響後面\n・太拖：鋪陳太長、一直繞，重點很晚才出來\n・錄音狀況：試錄、找東西、講錯重來、被打斷\n\n笑點、有來有往的反應、後面會再提到的事先留著。每一段從完整的句子開始和結束，剪掉之後前後要接得起來。理由寫它符合哪一項；最建議剪的那一段，理由最前面寫「首選」。",
  },
  {
    icon: Star,
    label: "找哪段適合當開頭精華",
    say: "請推薦適合放在節目最開頭的精華，開勾選項目給我。\n\n先把整集逐字稿讀完再挑，符合其中一項就可以：\n・有笑點：有鋪陳、有反應，沒聽過前面也會笑\n・有趣：故事、比喻或反應出乎意料，讓人想聽下去\n・有意義：講出一個觀點或體悟，聽完有收穫\n・金句：最能代表這一集的一兩句話\n\n每一段最好在一分鐘以內，從話題開頭開始，在笑點或重點講完的地方結束，單獨拿出來聽也聽得懂。挑 5 到 8 段；節目短、合適的不到 5 段就少挑幾段，並在回答裡講一句為什麼比較少。理由寫它符合哪一項、好在哪裡；最推薦的那一段，理由最前面寫「首選」。",
  },
  // 說到一半的句子：游標會停在最後面，直接接著打
  { id: "ai.report", icon: Bug, label: "回報 Bug", say: "我要回報剪輯台的 Bug。請幫我整理成回報卡片，我看過再送出；缺了重要的就先問我。\n\n發生什麼事：" },
  { id: "ai.fix", icon: Wrench, label: "自己修 Bug", open: "fixBug" },
];
/** 放進輸入框的那幾段。 */
export const SAYS = STARTERS.flatMap((s) => ("say" in s ? [s.say] : []));
export const REPORT_SAY = SAYS[SAYS.length - 1];
