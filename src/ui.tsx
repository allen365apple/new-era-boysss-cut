// 最後更新：2027-01-02 06:51（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：提示可以自己盯著那件事還在不在，不在就收掉；錯誤訊息的紅字讀得清楚
import { noteTrouble } from "./report/log";
import { useCallback, useEffect, useRef, useState } from "react";
import type { LucideIcon } from "lucide-react";
import { create } from "zustand";
import { open, save } from "@tauri-apps/plugin-dialog";
import { t, useT } from "./i18n";
import Icon from "./ui/Icon";
import Modal from "./ui/Modal";

// 對話框共用：按 Esc 關閉（onClose 以 ref 保持穩定，listener 只掛一次）。
export function useEscToClose(onClose: () => void) {
  const ref = useRef(onClose);
  ref.current = onClose;
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === "Escape") ref.current(); };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);
}

// 手刻覆蓋層（非 ui/Modal）掛載期間計入 body.dataset.modalCount，
// 讓全域鍵盤處理（分頁切換 Ctrl+W/Ctrl+Tab/Ctrl+1-9、側欄 "/" 聚焦等）在其開啟時讓路，
// 不會在可見的覆蓋層「背後」誤動作。自帶 Esc 處理的覆蓋層用這個。
export function useModalCount() {
  useEffect(() => {
    const b = document.body;
    b.dataset.modalCount = String(Number(b.dataset.modalCount ?? "0") + 1);
    return () => {
      const m = Number(b.dataset.modalCount ?? "1") - 1;
      if (m <= 0) delete b.dataset.modalCount;
      else b.dataset.modalCount = String(m);
    };
  }, []);
}

// 手刻覆蓋層共用：計入 modalCount + Esc 關閉（stopPropagation 避免底層其他 Esc 監聽連帶反應）。
// 用於 RowDetailModal / CellInspector / KeyDetailModal / InsertDialog 等非 ui/Modal 的浮層。
export function useModalOverlay(onClose: () => void) {
  const ref = useRef(onClose);
  ref.current = onClose;
  useModalCount();
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); ref.current(); } };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);
}

// ---- Toast 通知 + 確認對話框 共用狀態 ----

export interface Toast {
  id: number;
  kind: "success" | "error" | "info";
  text: string;
  /** 不見的時候（時間到、按掉、被收掉都算）。 */
  onGone?: () => void;
  /** 右側一顆按鈕（例如「復原」）；按了就關掉這則。 */
  action?: { label: string; onClick: () => void };
}

interface ConfirmReq {
  message: string;
  title?: string;
  danger?: boolean;
  confirmText?: string;
  /** 另一顆按鈕不是「取消」的時候（例如「留著」）。 */
  cancelText?: string;
  /** 給了就多一個「下次不用再提醒」：勾了按確定，之後同一個 skipKey 直接當作按了確定。 */
  skipKey?: string;
  resolve: (ok: boolean) => void;
}

