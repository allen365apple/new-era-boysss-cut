// 最後更新：2027-01-02 14:58（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：旁邊的說明把會傳的東西列完整
import { Check, Loader2, RotateCw } from "lucide-react";
import { api } from "../api";
import { useT } from "../i18n";
import { Button, Hint, Icon } from "../ui/index";
import { summaryLines, type CutNotes } from "./report";
import { OUTCOME_TEXT, useShare } from "./share";

/** 要不要傳（或存）這一集的剪輯經驗。能傳的預設勾起來，所以會傳什麼要看得到。 */
export function NotesOption({ on, setOn, off }: { on: boolean; setOn: (v: boolean) => void; /** 這次為什麼不會存。 */ off?: string }) {
  const t = useT();
  const { on: canSend, known } = useShare();
  const about = canSend
    ? t("輸出完會傳到節目的私人資料夾：\n・剪掉的話和前後留著的十幾個字，剪了又放回來的話\n・每一刀在哪裡、怎麼剪的，AI 調接點的理由\n・集名、錄音檔的檔名、長度、輸出時間\n・章節名稱、AI 分的章節和小重點、你交代 AI 怎麼分的話\n・電腦帳號的名稱（Mac 是全名，常常就是本名）、登入名稱、電腦名稱、系統和程式版本\n錄音不會傳。裡面有被剪掉的話，不要公開\n不想傳就取消勾選，下次會記得")
    : t("把這一集每一刀剪了什麼、怎麼剪的整理成一個檔案，放在成品旁邊\n裡面有被剪掉的話，不要公開");
  return (
    <div className="flex items-start gap-1">
      <label className={`flex min-w-0 items-start gap-2 ${off ? "text-fg/45" : ""}`} title={about}>
        <input type="checkbox" checked={on && !off} onChange={(e) => setOn(e.target.checked)} disabled={!!off || !known} className="mt-[3px] shrink-0" data-testid="keep-notes" />
        <span className="min-w-0">
          {canSend ? t("傳送本集剪輯經驗供 AI 學習") : t("存下這一集的剪輯經驗，供 AI 學習")}
          {off ? (
            <span className="text-xs">（{off}）</span>
          ) : (
            canSend && (
              // 放不下就整句換到下一行，不要斷在中間
              <span className="inline-block text-xs text-fg/55">{t("（建議傳送，讓直男戰士的剪輯流程越來越順）")}</span>
            )
          )}
          {/* 預設就會傳，所以會傳什麼直接寫出來，不藏在提示裡 */}
          {canSend && !off && <span className="block text-xs leading-5 text-fg/55" data-testid="notes-what">{t("會傳：剪掉的話、怎麼剪的、章節、帳號名稱（常是本名）、電腦名稱。不傳錄音。")}</span>}
        </span>
      </label>
      {/* 預設就會傳，傳什麼、傳去哪裡要找得到 */}
      {canSend && !off && <Hint text={about} />}
    </div>
  );
}

/** 輸出完：這一集的幾行摘要、傳得怎麼樣。沒傳成不影響成品，可以在這裡再傳。 */
export function NotesResult({ notes, path, text }: { notes: CutNotes; path: string; text: string }) {
  const t = useT();
  const { on, sending, sent, send } = useShare();
  return (
    <div className="space-y-0.5 rounded-md bg-inset px-3 py-2 text-xs leading-5 text-fg/75" data-testid="cut-notes">
      {summaryLines(notes).map((l) => (
        <div key={l.key}>{t(l.key, l.vars)}</div>
      ))}
      <button type="button" className="block max-w-full truncate text-left text-fg/50 underline-offset-2 hover:text-fg/80 hover:underline" title={path} onClick={() => void api.openPath(path)}>
        {path.split(/[\\/]/).pop()}
      </button>
      {on && (sending || sent) && (
        <div className="flex items-center gap-1.5 pt-1" role="status" data-testid="notes-sent">
          {sending ? (
            <>
              <Icon icon={Loader2} size={13} className="animate-spin" />
              {t("傳送中…")}
            </>
          ) : sent === "ok" ? (
            <>
              <Icon icon={Check} size={13} className="shrink-0" />
              {t("剪輯經驗傳好了：剪了哪裡、被剪掉的字，沒有聲音。只放在節目的私人資料夾。")}
            </>
          ) : (
            sent && (
              <>
                <span className="text-danger-ink">{t("沒有傳成：{why}", { why: t(OUTCOME_TEXT[sent]) })}</span>
                {sent !== "public" && sent !== "off" && (
                  <Button variant="ghost" icon={RotateCw} onClick={() => void send(text)} data-testid="notes-again">
                    {t("再傳一次")}
                  </Button>
                )}
              </>
            )
          )}
        </div>
      )}
    </div>
  );
}
