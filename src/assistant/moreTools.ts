// 最後更新：2027-01-02 07:11（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：AI 幫忙按的指令失敗時，提示寫得出原因
// 補齊「人做得到、AI 做不到」的事：一段的名字、單一章節的名字顏色範圍，以及選單上其他的指令。
import type { CutRange } from "../analysis/cuts";
import { errMessage } from "../api";
import { menuPaths } from "../commands/menuModel";
import { command, allCommands } from "../commands/registry";
import type { Command } from "../commands/types";
import { t as tr } from "../i18n";
import { useEdits } from "../store/edits";
import { formatDuration } from "../time";
import { COLORS } from "../tracks/colors";
import { derivedOf } from "../tracks/current";
import { toOut, type Derived } from "../tracks/derive";
import { endOf, findClip } from "../tracks/model";
import * as ops from "../tracks/ops";
import { namedParts, originsOf } from "../tracks/parts";
import { heardIn, nextColor, paint, SLIVER_MS, type Section } from "../tracks/sections";
import { toast } from "../ui";
import { change } from "./editTools";
import { chapterAt } from "./chapterList";
import { claim, STARTS } from "./ownJobs";
import { everything, goTo, howTo, match } from "./screen";
import { spotOf } from "./screenTool";
import { carveOut } from "../tracks/move";
import { bool, clock, colorIn, given, needMain, NUM, open, pastNow, text, ToolError, where, WHERE, WHERE_HELP, type Args, type ToolOut, type ToolSpec } from "./kit";

const S = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, ...(required.length ? { required } : {}), additionalProperties: false });
const FLAG = { type: "boolean" } as const;

// ---- 一段的名字 ----

/** 給 AI 看的：另外取過名字的段落。 */
export const partLines = (d: Derived, chapters: readonly (CutRange & { title: string })[]): string => {
  const from = (ids: string[]) =>
    originsOf(d, { ids }, chapters)
      .map((o) => [o.atMs === null ? "正片裡已經剪掉" : `正片 ${clock(o.atMs)}`, o.title && `「${o.title}」`].filter(Boolean).join(""))
      .join("、");
  const list = namedParts(d.tl).map((p) => {
    const more = [p.color === undefined ? "" : `${COLORS[p.color % COLORS.length].name}色`, from(p.ids) && `複製自 ${from(p.ids)}`].filter(Boolean).join("，");
    return `${clock(p.startMs)}–${clock(p.endMs)}「${p.name}」${more ? `（${more}）` : ""}`;
  });
  return list.length ? `另外取過名字的段落：${list.join("、")}。` : "";
};

function namePart(mediaId: string, args: Args): ToolOut {
  const { tl, d } = open(mediaId);
  const name = text(args.name, 60);
  const color = colorIn(args.color);
  if (!name && color === undefined && !bool(args.clear)) throw new ToolError("要給 name、color，或 clear: true 拿掉名字。");
  const id = text(args.clip, 60);
  let say: string;
  let runs: CutRange[] = [];
  if (id) {
    const f = findClip(tl, id);
    if (!f) throw new ToolError("找不到這個片段。用 get_timeline 看現在的片段 id。");
    if (f.track.locked) throw new ToolError("這一軌鎖住了，請使用者先解鎖。");
    say = `${formatDuration(f.clip.startMs)}–${formatDuration(endOf(f.clip))}`;
  } else {
    needMain(tl);
    const p = where(mediaId, args);
    // 用句子講、又有好幾份：要取名的是複製出來的那幾份，正片的名字是章節
    const home = p.runs.length > 1 ? toOut(d, p.src[0].startMs) : -1;
    runs = p.runs.filter((r) => home < r.startMs - 40 || home >= r.endMs);
    if (!runs.length) runs = p.runs;
    say = runs.map((r) => `${formatDuration(r.startMs)}–${formatDuration(r.endMs)}`).join("、");
  }
  change(
    mediaId,
    name ? "取名字" : color !== undefined ? "換顏色" : "拿掉名字",
    (x) => {
      const cut = id ? { tl: x, ids: [[id]] } : carveOut(x, runs);
      const next = ops.setClip(cut.tl, cut.ids.flat(), name || color !== undefined ? { ...(name ? { name } : {}), ...(color !== undefined ? { color } : {}) } : { name, color: undefined });
      return next === cut.tl ? x : next;
    },
    name || color !== undefined ? "沒有變化：本來就叫這個名字、就是這個顏色。" : "這一段本來就沒有另外取名字。",
    false,
  );
  if (!name && color !== undefined) return { edit: true, label: tr("{part}：{what}", { part: say, what: tr("換成{color}色", { color: tr(COLORS[color].name) }) }), text: `${say} 換成${COLORS[color].name}色了，正片的章節沒有動。` };
  return name
    ? { edit: true, label: tr("{span} 取名「{name}」", { span: say, name }), text: `${say} 現在叫「${name}」，時間軸上的名條和章節面板最上面看得到；正片的章節沒有動。` }
    : { edit: true, label: tr("拿掉 {span} 的名字", { span: say }), text: "拿掉了，那裡改回顯示章節的名字。" };
}

