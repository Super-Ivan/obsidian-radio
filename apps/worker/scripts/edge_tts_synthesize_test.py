import json
import sys
import tempfile
import unittest
from unittest.mock import patch
import subprocess
import shutil
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from edge_tts_synthesize import (
    DEFAULT_PITCH,
    DEFAULT_RATE,
    DEFAULT_VOLUME,
    MAX_SEGMENT_CHARS,
    load_payload_from_bytes,
    split_text_by_length,
    split_segment_for_retry,
    synthesize_segment,
    synthesize,
)


class LoadPayloadFromBytesTests(unittest.TestCase):
    def test_decodes_utf8_json_payload_with_chinese_text(self) -> None:
        payload = {
            "text": "今天这期，讲《人工智能人才大博弈》。",
            "output": "demo.mp3",
            "voice": "zh-CN-YunyangNeural",
        }

        result = load_payload_from_bytes(
            json.dumps(payload, ensure_ascii=False).encode("utf-8")
        )

        self.assertEqual(result["output"], "demo.mp3")
        self.assertEqual(result["voice"], "zh-CN-YunyangNeural")
        self.assertEqual(
            result["segments"],
            [
                {
                    "text": "今天这期，讲《人工智能人才大博弈》。",
                    "rate": DEFAULT_RATE,
                    "volume": DEFAULT_VOLUME,
                    "pitch": DEFAULT_PITCH,
                }
            ],
        )

    def test_preserves_explicit_segment_controls(self) -> None:
        payload = {
            "output": "demo.mp3",
            "voice": "zh-CN-YunyangNeural",
            "segments": [
                {
                    "text": "今天这期，讲《人工智能人才大博弈》。",
                    "rate": "-6%",
                    "volume": "+0%",
                    "pitch": "+0Hz",
                },
                {
                    "text": "更重要的是，这场竞争已经从岗位竞争转成系统能力竞争。",
                    "rate": "-3%",
                    "volume": "+0%",
                    "pitch": "+8Hz",
                },
            ],
        }

        result = load_payload_from_bytes(
            json.dumps(payload, ensure_ascii=False).encode("utf-8")
        )

        self.assertEqual(len(result["segments"]), 2)
        self.assertEqual(result["segments"][0]["text"], "今天这期，讲《人工智能人才大博弈》。")
        self.assertEqual(result["segments"][0]["rate"], "-6%")
        self.assertEqual(result["segments"][1]["pitch"], "+8Hz")


class SplitSegmentForRetryTests(unittest.TestCase):
    def test_splits_sentences_before_falling_back_to_commas(self) -> None:
        parts = split_segment_for_retry("第一句。第二句！第三句？")
        self.assertEqual(parts, ["第一句。", "第二句！", "第三句？"])

    def test_splits_clauses_when_no_sentence_punctuation_exists(self) -> None:
        parts = split_segment_for_retry("第一段，很短，继续")
        self.assertEqual(parts, ["第一段，", "很短，", "继续"])


class SplitSegmentForRetryLengthFallbackTests(unittest.TestCase):
    def test_caps_normalized_text_without_detaching_numbers_or_punctuation(self):
        for token in ["1，250%", "12,500.30％", "12：30", "-3.5%"]:
            for offset in range(len(token) + 1):
                with self.subTest(token=token, offset=offset):
                    text = "甲" * (MAX_SEGMENT_CHARS - offset) + token + "。下一句！"
                    parts = split_segment_for_retry(text)
                    self.assertTrue(any(token in part for part in parts))
                    self.assertEqual("".join(parts), text)
                    self.assertTrue(all(len(p) <= MAX_SEGMENT_CHARS for p in parts))
                    self.assertEqual(split_segment_for_retry(token + "。"), [token + "。"])
        parts = split_segment_for_retry("甲" * MAX_SEGMENT_CHARS + "。")
        self.assertEqual(parts[-1], "甲。")

    def test_keeps_spaces_between_short_sentences_and_caps_mixed_lengths(self):
        for text in ("先读。 等一下！再读。", "开场。" + "甲" * 260 + "。 收尾！"):
            parts = split_segment_for_retry(text)
            self.assertEqual("".join(parts), text)
            self.assertTrue(all(0 < len(p) <= MAX_SEGMENT_CHARS for p in parts))

    def test_falls_back_to_length_chunks_when_no_punctuation_exists(self) -> None:
        parts = split_segment_for_retry("A" * 260)

        self.assertGreater(len(parts), 1)
        self.assertTrue(all(len(part) <= 120 for part in parts))


