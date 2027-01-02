// 最後更新：2027-01-02 14:52（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新檔：選單裡「柏文的 Gemini 付費 API」那一格
// 共用的 Gemini 付費 API。說明一直看得到（手機沒有游標可以指）；
// 點左邊的圖示只是打開來看，要按「用這個」才會真的換過去，不會不小心花到別人的錢。
import { useState } from "react";
import { LogOut } from "lucide-react";
import { api, errMessage } from "../api";
import { useT } from "../i18n";
import { choiceOf } from "../llm/models";
import { SHARED_ASK, SHARED_HINT, SHARED_ID, SHARED_PRIVACY, tidyWord } from "../llm/shared";
import { aiState, useSettings } from "../store/settings";
import { Button, Field, IconButton, Input, Select, Spinner } from "../ui/index";

export default function SharedAiPane({ onUse }: { onUse: () => void }) {
  const t = useT();
  const s = useSettings((x) => x.s);
  const save = useSettings((x) => x.save);
  const st = useSettings((x) => x.shared);
  const state = useSettings((x) => aiState(SHARED_ID, x));
  const live = useSettings((x) => x.models[SHARED_ID]);
  const setShared = useSettings((x) => x.setShared);
  const probeShared = useSettings((x) => x.probeShared);
  const [word, setWord] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const using = s.agent_backend === SHARED_ID;
  const { models, model } = choiceOf(SHARED_ID, s, live);

  const enter = async () => {
    const w = tidyWord(word);
    // 送出去就清掉，畫面上不留
    setWord("");
    if (!w || busy) return;
    setBusy(true);
    setFailed(null);
    try {
      setShared(await api.sharedAiLogin(w));
    } catch (e) {
      setFailed(errMessage(e));
    }
    setBusy(false);
  };
  const leave = async () => {
    await api.sharedAiLogout().catch((e) => setFailed(errMessage(e)));
    await probeShared();
  };

  const room = st?.room;
  const note = st?.note ? t(st.note, { n: st.minutes }) : null;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 text-[13px] leading-relaxed text-fg/80" data-testid="shared-ai">
      <p>{t(SHARED_HINT)}</p>
      {state === "checking" ? (
        <Spinner size={18} className="self-center text-fg/40" />
      ) : state === "login" ? (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            void enter();
          }}
        >
          <Field label={t(SHARED_ASK)} htmlFor="shared-ai-word" error={failed ?? (st?.problem === "login" ? undefined : note)}>
            <div className="flex items-center gap-2">
              {/* 不用密碼框：macOS 的密碼框不讓用中文輸入法 */}
              <div className="w-32 shrink-0">
                <Input
                  id="shared-ai-word"
                  value={word}
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  disabled={busy}
                  onChange={(e) => setWord(e.target.value)}
                  // 選字時按的 Enter 不是送出
                  onKeyDown={(e) => e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229) && e.preventDefault()}
                  data-testid="shared-ai-word"
                />
              </div>
              <span className="min-w-0 flex-1 text-xs text-fg/55">{t("三個中文字")}</span>
              <Button type="submit" size="sm" className="shrink-0 whitespace-nowrap" loading={busy} disabled={!tidyWord(word)}>
                {t("確定")}
              </Button>
            </div>
          </Field>
        </form>
      ) : (
        <>
          {room && (
            <div data-testid="shared-ai-room">
              {!room.spent && (
                <div className="flex items-baseline justify-between gap-2">
                  <span>{t("這個月還能用")}</span>
                  <span className={`text-[15px] font-medium tabular-nums ${room.near ? "text-warning" : "text-fg"}`}>NT${room.left_twd}</span>
                </div>
              )}
              <p className="text-xs text-fg/55">{t("大家共用 NT${all}，每人最多 NT${one}，每月 1 日重算。", { all: room.limit_twd, one: room.person_twd })}</p>
              {room.near && !room.spent && <p className="text-xs text-warning">{t("快用完了，用完就會停。")}</p>}
            </div>
          )}
          {(failed ?? note) && <p className="text-xs text-danger-ink">{failed ?? note}</p>}
          {state === "ready" && (
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <Select value={model?.id ?? ""} aria-label={t("模型")} onChange={(e) => void save({ shared_ai_model: e.target.value })}>
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </Select>
              </div>
              {using ? (
                <span className="shrink-0 text-xs text-fg/55">{t("正在用這個")}</span>
              ) : (
                <Button size="sm" className="shrink-0 whitespace-nowrap" onClick={onUse} data-testid="shared-ai-use">
                  {t("用這個")}
                </Button>
              )}
            </div>
          )}
        </>
      )}
      <div className="mt-auto flex items-end gap-2">
        <p className="flex-1 text-xs leading-snug text-fg/55">{t(SHARED_PRIVACY)}</p>
        {(room || state === "ready") && <IconButton icon={LogOut} label={t("登出這個 API")} onClick={() => void leave()} />}
      </div>
    </div>
  );
}