function skipped(key: string | undefined): boolean {
  try {
    return !!key && localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

interface PromptReq {
  message: string;
  title?: string;
  defaultValue?: string;
  placeholder?: string;
  confirmText?: string;
  resolve: (value: string | null) => void;
}

/** 好幾條路挑一條。 */
export interface Choice<T extends string = string> {
  id: T;
  label: string;
  /** 一句話講這是什麼情況。 */
  hint?: string;
  icon?: LucideIcon;
}
interface PickReq {
  title: string;
  message?: string;
  options: readonly Choice[];
  /** 最可能的那一個：排在最前面、按 Enter 就是它。 */
  best: string;
  resolve: (id: string | null) => void;
}

interface UiStore {
  toasts: Toast[];
  pickReq: PickReq | null;
  confirmReq: ConfirmReq | null;
  promptReq: PromptReq | null;
  pushToast: (kind: Toast["kind"], text: string, opts?: { action?: Toast["action"]; ttlMs?: number; onGone?: () => void }) => number;
  dismissToast: (id: number) => void;
  requestConfirm: (req: ConfirmReq) => void;
  resolveConfirm: (ok: boolean) => void;
  requestPick: (req: PickReq) => void;
  resolvePick: (id: string | null) => void;
  requestPrompt: (req: PromptReq) => void;
  resolvePrompt: (value: string | null) => void;
}

let toastSeq = 1;

export const useUi = create<UiStore>((set, get) => ({
  toasts: [],
  confirmReq: null,
  promptReq: null,
  pickReq: null,
  requestPick: (req) => {
    get().pickReq?.resolve(null);
    set({ pickReq: req });
  },
  resolvePick: (id) => {
    const req = get().pickReq;
    set({ pickReq: null });
    req?.resolve(id);
  },
  pushToast: (kind, text, opts) => {
    const id = toastSeq++;
    if (kind === "error") noteTrouble(text);
    set((s) => ({ toasts: [...s.toasts, { id, kind, text, action: opts?.action, onGone: opts?.onGone }] }));
    const ttl = opts?.ttlMs ?? (kind === "error" ? 6000 : 3200);
    setTimeout(() => get().dismissToast(id), ttl);
    return id;
  },
  dismissToast: (id) => {
    const gone = get().toasts.find((n) => n.id === id);
    if (!gone) return;
    set((s) => ({ toasts: s.toasts.filter((n) => n.id !== id) }));
    gone.onGone?.();
  },
  // 若已有待回應的請求，先以「取消」結束它（resolve），避免其 Promise 永遠懸而不決。
  requestConfirm: (req) => {
    const prev = get().confirmReq;
    if (prev) prev.resolve(false);
    set({ confirmReq: req });
  },
  resolveConfirm: (ok) => {
    const req = get().confirmReq;
    set({ confirmReq: null });
    req?.resolve(ok);
  },
  requestPrompt: (req) => {
    const prev = get().promptReq;
    if (prev) prev.resolve(null);
    set({ promptReq: req });
  },
  resolvePrompt: (value) => {
    const req = get().promptReq;
    set({ promptReq: null });
    req?.resolve(value);
  },
}));

export const toast = {
  success: (text: string, action?: Toast["action"]) => useUi.getState().pushToast("success", text, action && { action, ttlMs: 7000 }),
  error: (text: string) => useUi.getState().pushToast("error", text),
  /** 可以多給一顆按鈕，有按鈕的留久一點。 */
  info: (text: string, action?: Toast["action"]) => useUi.getState().pushToast("info", text, action && { action, ttlMs: 7000 }),
  /**
   * 做完一件事 + 一顆「復原」。小白不知道 Ctrl+Z，做錯了要按得到。
   * watch：盯著這件事還在不在，不在了就叫 close 收掉；回傳怎麼停止盯。
   */
  undo: (text: string, onUndo: () => void, watch?: (close: () => void) => () => void) => {
    let stop = () => {};
    const id = useUi.getState().pushToast("success", text, { action: { label: t("復原"), onClick: onUndo }, ttlMs: 7000, onGone: () => stop() });
    if (watch) stop = watch(() => useUi.getState().dismissToast(id));
  },
};

/** 以 Promise 取代瀏覽器 confirm()，配合 <UiHost /> 的樣式化對話框。 */
export function uiConfirm(
  message: string,
  opts?: { title?: string; danger?: boolean; confirmText?: string; cancelText?: string; skipKey?: string }
): Promise<boolean> {
  if (skipped(opts?.skipKey)) return Promise.resolve(true);
  return new Promise((resolve) => {
    useUi.getState().requestConfirm({ message, resolve, ...opts });
  });
}

/** 好幾條路讓人挑一條：按一下就是答案。按 Esc、按外面回 null。 */
export const uiPick = <T extends string>(title: string, options: readonly Choice<T>[], opts: { message?: string; best: T }): Promise<T | null> =>
  new Promise((resolve) => useUi.getState().requestPick({ title, options, ...opts, resolve: resolve as (id: string | null) => void }));

/** 以 Promise 取代瀏覽器 prompt()。取消回傳 null、確定回傳輸入字串。 */
export function uiPrompt(
  message: string,
  opts?: { title?: string; defaultValue?: string; placeholder?: string; confirmText?: string }
): Promise<string | null> {
  return new Promise((resolve) => {
    useUi.getState().requestPrompt({ message, resolve, ...opts });
  });
}

// ---- 剪貼簿 ----

/**
 * 複製文字到系統剪貼簿。優先用 navigator.clipboard（Tauri webview 在安全環境支援），
 * 失敗則退回隱藏 textarea + execCommand。成功 / 失敗都跳 toast 回饋。
 */
export async function copyToClipboard(text: string, label = t("已複製")): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      toast.success(label);
      return true;
    }
  } catch {
    /* 落到下方 fallback */
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    if (ok) {
      toast.success(label);
      return true;
    }
  } catch {
    /* ignore */
  }
  toast.error(t("複製失敗"));
  return false;
}

