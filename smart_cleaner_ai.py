# -*- coding: utf-8 -*-
"""
Studio Flow — Optional Local Whisper AI Transcript & Filler Word Scanner
Uses local Whisper (word_timestamps=True) to produce:
1. Clickable transcript segments (read your 40-min tutorial instead of listening)
2. Spoken filler words ("um, uh, ah, ও, আ, উম, মানে, ইয়ে, আচ্ছা") with exact timestamps
Prints JSON progress/result lines to stdout so server.js can stream live status.
"""

import argparse
import gc
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

if sys.platform == "win32":
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

FILLER_TOKENS = {
    "um", "umm", "uh", "uhh", "uhm", "ah", "ahh", "eh", "er", "erm", "hm", "hmm",
    "ও", "ওহ", "আ", "আহ", "উম", "উহ", "অ্যাঁ", "এঁ", "ইয়ে", "ইয়ে", "মানে", "আচ্ছা"
}


def emit(payload):
    print(json.dumps(payload, ensure_ascii=False), flush=True)


def normalize_token(word):
    cleaned = re.sub(r"[\s.,!?;:\"'`~()\[\]{}\-—…।,]+", "", str(word or "").strip().lower())
    return cleaned


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("input_path")
    parser.add_argument("--model", default="base")
    parser.add_argument("--language", default="")
    parser.add_argument("--ffmpeg", default="ffmpeg")
    args = parser.parse_args()

    if not os.path.isfile(args.input_path):
        emit({"type": "error", "message": "ইনপুট ফাইলটি পাওয়া যায়নি।"})
        sys.exit(1)

    temp_dir = tempfile.mkdtemp(prefix="sf_sc_ai_")
    wav_path = os.path.join(temp_dir, "audio_16k.wav")

    try:
        emit({"type": "progress", "percent": 10, "message": "অডিও আলাদা করা হচ্ছে (16kHz mono)..."})
        cmd = [
            args.ffmpeg, "-y", "-hide_banner", "-loglevel", "error",
            "-i", args.input_path,
            "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le",
            wav_path
        ]
        subprocess.run(cmd, check=True)

        emit({"type": "progress", "percent": 22, "message": f"স্থানীয় Whisper ({args.model}) মডেল লোড হচ্ছে..."})
        import whisper

        model = whisper.load_model(args.model, device="cpu")

        emit({"type": "progress", "percent": 35, "message": "AI কথাগুলো বিশ্লেষণ করছে (দীর্ঘ ভিডিওতে কয়েক মিনিট লাগতে পারে)..."})
        transcribe_opts = {
            "fp16": False,
            "word_timestamps": True,
            "condition_on_previous_text": False,
            "verbose": False
        }
        if args.language:
            transcribe_opts["language"] = args.language

        result = model.transcribe(wav_path, **transcribe_opts)
        raw_segments = result.get("segments", []) or []

        segments = []
        fillers = []
        seg_idx = 1
        fil_idx = 1

        for seg in raw_segments:
            s_start = round(float(seg.get("start", 0.0)), 3)
            s_end = round(float(seg.get("end", 0.0)), 3)
            s_text = (seg.get("text") or "").strip()
            if s_text and s_end > s_start:
                segments.append({
                    "id": f"tr_{seg_idx}",
                    "start": s_start,
                    "end": s_end,
                    "duration": round(s_end - s_start, 3),
                    "text": s_text
                })
                seg_idx += 1

            for w in (seg.get("words") or []):
                tok = normalize_token(w.get("word", ""))
                if not tok or tok not in FILLER_TOKENS:
                    continue
                w_start = round(float(w.get("start", 0.0)), 3)
                w_end = round(float(w.get("end", 0.0)), 3)
                if w_end > w_start + 0.04 and (w_end - w_start) <= 1.4:
                    fillers.append({
                        "id": f"aif_{fil_idx}",
                        "type": "ai_filler",
                        "start": w_start,
                        "end": w_end,
                        "duration": round(w_end - w_start, 3),
                        "word": (w.get("word") or "").strip(),
                        "label": f'AI শব্দ: "{(w.get("word") or tok).strip()}"',
                        "checked": False
                    })
                    fil_idx += 1

        del model
        gc.collect()

        emit({
            "type": "result",
            "segments": segments,
            "fillers": fillers
        })
        emit({"type": "progress", "percent": 100, "message": "AI বিশ্লেষণ সম্পন্ন!"})
    except Exception as exc:
        emit({"type": "error", "message": f"AI স্ক্যান সমস্যা: {exc}"})
        sys.exit(1)
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
