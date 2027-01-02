// 最後更新：2027-01-02 14:07（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：普通錄音接成一個也能取消，會真的停
// 新加的錄音跟主要錄音是什麼關係：很確定就直接接，用猜的才問。檔案清單、拖進時間軸、右鍵都走這裡。
import { ArrowLeftToLine, ArrowRightToLine, List, Mic, Rows3 } from "lucide-react";
import { api, errMessage } from "../api";
import { t } from "../i18n";
import { linkMedia, MULTI } from "../stems/import";
import { newJobId, useJobs } from "../store/jobs";
import { useProject } from "../store/project";
import { toast, uiPick, type Choice } from "../ui";
import { bySession, readTake, type Side } from "./clues";
import { guess, type Guess, type Where } from "./guess";
import { join, settled, type Source } from "./join";
import { cluesOf, cutPath, pieceOf, pieceOfMany, spanOf, type Piece } from "./look";
import { useTakes } from "./status";

const nameOf = (p: string) => p.split(/[\\/]/).pop() ?? p;
const nth = (list: readonly number[]) => list.join(t("、"));

/**
 * open：從「開啟音檔」、Finder 進來的，不接就是放在清單，沒有線索就不問；next：按「接下一段錄音」進來的，看不出來也要問；
 * place：拖進時間軸的錄音區，不接就是放在那裡。
 */
export type Mode = "open" | "next" | "place";
/** joined 接好了；linked 變成一起剪的麥克風；apart 分開放，呼叫的人照原本的做；none 人按了取消，或正在接但沒成。 */
export type Added = "joined" | "linked" | "apart" | "none";

function ask(name: string, g: Guess, mode: Mode): Promise<Where | null> {
  // 按的就是「接下一段錄音」：看不出來也先當作接在後面
  const best = mode === "next" && !g.hint && !g.inside && g.pick === "apart" && g.options.includes("after") ? "after" : g.pick;
  const all: Record<Where, Choice<Where>> = {
    after: { id: "after", label: t("接在後面"), hint: t("同一場的下一段錄音"), icon: ArrowRightToLine },
    before: { id: "before", label: t("接在前面"), hint: t("同一場的上一段錄音"), icon: ArrowLeftToLine },
    mic: { id: "mic", label: t("一起剪"), hint: t("同一場的另一支麥克風"), icon: Mic },
    apart: mode !== "place" ? { id: "apart", label: t("先放在清單"), hint: t("配樂、音效，或之後再決定"), icon: List } : { id: "apart", label: t("分開放"), hint: t("自己一軌，剪主要錄音的時候不會動到它"), icon: Rows3 },
  };
  const why = g.missing.length
    ? t("是同一場錄音，但中間少了第 {n} 段。先加那一段，順序才會對。", { n: nth(g.missing) })
    : g.inside
      ? t("是同一場錄音，但這一段已經在主要錄音裡了。")
      : g.hint
        ? { after: t("看起來是下一段錄音。"), before: t("看起來是上一段錄音。"), mic: t("看起來是同一場的另一支麥克風。"), apart: "" }[g.pick]
        : "";
  return uiPick(t("「{name}」要怎麼放？", { name }), g.options.map((x) => all[x]), { best, ...(why ? { message: why } : {}) });
}

export const saySame = (n: number) => t("這 {n} 個是同一場錄音，已經接起來", { n });

async function decide(mainId: string, source: Source, mode: Mode): Promise<Added> {
  // 前面還在接的先等它，才知道要跟誰比
  await settled();
  const item = (id: string) => useProject.getState().media.find((m) => m.id === id);
  const main = item(mainId);
  if (!main) return "apart";
  const a = await pieceOf(main.path, mainId);
  const b = "id" in source ? await pieceOf(item(source.id)?.path ?? "", source.id) : await pieceOfMany(source.paths);
  const g = guess(await cluesOf(a, b));
  const go = async (side: Side): Promise<Added> => {
    const ok = await join(mainId, source, side, g.sure ? saySame : undefined);
    const path = item(mainId)?.path;
    if (ok && path) useTakes.setState({ gap: g.missing.length ? { path, parts: a.names.length + b.names.length, missing: g.missing } : null });
    return ok ? "joined" : "none";
  };
  if (g.sure && g.pick !== "apart" && g.pick !== "mic") return go(g.pick);
  if (g.missing.length) useTakes.setState({ gap: { path: main.path, parts: a.names.length, missing: g.missing } });
  // 加進清單而已、也沒有線索說它是錄音的一段：不打斷
  if (mode === "open" && !g.hint && !g.inside) return "apart";
  // 一樣長的不一定是另一支麥克風，但值得問一句
  if (mode === "place" && g.pick === "apart" && !g.inside && !g.options.includes("mic")) return "apart";
  if (g.inside && mode !== "place") {
    toast.info(t("「{name}」已經在主要錄音裡了", { name: nameOf(b.path) }));
    return "none";
  }
  const where = await ask("id" in source ? (item(source.id)?.name ?? "") : nameOf(source.paths[0]), g, mode);
  if (!where) return "none";
  if (where === "after" || where === "before") return go(where);
  if (where === "apart") return "apart";
  const id = "id" in source ? source.id : await useProject.getState().openMedia(source.paths[0], { activate: false });
  if (!item(mainId) || !item(id)) return "none";
  linkMedia(mainId, id);
  return "linked";
}

/** 新加的錄音要怎麼放。看不出來（讀不到檔頭之類）就當作分開放，不擋路。 */
export async function addTake(mainId: string, source: Source, mode: Mode): Promise<Added> {
  useTakes.setState({ busy: true });
  try {
    return await decide(mainId, source, mode);
  } catch (e) {
    console.warn("[takes]", errMessage(e));
    return "apart";
  } finally {
    useTakes.setState({ busy: false });
  }
}

