// 最後更新：2027-01-02 14:39（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：「API 金鑰」下面加上「柏文的 Gemini 付費 API」
// 選 AI：工具列的小選單與設定畫面共用這一份。
//
// 左邊選哪一家、中間選模型、右邊選推理強度。前三家用各自的訂閱（本機裝的官方程式），
// 再來是自己貼 API 金鑰，最後一個是共用的 Gemini 付費 API。還不能用的時候，中間換成一顆登入的按鈕。
import { useCallback, useEffect, useState } from "react";
import { Check, Copy, KeyRound, RefreshCw, Trash2, Wallet } from "lucide-react";
import { api, type AppSettings } from "../api";
import { Badge, BrandIcon, Button, Field, Icon, IconButton, Input, Select, Spinner, type BadgeTone } from "../ui/index";
import { copyToClipboard, toast } from "../ui";
import { useT } from "../i18n";
import { choiceOf, EFFORT_LABEL, MODEL_TIP, pickModel } from "../llm/models";
import { isApiBackendId, LLM_PRESETS, normalizeBase, type LlmBackend } from "../llm/presets";
import { SHARED_HINT, SHARED_ID, SHARED_NAME } from "../llm/shared";
import { aiState, useSettings, type AiState } from "../store/settings";
import SharedAiPane from "./SharedAiPane";

/** 指令是按鈕不能用時的備用，也是各家官方的 Mac 版。 */
const SUBSCRIPTIONS = [
  { id: "claude", name: "Claude", hint: "用你的 Claude 訂閱（Claude Code）", install: "curl -fsSL https://claude.ai/install.sh | bash", login: "claude auth login" },
  { id: "codex", name: "ChatGPT", hint: "用你的 ChatGPT 訂閱（Codex）", install: "curl -fsSL https://chatgpt.com/codex/install.sh | sh", login: "codex login" },
  { id: "antigravity", name: "Gemini", hint: "用你的 Google 帳號或訂閱（Antigravity）", install: "curl -fsSL https://antigravity.google/cli/install.sh | bash", login: "agy login" },
] as const;

const STATE: Record<AiState, { text: string; tone: BadgeTone; dot: string }> = {
  ready: { text: "可以用", tone: "success", dot: "bg-success" },
  login: { text: "要登入", tone: "warning", dot: "bg-warning" },
  missing: { text: "沒安裝", tone: "neutral", dot: "bg-fg/25" },
  unset: { text: "沒設定", tone: "neutral", dot: "bg-fg/25" },
  blocked: { text: "現在不能用", tone: "warning", dot: "bg-warning" },
  checking: { text: "檢查中", tone: "neutral", dot: "bg-fg/25" },
};

const FOCUS = "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent/60";

/** 清單的一列：選中的右邊打勾。 */
function Item({ label, note, tip, active, onPick, brand }: { label: string; note?: string; tip?: string; active: boolean; onPick: () => void; brand?: string }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      title={tip}
      onClick={onPick}
      className={`flex h-8 w-full items-center gap-2 rounded px-2.5 text-left text-[13px] transition-colors ${FOCUS} ${active ? "bg-fg/12 text-fg" : "text-fg/70 hover:bg-fg/5 hover:text-fg"}`}
    >
      {brand && <BrandIcon id={brand} size={14} tint className="shrink-0" />}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {active ? <Icon icon={Check} size={14} className="shrink-0 text-accent" /> : note && <span className="shrink-0 text-[11px] text-fg/40">{note}</span>}
    </button>
  );
}

