# -*- coding: utf-8 -*-
# 最後更新：2027-01-02 14:40（台北時間）
# 誰幫忙的：Claude Code（Claude Opus 5.6）
# 修改摘要：新檔：別的程式裝過的 whisper.cpp 模型，載入時在記憶體裡換成這裡的排法
#
# 由 AI Podcast Cut 在執行期寫出（每次都會覆寫），asr_common.py 的 load_model 會用到。
# Memo AI、MacWhisper、Vibe 用的是 whisper.cpp 的 ggml 格式。裡面的權重跟 faster-whisper 用的是同一份，
# 只是排法不同，所以換個排法就能用，不必再下載、也不多存一份。原本的檔案只讀不改。
# 格式：whisper.cpp 的 models/convert-pt-to-ggml.py；權重怎麼放：ctranslate2 的 converters/transformers.py。
import io, os, struct

MAGIC = 0x67676D6C
KEYS = ("n_vocab", "n_audio_ctx", "n_audio_state", "n_audio_head", "n_audio_layer", "n_text_ctx", "n_text_state", "n_text_head", "n_text_layer", "n_mels", "ftype")


def read_ggml(path, np):
    """（大小設定, {名字: 陣列}）。陣列直接指著檔案，不先整個讀進記憶體。"""
    raw = np.memmap(path, dtype=np.uint8, mode="r")
    at = 0

    def ints(n):
        nonlocal at
        v = struct.unpack_from("<%di" % n, raw, at)
        at += 4 * n
        return v

    if ints(1)[0] != MAGIC:
        raise ValueError("不是 whisper.cpp 的模型")
    hp = dict(zip(KEYS, ints(len(KEYS))))
    mel, fft = ints(2)
    at += 4 * mel * fft
    for _ in range(ints(1)[0]):
        n = ints(1)[0]  # 先讀完再往後移：寫成一行會用到還沒移動的位置
        at += n
    got = {}
    while at < len(raw):
        dims, name_len, kind = ints(3)
        shape = ints(dims)[::-1]
        name = bytes(raw[at:at + name_len]).decode("utf-8")
        at += name_len
        if kind not in (0, 1):
            raise ValueError("這是壓縮過的模型，轉不了")
        dt = np.dtype("<f2" if kind else "<f4")
        size = int(np.prod(shape)) * dt.itemsize
        if at + size > len(raw):
            raise ValueError("這個模型檔不完整")
        got[name] = raw[at:at + size].view(dt).reshape(shape)
        at += size
    return hp, got


def build(hp, w, np):
    """照 ctranslate2 的排法擺好。"""
    from ctranslate2.converters import utils
    from ctranslate2.specs import common_spec, whisper_spec
    spec = whisper_spec.WhisperSpec(hp["n_audio_layer"], hp["n_audio_head"], hp["n_text_layer"], hp["n_text_head"])

    def linear(s, name):
        s.weight = w[name + ".weight"]
        if name + ".bias" in w:
            s.bias = w[name + ".bias"]

    def norm(s, name):
        s.gamma, s.beta = w[name + ".weight"], w[name + ".bias"]

    def attention(s, name, own):
        qkv = [common_spec.LinearSpec() for _ in range(3)]
        for x, k in zip(qkv, ("query", "key", "value")):
            linear(x, "%s.%s" % (name, k))
        if own:
            utils.fuse_linear(s.linear[0], qkv)
        else:
            utils.fuse_linear(s.linear[0], qkv[:1])
            utils.fuse_linear(s.linear[1], qkv[1:])
        linear(s.linear[-1], name + ".out")
        norm(s.layer_norm, name + "_ln")

    for side, part in ((spec.encoder, "encoder"), (spec.decoder, "decoder")):
        side.position_encodings.encodings = w[part + ".positional_embedding"]
        for i, layer in enumerate(side.layer):
            b = "%s.blocks.%d" % (part, i)
            attention(layer.self_attention, b + ".attn", True)
            if part == "decoder":
                attention(layer.attention, b + ".cross_attn", False)
            linear(layer.ffn.linear_0, b + ".mlp.0")
            linear(layer.ffn.linear_1, b + ".mlp.2")
            norm(layer.ffn.layer_norm, b + ".mlp_ln")
    for n in ("conv1", "conv2"):
        c = getattr(spec.encoder, n)
        c.weight, c.bias = w["encoder.%s.weight" % n], w["encoder.%s.bias" % n].reshape(-1)
    norm(spec.encoder.layer_norm, "encoder.ln_post")
    norm(spec.decoder.layer_norm, "decoder.ln")
    spec.decoder.embeddings.weight = w["decoder.token_embedding.weight"]
    spec.decoder.projection.weight = w["decoder.token_embedding.weight"]
    return spec


class Kept(io.BytesIO):
    """ctranslate2 寫完會關檔；這裡要留著內容。"""

    def __exit__(self, *_):
        pass


def model_files(path, parts):
    """faster-whisper 的 files 參數：權重從 ggml 檔換排法，設定檔和字表拿 parts 資料夾裡的。"""
    import numpy as np
    from ctranslate2.specs import model_spec
    spec = build(*read_ggml(path, np), np)
    model_spec.LayerSpec.validate(spec)
    spec.optimize("float16")
    out = Kept()
    # 它只會寫到檔名，不收已經打開的檔：只在這個模組裡換掉 open
    model_spec.open = lambda *_, **__: out
    try:
        spec._serialize("model.bin")
    finally:
        del model_spec.open
    files = {"model.bin": out}
    for name in os.listdir(parts):
        with open(os.path.join(parts, name), "rb") as f:
            files[name] = f.read()
    return files