/** 右鍵選的：不猜，照他說的接。 */
export async function joinTo(mainId: string, id: string, side: Side): Promise<boolean> {
  useTakes.setState({ busy: true });
  try {
    return await join(mainId, { id }, side);
  } finally {
    useTakes.setState({ busy: false });
  }
}

// ---- 一次進來好幾個 ----

export interface Batch {
  /** 照順序排好的。 */
  paths: string[];
  /** 一起選、但不是這一場的。 */
  rest: string[];
  /** 檔頭寫著是同一場、一段都沒少：不用問。 */
  sure: boolean;
  missing: number[];
  multi: boolean;
}

/** 這幾個檔裡面，哪些是同一場錄音切開的。都不像就回 null，一個一個開。 */
export async function batchOf(paths: readonly string[]): Promise<Batch | null> {
  const list: Piece[] = await Promise.all(paths.map((p) => pieceOf(p)));
  const made = (on: readonly Piece[], sure: boolean, missing: number[]): Batch => {
    const same = new Set(on.map((p) => p.path));
    return { paths: [...same], rest: paths.filter((p) => !same.has(p)), sure, missing, multi: on.every((p) => (p.probe.audio?.channels ?? 0) >= MULTI) };
  };
  const take = (p: Piece) => readTake(p.probe.recorded);
  const sessions = new Map<string, Piece[]>();
  for (const p of list) {
    const s = take(p)?.session;
    if (s) sessions.set(s, [...(sessions.get(s) ?? []), p]);
  }
  const most = [...sessions.values()].sort((a, b) => b.length - a.length)[0] ?? [];
  if (most.length > 1 && new Set(most.map((p) => take(p)!.part)).size === most.length) {
    const inOrder = [...most].sort((x, y) => take(x)!.part - take(y)!.part);
    const missing = inOrder.slice(1).flatMap((p, i) => {
      const s = bySession(spanOf(inOrder[i]), spanOf(p));
      return s && s !== "other" ? s.missing : [];
    });
    return made(inOrder, !missing.length, missing);
  }
  const named = [...list].sort((a, b) => cutPath(a.path).stem.localeCompare(cutPath(b.path).stem, undefined, { numeric: true }));
  const all = await Promise.all(named.slice(1).map((p, i) => cluesOf(named[i], p).then(guess)));
  return all.every((g) => g.hint && g.pick === "after") ? made(named, false, []) : null;
}

/** 一個一個接到主要錄音的時候先接哪個：主要錄音前面的那幾段要倒著接，中間才不會空一段。 */
export async function nearFirst(mainId: string, paths: readonly string[]): Promise<string[]> {
  const main = useProject.getState().media.find((m) => m.id === mainId);
  if (!main) return [...paths];
  const head = spanOf(await pieceOf(main.path, mainId)).head;
  const list = await Promise.all(paths.map(async (path) => ({ path, take: readTake((await api.mediaProbe(path)).recorded) })));
  const far = (x: (typeof list)[number]) => (head && x.take?.session === head.session ? Math.abs(x.take.part - head.part) : 0);
  return list.sort((a, b) => far(a) - far(b)).map((x) => x.path);
}

const same = (n: number) => t("這 {n} 個看起來是同一場錄音。要接成一份嗎？", { n });
/** 一次進來的這一批要不要接成一份。檔頭寫清楚了就不問；null = 按了取消。 */
export async function askBatch(b: Batch): Promise<boolean | null> {
  if (b.sure) return true;
  const r = await uiPick(
    b.missing.length ? t("同一場錄音，中間少了第 {n} 段", { n: nth(b.missing) }) : same(b.paths.length),
    [
      { id: "join", label: b.missing.length ? t("先接起來") : t("接成一份"), ...(b.missing.length ? { hint: t("少的那一段之後插不進去") } : {}), icon: ArrowRightToLine },
      { id: "apart", label: t("分開放"), hint: t("最長的當主要錄音，其他放在清單"), icon: List },
    ],
    { best: "join" },
  );
  return r && r === "join";
}

/** 普通的錄音檔（不是多聲道）照順序接成一個新檔，回新檔在哪。 */
export async function mergePlain(paths: readonly string[]): Promise<string> {
  const { dir, stem } = cutPath(paths[0]);
  const probes = await Promise.all(paths.map((p) => api.mediaProbe(p)));
  for (let n = 1; ; n++) {
    const out = `${dir}${stem}-${cutPath(paths[paths.length - 1]).stem}${n > 1 ? ` (${n})` : ""}.wav`;
    const [there] = await api.pathsExist([out]);
    // 之前接過同一批：直接用那一個
    if (there) {
      const old = await api.mediaProbe(out).catch(() => null);
      if (!old || Math.abs(old.duration_ms - probes.reduce((s, p) => s + p.duration_ms, 0)) > 3 * paths.length) continue;
      return out;
    }
    const id = newJobId();
    useJobs.getState().upsert({ id, kind: "merge", mediaId: "", step: t("正在把錄音接成一個"), pct: null, status: "running", cancel: () => void api.mediaCancel(id).catch(() => {}) });
    let done = false;
    try {
      await api.mergeFiles({ inputs: paths.map((path) => ({ path, gain_db: 0 })), join: "gap", join_ms: 0, channels: Math.min(2, Math.max(...probes.map((p) => p.audio?.channels ?? 1))), out_path: out }, id);
      done = true;
      return out;
    } finally {
      await api.jobSettle(id, done).catch(() => {});
      useJobs.getState().remove(id);
    }
  }
}
