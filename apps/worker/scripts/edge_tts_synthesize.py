import asyncio
import json
import re
import sys
import subprocess
import os
import tempfile
import uuid
from pathlib import Path
from typing import Any


DEFAULT_RATE = "+0%"
DEFAULT_VOLUME = "+0%"
DEFAULT_PITCH = "+0Hz"
MAX_RECURSION_DEPTH = 2
MAX_SEGMENT_CHARS = 120


def normalize_segment_text(text: str) -> str:
    normalized = text.strip()

    if not normalized:
        raise SystemExit("Each synthesis segment must contain non-empty text.")

    if normalized[-1] not in "。！？!?；;":
        normalized = f"{normalized}。"

    return normalized


def validate_segment(raw_segment: Any) -> dict[str, str]:
    if not isinstance(raw_segment, dict):
        raise SystemExit("Payload field 'segments' must contain JSON objects.")

    text = raw_segment.get("text")
    rate = raw_segment.get("rate", DEFAULT_RATE)
    volume = raw_segment.get("volume", DEFAULT_VOLUME)
    pitch = raw_segment.get("pitch", DEFAULT_PITCH)

    if not isinstance(text, str) or len(text.strip()) == 0:
        raise SystemExit("Each synthesis segment must include a non-empty 'text' field.")
    if not isinstance(rate, str) or len(rate.strip()) == 0:
        raise SystemExit("Each synthesis segment must include a valid 'rate' string.")
    if not isinstance(volume, str) or len(volume.strip()) == 0:
        raise SystemExit("Each synthesis segment must include a valid 'volume' string.")
    if not isinstance(pitch, str) or len(pitch.strip()) == 0:
        raise SystemExit("Each synthesis segment must include a valid 'pitch' string.")

    return {
        "text": normalize_segment_text(text),
        "rate": rate,
        "volume": volume,
        "pitch": pitch,
    }


def load_payload_from_bytes(raw: bytes) -> dict[str, Any]:
    try:
        payload = json.loads(raw.decode("utf-8"))
    except UnicodeDecodeError as exc:
        raise SystemExit(f"Payload must be UTF-8 encoded JSON: {exc}") from exc
    except json.JSONDecodeError as exc:
        raise SystemExit(f"Invalid JSON payload: {exc}") from exc

    if not isinstance(payload, dict):
        raise SystemExit("Payload must be a JSON object.")

    text = payload.get("text")
    output = payload.get("output")
    voice = payload.get("voice")
    raw_segments = payload.get("segments")

    if not isinstance(output, str) or len(output.strip()) == 0:
        raise SystemExit("Payload field 'output' must be a non-empty string.")
    if not isinstance(voice, str) or len(voice.strip()) == 0:
        raise SystemExit("Payload field 'voice' must be a non-empty string.")

    if raw_segments is not None:
        if not isinstance(raw_segments, list) or len(raw_segments) == 0:
            raise SystemExit("Payload field 'segments' must be a non-empty array when present.")

        segments = [validate_segment(raw_segment) for raw_segment in raw_segments]
    else:
        if not isinstance(text, str) or len(text.strip()) == 0:
            raise SystemExit("Payload field 'text' must be a non-empty string.")

        segments = [
            {
                "text": normalize_segment_text(text),
                "rate": DEFAULT_RATE,
                "volume": DEFAULT_VOLUME,
                "pitch": DEFAULT_PITCH,
            }
        ]

    return {
        "text": text,
        "output": output,
        "voice": voice,
        "segments": segments,
        "pcm": payload.get("pcm") is True,
        "pauses": [s.get("pauseMs", 0) for s in raw_segments or []],
    }


def load_payload() -> dict[str, Any]:
    return load_payload_from_bytes(sys.stdin.buffer.read())