// ---- 原生檔案選擇器（Tauri dialog plugin）----

type Filter = { name: string; extensions: string[] };

export async function pickOpenFile(filters?: Filter[]): Promise<string | null> {
  const res = await open({ multiple: false, directory: false, filters });
  return typeof res === "string" ? res : null;
}

/** 一次選多個檔（轉檔 / 合併用）。 */
export async function pickOpenFiles(filters?: Filter[]): Promise<string[]> {
  const res = await open({ multiple: true, directory: false, filters });
  if (Array.isArray(res)) return res.filter((x): x is string => typeof x === "string");
  return typeof res === "string" ? [res] : [];
}

export async function pickDirectory(): Promise<string | null> {
  const res = await open({ multiple: false, directory: true });
  return typeof res === "string" ? res : null;
}

export async function pickSaveFile(defaultPath?: string, filters?: Filter[]): Promise<string | null> {
  const res = await save({ defaultPath, filters });
  return res ?? null;
}

// ---- 掛在 App 根的通知 / 確認渲染層 ----

export function UiHost() {
  const t = useT();
  const { toasts, dismissToast, confirmReq, resolveConfirm, promptReq, resolvePrompt, pickReq, resolvePick } = useUi();
  const skipBox = useRef<HTMLInputElement>(null);

  // Esc 取消最上層的 confirm / prompt：用 capture 階段，先於 Modal 的 bubble 監聽並 stopPropagation，
  // 避免 Esc 關掉底下的對話框（confirm/prompt 不在 Modal 堆疊內，否則會被 Modal 攔走）。
  useEffect(() => {
    if (!confirmReq && !promptReq) return;
    const h = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      if (promptReq) resolvePrompt(null);
      else resolveConfirm(false);
    };
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  }, [confirmReq, promptReq, resolveConfirm, resolvePrompt]);

  const kindStyle = (k: Toast["kind"]) =>
    k === "success"
      ? "border-fg/15 bg-elevated text-fg"
      : k === "error"
      ? "border-danger/50 bg-elevated text-danger-ink"
      : "border-fg/15 bg-elevated text-fg/80";

  return (
    <>
      <div
        // 右邊停著面板時往左讓，不然會蓋住面板最下面的按鈕
        className="fixed bottom-4 right-[calc(1rem+var(--dock-right,0px))] z-[100] flex flex-col gap-2 w-80 max-w-[90vw]"
        role="region"
        aria-label={t("通知")}
      >
        {toasts.map((n) => {
          const cls = `toast-in px-3 py-2 rounded-md shadow-lg text-sm border cursor-pointer break-words flex items-center justify-between gap-2 ${kindStyle(n.kind)}`;
          const body = (
            <>
              <span className="min-w-0">{n.text}</span>
              {n.action && (
                <button
                  type="button"
                  data-testid="toast-action"
                  onClick={(e) => {
                    e.stopPropagation();
                    n.action!.onClick();
                    dismissToast(n.id);
                  }}
                  className="shrink-0 rounded border border-fg/25 px-2 py-0.5 text-[11px] font-medium hover:bg-fg/10"
                >
                  {n.action.label}
                </button>
              )}
            </>
          );
          // 錯誤用 alert/assertive（立即播報），其餘用 status/polite。以字面值滿足 a11y lint。
          return n.kind === "error" ? (
            <div key={n.id} role="alert" aria-live="assertive" onClick={() => dismissToast(n.id)} className={cls}>
              {body}
            </div>
          ) : (
            <div key={n.id} role="status" aria-live="polite" onClick={() => dismissToast(n.id)} className={cls}>
              {body}
            </div>
          );
        })}
      </div>

      {confirmReq && (
        <div
          className="fixed inset-0 bg-black/50 flex items-center justify-center z-[110]"
          onClick={() => resolveConfirm(false)}
        >
          <div
            className="bg-elevated w-[380px] max-w-[92vw] rounded-lg border border-fg/10 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3 border-b border-fg/10 font-medium text-sm">
              {confirmReq.title ?? t("確認")}
            </div>
            <div className="p-5 text-sm text-fg/80 whitespace-pre-wrap break-words">
              {confirmReq.message}
            </div>
            <div className="px-5 py-3 border-t border-fg/10 flex items-center justify-end gap-2">
              {confirmReq.skipKey && (
                <label className="mr-auto flex items-center gap-1.5 text-xs text-fg/70">
                  <input ref={skipBox} type="checkbox" data-testid="confirm-skip" />
                  {t("下次不用再提醒")}
                </label>
              )}
              <button
                type="button"
                onClick={() => resolveConfirm(false)}
                className="px-3 py-1.5 text-sm rounded border border-fg/15 hover:bg-fg/5"
              >
                {confirmReq.cancelText ?? t("取消")}
              </button>
              <button
                type="button"
                data-testid="confirm-ok"
                onClick={() => {
                  if (confirmReq.skipKey && skipBox.current?.checked) {
                    try {
                      localStorage.setItem(confirmReq.skipKey, "1");
                    } catch {
                      // 無痕視窗不能存，下次再問一次就好
                    }
                  }
                  resolveConfirm(true);
                }}
                className={`px-3 py-1.5 text-sm rounded ${
                  confirmReq.danger ? "bg-danger text-white hover:bg-danger/90" : "bg-accent text-on-accent hover:bg-accent/90"
                }`}
              >
                {confirmReq.confirmText ?? t("確定")}
              </button>
            </div>
          </div>
        </div>
      )}

      {pickReq && <PickDialog req={pickReq} onPick={resolvePick} />}
      {promptReq && <PromptDialog key={promptReq.message + (promptReq.title ?? "")} />}
    </>
  );
}

