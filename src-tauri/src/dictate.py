# -*- coding: utf-8 -*-
# 最後更新：2027-01-02 14:57（台北時間）
# 誰幫忙的：Claude Code（Claude Opus 5.6）
# 修改摘要：新增：把對著麥克風說的一小段話變成文字
#
# 由 AI Podcast Cut 在執行期寫出（每次都會覆寫）。用法：
#   dictate.py '{"model","language","terms","hint"}'   聲音從 stdin 進來（16 kHz、單聲道、16-bit）
# 按下麥克風就先開著載入模型，說完才把聲音送進來，所以不用等。聲音只在記憶體裡，不寫檔。
import json, re, sys

from asr_common import SR, emit, load_model

LEAD = {"zh": "以下是繁體中文。"}
TERMS_MAX = 120
WIDE = str.maketrans(",?!:;", "，？！：；")
# 沒人說話時，模型會自己講這些（訓練資料裡的字幕結尾）
GHOST = re.compile(r"字幕由|字幕志愿|字幕志願|请不吝|請不吝|點贊訂閱|点赞订阅|Amara\.org|謝謝觀看|谢谢观看|ご視聴ありがとう|Thanks? (you )?for watching", re.I)


def prompt_for(language, hint, terms):
    """先講這是什麼情況、會用到哪些詞：句子很短，模型沒有前後文可以猜。"""
    kept, n = [], 0
    for w in terms:
        n += len(w) + 1
        if n > TERMS_MAX:
            break
        kept.append(w)
    lead = LEAD.get(language, "") + hint
    return (lead + "、".join(kept) + ("。" if kept else "")) or None


def neat(text, prompt):
    """接起來的文字整理好；整段只是在唸提示、或只有字幕結尾那種話，就當沒聽到。"""
    text = re.sub(r"(?<=[\u3400-\u9fff])[,?!:;]", lambda m: m.group().translate(WIDE), text).strip()
    bare = re.sub(r"[\W_]+", "", text)
    if not bare or GHOST.search(text) and len(bare) < 30:
        return ""
    # 短的不算：「剪掉第三段」本來就寫在提示裡，也是真的會說的話
    if len(bare) > 12 and bare in re.sub(r"[\W_]+", "", prompt or ""):
        return ""
    return text


def hear(model, audio, language, prompt):
    segs, _ = model.transcribe(
        audio, language=language or None, beam_size=5, vad_filter=True, condition_on_previous_text=False,
        initial_prompt=prompt, without_timestamps=True)
    return neat("".join(s.text for s in segs if float(s.compression_ratio or 0) <= 2.4), prompt)


def main():
    job = json.loads(sys.argv[1])
    language = "" if job["language"] == "auto" else job["language"]
    prompt = prompt_for(language, job["hint"], job["terms"])
    model = load_model(job["model"])
    emit(event="ready")
    raw = sys.stdin.buffer.read()
    # 取消了，或剪輯台關掉了
    if not raw:
        return
    import numpy as np
    audio = np.frombuffer(raw[:len(raw) // 2 * 2], dtype="<i2").astype(np.float32) / 32768
    try:
        text = hear(model, audio, language, prompt)
    except Exception:
        # 載入時好好的、真的要算才出錯的顯示卡也有：退回處理器
        text = hear(load_model(job["model"], gpu=False), audio, language, prompt)
    emit(event="done", text=text)


if __name__ == "__main__":
    main()
