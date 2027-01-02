# -*- coding: utf-8 -*-
# 最後更新：2027-01-02 14:40（台北時間）
# 誰幫忙的：Claude Code（Claude Opus 5.6）
# 修改摘要：給的是別的程式的 ggml 檔時，換好排法再載入
#
# 由 AI Podcast Cut 在執行期寫出（每次都會覆寫），local_asr.py 與 align_transcript.py 會用到。
import json, os, sys

SR = 16000


def emit(**obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def opener(path):
    """path 是 faster-whisper 的資料夾，或 whisper.cpp 的 ggml 檔（換好排法，放在記憶體裡）。"""
    from faster_whisper import WhisperModel
    if not os.path.isfile(path):
        return lambda **kw: WhisperModel(path, **kw)
    from adopt_ggml import model_files
    files = model_files(path, os.environ["AICUT_MODEL_PARTS"])

    def open_model(**kw):
        files["model.bin"].seek(0)
        # 給副本：faster-whisper 會從裡面拿走幾個
        return WhisperModel(path, files=dict(files), **kw)
    return open_model


def load_model(path, gpu=True):
    """Mac 的 GPU 實測比 CPU 快約 4 倍、結果一致；用不了就退回 CPU。其他系統交給 faster-whisper 自己挑。"""
    open_model = opener(path)
    if gpu and sys.platform == "darwin":
        try:
            import numpy as np
            m = open_model(device="mps", compute_type="float16")
            m.encode(np.zeros((m.feature_extractor.mel_filters.shape[0], 3000), dtype=np.float32))
            return m
        except Exception:
            emit(event="status", message="GPU 不能用，改用 CPU")
    return open_model(device="auto" if gpu and sys.platform != "darwin" else "cpu", compute_type="int8")


def loudness(audio, np):
    """每 10 毫秒一格的音量（dB）。"""
    hop = SR // 100
    n = len(audio) // hop
    return 20 * np.log10(np.sqrt((audio[:n * hop].reshape(n, hop) ** 2).mean(1)) + 1e-7)


def floor(near, np):
    """這一帶多小聲才算沒聲音。跟著底噪走；整段都在講話、或墊著音樂時，不能高到把人聲也算進去。"""
    top = np.percentile(near, 95)
    return min(max(top - 32, np.percentile(near, 8) + 5), top - 15)


def pauses(db, np, least=0.15):
    """真的沒聲音的地方 [[起, 訖]…]（秒）。門檻跟著前後 5 秒的音量走，有底噪也分得出來。"""
    quiet = np.zeros(len(db), dtype=bool)
    for a in range(0, len(db), 100):
        quiet[a:a + 100] = db[a:a + 100] <= floor(db[max(0, a - 500):a + 600], np)
    edge = np.flatnonzero(np.diff(np.concatenate(([0], quiet.astype(np.int8), [0]))))
    return [[a / 100, b / 100] for a, b in edge.reshape(-1, 2) if b - a >= least * 100]


def snap(words, gaps, reach=0.45):
    """模型給的字界常常落在停頓的另一頭，把停頓藏進字裡。這裡把最近的字界搬回停頓上。"""
    k = 0
    for g0, g1 in gaps:
        while k + 1 < len(words) and words[k + 1][1] < g0 - 1:
            k += 1
        best, at = reach, None
        for j in range(k, len(words) - 1):
            end, nxt = words[j][2], words[j + 1][1]
            if end > g1 + reach:
                break
            off = max(0.0, g0 - nxt, end - g1)
            if off < best and words[j][1] + 0.06 <= g0 + 0.05 and words[j + 1][2] - 0.06 >= g1 - 0.03:
                best, at = off, j
        if at is not None:
            words[at][2] = g0 + 0.05
            words[at + 1][1] = max(g1 - 0.03, g0 + 0.05)


def tidy(words, db, np):
    """words 是 [[字, 起, 訖]…]，直接改。時間單調遞增，並把黏在字頭字尾的靜音修掉
    （不修的話停頓會藏在字裡：畫面上看不到，剪字也會連停頓一起剪掉）。"""
    snap(words, pauses(db, np))
    last = 0.0
    for w in words:
        s = max(w[1], last)
        e = max(w[2], s + 0.02)
        i, j = int(s * 100), min(len(db), int(np.ceil(e * 100)))
        if j - i > 12:
            v = np.flatnonzero(db[i:j] > floor(db[max(0, i - 500):i + 500], np))
            if len(v):
                s2 = max(s, (i + v[0]) / 100 - 0.03)
                e2 = min(e, (i + v[-1] + 1) / 100 + 0.05)
                if e2 - s2 >= 0.06:
                    s, e = s2, e2
        w[1], w[2] = float(s), float(e)
        last = w[2]