export default function AiBackendSettings({ className = "" }: { className?: string }) {
  const t = useT();
  const s = useSettings((x) => x.s);
  const save = useSettings((x) => x.save);
  const claude = useSettings((x) => x.claude);
  const codex = useSettings((x) => x.codex);
  const agy = useSettings((x) => x.agy);
  const llm = useSettings((x) => x.llm);
  const shared = useSettings((x) => x.shared);
  const live = useSettings((x) => x.models);
  // 共用的那個點開只是看，還沒換過去
  const [peek, setPeek] = useState(false);
  const probeAi = useSettings((x) => x.probeAi);
  // 打開就重查一次：剛裝好或登入完回來，要看得到變化
  useEffect(() => void probeAi(), [probeAi]);

  const backend = s.agent_backend || "claude";
  const states = { claude, codex, agy, llm, shared };
  const ours = peek || backend === SHARED_ID;
  const cli = ours ? undefined : SUBSCRIPTIONS.find((x) => x.id === backend);
  const apiKind: LlmBackend = isApiBackendId(backend) ? backend : "openai-api";
  const state = aiState(ours ? SHARED_ID : cli ? cli.id : apiKind, states);
  const { models, model, effort } = choiceOf(backend, s, live[backend]);

  const vendors = [...SUBSCRIPTIONS.map((x) => ({ id: x.id as string, name: x.name as string, hint: x.hint as string })), { id: apiKind as string, name: "API 金鑰", hint: "沒有訂閱才需要，用多少付多少" }];
  // 這一版沒有接就不列；已經選了的還是要看得到為什麼不能用
  if (shared?.on || backend === SHARED_ID) vendors.push({ id: SHARED_ID, name: SHARED_NAME, hint: SHARED_HINT });

  return (
    <div className={`flex h-[20rem] ${className}`}>
      <div role="radiogroup" aria-label={t("AI")} className="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-fg/10 py-2">
        {vendors.map((v) => {
          const on = v.id === (ours ? SHARED_ID : cli ? backend : apiKind);
          const st = aiState(v.id, states);
          return (
            <button
              key={v.id}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={t(v.name)}
              title={`${t(v.name)}・${t(STATE[st].text)}\n${t(v.hint)}`}
              onClick={() => {
                setPeek(v.id === SHARED_ID);
                if (v.id !== SHARED_ID) void save({ agent_backend: v.id });
              }}
              className={`relative grid h-9 w-9 place-items-center rounded transition-colors ${FOCUS} ${on ? "bg-fg/12 text-fg" : "text-fg/45 hover:bg-fg/5 hover:text-fg"}`}
            >
              {v.id === SHARED_ID ? <Icon icon={Wallet} size={18} /> : isApiBackendId(v.id) ? <Icon icon={KeyRound} size={18} /> : <BrandIcon id={v.id} tint className={on ? "" : "opacity-60"} />}
              {on && <span className="absolute -right-[7px] h-5 w-0.5 rounded-full bg-accent" aria-hidden />}
              <span className={`absolute right-1 top-1 h-1.5 w-1.5 rounded-full ${STATE[st].dot}`} aria-hidden />
            </button>
          );
        })}
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-9 shrink-0 items-center gap-2 border-b border-fg/8 px-3">
          {cli && <BrandIcon id={cli.id} size={15} tint className="shrink-0" />}
          <span className="flex-1 text-[13px] font-medium text-fg/85">{t(ours ? SHARED_NAME : (cli?.name ?? "API 金鑰"))}</span>
          <Badge tone={STATE[state].tone}>{t(STATE[state].text)}</Badge>
        </div>
        {ours ? (
          <SharedAiPane onUse={() => void save({ agent_backend: SHARED_ID })} />
        ) : !cli ? (
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            <ApiKeyForm key={apiKind} backend={apiKind} />
          </div>
        ) : state === "ready" ? (
          <div className="flex min-h-0 flex-1">
            <div role="radiogroup" aria-label={t("模型")} className="min-w-0 flex-1 space-y-0.5 overflow-y-auto p-1.5">
              {models.map((m) => (
                <Item key={m.id} brand={cli.id} label={m.name} tip={MODEL_TIP[m.id] && t(MODEL_TIP[m.id])} active={m === model} onPick={() => void save(pickModel(backend, m, effort))} />
              ))}
            </div>
            {model && model.efforts.length > 0 && (
              <div role="radiogroup" aria-label={t("推理強度")} className="w-32 shrink-0 space-y-0.5 border-l border-fg/8 p-1.5">
                <div className="px-2.5 pb-0.5 pt-1 text-[11px] text-fg/45" title={t("想得越多越仔細，也越慢、越花額度")}>
                  {t("推理強度")}
                </div>
                {model.efforts.map((e) => (
                  <Item key={e} label={t(EFFORT_LABEL[e] ?? e)} note={e === model.default_effort ? t("預設值") : undefined} active={e === effort} onPick={() => void save(pickModel(backend, model, e))} />
                ))}
              </div>
            )}
          </div>
        ) : (
          <Connect vendor={cli} state={state} />
        )}
      </div>
    </div>
  );
}