// ---- 單獨一個章節 ----

/** 塗了顏色的章節，照錄音的先後。 */
const listOf = (mediaId: string): Section[] => useEdits.getState().sections[mediaId] ?? [];

function editChapter(mediaId: string, args: Args): ToolOut {
  open(mediaId);
  const list = listOf(mediaId);
  const title = text(args.title, 60);
  const color = colorIn(args.color);
  const { commit } = useEdits.getState();
  if (given(args.chapter)) {
    const none = "時間軸上還沒有塗顏色的章節。要改 AI 分好的章節用 set_chapters；要把某一段變成章節，給那一段和 title。";
    if (!list.length) throw new ToolError(none);
    const { n, part } = chapterAt(mediaId, args.chapter, "chapter");
    const s = list.find((x) => x.id === part.section?.id);
    if (!s) throw new ToolError(`第 ${n} 章還沒有塗顏色，改用 set_chapters。`);
    const name = s.title || tr("第 {n} 章", { n });
    if (bool(args.remove)) {
      commit(mediaId, "拿掉章節顏色", { sections: list.filter((x) => x !== s) }, false);
      return { edit: true, label: tr("拿掉章節「{title}」的顏色", { title: name }), text: "拿掉了，聲音沒有動。" };
    }
    if (!title && color === undefined) throw new ToolError("要給 title、color 或 remove。");
    const next = { ...s, ...(title ? { title } : {}), ...(color !== undefined ? { color } : {}) };
    if (next.title === s.title && next.color === s.color) throw new ToolError("沒有變化：本來就是這樣。");
    commit(mediaId, "調整章節", { sections: list.map((x) => (x === s ? next : x)) }, false);
    const what = [title && title !== s.title ? `改名「${title}」` : "", color !== undefined && color !== s.color ? `換成${COLORS[color].name}色` : ""].filter(Boolean).join("、");
    return { edit: true, label: tr("{part}：{what}", { part: tr("第 {n} 章", { n }), what }), text: `第 ${n} 章${what}。` };
  }
  // 把一段塗成一個章節
  const p = where(mediaId, args);
  if (!p.src.length) throw new ToolError("這一段不是主要的錄音，不能當章節。");
  const d = derivedOf(mediaId);
  const heard = (r: CutRange) => heardIn(d, r);
  const r = { startMs: Math.min(...p.src.map((x) => x.startMs)), endMs: Math.max(...p.src.map((x) => x.endMs)) };
  if (p.src.some((x, i) => i && x.startMs < p.src[i - 1].startMs)) throw new ToolError("這一段裡有搬過或複製過的內容，不能塗成一個章節。要替複製出來的那一份取名字，用 name_part。");
  if (heard(r) < SLIVER_MS) throw new ToolError("這一段太短了。");
  const done = paint(list, r, color ?? nextColor(list, r), heard);
  const sections = title ? done.list.map((s) => (s.id === done.id ? { ...s, title } : s)) : done.list;
  if (!commit(mediaId, "上色分章節", { sections }, false)) throw new ToolError("沒有變化。");
  const c = COLORS[sections.find((s) => s.id === done.id)!.color].name;
  return { edit: true, label: tr("{part}變成一個章節「{title}」", { part: p.say, title: title || tr("未命名") }), text: `${p.say}塗成一個章節了（${c}色${title ? `，叫「${title}」` : "，還沒取名"}），跟它重疊的章節讓出那一段。` };
}

// ---- 選單上的指令 ----

/**
 * 不給 AI 按的：復原、重做有自己的工具（只動它自己做的）；換掉整個專案、重開頁面會讓這段對話斷掉；
 * 獨立視窗和 AI 窗格開關也是。輸出這些只會打開視窗，最後那一下還是使用者按。
 * 「上架」不一樣：連著網頁版工作台時，按下去就把這一集的字幕和資料送出去了，所以一定要人按。
 * 有寫原因的，AI 按了會看到，才知道改用什麼。
 */
export const NOT_FOR_AI = new Map<string, string>([
  ...["edit.undo", "edit.redo", "file.new", "file.open", "file.recent", "view.webWindow", "view.ai", "help.palette", "playback.shuttle", "file.save", "file.saveAs"].map((id): [string, string] => [id, "這個指令要使用者自己按。"]),
  ["file.publish", "「上架」要使用者自己按（畫面右上角）：按下去可能會把這一集送到網頁版的工作台。你可以先用 publish_info 把資料填好。"],
  ["edit.moveTo", "「搬到…」是給使用者自己點位置用的。你要幫他搬就用 copy_part（move: true）。"],
  ["export.leveling", "這個用 set_sound 的 leveling 改，才能復原。"],
]);