function PickDialog({ req, onPick }: { req: PickReq; onPick: (id: string | null) => void }) {
  const close = useCallback(() => onPick(null), [onPick]);
  const list = [...req.options].sort((a, b) => Number(b.id === req.best) - Number(a.id === req.best));
  return (
    <Modal title={req.title} size="sm" zClass="z-[110]" onClose={close}>
      <div data-testid="pick">
        {req.message && <p className="mb-3 whitespace-pre-wrap break-words text-sm text-fg/70">{req.message}</p>}
        <div className="flex flex-col gap-2">
          {list.map((x) => {
            const best = x.id === req.best;
            return (
              <button
                key={x.id}
                type="button"
                autoFocus={best}
                data-pick={x.id}
                data-best={best || undefined}
                onClick={() => onPick(x.id)}
                className={`flex items-center gap-3 rounded-md border px-3 py-2.5 text-left hover:bg-fg/10 ${best ? "border-fg/40 bg-fg/8" : "border-fg/12"}`}
              >
                {x.icon && <Icon icon={x.icon} size={18} className={best ? "text-fg" : "text-fg/50"} />}
                <span className="min-w-0 flex-1">
                  <span className="block text-sm text-fg">{x.label}</span>
                  {x.hint && <span className="block text-xs text-fg/60">{x.hint}</span>}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </Modal>
  );
}

// 文字輸入對話框（uiPrompt）。Enter 送出、Esc 取消。
function PromptDialog() {
  const t = useT();
  const { promptReq, resolvePrompt } = useUi();
  const [text, setText] = useState(promptReq?.defaultValue ?? "");
  // 新請求（即使 message+title 相同）也要重設輸入內容，避免沿用上一個的殘留文字。
  useEffect(() => { setText(promptReq?.defaultValue ?? ""); }, [promptReq]);
  if (!promptReq) return null;
  return (
    <div
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-[110]"
      onClick={() => resolvePrompt(null)}
    >
      <div
        className="bg-elevated w-[380px] max-w-[92vw] rounded-lg border border-fg/10 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3 border-b border-fg/10 font-medium text-sm">
          {promptReq.title ?? t("輸入")}
        </div>
        <div className="p-5 space-y-3">
          <div className="text-sm text-fg/80 whitespace-pre-wrap break-words">
            {promptReq.message}
          </div>
          <input
            autoFocus
            value={text}
            placeholder={promptReq.placeholder}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") resolvePrompt(text);
              else if (e.key === "Escape") resolvePrompt(null);
            }}
            className="w-full bg-inset border border-fg/10 rounded px-2 py-1.5 text-sm mono outline-none focus:border-accent"
          />
        </div>
        <div className="px-5 py-3 border-t border-fg/10 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => resolvePrompt(null)}
            className="px-3 py-1.5 text-sm rounded border border-fg/15 hover:bg-fg/5"
          >
            {t("取消")}
          </button>
          <button
            type="button"
            onClick={() => resolvePrompt(text)}
            className="px-3 py-1.5 text-sm rounded bg-accent text-on-accent hover:bg-accent/90"
          >
            {promptReq.confirmText ?? t("確定")}
          </button>
        </div>
      </div>
    </div>
  );
}
