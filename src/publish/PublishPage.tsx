// 最後更新：2027-01-02 21:26（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：Windows 的上架台說明為什麼跟 Mac 不一樣
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, BookMarked, Copy, FileAudio, FolderOpen, ListTree, Quote, ScrollText, Sparkles, TriangleAlert, Upload, X } from "lucide-react";
import { PublishIcon } from "../ui/actionIcons";
import { CHAPTER_TITLE_MAX, CHAPTERS_AS_IS, polishedLines, chapterLines, chapterText, EMPTY_META, episodeFromName, markerTime, META_MAX, type ChapterLine, type Meta } from "../analysis/shownotes";
import { api, errMessage } from "../api";
import { hideBootSplash } from "../bootSplash";
import { STUDIO_LOGO } from "../brand";
import * as A from "../commands/appActions";
import { useT } from "../i18n";
import { restoreAnalysis } from "../pipeline/analyze";
import { installAutosave } from "../pipeline/persist";
import { handoffOf } from "../pipeline/shownotes";
import DialogHost from "../shell/DialogHost";
import { useChapters } from "../store/chapters";
import { openDialog } from "../store/dialogs";
import { useJobs } from "../store/jobs";
import { selectActiveMedia, useProject } from "../store/project";
import { useSettings } from "../store/settings";
import { usePublish } from "../store/shownotes";
import { applyAppTheme, useTheme } from "../theme";
import { formatMs } from "../time";
import { useDerived } from "../tracks/current";
import { toast, UiHost } from "../ui";
import { Button, EmptyState, Field, Hint, IconButton, Input, Textarea, TooltipHost } from "../ui/index";
import { backToEditor } from "../web/publish";
import { onWindows } from "../web/studioLink";
import { installWebSession, lastSession } from "../web/session";
import { installTabs } from "../web/tabs";
import { loadTeamDefaults } from "../web/team";
import WebStatus from "../web/WebStatus";
import { settled } from "../web/window";

/** 整頁只開一次專案（StrictMode 會把啟動跑兩次）。 */
let opening: Promise<void> | null = null;

async function openLast(): Promise<void> {
  await useSettings.getState().load();
  void loadTeamDefaults();
  // 跟剪輯台同一份：它交棒之前已經存好了
  const last = await lastSession().catch(() => null);
  if (last && !useProject.getState().media.length) await A.loadProject(last).catch((e) => toast.error(errMessage(e)));
}

/**
 * 上架台，自己一頁。剪完、輸出完之後從剪輯台開過來：左邊是這一集的資料（跟剪輯台一樣，材料在左、成品在右），
 * 右邊每一塊都是可以直接複製去貼的成品，改了會存進同一份專案檔。
 *
 * 這一頁只做上架的事：不裝播放、時間軸、快捷鍵，也不會自己叫 AI 或重算波形。
 */
export default function PublishPage() {
  const t = useT();
  const [ready, setReady] = useState(false);
  const active = useProject(selectActiveMedia);

  useEffect(() => {
    applyAppTheme(useTheme.getState().themeId);
    void (opening ??= openLast()).finally(() => setReady(true));
    hideBootSplash();
  }, []);
  useEffect(() => installAutosave(), []);
  useEffect(() => installWebSession(), []);
  useEffect(() => installTabs("publish", () => settled(A.flushProject)), []);
  // 專案檔裡的逐字稿、剪輯、章節、上架文案 → 各自的 store。少了這一步，下一次存檔會把它們當成被清空
  useEffect(() => {
    if (active?.analysis === "ready") void restoreAnalysis(active.id);
  }, [active?.id, active?.analysis]);
  useEffect(() => {
    document.title = [t("上架台"), active?.name].filter(Boolean).join(" · ");
  }, [t, active?.name]);

  const back = async () => {
    if (useJobs.getState().jobs.some((j) => j.status === "running" || j.status === "queued")) return void toast.error(t("AI 還在寫。寫完或取消之後再回剪輯台。"));
    if (!(await backToEditor(A.flushProject))) toast.error(t("還沒存好，請再按一次"));
  };
  const usable = active?.analysis === "ready";

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-fg/10 bg-bar px-1.5">
        <Button variant="ghost" icon={ArrowLeft} title={t("回剪輯台接著剪。這一頁改的東西都存在同一份專案裡。")} onClick={() => void back()} data-testid="publish-back">
          {t("剪輯台")}
        </Button>
        <span className="mx-1 h-5 w-px shrink-0 bg-fg/10" />
        <span className="flex shrink-0 items-center gap-2" data-testid="brand">
          <img src={STUDIO_LOGO} alt="" draggable={false} className="h-7 w-7 rounded-md" />
          <span className="whitespace-nowrap text-[13px] font-medium text-fg/85">{t("上架台")}</span>
        </span>
        <span className="min-w-0 flex-1 truncate pl-2 text-[12px] text-fg/45" data-testid="publish-name">
          {active?.name ?? ""}
        </span>
        {usable && <Actions mediaId={active.id} />}
      </header>
      {usable ? (
        <Desk mediaId={active.id} name={active.name} />
      ) : (
        <div className="grid flex-1 place-items-center">
          {ready && (
            <EmptyState
              icon={PublishIcon}
              title={active ? t("這一集還沒有逐字稿") : t("還沒有打開哪一集")}
              hint={<>{t("先在剪輯台把這一集剪好，再從那裡按「上架台」過來。")}</>}
            />
          )}
        </div>
      )}
      <DialogHost />
      <UiHost />
      <TooltipHost />
      <WebStatus />
    </div>
  );
}

