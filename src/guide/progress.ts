// 最後更新：2027-01-02 15:59（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：教回報的時候不會真的送出去
import { create } from "zustand";
import { onTrying } from "./flag";

export type Road = "first" | "practice";
export type Mark = "done" | "skip";
/** 整張的畫面：練完的總整理、告訴他之後從哪裡打開。 */
export type Screen = "practice-end" | "where" | null;

interface Saved {
  /** 教過了（中途不學了也算）。 */
  seen: boolean;
  road: Road | null;
  lesson: string | null;
  /** 收起來：只剩上面那顆膠囊。 */
  folded: boolean;
  marks: Record<string, Mark>;
  /** 按過「知道了」的步驟。 */
  acks: string[];
  /** 第一集做完了，還沒跟他推薦練習快捷鍵（有別的視窗開著就先等）。 */
  due: boolean;
  /** 推薦過、他說之後再說：不再自己跳。 */
  later: boolean;
}

interface GuideStore extends Saved {
  screen: Screen;
  /** 第幾步（練習場用；「帶我做第一集」看現在的狀態決定，不用記）。 */
  step: number;
  /** 每進一課加一，課程靠它知道要重新量起點。 */
  run: number;
  /** 剛開始教、還在第一張卡：這時候給他一條「先自己看看」的路。 */
  fresh: boolean;
  patch: (p: Partial<Saved & { screen: Screen; step: number; fresh: boolean }>) => void;
  enter: (road: Road, lesson: string) => void;
}

const KEY = "aicut:guide";
const START: Saved = { seen: false, road: null, lesson: null, folded: false, marks: {}, acks: [], due: false, later: false };

/** 讀回來的紀錄；壞掉的欄位用預設（純函式，測試用）。 */
export function readGuide(raw: string | null): Saved {
  let v: Partial<Saved> = {};
  try {
    v = (JSON.parse(raw ?? "{}") as Partial<Saved>) ?? {};
  } catch {
    /* 壞掉就當沒看過 */
  }
  const marks = v.marks && typeof v.marks === "object" ? Object.fromEntries(Object.entries(v.marks).filter(([, m]) => m === "done" || m === "skip")) : {};
  // 練習場的內容沒有存：重新整理之後回到原本的專案，這條路就停在這裡
  const road = v.road === "first" ? v.road : null;
  return {
    seen: v.seen === true,
    road,
    lesson: road && typeof v.lesson === "string" ? v.lesson : null,
    folded: v.folded === true,
    marks,
    acks: Array.isArray(v.acks) ? v.acks.filter((x): x is string => typeof x === "string") : [],
    due: v.due === true,
    later: v.later === true,
  };
}

const load = (): Saved => {
  try {
    return readGuide(localStorage.getItem(KEY));
  } catch {
    return START;
  }
};

export const useGuide = create<GuideStore>((set, get) => {
  const keep = () => {
    const { seen, road, lesson, folded, marks, acks, due, later } = get();
    try {
      localStorage.setItem(KEY, JSON.stringify({ seen, road, lesson, folded, marks, acks, due, later }));
    } catch {
      /* 停用儲存：這次照用，下次從頭來 */
    }
  };
  return {
    ...load(),
    screen: null,
    step: 0,
    run: 0,
    fresh: false,
    patch: (p) => {
      set(p);
      keep();
    },
    enter: (road, lesson) => {
      set((s) => ({ seen: true, road, lesson, folded: false, screen: null, step: 0, fresh: false, run: s.run + 1 }));
      keep();
    },
  };
});

// 教學卡收起來之後，就是他自己真的要回報
onTrying(() => {
  const { lesson, folded, acks } = useGuide.getState();
  return lesson === "help" && !folded && !acks.includes("help.report");
});

export const mark = (id: string, m: Mark): void => useGuide.getState().patch({ marks: { ...useGuide.getState().marks, [id]: m } });
export const ack = (id: string): void => {
  const { acks, patch } = useGuide.getState();
  if (!acks.includes(id)) patch({ acks: [...acks, id] });
};

let begin: (road: Road) => Promise<void> = async () => {};
/** 怎麼開始由 run.ts 登記（選單那邊直接 import 它會繞回來）。 */
export const onBegin = (fn: (road: Road) => Promise<void>): void => void (begin = fn);
/** ☰ 裡的「新手教學」，和第一次打開的時候：直接從第一步帶。 */
export const openGuide = (): Promise<void> => begin("first");
/** ☰ 裡的「練習快捷鍵」。 */
export const openPractice = (): Promise<void> => begin("practice");