async def synthesize_segment(
    edge_tts_module: Any,
    voice: str,
    segment: dict[str, str],
    temp_dir: Path,
    depth: int = 0,
) -> bytes:
    text = segment["text"].encode("utf-8", errors="replace").decode("utf-8")
    attempts = [
        {
            "text": text,
            "voice": voice,
            "rate": segment["rate"],
            "volume": segment["volume"],
            "pitch": segment["pitch"],
            "boundary": "SentenceBoundary",
        },
        {
            "text": text,
            "voice": voice,
            "rate": segment["rate"],
            "volume": segment["volume"],
            "pitch": segment["pitch"],
        },
        {
            "text": text,
            "voice": voice,
            "rate": DEFAULT_RATE,
            "volume": DEFAULT_VOLUME,
            "pitch": DEFAULT_PITCH,
        },
    ]
    attempt_errors: list[str] = []

    for attempt in attempts:
        try:
            communicator = edge_tts_module.Communicate(**attempt)
            temp_segment_path = temp_dir / f"{uuid.uuid4()}.mp3"
            await communicator.save(str(temp_segment_path))
            audio_bytes = temp_segment_path.read_bytes()
            temp_segment_path.unlink(missing_ok=True)
            if attempt["rate"] != segment["rate"] or attempt["volume"] != segment["volume"]:
                print("edge-default-controls", flush=True)
            return audio_bytes
        except Exception as exc:
            attempt_errors.append(f"{type(exc).__name__}: {exc}")

    if depth >= MAX_RECURSION_DEPTH:
        raise RuntimeError(" ; ".join(attempt_errors))

    child_segments = split_segment_for_retry(text)

    if len(child_segments) <= 1:
        raise RuntimeError(" ; ".join(attempt_errors))

    print("edge-default-controls", flush=True)
    audio_chunks = []

    for child_text in child_segments:
        child_audio = await synthesize_segment(
            edge_tts_module,
            voice,
            {
                "text": child_text,
                "rate": DEFAULT_RATE,
                "volume": DEFAULT_VOLUME,
                "pitch": DEFAULT_PITCH,
            },
            temp_dir,
            depth + 1,
        )
        audio_chunks.append(child_audio)

    return b"".join(audio_chunks)


def split_segment_for_retry(text: str) -> list[str]:
    sentence_parts = [
        part.strip()
        for part in re.split(r"(?<=[。！？!?；;：:])\s*", text)
        if part.strip()
    ]

    if len(sentence_parts) > 1:
        return sentence_parts

    clause_parts = [
        part.strip()
        for part in re.split(r"(?<=[，,])\s*", text)
        if part.strip()
    ]

    if len(clause_parts) > 1:
        return clause_parts

    hard_chunks = split_text_by_length(text, MAX_SEGMENT_CHARS)

    if len(hard_chunks) > 1:
        return hard_chunks

    return [text]


def split_text_by_length(text: str, max_chars: int) -> list[str]:
    normalized = text.strip()

    if len(normalized) <= max_chars:
        return [normalized]

    chunks: list[str] = []
    current = ""
    soft_break_chars = set("，,、；;：:。！？?! ")

    for char in normalized:
        current += char

        if len(current) >= max_chars and char in soft_break_chars:
            chunk = current.strip()
            if chunk:
                chunks.append(chunk)
            current = ""

    remainder = current.strip()
    if remainder:
        while len(remainder) > max_chars:
            chunks.append(remainder[:max_chars].strip())
            remainder = remainder[max_chars:].strip()
        if remainder:
            chunks.append(remainder)

    return [chunk for chunk in chunks if chunk]


async def synthesize(payload: dict[str, Any]) -> None:
    try:
        import edge_tts
    except ImportError as exc:
        raise SystemExit(
            "Missing Python dependency 'edge-tts'. Install it with "
            "'python -m pip install edge-tts==7.2.8'."
        ) from exc

    output_path = Path(payload["output"])
    output_path.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory(prefix="obsidian-radio-tts-") as temp_dir_name:
        temp_dir = Path(temp_dir_name)

        with output_path.open("wb") as output_file:
            for index, segment in enumerate(payload["segments"]):
                audio_bytes = await synthesize_segment(
                    edge_tts, payload["voice"], segment, temp_dir
                )
                if payload.get("pcm"):
                    # Decode each response before joining. Silence is in 24 kHz mono samples.
                    decoded = subprocess.run(
                        [os.getenv("FFMPEG_BIN") or "ffmpeg", "-v", "error", "-f", "mp3",
                         "-i", "pipe:0", "-ar", "24000", "-ac", "1", "-f", "s16le", "pipe:1"],
                        input=audio_bytes, capture_output=True, check=True, timeout=90,
                    ).stdout
                    if not decoded:
                        raise RuntimeError("No decoded Edge audio")
                    pause = payload["pauses"][index] if payload["pauses"] else 0
                    if pause:
                        # Match trimJoinPadding in audio-post.ts for 24 kHz mono.
                        end = len(decoded)
                        while end >= 2 and abs(int.from_bytes(decoded[end-2:end], "little", signed=True)) <= 16:
                            end -= 2
                        if end:
                            decoded = decoded[:end + 5760]
                    output_file.write(decoded)
                    if isinstance(pause, int) and 0 < pause <= 1000:
                        output_file.write(bytes(48 * pause))
                else:
                    output_file.write(audio_bytes)


if __name__ == "__main__":
    asyncio.run(synthesize(load_payload()))
