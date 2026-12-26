"""Offline only. The caller supplies a built-in story, not user documents."""
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
import json
import sys
import numpy as np
import sherpa_onnx


def initialize(model):
    global engine
    base = Path(model).resolve()
    config = sherpa_onnx.OfflineTtsKokoroModelConfig(
        model=str(base / "model.int8.onnx"),
        voices=str(base / "voices.bin"),
        tokens=str(base / "tokens.txt"),
        lexicon=",".join(str(base / name) for name in ["lexicon-zh.txt", "lexicon-us-en.txt"]),
    )
    settings = sherpa_onnx.OfflineTtsConfig(model=sherpa_onnx.OfflineTtsModelConfig(
        kokoro=config, num_threads=2, provider="cpu"))
    if not settings.validate():
        raise ValueError("请检查 Kokoro 中文离线模型文件")
    engine = sherpa_onnx.OfflineTts(settings)
    if engine.sample_rate != 24000 or engine.num_speakers != 103:
        raise ValueError("本次对听使用 Kokoro v1.1-zh 的 103 音色版")


def render(task):
    sid, index, line = task
    clip = engine.generate(text=line, sid=sid, speed=1)
    samples = np.asarray(clip.samples, dtype=np.float32)
    if (clip.sample_rate != 24000 or not 4800 <= len(samples) <= 24000 * 90 or
            not np.isfinite(samples).all() or np.max(np.abs(samples)) < 0.01):
        raise ValueError(f"第 {index + 1} 段的合成结果异常")
    data = np.rint(np.clip(samples, -1, 1) * 32767).astype("<i2")
    with open(f"{sid}-{index}.pcm", "xb") as output:
        output.write(data.tobytes())
    return sid, index, round(len(samples) / 24000, 2)


if __name__ == "__main__":
    plan = json.load(sys.stdin.buffer)
    workers = int(sys.argv[2])
    if not 1 <= workers <= 6:
        raise ValueError("进程数应在 1 到 6 之间")
    jobs = [(int(sid), index, line) for index, line in enumerate(plan["lines"]) for sid in plan["voices"]]
    with ProcessPoolExecutor(max_workers=workers, initializer=initialize, initargs=(sys.argv[1],)) as pool:
        for n, (sid, index, seconds) in enumerate(pool.map(render, jobs), 1):
            print(f"{n}/{len(jobs)} · {sid} · {index + 1} · {seconds}s", flush=True)
