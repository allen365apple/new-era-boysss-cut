// 最後更新：2027-01-02 14:42（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新視窗：找電腦裡已經有的語音模型來用
// 「電腦裡有模型了，幫我找」：列出別的程式下載過的語音模型，選一個直接用。
import { useEffect, useState } from "react";
import { FolderOpen, Search } from "lucide-react";
import { api, errMessage, type FoundModel } from "../api";
import { useT } from "../i18n";
import { activeModel, MODEL_NAME, sizeText, useSpeech } from "../store/speech";
import { pickDirectory, toast } from "../ui";
import { Button, EmptyState, Modal, Spinner } from "../ui/index";

/** 用不到的原因。 */
const WHY: Record<NonNullable<FoundModel["why"]>, string> = {
  packed: "壓縮過的版本，用不到",
  english: "只會聽英文，用不到",
  size: "這種大小用不到",
  broken: "檔案不完整",
};

/** 「/Users/某人/Models/…」→「~/Models/…」。 */
const short = (path: string) => path.replace(/^\/(Users|home)\/[^/]+/, "~");
/** 在哪裡。Hugging Face 的路徑又長又是亂碼，寫名字就好。 */
const place = (m: FoundModel) => m.from ?? (/[\\/]models--/.test(m.path) ? "Hugging Face" : short(m.path));

export default function SpeechModelsDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const adopt = useSpeech((s) => s.adopt);
  const now = useSpeech((s) => activeModel(s.models)?.path);
  /** null = 還在找。 */
  const [list, setList] = useState<FoundModel[] | null>(null);
  /** 只看這個資料夾；null = 整台電腦。 */
  const [dir, setDir] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setList(null);
    api
      .speechFind(dir ?? undefined)
      .then((found) => live && setList(found))
      .catch((e) => {
        if (!live) return;
        setList([]);
        toast.error(errMessage(e));
      });
    return () => {
      live = false;
    };
  }, [dir]);

  const pick = (m: FoundModel) => void adopt(m).then(onClose, (e) => toast.error(errMessage(e)));

  return (
    <Modal
      title={t("電腦裡的語音模型")}
      icon={Search}
      onClose={onClose}
      bodyClassName="p-2 overflow-auto"
      footer={
        <Button icon={FolderOpen} onClick={() => void pickDirectory().then((d) => d && setDir(d))}>
          {t("自己選資料夾…")}
        </Button>
      }
    >
      {!list ? (
        <EmptyState compact title={<Spinner />} hint={<span>{t("正在找…")}</span>} />
      ) : !list.length ? (
        <EmptyState compact icon={Search} title={dir ? t("這個資料夾裡沒有語音模型") : t("沒有找到，可以自己選資料夾")} />
      ) : (
        <ul data-testid="found-models">
          {list.map((m) => (
            <li key={m.path} className={`flex items-center gap-3 rounded px-3 py-2 ${m.why ? "opacity-55" : ""}`}>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[14px] font-medium text-fg">{MODEL_NAME[m.name] ? t(MODEL_NAME[m.name]) : m.name}</div>
                <div className="truncate text-[11px] leading-4 tabular-nums text-fg/50" title={short(m.path)}>
                  {[MODEL_NAME[m.name] && m.name, sizeText(m.disk_mb), place(m)].filter(Boolean).join(" · ")}
                </div>
              </div>
              {m.why ? (
                <span className="shrink-0 text-xs text-fg/70">{t(WHY[m.why])}</span>
              ) : m.path === now ? (
                <span className="shrink-0 px-3 text-xs text-fg/60">{t("使用中")}</span>
              ) : (
                <Button onClick={() => pick(m)}>{t("用這個")}</Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
