// 最後更新：2027-01-02 16:18（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：同一個結果不會同時問兩次，不再誤報「重新啟動過」

// 瀏覽器版的 Tauri 替身：`@tauri-apps/api` 的 invoke / listen / convertFileSrc 與 dialog 外掛
// 全部都走 `window.__TAURI_INTERNALS__`，所以在這裡補上這個物件，其他程式碼一行都不用改。
// 桌面版的視窗裡它本來就存在，這支檔案什麼都不做。
//
// **必須是 main.tsx 的第一個 import**：後面的模組在載入時就可能呼叫 invoke。
// 後端那一半在 src-tauri/src/web.rs。
import { useWebLink } from "./env";
import { askSaved, holdLive } from "./handoff";

type Args = Record<string, unknown> | Uint8Array | ArrayBuffer | number[];
type Callback = (payload: unknown) => void;
interface InvokeOptions {
  headers?: Record<string, string>;
}

const RETRY_MS = 1000;
/** 首頁現在指的主程式檔跟這一頁跑的不一樣，才是真的有新版（剛好在換版時打開的頁面已經是新的了）。 */
async function isNewer(): Promise<boolean> {
  const main = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.getAttribute("src");
  if (!main) return true;
  try {
    const r = await fetch("/", { cache: "no-store" });
    return !r.ok || !(await r.text()).includes(`"${main}"`);
  } catch {
    return true;
  }
}

/** 被別頁接手的分頁，標題前面加的記號：後端找「原本那一頁」時最後才考慮它（src-tauri/src/web_focus.rs 的 PAUSED_MARK）。 */
const PAUSED_MARK = "⏸";

/** 跟 Rust 的錯誤同一個形狀，`errMessage` 才認得。 */
const linkError = (message: string) => ({ kind: "io", code: "ERR_WEB", message });
const OFFLINE = "剪輯程式沒有在執行，請重新打開它";

