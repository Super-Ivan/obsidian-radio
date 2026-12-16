import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from edge_tts_synthesize import (
    DEFAULT_PITCH,
    DEFAULT_RATE,
    DEFAULT_VOLUME,
    load_payload_from_bytes,
    split_text_by_length,
    split_segment_for_retry,
    synthesize_segment,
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


if __name__ == "__main__":
    unittest.main()