/** 還不能用：一顆按鈕裝好、登入。按鈕行不通時才需要下面那行指令。 */
function Connect({ vendor, state }: { vendor: (typeof SUBSCRIPTIONS)[number]; state: AiState }) {
  const t = useT();
  const setup = useSettings((x) => x.setup);
  const failed = useSettings((x) => x.setupError);
  const connectAi = useSettings((x) => x.connectAi);
  const probeAi = useSettings((x) => x.probeAi);
  const [checking, setChecking] = useState(false);
  const check = useCallback(async () => {
    setChecking(true);
    await probeAi();
    setChecking(false);
  }, [probeAi]);

  if (state === "checking") {
    return (
      <div className="grid flex-1 place-items-center">
        <Spinner size={18} className="text-fg/40" />
      </div>
    );
  }
  const mine = setup?.backend === vendor.id ? setup : null;
  const error = failed?.backend === vendor.id ? failed.text : null;
  const command = state === "missing" ? vendor.install : vendor.login;
  return (
    <div className="flex flex-1 flex-col p-3">
      <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
        <BrandIcon id={vendor.id} size={28} tint />
        {mine ? (
          <>
            <span className="flex items-center gap-2 text-[13px] text-fg/75">
              <Spinner size={14} className="text-accent" />
              {mine.step === "install" ? t("安裝中，大約一分鐘") : t("在瀏覽器登入，完成後會自動接上")}
            </span>
            <Button size="sm" variant="ghost" onClick={() => void api.aiSetupCancel()}>
              {t("取消")}
            </Button>
          </>
        ) : (
          <>
            <Button variant="primary" disabled={!!setup} onClick={() => void connectAi(vendor.id)}>
              {state === "missing" ? t("安裝並登入 {name}", { name: vendor.name }) : t("登入 {name}", { name: vendor.name })}
            </Button>
            {error && <span className="max-w-full break-words text-xs text-danger-ink">{error}</span>}
          </>
        )}
      </div>
      <details className="text-xs text-fg/45">
        <summary className="cursor-pointer select-none hover:text-fg/70">{t("按鈕沒反應？")}</summary>
        <div className="space-y-1.5 pt-1.5">
          <div>{state === "missing" ? t("打開「終端機」，貼上這行安裝：") : t("打開「終端機」，貼上這行登入：")}</div>
          <div className="flex items-center gap-1">
            <code className="min-w-0 flex-1 select-all truncate rounded bg-inset px-2 py-1.5 font-mono text-[11px] text-fg/80" title={command}>
              {command}
            </code>
            <IconButton icon={Copy} label={t("複製")} onClick={() => void copyToClipboard(command)} />
            <IconButton icon={RefreshCw} label={t("好了，再檢查一次")} disabled={checking} className={checking ? "animate-spin" : ""} onClick={() => void check()} />
          </div>
        </div>
      </details>
    </div>
  );
}

const CUSTOM = "custom:";