export function installWebBridge(): void {
  // 只要最新打開的這一頁在用；編號用來讓後端認出舊的分頁
  const client = crypto.randomUUID();
  let seq = 0;

  const callbacks = new Map<number, Callback>();
  /** 事件名稱 → （監聽編號 → callback 編號）。 */
  const listeners = new Map<string, Map<number, number>>();
  /** 後端說「還在做」的指令：編號 → 去拿結果。 */
  const waiting = new Map<string, () => void>();

  let boot: string | null = null;
  let toolDefs: Args | null = null;
  let source: EventSource | null = null;
  let markOpen: () => void = () => {};
  const opened = new Promise<void>((r) => (markOpen = r));

  const headers = { "x-aicut-client": client };

  async function readBody(r: Response): Promise<unknown> {
    if (r.headers.get("content-type")?.startsWith("application/json")) return r.json();
    return r.arrayBuffer();
  }

  async function settle(r: Response): Promise<unknown> {
    if (r.ok) return readBody(r);
    if (r.status === 422) throw await r.json();
    if (r.status === 409) {
      replaced();
      throw linkError("這個分頁已經停用，請到最新打開的那一頁");
    }
    throw linkError(`後端回應 ${r.status}`);
  }

  /** 等一個做比較久的指令。後端做完會發 web-result；重新連線時也會再問一次。 */
  function waitFor(id: string): Promise<unknown> {
    return new Promise((resolve, reject) => {
      // 結果只給一次：同時問兩次，後到的那次會撲空，被當成「重新啟動過」。問的途中又被叫，問完再問一次。
      let asking = false;
      let again = false;
      const poll = async () => {
        if (asking) return void (again = true);
        asking = true;
        let r: Response | null;
        do {
          again = false;
          r = await fetch(`/api/result/${id}`, { headers }).catch(() => null);
        } while ((!r || r.status === 202) && again);
        asking = false;
        if (!r || r.status === 202) return; // 斷線、還在做：重新連上、做完時會再問
        waiting.delete(id);
        if (r.status === 404) reject(linkError("剪輯程式重新啟動過，這個動作沒有做完，請再做一次"));
        else settle(r).then(resolve, reject);
      };
      waiting.set(id, () => void poll());
      // 結果可能在登記之前就出來了
      void poll();
    });
  }

  async function call(cmd: string, args: Args, options?: InvokeOptions): Promise<unknown> {
    await opened;
    const id = `${client}-${++seq}`;
    const raw = args instanceof Uint8Array || args instanceof ArrayBuffer || Array.isArray(args);
    let r: Response;
    try {
      r = await fetch(`/api/invoke/${encodeURIComponent(cmd)}`, {
        method: "POST",
        headers: { ...options?.headers, ...headers, "x-aicut-id": id, "content-type": raw ? "application/octet-stream" : "application/json" },
        body: raw ? new Uint8Array(args as ArrayBuffer).slice() : JSON.stringify(args),
      });
    } catch {
      throw linkError(OFFLINE);
    }
    return r.status === 202 ? waitFor(id) : settle(r);
  }

  function replaced() {
    source?.close();
    source = null;
    holdLive(false);
    // 重新整理（接回來）時標題會回到原樣
    if (!document.title.startsWith(PAUSED_MARK)) document.title = `${PAUSED_MARK} ${document.title}`;
    useWebLink.setState({ state: "replaced" });
  }

  function dispatch(event: string, payload: unknown) {
    for (const [id, cb] of listeners.get(event) ?? []) callbacks.get(cb)?.({ event, id, payload });
  }

  function onMessage(event: string, payload: unknown) {
    switch (event) {
      case "web-hello": {
        const b = (payload as { boot: string }).boot;
        // 後端重開過：助手的工具清單只存在它的記憶體裡，要重新登記
        const again = boot !== null && boot !== b;
        if (again && toolDefs) void call("mcp_set_tools", toolDefs).catch(() => {});
        // 主程式換過版（不是在這一頁按更新的）：這一頁還是舊的，跳「有新版本，點此更新」
        if (again) void isNewer().then((yes) => yes && useWebLink.setState({ updated: true }));
        boot = b;
        useWebLink.setState((x) => ({ state: "ok", linked: true, boots: x.boots + (again ? 1 : 0) }));
        holdLive(true);
        markOpen();
        for (const ask of [...waiting.values()]) ask();
        return;
      }
      case "web-result":
        waiting.get(payload as string)?.();
        return;
      case "web-replaced":
        replaced();
        return;
      case "web-updated":
        void isNewer().then((yes) => yes && useWebLink.setState({ updated: true }));
        return;
      default:
        dispatch(event, payload);
    }
  }

  function connect() {
    if (useWebLink.getState().state === "replaced") return;
    const es = new EventSource(`/api/events?client=${client}`);
    source = es;
    es.onmessage = (e: MessageEvent<string>) => {
      const m = JSON.parse(e.data) as { event: string; payload: unknown };
      onMessage(m.event, m.payload);
    };
    // 各家瀏覽器自動重連的規則不同，一律自己來
    es.onerror = () => {
      es.close();
      if (source !== es) return;
      source = null;
      useWebLink.setState({ state: "offline" });
      setTimeout(connect, RETRY_MS);
    };
  }

  async function invoke(cmd: string, args: Args = {}, options?: InvokeOptions): Promise<unknown> {
    const a = args as Record<string, unknown>;
    switch (cmd) {
      case "plugin:event|listen": {
        const id = ++seq;
        const event = a.event as string;
        if (!listeners.has(event)) listeners.set(event, new Map());
        listeners.get(event)!.set(id, a.handler as number);
        return id;
      }
      case "plugin:event|unlisten":
        listeners.get(a.event as string)?.delete(a.eventId as number);
        return null;
      case "show_main_window":
        return null;
      case "mcp_set_tools":
        toolDefs = args;
    }
    return call(cmd, args, options);
  }

  const internals = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    invoke,
    transformCallback(cb: Callback, once = false) {
      const id = ++seq;
      callbacks.set(id, (p) => {
        if (once) callbacks.delete(id);
        cb(p);
      });
      return id;
    },
    unregisterCallback: (id: number) => callbacks.delete(id),
    convertFileSrc: (path: string) => `/file?path=${encodeURIComponent(path)}`,
  };
  const w = window as unknown as Record<string, unknown>;
  w.__TAURI_INTERNALS__ = internals;
  w.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: (event: string, id: number) => listeners.get(event)?.delete(id),
  };
  window.__AICUT_WEB__ = true;
  // 一接上後端，原本那一頁就不能再存檔了：先請它存好。它還有工作在跑、或沒存好，這一頁就先不接手
  void askSaved().then((a) => (a === "busy" || a === "timeout" ? replaced() : connect()));
  // 這一頁有沒有焦點。後端靠它分辨「從這一頁按 ⌘Tab 切到剪輯程式」（放人去上一個程式）
  // 和「從別處切過去」（帶回這一頁）。舊的後端不認得這個指令，錯誤不用理。
  const seen = (focused: boolean) => {
    if (useWebLink.getState().state === "ok") void call("web_seen", { focused }).catch(() => {});
  };
  window.addEventListener("blur", () => seen(false));
  window.addEventListener("focus", () => seen(true));
}

if (typeof window !== "undefined" && !("__TAURI_INTERNALS__" in window)) installWebBridge();
