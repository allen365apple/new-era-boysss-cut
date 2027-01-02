# -*- coding: utf-8 -*-
# 最後更新：2027-01-02 14:19（台北時間）
# 誰幫忙的：Claude Code（Claude Opus 5.6）
# 修改摘要：回報辨識本身花了幾秒（不含載入模型）
#
# 由 AI Podcast Cut 在執行期寫出（每次都會覆寫）。用法：
#   local_asr.py '{"audio","model","name","language","terms"}' 輸出.json
# 輸出格式與 ttls /v1/transcribe 相同，前端才不必分兩套解析。
import json, re, sys, time

from asr_common import SR, emit, load_model, loudness, tidy

# 不提示的話，中文節目講到一半會變成簡體。
LEAD = {"zh": "以下是繁體中文的節目。"}
TERMS_MAX = 120   # 提示詞太長會擠掉模型看音檔的空間
WIDE = str.maketrans(",?!:;", "，？！：；")


def prompt_for(language, terms):
    """每一段都會帶著的提示：用哪種中文、有哪些專有名詞。"""
    kept, n = [], 0
    for w in terms:
        n += len(w) + 1
        if n > TERMS_MAX:
            break
        kept.append(w)
    lead = LEAD.get(language, "")
    return (lead + "、".join(kept) + ("。" if kept else "")) or None


def batch_size():
    """一次算幾段。記憶體 8 GB 的電腦算 2 段就好。"""
    try:
        import os
        gb = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") / 2 ** 30
    except (AttributeError, ValueError, OSError):
        return 4
    return 4 if gb > 12 else 2


def full_width(text):
    """中文字後面的半形標點改成全形。"""
    return re.sub(r"(?<=[\u3400-\u9fff])[,?!:;]", lambda m: m.group().translate(WIDE), text)


def looping(seg):
    """模型卡住時會一直重複同一句，壓縮率會高得不正常。"""
    return float(seg.compression_ratio or 0) > 2.4


def transcribe(model, audio, language, terms):
    """一段一段算完就交出來：(段落, 語言, 位移秒數)。"""
    from faster_whisper import BatchedInferencePipeline
    if not language:
        language = model.detect_language(audio[:SR * 120], language_detection_segments=4)[0]
    prompt = prompt_for(language, terms)
    segs, _ = BatchedInferencePipeline(model=model).transcribe(
        audio, language=language, word_timestamps=True, batch_size=batch_size(), initial_prompt=prompt, without_timestamps=False)
    for s in segs:
        if not looping(s):
            yield s, language, 0.0
            continue
        # 卡住的那一段單獨重算，這次讓它一次一次提高隨機性，跳出重複
        a = max(0.0, float(s.start) - 0.2)
        again, _ = model.transcribe(
            audio[int(a * SR):int((float(s.end) + 0.2) * SR)], language=language, word_timestamps=True,
            condition_on_previous_text=False, initial_prompt=prompt)
        for x in again:
            yield x, language, a


def as_doc(got, name, duration):
    return {
        "model": name, "language": got[0][1] if got else "", "duration_sec": duration,
        "segments": [{
            "id": i, "start": w[0][1], "end": w[-1][2], "text": "".join(x[0] for x in w),
            "avg_logprob": float(s.avg_logprob or 0), "no_speech_prob": float(s.no_speech_prob or 0),
            "compression_ratio": float(s.compression_ratio or 0),
            "words": [{"start": x[1], "end": x[2], "word": x[0], "probability": p} for x, p in zip(w, probs)],
        } for i, (s, _, w, probs) in enumerate(got)],
    }


def main():
    job, out_path = json.loads(sys.argv[1]), sys.argv[2]
    try:
        import numpy as np
        from faster_whisper.audio import decode_audio
    except Exception as e:
        emit(event="error", message="faster-whisper 未安裝：%s" % e)
        return 2
    emit(event="status", message="載入模型")
    audio = decode_audio(job["audio"], sampling_rate=SR)
    total = len(audio) / SR
    language = None if job["language"] in ("", "auto") else job["language"]

    def run(model):
        # 載入模型、解音檔不算：長短錄音都差不多久，混進來的話短的會看起來特別慢
        got, t0 = [], time.monotonic()
        for s, lang, off in transcribe(model, audio, language, job["terms"]):
            words = [[full_width(w.word) if lang == "zh" else w.word, float(w.start) + off, float(w.end) + off] for w in s.words or []]
            if words:
                got.append((s, lang, words, [float(w.probability or 0) for w in s.words]))
                emit(event="progress", pct=min(99, int(words[-1][2] / total * 100)))
        return got, time.monotonic() - t0

    try:
        try:
            got, spent = run(load_model(job["model"]))
        except Exception as e:
            # 顯示卡或驅動對不上很常見（實測過 CUBLAS_STATUS_NOT_SUPPORTED），CPU 慢但一定跑得動
            emit(event="status", message="GPU 跑不動（%s），改用 CPU 重跑一次" % type(e).__name__)
            got, spent = run(load_model(job["model"], gpu=False))
    except Exception as e:
        emit(event="error", message="模型跑不起來：%s" % e)
        return 3

    tidy([w for g in got for w in g[2]], loudness(audio, np), np)
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump({**as_doc(got, job["name"], total), "spent_sec": spent}, f, ensure_ascii=False)
    emit(event="done", segments=len(got))
    return 0


if __name__ == "__main__":
    sys.exit(main())