/** 右上角：是誰、幾點寫的；正在寫可以取消；寫文案 / 重寫。 */
function Actions({ mediaId }: { mediaId: string }) {
  const t = useT();
  const result = usePublish((s) => s.byMedia[mediaId]?.result) ?? null;
  const running = usePublish((s) => !!s.running[mediaId]);
  const job = useJobs((s) => s.jobs.find((j) => j.kind === "shownotes" && j.mediaId === mediaId && j.status === "running")?.id);
  const at = result?.madeAt ? new Date(result.madeAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : "";
  return (
    <>
      <span className="hidden min-w-0 truncate text-xs text-fg/45 md:inline" data-testid="publish-by">
        {result ? [result.by, at].filter(Boolean).join("・") : ""}
      </span>
      {running && job && <IconButton icon={X} label={t("不寫了，取消這一次")} onClick={() => useJobs.getState().cancel(job)} data-testid="publish-cancel" />}
      <Button
        variant="primary"
        icon={Sparkles}
        loading={running}
        disabled={running}
        title={t("AI 會讀剪好的整集來寫。開始前會先問你用哪個 AI，用的是你自己的額度。")}
        onClick={() => openDialog("aiPick", { task: "shownotes" })}
        data-testid="publish-write"
      >
        {running ? t("AI 正在寫…") : result ? t("重寫") : t("寫文案")}
      </Button>
    </>
  );
}

const NO_TITLES: Record<string, string> = {};

function Desk({ mediaId, name }: { mediaId: string; name: string }) {
  const t = useT();
  const meta = usePublish((s) => s.byMedia[mediaId]?.meta) ?? EMPTY_META;
  const result = usePublish((s) => s.byMedia[mediaId]?.result) ?? null;
  const picked = usePublish((s) => s.byMedia[mediaId]?.picked) ?? 0;
  const running = usePublish((s) => !!s.running[mediaId]);
  const pack = usePublish((s) => s.pack);
  const setMeta = usePublish((s) => s.setMeta);
  const edit = usePublish((s) => s.edit);
  const output = usePublish((s) => s.byMedia[mediaId]?.output) ?? null;
  const titles = usePublish((s) => s.byMedia[mediaId]?.chapterTitles) ?? NO_TITLES;
  const file = useRef<HTMLInputElement>(null);

  // 剪輯台交過來的東西：章節、精華、詞表。只讀不寫，逐字稿、剪輯、章節或詞表變了才重算
  const { parts, transcript } = useChapters(mediaId);
  const d = useDerived(mediaId);
  const hotwords = useSettings((x) => x.s.hotwords);
  const corrections = useSettings((x) => x.s.corrections);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const hand = useMemo(() => handoffOf(mediaId), [mediaId, parts, transcript, d, output?.range, hotwords, corrections]);
  const first = (hand?.teaser ? pack?.teaser : pack?.plain) ?? "";
  const start = hand?.teaser ? t("精華片段") : t("開場");
  const lines = useMemo(() => {
    const own = chapterLines(hand?.hints ?? [], { titles, first, start });
    return result && own.length <= CHAPTERS_AS_IS + 1 ? polishedLines(own, result.chapters, titles) : own;
  }, [hand, titles, first, start, result]);
  /** 改章節的名字：描述欄裡同一條跟著改（描述欄那一行自己改過的就不動它）。 */
  const rename = (l: ChapterLine, title: string) => {
    usePublish.getState().setChapterTitle(mediaId, l.id, title);
    const now = title.trim();
    if (!now || !result) return;
    const rows = result.description.split("\n");
    const i = rows.indexOf(`${l.time} ${l.title}`);
    if (i >= 0) edit(mediaId, { description: rows.map((x, k) => (k === i ? `${l.time} ${now}` : x)).join("\n") });
  };
  const guess = episodeFromName(name);
  const stale = !!output && Math.abs(output.outMs - d.outMs) > 50;

  const copy = (text: string) => {
    void navigator.clipboard.writeText(text);
    toast.success(t("已複製"));
  };
  const load = async (f: File) => {
    const why = usePublish.getState().importPack(await f.text());
    if (why) toast.error(t(why));
    else toast.success(t("規則包換好了，下次寫文案就照它的規則"));
  };
  const field = (key: keyof Meta, label: string, placeholder: string, hint?: string) => (
    <Field label={label} hint={hint}>
      {key === "episodeNo" ? (
        <Input value={meta[key]} maxLength={20} placeholder={placeholder} onChange={(e) => setMeta(mediaId, { [key]: e.target.value })} data-testid={`publish-${key}`} />
      ) : (
        <Textarea rows={2} value={meta[key]} maxLength={META_MAX} placeholder={placeholder} onChange={(e) => setMeta(mediaId, { [key]: e.target.value })} className="resize-y text-[13px] leading-relaxed" data-testid={`publish-${key}`} />
      )}
    </Field>
  );

  return (
    <div className="flex min-h-0 flex-1 text-sm" data-testid="publish">
      <input
        ref={file}
        type="file"
        accept=".json,application/json"
        className="hidden"
        data-testid="publish-pack-file"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void load(f).catch((err) => toast.error(String(err)));
        }}
      />
      <aside className="w-[340px] shrink-0 space-y-3 overflow-y-auto border-r border-fg/10 bg-panel p-4">
        {onWindows() && <p className="text-[12px] leading-relaxed text-fg/55" data-testid="publish-windows">{t("上架工作台目前只有 Mac 能用。這裡一樣能寫標題、描述、章節和貼文，封面請到 Canva 做。")}</p>}
        <div className="flex h-7 items-center gap-1.5" data-testid="publish-output">
          <FileAudio size={14} className="shrink-0 text-fg/45" />
          <span className={`min-w-0 flex-1 truncate text-[12px] ${output ? "text-fg/80" : "text-fg/45"}`} title={output?.path}>
            {output ? output.path.split(/[\\/]/).pop() : t("還沒輸出成品")}
          </span>
          {stale && (
            <span title={t("輸出之後又剪過，這個檔不是最新的。回剪輯台再輸出一次。")} className="grid h-7 w-5 shrink-0 place-items-center text-warning">
              <TriangleAlert size={13} />
            </span>
          )}
          <span title={output?.range ? t("上次只輸出入點到出點（{a}–{b}），這裡也只看那一段。\n要換範圍，回剪輯台再輸出一次。", { a: formatMs(output.range.startMs, { millis: false }), b: formatMs(output.range.endMs, { millis: false }) }) : t("成品現在的長度")} className="mono shrink-0 text-[11px] tabular-nums text-fg/45" data-testid="publish-length">
            {output?.range && <span className="mr-1 font-sans">{t("入點到出點")}</span>}
            {formatMs(hand?.outMs ?? d.outMs, { millis: false })}
          </span>
          {output && <IconButton icon={FolderOpen} label={t("在資料夾裡找到成品檔")} onClick={() => void api.openPath(output.path).catch(() => toast.error(t("成品檔不在原來的位置了。")))} />}
        </div>
        <div className="flex h-7 items-center gap-1.5" data-testid="publish-pack">
          <ScrollText size={14} className="shrink-0 text-fg/45" />
          <span className={`min-w-0 flex-1 truncate text-[12px] ${pack ? "text-fg/80" : "text-fg/45"}`}>{pack ? pack.name || t("已匯入規則包") : t("沒有規則包")}</span>
          <Hint text={t("規則包是你們節目自己的寫法：標題怎麼下、簡介多長、最後要接哪些固定段落。沒有也能寫，只是照一般的寫法。")} />
          <IconButton icon={Upload} label={t("匯入上架規則包（.json）")} onClick={() => file.current?.click()} />
          {pack && <IconButton icon={X} label={t("拿掉規則包，改用一般的寫法")} onClick={() => usePublish.getState().clearPack()} />}
        </div>
        {field("episodeNo", t("集數"), guess || "12", guess && !meta.episodeNo.trim() ? t("空著就用檔名認出來的 {n}。", { n: guess }) : undefined)}
        {field("guests", t("來賓"), t("名字、頭銜、社群帳號"), t("沒有來賓就空著。名字照這裡寫的為準。"))}
        {field("sponsor", t("工商"), t("廠商給的介紹與連結"), t("有業配才填。AI 只會用你貼的內容，不會自己寫宣傳詞。"))}
        {field("links", t("連結"), t("要附在描述欄的網址"), t("節目裡提到的書、文章，有網址就貼在這裡；AI 自己寫的網址一律不會用。"))}
        {field("notes", t("其他交代"), t("例如：這集是上下集的上集"))}
        <section className="space-y-1" data-testid="publish-chapters">
          <div className="flex h-7 items-center gap-1.5 text-[12px] text-fg/55">
            <ListTree size={14} className="shrink-0 text-fg/45" />
            <span className="min-w-0 flex-1">{lines.length ? t("剪輯時分好的章節 {n} 段", { n: lines.length }) : t("還沒分析章節，AI 會自己分")}</span>
            <Hint text={t("時間都是剪完之後的時間，現在就能複製去貼。\n寫文案時描述欄的章節也照這一份，超過 12 段 AI 才會合併。\n名字可以改，只改上架用的，不動剪輯台；清空就回到原本的名字。")} />
            {lines.length > 0 && <IconButton icon={Copy} label={t("複製章節時間軸")} onClick={() => copy(chapterText(lines))} />}
          </div>
          {lines.map((l) => (
            <ChapterRow key={l.id} line={l} onChange={(v) => rename(l, v)} />
          ))}
        </section>
        {hand?.teaser && (
          <div className="flex h-7 items-center gap-1.5 text-[12px] text-fg/55" data-testid="publish-teaser">
            <Quote size={14} className="shrink-0 text-fg/45" />
            <span className="min-w-0 flex-1">{t("開頭有精華，到 {time}", { time: markerTime(hand.teaser.endMs / 1000) })}</span>
            <Hint text={`${t("精華是你親手挑的。這幾句會交給 AI，當標題和貼文開頭的線索：")}\n${hand.teaser.text}`} />
          </div>
        )}
        <div className="flex h-7 items-center gap-1.5 text-[12px] text-fg/55" data-testid="publish-names">
          <BookMarked size={14} className="shrink-0 text-fg/45" />
          <span className="min-w-0 flex-1">{hand?.names.length ? t("照詞表寫的名字 {n} 個", { n: hand.names.length }) : hotwords.trim() || corrections.trim() ? t("這一集沒有用到詞表上的名字") : t("還沒有詞表")}</span>
          <Hint text={hand?.names.length ? `${t("詞表上、這一集出現過的寫法，AI 會照抄：")}\n${hand.names.join("、")}` : t("在剪輯台匯入詞表之後，這一集出現過的人名和專有名詞會交給 AI 照正確的寫法寫。")} />
        </div>
        {!!hand?.suspects.length && (
          <div className="flex h-7 items-center gap-1.5 text-[12px] text-fg/70" data-testid="publish-suspects">
            <TriangleAlert size={14} className="shrink-0 text-warning" />
            <span className="min-w-0 flex-1">{t("逐字稿還有 {n} 種可能聽錯的字", { n: hand.suspects.length })}</span>
            <Hint text={`${t("AI 會被提醒照右邊的寫。要改逐字稿本身，回剪輯台用「照詞表檢查逐字稿」。")}\n${hand.suspects.map((x) => `「${x.wrong}」→「${x.right}」×${x.count}`).join("\n")}`} />
          </div>
        )}
      </aside>

      <main className="min-w-0 flex-1 overflow-y-auto">
        {!result ? (
          <EmptyState
            className="h-full"
            icon={PublishIcon}
            title={running ? t("AI 正在寫上架文案") : t("還沒寫文案")}
            hint={running ? t("讀完整集大約一兩分鐘。這一頁先開著，寫好就會出現在這裡。") : t("左邊填好這一集的資料，按右上角的「寫文案」。AI 會讀剪好的整集，寫出標題、簡介、章節、貼文和封面文字。")}
          />
        ) : (
          <div className="mx-auto max-w-[860px] space-y-6 p-5">
            {result.confirmations.length > 0 && (
              <Block title={t("要你看一眼：{n} 件", { n: result.confirmations.length })} testid="publish-confirm">
                <ul className="space-y-1">
                  {result.confirmations.map((c, i) => (
                    <li key={i} className="flex gap-1.5 text-[12px] leading-relaxed text-fg/75">
                      <TriangleAlert size={12} className="mt-1 shrink-0 text-warning" />
                      <span>{c}</span>
                    </li>
                  ))}
                </ul>
              </Block>
            )}

            <Block title={t("標題")} testid="publish-titles">
              {result.titles.map((x, i) => (
                <div key={i} className={`flex min-h-8 items-center gap-2 rounded px-1.5 ${i === picked ? "bg-fg/8" : ""}`}>
                  <button type="button" role="radio" aria-checked={i === picked} title={t("用這個標題")} onClick={() => edit(mediaId, { picked: i })} className="grid h-5 w-5 shrink-0 place-items-center rounded-full border border-fg/25 hover:border-fg/60">
                    {i === picked && <span className="h-2.5 w-2.5 rounded-full bg-accent" />}
                  </button>
                  <span className="min-w-0 flex-1 text-[13px]">{x.text}</span>
                  <span className="w-24 shrink-0 truncate text-right text-[11px] text-fg/40" title={x.label}>
                    {x.label}
                  </span>
                  <IconButton icon={Copy} label={t("複製這個標題")} onClick={() => copy(x.text)} />
                </div>
              ))}
            </Block>

            <Block title={pack?.descLabel || t("節目描述欄")} onCopy={() => copy(result.description)} testid="publish-desc">
              <Textarea rows={18} aria-label={pack?.descLabel || t("節目描述欄")} value={result.description} onChange={(e) => edit(mediaId, { description: e.target.value })} className="resize-y text-[13px] leading-relaxed" />
            </Block>

            <Block title={pack?.postLabel || t("社群貼文")} onCopy={() => copy(result.post)} testid="publish-post">
              <Textarea rows={12} aria-label={pack?.postLabel || t("社群貼文")} value={result.post} onChange={(e) => edit(mediaId, { post: e.target.value })} className="resize-y text-[13px] leading-relaxed" />
            </Block>

            <Block
              title={t("封面文字")}
              hint={picked > 0 ? t("封面文字是照第一個標題寫的。要用別的標題，重寫時交代 AI 用哪一個。") : undefined}
              onCopy={() => copy([result.cover.episode, result.cover.main, result.cover.sub].filter(Boolean).join("\n"))}
              testid="publish-cover"
            >
              {(
                [
                  [t("集數"), result.cover.episode],
                  [t("主標"), result.cover.main],
                  [t("副標"), result.cover.sub],
                ] as const
              ).map(([k, v]) =>
                v ? (
                  <div key={k} className="flex min-h-8 items-center gap-2 px-1.5">
                    <span className="w-10 shrink-0 text-[11px] text-fg/40">{k}</span>
                    <span className="min-w-0 flex-1 text-[13px]">{v}</span>
                    <IconButton icon={Copy} label={t("複製")} onClick={() => copy(v)} />
                  </div>
                ) : null,
              )}
            </Block>
          </div>
        )}
      </main>
    </div>
  );
}

