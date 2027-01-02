// 最後更新：2027-01-02 20:47（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：教學改成從 DaVinci 匯出 XML（片段音量帶得過來）；選到 fcpxml 會講原因
import { useEffect, useRef, useState } from "react";
import { Check, FileInput, FolderOpen, Search, TriangleAlert, X } from "lucide-react";
import { api, errMessage } from "../api";
import { MEDIA_EXTENSIONS } from "../brand";
import { formatShortcut } from "../commands/shortcut";
import { useT } from "../i18n";
import { around, fileName, forget, lookFor, takeFiles, type FoundMap } from "../interchange/find";
import { ForeignError, readForeign, type Foreign } from "../interchange/foreign";
import { bring, current, needed, plan, report, type Plan } from "../interchange/import";
import { selectActiveMedia, useProject } from "../store/project";
import { formatMs } from "../time";
import { pickDirectory, pickOpenFile, pickOpenFiles, toast } from "../ui";
import { Button, Icon, Modal, Spinner } from "../ui/index";

const sec = (ms: number) => formatMs(ms, { millis: false });

/** 一步一步：匯出 → 選時間軸檔 → 找錄音 → 看帶得過來什麼 → 匯入。 */
export default function ImportTimelineDialog({ file: first, files = [], onClose }: { file?: string; files?: string[]; onClose: () => void }) {
  const t = useT();
  const [file, setFile] = useState<string | null>(null);
  const [f, setF] = useState<Foreign | null>(null);
  const [found, setFound] = useState<FoundMap>({});
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState("");
  // 視窗關掉、或又選了別的檔：前一次還沒找完的不算
  const turn = useRef(0);
  const main = useProject((s) => selectActiveMedia(s)?.id);

  const explain = (e: unknown) => (e instanceof ForeignError ? t(e.message, e.args) : errMessage(e));
  const during = async (run: (mine: () => boolean) => Promise<void>) => {
    const me = ++turn.current;
    setBusy(true);
    setWhy("");
    try {
      await run(() => turn.current === me);
    } catch (e) {
      if (turn.current === me) setWhy(explain(e));
    } finally {
      if (turn.current === me) setBusy(false);
    }
  };

  const load = (path: string) =>
    during(async (mine) => {
      forget();
      setFile(path);
      setF(null);
      setFound({});
      const next = readForeign(await api.timelineFileRead(path), fileName(path).replace(/\.[^.]+$/, ""));
      const open = selectActiveMedia(useProject.getState());
      const list = needed(next);
      const beside = around([...files, ...(open ? [open.path] : []), path]);
      const got = files.length ? (await takeFiles(files, list, next.frameMs)).found : {};
      const all = await lookFor(list, beside, next.frameMs, got);
      if (!mine()) return;
      setFound(all);
      setF(next);
    });

  useEffect(() => {
    if (first) void load(first);
    const stop = () => {
      turn.current++;
    };
    return stop;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const choose = async () => {
    const path = await pickOpenFile([{ name: t("時間軸檔（XML / DRT）"), extensions: ["xml", "drt", "fcpxml"] }]).catch((e) => (toast.error(errMessage(e)), null));
    if (path) await load(path);
  };
  const inFolder = async () => {
    const dir = await pickDirectory().catch((e) => (toast.error(errMessage(e)), null));
    if (!dir || !f) return;
    await during(async (mine) => {
      const next = await lookFor(needed(f), [dir], f.frameMs, found);
      if (!mine()) return;
      const still = needed(f).filter((s) => !next[s.id]);
      setFound(next);
      if (still.length && needed(f).every((s) => next[s.id] === found[s.id])) setWhy(t("「{name}」裡面沒有這幾個檔。檔名改過的話，用「選檔案」。", { name: fileName(dir.replace(/[\\/]$/, "")) }));
    });
  };
  const inFiles = async (want: string) => {
    const list = await pickOpenFiles([{ name: t("音訊 / 影片"), extensions: MEDIA_EXTENSIONS }]).catch((e) => (toast.error(errMessage(e)), []));
    if (!list.length || !f) return;
    await during(async (mine) => {
      const r = await takeFiles(list, needed(f), f.frameMs, found, want);
      if (!mine()) return;
      setFound(r.found);
      if (r.unknown.length) setWhy(t("「{name}」用不上：檔名對不起來，或打不開。", { name: r.unknown.join(t("、")) }));
    });
  };

  const rows = f ? needed(f) : [];
  let p: Plan | null = null;
  let bad = "";
  if (f && !busy) {
    try {
      p = plan(f, found, current());
    } catch (e) {
      bad = explain(e);
    }
  }
  // 對得上現在開的這一份，就不用再找錄音
  const here = p?.how === "here";
  const missing = here ? [] : rows.filter((s) => !found[s.id]);
  const odd = here ? [] : rows.filter((s) => found[s.id]?.off);
  const say = p && report(p);

  const go = () => {
    if (!p) return;
    const mine = p;
    const target = current();
    onClose();
    void bring(mine, target).catch((e) => toast.error(explain(e)));
  };

  return (
    <Modal
      title={t("匯入別的軟體的剪接")}
      icon={FileInput}
      size="md"
      onClose={onClose}
      dismissOnBackdrop={!f}
      bodyClassName="max-h-[68vh] overflow-auto px-5 py-4 text-[13px] leading-relaxed"
      footer={
        f ? (
          <>
            <Button variant="ghost" className="mr-auto" onClick={() => void choose()} disabled={busy}>
              {t("換一個時間軸檔")}
            </Button>
            <Button icon={Check} onClick={go} disabled={!p || busy} data-testid="import-go">
              {odd.length ? t("還是匯入") : missing.length ? t("先匯入找到的") : t("匯入")}
            </Button>
          </>
        ) : undefined
      }
    >
      <div className="space-y-4" data-testid="import-timeline" data-missing={missing.length} data-odd={odd.length} data-some={(p && missing.length > 0) || undefined} data-busy={busy || undefined}>
        {!f && !busy && <HowTo onPick={() => void choose()} />}
        {busy && (
          <p className="flex items-center gap-2 py-2 text-fg/70">
            <Spinner size={15} />
            {f ? t("正在找錄音") : t("正在讀時間軸檔")}
          </p>
        )}
        {(why || bad) && (
          <p className="flex items-start gap-2 rounded-md bg-warning/10 px-3 py-2 text-fg/90" role="alert" data-testid="import-why">
            <Icon icon={TriangleAlert} size={15} className="mt-[3px] shrink-0 text-warning" />
            {why || bad}
          </p>
        )}
        {f && !busy && (
          <>
            <p className="truncate font-medium text-fg/90" title={file ?? ""}>
              {f.name || fileName(file ?? "")}
            </p>
            {!here && rows.length > 0 && (
              <section className="space-y-1.5">
                <ul className="divide-y divide-fg/5 rounded-md bg-inset" data-testid="import-rows">
                  {rows.map((s) => {
                    const x = found[s.id];
                    return (
                      <li key={s.id} className="flex min-h-10 items-center gap-2.5 px-3 py-1.5" data-state={!x ? "missing" : x.off ? "odd" : "ok"}>
                        <Icon icon={!x ? X : x.off ? TriangleAlert : Check} size={15} className={`shrink-0 ${!x ? "text-danger" : x.off ? "text-warning" : "text-success"}`} />
                        <span className="min-w-0 flex-1" title={x?.path ?? s.path}>
                          <span className="block truncate">{s.name}</span>
                          {x?.off && <span className="block text-xs text-fg/65">{t("長度不一樣：那邊 {a}，這個 {b}。可能不是同一個檔。", { a: sec(s.durMs ?? 0), b: sec(x.ms) })}</span>}
                        </span>
                        {x && !x.off ? (
                          <span className="tabular-nums text-xs text-fg/55">{sec(x.ms)}</span>
                        ) : (
                          <Button variant="ghost" onClick={() => void inFiles(s.id)} data-testid="import-file">
                            {t("選檔案")}
                          </Button>
                        )}
                      </li>
                    );
                  })}
                </ul>
                {missing.length > 0 && (
                  <div className="flex items-center gap-3 pt-1">
                    <p className="min-w-0 flex-1 text-fg/75">{t("還缺 {n} 個錄音檔。選它們在的資料夾，會一起找。", { n: missing.length })}</p>
                    <Button icon={FolderOpen} onClick={() => void inFolder()} data-testid="import-folder">
                      {t("選資料夾")}
                    </Button>
                  </div>
                )}
              </section>
            )}
            {say && (
              <section className="grid grid-cols-2 gap-x-5 gap-y-1" data-testid="import-report">
                <List title={t("帶得過來")} lines={say.yes} ok />
                <List title={t("帶不過來")} lines={say.no} />
              </section>
            )}
            {p && (here || main) && <p className="text-fg/65">{here ? t("主軌現在的剪接會換成這一份，可以復原。") : t("跟現在開的錄音不是同一份，會另外開一份。現在這份會存好。")}</p>}
          </>
        )}
      </div>
    </Modal>
  );
}

function List({ title, lines, ok = false }: { title: string; lines: string[]; ok?: boolean }) {
  return (
    <div>
      <p className="mb-1 text-xs text-fg/55">{title}</p>
      <ul className="space-y-1">
        {lines.map((x) => (
          <li key={x} className={`flex items-start gap-1.5 ${ok ? "text-fg/90" : "text-fg/65"}`}>
            <Icon icon={ok ? Check : X} size={13} className={`mt-1 shrink-0 ${ok ? "text-success" : "text-fg/40"}`} />
            <span className="min-w-0 break-words">{x}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 還沒選檔的時候：那邊要按哪裡。 */
function HowTo({ onPick }: { onPick: () => void }) {
  const t = useT();
  const steps = [t("打開剪到一半的那條時間軸"), t("按 File → Export → Timeline（{k}）", { k: formatShortcut("Ctrl+Shift+O") }), t("格式選 FCP 7 XML V5 Files（.xml），存起來")];
  return (
    <>
      <div>
        <p className="mb-2 font-medium text-fg/90">{t("先在 DaVinci Resolve 匯出")}</p>
        <ol className="space-y-1.5">
          {steps.map((x, i) => (
            <li key={x} className="flex items-baseline gap-2.5">
              <span className="w-3 shrink-0 text-right tabular-nums text-fg/45">{i + 1}</span>
              <span className="text-fg/85">{x}</span>
            </li>
          ))}
        </ol>
      </div>
      <p className="text-fg/60">{t("不要選 FCPXML，那種還不能匯入。DaVinci 的 .drt 也可以，只是少了片段音量。其他軟體（例如 Premiere）匯出的 Final Cut Pro 7 XML 也可以試。")}</p>
      <Button icon={Search} onClick={onPick} data-testid="import-pick">
        {t("選時間軸檔")}
      </Button>
    </>
  );
}
