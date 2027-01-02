// 最後更新：2027-01-02 15:01（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：新增：對著麥克風說話變成文字（收音）
// 收音：只在按下的時候才跟瀏覽器要麥克風，停了就放掉。聲音只放在記憶體，不寫檔。
// 不依賴 React，也不認識剪輯台：別的頁面可以整個 dictate 資料夾拿去用（要一起帶 public/pcm-worklet.js）。

export interface Take {
  samples: Float32Array;
  rate: number;
}

export interface OpenMic {
  stop: () => Promise<Take>;
  /** 不要了：馬上放掉麥克風。 */
  cancel: () => void;
}

export interface MicEvents {
  /** 一秒大約十二次，0 到 1 的音量。 */
  level: (loud: number) => void;
  /** 麥克風被拔掉、被別的程式拿走。 */
  lost: () => void;
}

export type OpenMicFn = (on: MicEvents) => Promise<OpenMic>;

/** 收不到聲音的原因，每一種要做的事不一樣。 */
export type MicWhy = "blocked" | "system" | "dismissed" | "none" | "busy" | "unsupported";

/** 瀏覽器給的錯誤 → 是哪一種。認不得的回 null。 */
export function micWhy(e: unknown): MicWhy | null {
  const { name = "", message = "" } = (e ?? {}) as { name?: string; message?: string };
  if (name === "NotAllowedError" || name === "SecurityError") return /system/i.test(message) ? "system" : /dismiss/i.test(message) ? "dismissed" : "blocked";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "none";
  if (name === "NotReadableError" || name === "AbortError") return "busy";
  return name === "NotSupportedError" ? "unsupported" : null;
}

const QUIET_DB = -54;
const LOUD_DB = -8;
/** 一小包聲音 → 0 到 1，畫音量條用。 */
export function loudOf(chunk: Float32Array): number {
  let sum = 0;
  for (const v of chunk) sum += v * v;
  const db = 10 * Math.log10(sum / (chunk.length || 1) + 1e-12);
  // 壓一下，平常說話的起伏才看得出來，不會每一格都頂到最高
  return Math.min(1, Math.max(0, (db - QUIET_DB) / (LOUD_DB - QUIET_DB))) ** 1.7;
}

export function joinChunks(chunks: readonly Float32Array[]): Float32Array {
  const out = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

export const openMic: OpenMicFn = async (on) => {
  const media = navigator.mediaDevices;
  if (!media?.getUserMedia || typeof AudioWorkletNode === "undefined") throw new DOMException("no microphone here", "NotSupportedError");
  // 要在按下去的那一刻建立，等權限回來才建的話瀏覽器不讓它開始
  const ctx = new AudioContext();
  let stream: MediaStream | null = null;
  const close = () => {
    stream?.getTracks().forEach((x) => x.stop());
    if (ctx.state !== "closed") void ctx.close().catch(() => {});
  };
  try {
    stream = await media.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    await ctx.audioWorklet.addModule("/pcm-worklet.js");
    await ctx.resume();
  } catch (e) {
    close();
    throw e;
  }
  const chunks: Float32Array[] = [];
  let flushed = () => {};
  const node = new AudioWorkletNode(ctx, "pcm-capture", { numberOfOutputs: 0 });
  node.port.onmessage = (e: MessageEvent<Float32Array | "flushed">) => {
    if (e.data === "flushed") return flushed();
    chunks.push(e.data);
    on.level(loudOf(e.data));
  };
  ctx.createMediaStreamSource(stream).connect(node);
  stream.getAudioTracks()[0]?.addEventListener("ended", () => on.lost());
  return {
    stop: async () => {
      // 最後那一小包（不到 0.1 秒）也要；麥克風已經沒了就不等
      await new Promise<void>((done) => {
        flushed = done;
        node.port.postMessage("stop");
        setTimeout(done, 300);
      });
      const rate = ctx.sampleRate;
      close();
      return { samples: joinChunks(chunks), rate };
    },
    cancel: close,
  };
};

/** 辨識要的樣子：16 kHz、單聲道、16-bit。 */
export async function to16k({ samples, rate }: Take): Promise<Int16Array> {
  let out = samples;
  if (rate !== 16_000) {
    const off = new OfflineAudioContext(1, Math.ceil((samples.length * 16_000) / rate), 16_000);
    const src = off.createBufferSource();
    src.buffer = off.createBuffer(1, samples.length, rate);
    src.buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
    src.connect(off.destination);
    src.start();
    out = (await off.startRendering()).getChannelData(0);
  }
  return Int16Array.from(out, (v) => Math.round(Math.min(1, Math.max(-1, v)) * 32_767));
}
