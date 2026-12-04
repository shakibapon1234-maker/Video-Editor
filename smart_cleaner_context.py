# -*- coding: utf-8 -*-
"""
Studio Flow — Targeted Context Transcriber for Smart Cleaner
Transcribes ONLY short ~4.5s windows around each flagged cut item
so the user can see in text:
  - What words BEFORE the cut will stay
  - What sound/word INSIDE the cut would be removed (and whether it's a real word!)
  - What words AFTER the cut will stay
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
import wave

import numpy as np

if sys.platform == "win32":
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

FILLER_TOKENS = {
    "um", "umm", "uh", "uhh", "uhm", "ah", "ahh", "eh", "er", "erm", "hm", "hmm", "oh",
    "ও", "ওহ", "আ", "আহ", "উম", "উহ", "অ্যাঁ", "এঁ", "ইয়ে", "ইয়ে", "মানে", "আচ্ছা", ""
}


def emit(payload):
    print(json.dumps(payload, ensure_ascii=False), flush=True)


def normalize_token(word):
    return re.sub(r"[\s.,!?;:\"'`~()\[\]{}\-—…।,]+", "", str(word or "").strip().lower())


def load_pcm16_wav(wav_path):
    with wave.open(wav_path, "rb") as wf:
        sr = wf.getframerate()
        n_frames = wf.getnframes()
        raw = wf.readframes(n_frames)
    samples = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    return samples, sr


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("input_path")
    parser.add_argument("items_json")
    parser.add_argument("--model", default="base")
    parser.add_argument("--language", default="")
    parser.add_argument("--ffmpeg", default="ffmpeg")
    args = parser.parse_args()

    if not os.path.isfile(args.input_path):
        emit({"type": "error", "message": "ইনপুট ফাইলটি পাওয়া যায়নি।"})
        sys.exit(1)
    if not os.path.isfile(args.items_json):
        emit({"type": "error", "message": "আইটেম তালিকা পাওয়া যায়নি।"})
        sys.exit(1)

    with open(args.items_json, "r", encoding="utf-8") as f:
        items = json.load(f)

    if not items:
        emit({"type": "done", "total": 0})
        return

    temp_dir = tempfile.mkdtemp(prefix="sf_sc_ctx_")
    wav_path = os.path.join(temp_dir, "audio_16k.wav")

    try:
        emit({"type": "progress", "percent": 6, "message": "অডিও আলাদা করা হচ্ছে..."})
        cmd = [
            args.ffmpeg, "-y", "-hide_banner", "-loglevel", "error",
            "-i", args.input_path,
            "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le",
            wav_path
        ]
        subprocess.run(cmd, check=True)

        samples, sr = load_pcm16_wav(wav_path)
        total_sec = len(samples) / float(sr)

        emit({"type": "progress", "percent": 15, "message": f"Whisper ({args.model}) মডেল লোড হচ্ছে..."})
        import whisper

        model = whisper.load_model(args.model, device="cpu")
        total_items = len(items)

        for idx, item in enumerate(items, 1):
            item_id = item.get("id")
            c_start = float(item.get("start", 0.0))
            c_end = float(item.get("end", 0.0))
            item_type = item.get("type", "silence")

            win_start = max(0.0, c_start - 2.2)
            win_end = min(total_sec, c_end + 2.2)
            s_idx = int(win_start * sr)
            e_idx = int(win_end * sr)

            if e_idx <= s_idx + 160:
                emit({
                    "type": "item",
                    "id": item_id,
                    "beforeText": "",
                    "insideText": "",
                    "afterText": "",
                    "likelySpeech": False
                })
                continue

            audio_slice = samples[s_idx:e_idx]
            transcribe_opts = {
                "fp16": False,
                "word_timestamps": True,
                "condition_on_previous_text": False,
                "verbose": False,
                "no_speech_threshold": 0.7
            }
            if args.language:
                transcribe_opts["language"] = args.language

            res = model.transcribe(audio_slice, **transcribe_opts)
            before_words = []
            inside_words = []
            after_words = []

            for seg in (res.get("segments") or []):
                words = seg.get("words") or []
                if words:
                    for w in words:
                        w_txt = (w.get("word") or "").strip()
                        if not w_txt:
                            continue
                        abs_s = win_start + float(w.get("start", 0.0))
                        abs_e = win_start + float(w.get("end", 0.0))
                        mid = (abs_s + abs_e) / 2.0
                        if mid < c_start - 0.02:
                            before_words.append(w_txt)
                        elif mid > c_end + 0.02:
                            after_words.append(w_txt)
                        else:
                            inside_words.append(w_txt)
                else:
                    s_txt = (seg.get("text") or "").strip()
                    if not s_txt:
                        continue
                    abs_s = win_start + float(seg.get("start", 0.0))
                    abs_e = win_start + float(seg.get("end", 0.0))
                    mid = (abs_s + abs_e) / 2.0
                    if mid < c_start - 0.02:
                        before_words.append(s_txt)
                    elif mid > c_end + 0.02:
                        after_words.append(s_txt)
                    else:
                        inside_words.append(s_txt)

            inside_str = " ".join(inside_words).strip()
            real_tokens = [
                normalize_token(tok) for tok in inside_words
                if normalize_token(tok) and normalize_token(tok) not in FILLER_TOKENS
            ]
            likely_speech = (item_type == "filler" and len(real_tokens) > 0) or (item_type == "silence" and len(real_tokens) > 0)

            emit({
                "type": "item",
                "id": item_id,
                "beforeText": " ".join(before_words).strip(),
                "insideText": inside_str,
                "afterText": " ".join(after_words).strip(),
                "likelySpeech": likely_speech
            })

            pct = 15 + int((idx / float(total_items)) * 84)
            emit({
                "type": "progress",
                "percent": min(99, pct),
                "message": f"আগে-পরের কথা লেখা হচ্ছে ({idx}/{total_items})..."
            })

        del model
        gc.collect()
        emit({"type": "progress", "percent": 100, "message": "সব আইটেমের কথা যাচাই সম্পন্ন!"})
        emit({"type": "done", "total": total_items})
    except Exception as exc:
        emit({"type": "error", "message": f"কনটেক্সট বিশ্লেষণ সমস্যা: {exc}"})
        sys.exit(1)
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