class SplitTextByLengthTests(unittest.TestCase):
    def test_prefers_soft_breaks_but_hard_splits_when_needed(self) -> None:
        parts = split_text_by_length("A" * 180, 40)

        self.assertGreater(len(parts), 1)
        self.assertTrue(all(len(part) <= 40 for part in parts))


class FakeCommunicate:
    calls = []

    def __init__(self, **kwargs):
        self.kwargs = kwargs
        FakeCommunicate.calls.append(kwargs)

    async def save(self, output_path: str) -> None:
        if self.kwargs.get("boundary") == "SentenceBoundary":
            raise RuntimeError("boundary rejected")

        Path(output_path).write_bytes(self.kwargs["text"].encode("utf-8"))


class FakeEdgeTts:
    Communicate = FakeCommunicate


class SynthesizeSegmentTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        FakeCommunicate.calls = []

    async def test_retry_after_normalization_preserves_all_speech_in_bounded_chunks(self):
        async def reject_long(communicator, path):
            text = communicator.kwargs["text"]
            if len(text) > MAX_SEGMENT_CHARS:
                raise RuntimeError("test length limit")
            Path(path).write_bytes(text.encode())

        raw = {"text": "甲" * 260, "voice": "fixture", "output": "demo.mp3"}
        payload = load_payload_from_bytes(json.dumps(raw).encode())
        with tempfile.TemporaryDirectory() as tmp, patch.object(FakeCommunicate, "save", reject_long):
            audio = await synthesize_segment(FakeEdgeTts, "fixture", payload["segments"][0], Path(tmp))
        self.assertEqual(audio.decode(), raw["text"] + "。")
        self.assertEqual([len(c["text"]) for c in FakeCommunicate.calls], [261] * 3 + [120, 120, 21])

    async def test_retries_without_boundary_before_failing(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir_name:
            audio = await synthesize_segment(
                FakeEdgeTts,
                "zh-CN-YunyangNeural",
                {
                    "text": "今天这期，讲标题。",
                    "rate": "-6%",
                    "volume": "+0%",
                    "pitch": "+0Hz",
                },
                Path(temp_dir_name),
            )

        self.assertEqual(audio.decode("utf-8"), "今天这期，讲标题。")
        self.assertEqual(FakeCommunicate.calls[0]["boundary"], "SentenceBoundary")
        self.assertNotIn("boundary", FakeCommunicate.calls[1])


class DirectedEdgeTests(unittest.IsolatedAsyncioTestCase):
    @unittest.skipUnless(shutil.which("ffmpeg"), "needs local ffmpeg")
    async def test_decodes_segments_and_adds_only_requested_gap(self):
        # Synthetic constant PCM fixture. No real speech service or account.
        mp3 = subprocess.run(
            ["ffmpeg", "-v", "error", "-f", "s16le", "-ar", "24000", "-ac", "1",
             "-i", "pipe:0", "-f", "mp3", "pipe:1"],
            input=b"\x10\x02"*12000, check=True, capture_output=True,
        ).stdout
        async def fake_save(communicator, output):
            Path(output).write_bytes(mp3)
        with tempfile.TemporaryDirectory() as tmp, patch.dict(sys.modules, {"edge_tts": FakeEdgeTts}), \
             patch.object(FakeCommunicate, "save", fake_save):
            path = Path(tmp) / "speech.pcm"
            async def render(pause):
                data = {"voice":"fixture","output":str(path),"pcm":True,
                        "segments":[{"text":"开场","pauseMs":pause},{"text":"收尾"}]}
                await synthesize(load_payload_from_bytes(json.dumps(data).encode()))
                return path.read_bytes()
            plain = await render(0)
            directed = await render(360)
            middle = len(plain)//2
            self.assertEqual(directed, plain[:middle]+bytes(360*48)+plain[middle:])


if __name__ == "__main__":
    unittest.main()