/** 服務、金鑰、模型。金鑰只寫進系統鑰匙圈，前端拿不到內容，所以輸入框永遠是空的。 */
function ApiKeyForm({ backend }: { backend: LlmBackend }) {
  const t = useT();
  const s = useSettings((x) => x.s);
  const save = useSettings((x) => x.save);
  const status = useSettings((x) => x.llm[backend]);
  const probeLlm = useSettings((x) => x.probeLlm);
  const baseKey: keyof AppSettings = backend === "anthropic-api" ? "llm_anthropic_base_url" : "llm_openai_base_url";
  const modelKey: keyof AppSettings = backend === "anthropic-api" ? "llm_anthropic_model" : "llm_openai_model";
  const base = (s[baseKey] as string) ?? "";
  const savedModel = (s[modelKey] as string) ?? "";
  const preset = LLM_PRESETS.find((p) => p.backend === backend && normalizeBase(p.baseUrl) === normalizeBase(base));
  const [custom, setCustom] = useState(false);
  const [url, setUrl] = useState(base);
  const [model, setModel] = useState(savedModel);
  const [key, setKey] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const [testing, setTesting] = useState(false);
  const showUrl = custom || !preset;
  useEffect(() => setUrl(base), [base]);
  useEffect(() => setModel(savedModel), [savedModel]);

  const put = async (p: Partial<AppSettings>) => {
    await save(p);
    await probeLlm((p.agent_backend as string) ?? backend);
  };

  const pickService = (value: string) => {
    setModels([]);
    if (value.startsWith(CUSTOM)) {
      setCustom(true);
      const kind = value.slice(CUSTOM.length);
      if (kind !== backend) void put({ agent_backend: kind });
      return;
    }
    setCustom(false);
    const p = LLM_PRESETS.find((x) => x.id === value);
    if (!p) return;
    const anthropic = p.backend === "anthropic-api";
    // 換一家，原本的模型名稱在那邊不存在；清掉也讓它在選好之前不會送出任何東西
    void put({
      agent_backend: p.backend,
      [anthropic ? "llm_anthropic_base_url" : "llm_openai_base_url"]: p.baseUrl,
      [anthropic ? "llm_anthropic_model" : "llm_openai_model"]: "",
    } as Partial<AppSettings>);
  };

  const loadModels = async () => {
    setTesting(true);
    try {
      const list = await api.llmListModels(backend, base);
      setModels(list);
      if (list.length) toast.success(t("連上了，選一個模型"));
      else toast.info(t("沒有拿到模型清單，請自己填模型名稱"));
    } catch {
      toast.error(t("連不上，檢查金鑰對不對"));
    } finally {
      setTesting(false);
    }
  };

  const saveKey = async (value: string) => {
    try {
      await api.llmKeySet(backend, value);
      setKey("");
      await probeLlm(backend);
      if (value) await loadModels();
      else toast.success(t("金鑰已清除"));
    } catch {
      toast.error(t("金鑰寫入失敗"));
    }
  };

  const hasKey = !!status?.has_key;
  return (
    <div className="space-y-2.5 px-1 pt-1">
      <Field label={t("服務")}>
        <Select value={showUrl ? CUSTOM + backend : preset!.id} onChange={(e) => pickService(e.target.value)}>
          {LLM_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
              {p.local ? t("（自己的電腦）") : p.id === "deepseek-anthropic" ? t("（Anthropic 格式）") : ""}
            </option>
          ))}
          <option value={`${CUSTOM}openai-api`}>{t("其他（OpenAI 格式）")}</option>
          <option value={`${CUSTOM}anthropic-api`}>{t("其他（Anthropic 格式）")}</option>
        </Select>
      </Field>

      {showUrl && (
        <Field label={t("網址")}>
          <Input value={url} placeholder="https://…/v1" spellCheck={false} onChange={(e) => setUrl(e.target.value)} onBlur={() => url.trim() !== base && void put({ [baseKey]: url.trim() } as Partial<AppSettings>)} />
        </Field>
      )}

      {!status?.local && (
        <Field label={t("金鑰")} hint={t("存在這台電腦的鑰匙圈")}>
          <div className="flex items-center gap-1">
            <Input
              type="password"
              className="flex-1"
              value={key}
              placeholder={hasKey ? t("已經存好了") : t("貼上金鑰")}
              onChange={(e) => setKey(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && key.trim() && void saveKey(key.trim())}
            />
            {key.trim() ? (
              <IconButton icon={Check} label={t("儲存")} onClick={() => void saveKey(key.trim())} />
            ) : (
              hasKey && <IconButton icon={Trash2} label={t("清除")} onClick={() => void saveKey("")} />
            )}
          </div>
        </Field>
      )}

      <Field label={t("模型")}>
        <div className="flex gap-1">
          {models.length > 0 ? (
            <div className="min-w-0 flex-1">
              <Select value={savedModel} onChange={(e) => void put({ [modelKey]: e.target.value } as Partial<AppSettings>)}>
                {!models.includes(savedModel) && <option value={savedModel}>{savedModel || t("選一個")}</option>}
                {models.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </Select>
            </div>
          ) : (
            <Input className="flex-1" value={model} placeholder={t("模型名稱")} spellCheck={false} onChange={(e) => setModel(e.target.value)} onBlur={() => model.trim() !== savedModel && void put({ [modelKey]: model.trim() } as Partial<AppSettings>)} />
          )}
          <Button size="sm" loading={testing} disabled={!base.trim() || (!hasKey && !status?.local)} onClick={() => void loadModels()}>
            {t("列出模型")}
          </Button>
        </div>
      </Field>
    </div>
  );
}
