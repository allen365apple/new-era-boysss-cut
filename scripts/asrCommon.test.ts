// 最後更新：2027-01-02 14:42（台北時間）
// 誰幫忙的：Claude Code（Claude Opus 5.6）
// 修改摘要：加上讀別的程式的 ggml 模型檔
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const PY = process.env.AICUT_PYTHON || (process.platform === "win32" ? "python" : "python3");
const run = (code: string) => execFileSync(PY, ["-B", "-c", code], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" } });
function hasNumpy(): boolean {
  try {
    run("import numpy");
    return true;
  } catch {
    return false;
  }
}

/** 一段假的音量：預設 -20 dB 在講話，quiet 裡的幾段（秒）沒聲音。 */
const tidy = (words: [string, number, number][], quiet: [number, number][], floor = -80) =>
  JSON.parse(
    run(`import sys, json; sys.path.insert(0, "src-tauri/src")
import numpy as np, asr_common as A
db = np.full(1000, -20.0)
for a, b in json.loads('${JSON.stringify(quiet)}'): db[int(a*100):int(b*100)] = ${floor}
w = json.loads(${JSON.stringify(JSON.stringify(words))})
A.tidy(w, db, np)
print(json.dumps([[t, round(s, 2), round(e, 2)] for t, s, e in w]))`),
  ) as [string, number, number][];

describe.skipIf(!hasNumpy())("字的時間", () => {
  it("停頓被算進前一個字的尾巴，或下一個字的開頭：都還原成停頓", () => {
    // 真正的停頓在 2.0–2.5 秒
    for (const cut of [2.5, 2.0]) {
      const [a, b] = tidy([["前", 1.5, cut], ["後", cut, 3]], [[2, 2.5]]);
      expect(a[2]).toBeCloseTo(2.05, 1);
      expect(b[1]).toBeCloseTo(2.47, 1);
    }
  });

  it("有底噪也分得出停頓", () => {
    const [a, b] = tidy([["前", 1.5, 2.5], ["後", 2.5, 3]], [[2, 2.5]], -55);
    expect(b[1] - a[2]).toBeGreaterThan(0.35);
  });

  it("一直在講話就不動，時間永遠往後走", () => {
    expect(tidy([["一", 1, 1.3], ["二", 1.3, 1.6], ["三", 1.6, 2]], [])).toEqual([["一", 1, 1.3], ["二", 1.3, 1.6], ["三", 1.6, 2]]);
    const out = tidy([["一", 1, 1.6], ["二", 1.4, 1.5], ["三", 1.45, 2]], [[1.7, 1.9]]);
    out.forEach(([, s, e], i) => {
      expect(e).toBeGreaterThan(s);
      if (i) expect(s).toBeGreaterThanOrEqual(out[i - 1][2]);
    });
  });
});

/** 別的程式裝過的模型（whisper.cpp 的 ggml 檔）：讀得出每一塊，檔案壞了要說。 */
describe.skipIf(!hasNumpy())("讀 ggml 檔", () => {
  const read = (tail: string) =>
    run(`import sys, struct, tempfile, os, json; sys.path.insert(0, "src-tauri/src")
import numpy as np, adopt_ggml as G
b = struct.pack("<12i", G.MAGIC, 51865, 1500, 768, 12, 12, 448, 768, 12, 12, 80, 1)
b += struct.pack("<2i", 2, 3) + bytes(24) + struct.pack("<i", 2) + struct.pack("<i", 1) + b"a" + struct.pack("<i", 3) + b"bcd"
def block(name, arr, kind): return struct.pack("<3i", arr.ndim, len(name), kind) + struct.pack("<%di" % arr.ndim, *arr.shape[::-1]) + name + arr.tobytes()
b += block(b"x.weight", np.arange(6, dtype="<f2").reshape(2, 3), 1) + block(b"x.bias", np.arange(2, dtype="<f4"), 0)
${tail}
f = tempfile.NamedTemporaryFile(delete=False); f.write(b); f.close()
try:
    hp, w = G.read_ggml(f.name, np); print(json.dumps([hp["n_mels"], {k: v.tolist() for k, v in w.items()}]))
except ValueError as e: print(json.dumps(str(e)))
finally:
    hp = w = None
    try: os.unlink(f.name)
    except OSError: pass`);
  it("名字、形狀、數字都對", () => expect(JSON.parse(read(""))).toEqual([80, { "x.weight": [[0, 1, 2], [3, 4, 5]], "x.bias": [0, 1] }]));
  it("檔案不完整、壓縮過的會說", () => {
    expect(JSON.parse(read("b = b[:-4]"))).toContain("不完整");
    expect(JSON.parse(read('b += block(b"q", np.zeros(2, dtype="<f4"), 8)'))).toContain("壓縮過");
  });
});