/** 章節時間軸的一條：時間不能改，名字可以。打字的時候先留著手上的字，清空再離開才回到原本的名字。 */
function ChapterRow({ line, onChange }: { line: ChapterLine; onChange: (title: string) => void }) {
  const [text, setText] = useState<string | null>(null);
  return (
    <div className="flex items-center gap-1.5">
      <span className="mono w-[58px] shrink-0 text-right text-[11px] tabular-nums text-fg/45">{line.time}</span>
      <Input
        aria-label={line.time}
        value={text ?? line.title}
        maxLength={CHAPTER_TITLE_MAX}
        onFocus={() => setText(line.title)}
        onBlur={() => setText(null)}
        onChange={(e) => {
          setText(e.target.value);
          onChange(e.target.value);
        }}
        className="text-[12px]"
        data-testid="publish-chapter"
      />
    </div>
  );
}

/** 一塊成品：名字在左，複製在右。 */
function Block({ title, hint, onCopy, testid, children }: { title: string; hint?: string; onCopy?: () => void; testid: string; children: ReactNode }) {
  const t = useT();
  return (
    <section className="space-y-1.5" data-testid={testid}>
      <div className="flex h-7 items-center gap-1">
        <span className="text-[12px] text-fg/70">{title}</span>
        {hint && <Hint text={hint} />}
        {onCopy && <IconButton icon={Copy} label={t("複製整塊")} className="ml-auto" onClick={onCopy} />}
      </div>
      {children}
    </section>
  );
}