/** 要人按的裡面，AI 有別的工具可以做的：不用帶他去找按鈕。 */
const OWN_TOOL = new Set(["edit.undo", "edit.redo", "edit.moveTo", "export.leveling"]);

/** 有子選單的（語言、主題）攤平成一個一個。 */
const usable = (): Command[] => allCommands().flatMap((c) => (NOT_FOR_AI.has(c.id) ? [] : c.children ? c.children() : [c]));

const titleOf = (c: Command) => tr(c.title, c.titleParams);

function commandLine(c: Command): string {
  const can = c.enabled();
  return `${c.id}：${titleOf(c)}${c.checked ? (c.checked() ? "（現在開著）" : "（現在關著）") : ""}${can.ok ? "" : `（現在不能用：${can.why}）`}`;
}

function menuCommand(mediaId: string, args: Args): ToolOut {
  open(mediaId);
  const id = text(args.command, 80);
  if (!id || id === "list") return { label: tr("看有哪些指令"), text: `${usable().map(commandLine).join("\n")}\n\n要使用者自己按的（你按不了；他要的話用 find_on_screen 帶他去，或講這裡寫的位置）：\n${menuPaths()
      .filter((p) => NOT_FOR_AI.has(p.id) && !OWN_TOOL.has(p.id))
      .map((p) => `${p.id}：${["☰", ...p.labels].join(" → ")}${p.shortcut ? `（${p.shortcut}）` : ""}`)
      .join("\n")}` };
  const c = usable().find((x) => x.id === id);
  if (!c && NOT_FOR_AI.has(id) && !OWN_TOOL.has(id)) {
    const s = match(everything(), id)[0];
    if (s) {
      void goTo(s.key);
      return { label: "", spot: spotOf(s), text: `沒有替他按：${NOT_FOR_AI.get(id)}已經把那裡亮給他看了，對話裡也多了一顆「帶我去：${s.name}」。照這個講：${howTo(s)}` };
    }
  }
  if (!c) throw new ToolError(command(id) ? (NOT_FOR_AI.get(id) ?? "這個指令要使用者自己按。") : `沒有「${id}」。給 command: "list" 看全部。`);
  const can = c.enabled();
  if (!can.ok) throw new ToolError(`現在不能用：${can.why}。`);
  const before = pastNow();
  const was = c.checked?.();
  const out = STARTS[id] ? claim(STARTS[id], c.run) : c.run();
  if (out instanceof Promise) out.catch((e: unknown) => toast.error(errMessage(e)));
  const later = out instanceof Promise;
  const edit = pastNow() !== before;
  const now = c.checked?.();
  const state = was === undefined || now === undefined || was === now ? "" : now ? "現在開著。" : "現在關著。";
  return { ...(edit ? { edit: true } : {}), label: titleOf(c), text: `按了「${titleOf(c)}」。${edit ? "剪輯有改到，可以復原。" : later ? "已經開始了，結果看畫面；要按確定的由使用者按。之後改到的剪輯由使用者自己復原。" : "目前剪輯沒有改到；如果跳出視窗，接下來由使用者按。"}${state}` };
}

export const MORE_TOOLS: ToolSpec[] = [
  {
    name: "name_part",
    description: `替時間軸上的一段取名字、改名或換顏色（例如把複製到前面的那一段叫「開頭精華」；color 只換那一份的顏色，顏色同 edit_chapter），顯示在時間軸的名條上，不影響正片的章節；同樣幾句有好幾份時，用句子編號指的是複製出來的那一份。clear: true 拿掉名字。${WHERE_HELP}也可以給 clip（get_timeline 列的 id，配樂音效也行）。正片章節的名字用 edit_chapter。`,
    inputSchema: S({ name: { type: "string" }, color: { type: "string" }, ...WHERE, clip: { type: "string" }, clear: FLAG }),
    run: namePart,
  },
  {
    name: "edit_chapter",
    description: `只動一個章節：chapter 是第幾個（從 1 算，照 get_state 列的），給 title 改名、color 換顏色、remove 拿掉顏色。不給 chapter 就是把某一段塗成一個章節（給 title、color）。顏色：${COLORS.map((c) => c.name).join("、")}。整集重分、合併、拆開用 set_chapters。${WHERE_HELP}`,
    inputSchema: S({ chapter: NUM, title: { type: "string" }, color: { type: "string" }, remove: FLAG, ...WHERE }),
    run: editChapter,
  },
  {
    name: "menu_command",
    description: '按軟體選單上的指令：縮放、吸附、入點出點、跳到上一刀、主題、語言、轉檔、合併檔案、舊版本、匯入逐字稿、設定……其他工具沒有的事，先用 command: "list" 看這裡有沒有，再說做不到。作用在「選取」上的指令，先用 show_part 選起來。',
    inputSchema: S({ command: { type: "string" } }),
    run: menuCommand,
  },
];
