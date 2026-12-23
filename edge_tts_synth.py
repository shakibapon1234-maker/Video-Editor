# -*- coding: utf-8 -*-
"""Synthesize natural neural speech via Microsoft Edge TTS from stdin text."""
import argparse
import asyncio
import sys
import edge_tts


async def synth_once(text: str, voice: str, rate: str, pitch: str, out_path: str):
    communicate = edge_tts.Communicate(
        text=text,
        voice=voice,
        rate=rate,
        pitch=pitch,
    )
    await asyncio.wait_for(communicate.save(out_path), timeout=20.0)


async def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--voice", default="bn-BD-NabanitaNeural")
    parser.add_argument("--rate", default="+0%")
    parser.add_argument("--pitch", default="+0Hz")
    parser.add_argument("--out", required=True)
    args = parser.parse_args()

    text = sys.stdin.buffer.read().decode("utf-8", errors="replace").strip()
    if not text:
        raise ValueError("Empty TTS text")

    last_err = None
    for attempt in range(3):
        try:
            await synth_once(text, args.voice, args.rate, args.pitch, args.out)
            return
        except Exception as exc:
            last_err = exc
            if attempt < 2:
                await asyncio.sleep(0.45 * (attempt + 1))
    raise last_err


if __name__ == "__main__":
    asyncio.run(main())
