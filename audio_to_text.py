# -*- coding: utf-8 -*-
"""
Standalone Audio to Text Converter (অডিও থেকে টেক্সট রূপান্তরকারী স্বাধীন টুল)

Supports all standard and video-like audio containers:
  - MP3 (.mp3)
  - M4A (.m4a) - MPEG-4 Audio (ভিডিওর মতো কিন্তু অডিও ফরম্যাট)
  - MP4 (.mp4) - Audio-only or video container with audio
  - AAC (.aac)
  - WAV (.wav)
  - OGG (.ogg)
  - OPUS (.opus) - WhatsApp / Telegram voice recordings
  - FLAC (.flac)
  - WEBM (.webm)
  - WMA (.wma), AMR (.amr), 3GP (.3gp)

Engines:
  1. Google Speech Recognition: Super fast (15-30 seconds), free, no API key needed.
  2. Offline OpenAI Whisper AI: 100% offline fallback when there is no internet.
"""

import os
import sys
import subprocess
import argparse
import tempfile
import shutil

# Fix Windows console encoding so Bengali and Unicode characters display properly
if sys.platform == "win32":
    try:
        os.system("chcp 65001 >nul 2>&1")
    except Exception:
        pass
    import io
    sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')
    sys.stderr = io.TextIOWrapper(sys.stderr.buffer, encoding='utf-8', errors='replace')

# ─── FFmpeg Detection ─────────────────────────────────────────────────────────
# Priority order:
#  1. node_modules/ffmpeg-static/ next to THIS script  (project folder)
#  2. ffmpeg.exe anywhere alongside THIS script          (copy-to-desktop case)
#  3. Standard system PATH                              (ffmpeg globally installed)
#  4. Free Download Manager bundled ffmpeg              (Windows common fallback)
script_dir = os.path.dirname(os.path.abspath(__file__))

def _find_ffmpeg():
    # 1. Local node_modules/ffmpeg-static (project use)
    local_dir = os.path.join(script_dir, 'node_modules', 'ffmpeg-static')
    local_bin = os.path.join(local_dir, 'ffmpeg.exe' if sys.platform == "win32" else 'ffmpeg')
    if os.path.exists(local_bin):
        os.environ["PATH"] = local_dir + os.pathsep + os.environ.get("PATH", "")
        return local_bin, local_dir

    # 2. ffmpeg.exe sitting right next to the script (standalone copy on Desktop)
    sibling_bin = os.path.join(script_dir, 'ffmpeg.exe' if sys.platform == "win32" else 'ffmpeg')
    if os.path.exists(sibling_bin):
        return sibling_bin, script_dir

    # 3. ffmpeg already on system PATH
    import shutil as _shutil
    system_ffmpeg = _shutil.which('ffmpeg')
    if system_ffmpeg:
        return system_ffmpeg, os.path.dirname(system_ffmpeg)

    # 4. Known bundled locations (Free Download Manager, etc.)
    fallback_paths = [
        r"C:\Program Files\Softdeluxe\Free Download Manager\ffmpeg.exe",
        r"C:\ffmpeg\bin\ffmpeg.exe",
        r"C:\Program Files\ffmpeg\bin\ffmpeg.exe",
    ]
    for p in fallback_paths:
        if os.path.exists(p):
            fb_dir = os.path.dirname(p)
            os.environ["PATH"] = fb_dir + os.pathsep + os.environ.get("PATH", "")
            return p, fb_dir

    return None, None

ffmpeg_bin, ffmpeg_dir = _find_ffmpeg()

SUPPORTED_EXTENSIONS = (
    '.mp3', '.m4a', '.mp4', '.aac', '.wav', '.ogg',
    '.opus', '.flac', '.webm', '.weba', '.wma', '.amr',
    '.3gp', '.m4r', '.m4b', '.mkv'
)

def format_timestamp(seconds):
    millis   = int((seconds % 1) * 1000)
    seconds  = int(seconds)
    minutes  = seconds // 60
    hours    = minutes  // 60
    minutes  = minutes  %  60
    seconds  = seconds  %  60
    return f"{hours:02d}:{minutes:02d}:{seconds:02d},{millis:03d}"

def safe_print(text, flush=True):
    try:
        print(text, flush=flush)
    except Exception:
        try:
            print(text.encode('ascii', errors='replace').decode('ascii'), flush=flush)
        except Exception:
            pass

def check_internet():
    import urllib.request
    try:
        urllib.request.urlopen('https://www.google.com', timeout=3)
        return True
    except Exception:
        return False

def pick_file_with_gui():
    """Opens a native Windows Open File Dialog so the user can easily select any audio file."""
    try:
        import tkinter as tk
        from tkinter import filedialog
        root = tk.Tk()
        root.withdraw()
        root.attributes('-topmost', True)
        file_path = filedialog.askopenfilename(
            title="টেক্সট করার জন্য অডিও ফাইল সিলেক্ট করুন",
            filetypes=[
                (
                    "সব অডিও ফাইল (*.mp3, *.m4a, *.mp4, *.aac, *.wav, *.ogg, *.opus, *.flac, *.webm)",
                    "*.mp3;*.m4a;*.mp4;*.aac;*.wav;*.ogg;*.opus;*.flac;*.webm;*.weba;*.wma;*.amr;*.3gp;*.mkv"
                ),
                ("M4A / MP4 অডিও (ভিডিওর মতো কন্টেইনার)", "*.m4a;*.mp4"),
                ("MP3 অডিও (*.mp3)", "*.mp3"),
                ("WAV অডিও (*.wav)", "*.wav"),
                ("AAC অডিও (*.aac)", "*.aac"),
                ("OPUS / OGG অডিও (*.opus, *.ogg)", "*.opus;*.ogg"),
                ("FLAC অডিও (*.flac)", "*.flac"),
                ("সকল ফাইল (*.*)", "*.*")
            ]
        )
        root.destroy()
        return file_path
    except Exception:
        return ""

def _split_long_segment(segment, start_ms, max_ms=8500, target_ms=6000):
    """Split a long continuous speech segment at the quietest point near target_ms.
    Returns (cue_start_ms, cue_end_ms, audio_segment) where audio_segment includes
    a small 160ms tail padding so the final word is not clipped during recognition.
    """
    duration_ms = len(segment)
    if duration_ms <= max_ms:
        return [(start_ms, start_ms + duration_ms, segment)]

    parts = []
    cursor = 0
    while cursor < duration_ms:
        remaining = duration_ms - cursor
        if remaining <= max_ms:
            parts.append((start_ms + cursor, start_ms + duration_ms, segment[cursor:]))
            break

        # Search for the quietest 160ms window between 4.0s and 8.5s from cursor
        search_start = cursor + 4000
        search_end = min(duration_ms - 800, cursor + max_ms)
        if search_end <= search_start:
            split_at = min(duration_ms, cursor + target_ms)
        else:
            best_pos = cursor + target_ms
            best_rms = float('inf')
            step = 80
            for pos in range(search_start, search_end, step):
                window = segment[pos:pos + 160]
                if window.rms < best_rms:
                    best_rms = window.rms
                    best_pos = pos + 80
            split_at = best_pos

        # Give recognition 160ms extra tail so boundary words are not cut mid-syllable
        audio_end = min(duration_ms, split_at + 160)
        parts.append((start_ms + cursor, start_ms + split_at, segment[cursor:audio_end]))
        cursor = split_at
    return parts


def _build_speech_chunks(sound):
    """Build silence-aware speech chunks so words are not chopped mid-syllable."""
    from pydub.silence import detect_nonsilent

    if sound.dBFS == float('-inf'):
        return []

    silence_thresh = max(-42.0, sound.dBFS - 14.0)
    nonsilent_ranges = detect_nonsilent(
        sound, min_silence_len=200, silence_thresh=silence_thresh, seek_step=10
    )
    if not nonsilent_ranges:
        return []

    total_ms = len(sound)
    pad_ms = 140
    padded = [
        (max(0, s - pad_ms), min(total_ms, e + pad_ms))
        for s, e in nonsilent_ranges
    ]

    # Merge nearby segments only if gap < 260ms and combined length <= 6500ms
    merged = []
    for s, e in padded:
        if merged and (s - merged[-1][1]) < 260 and (e - merged[-1][0]) <= 6500:
            merged[-1] = (merged[-1][0], max(merged[-1][1], e))
        else:
            merged.append((s, e))

    chunks = []
    for s, e in merged:
        seg = sound[s:e]
        chunks.extend(_split_long_segment(seg, s, max_ms=8500, target_ms=6000))
    return chunks


_BN_QUESTION_WORDS = {
    'কি', 'কী', 'কেন', 'কোথায়', 'কোথায়', 'কবে', 'কেমন', 'কত', 'কোন', 'কে',
    'কার', 'কাকে', 'কাদের', 'কিসের', 'নাকি'
}
_BN_CONJUNCTIONS = {
    'কিন্তু', 'তবে', 'কারণ', 'যেমন', 'অর্থাৎ', 'তাহলে', 'সুতরাং', 'যদিও',
    'তবুও', 'এছাড়া', 'এছাড়া', 'তাছাড়া', 'তাছাড়া', 'অথবা', 'নয়তো', 'নয়তো'
}
_BN_SENTENCE_END_WORDS = {
    'হয়', 'হয়', 'হবে', 'হয়েছে', 'হয়েছে', 'হয়েছিল', 'হয়েছিল', 'হলো', 'হল',
    'করে', 'করেন', 'করেছে', 'করবে', 'করবেন', 'করুন', 'করি', 'করছি', 'করছে',
    'আছে', 'আছেন', 'ছিল', 'ছিলেন', 'নেই', 'নয়', 'নয়', 'থাকুন', 'থাকবে', 'থাকছে',
    'যায়', 'যায়', 'যাবে', 'যাচ্ছে', 'পারে', 'পারেন', 'পারবে', 'পারি',
    'বলে', 'বলেন', 'বলেছে', 'বলি', 'লাগে', 'উচিত', 'দরকার', 'সম্ভব',
    'গুরুত্বপূর্ণ', 'প্রয়োজন', 'প্রয়োজন', 'জানান', 'দেখুন', 'শুনুন', 'দিন',
    'পারবেন', 'হয়ে', 'আসে', 'দেখায়', 'দেখায়', 'ফেললেন', 'বদলায়', 'বদলায়',
    'দাঁড়ান', 'দাঁড়ান', 'ছাড়বেন না', 'পাল্টাবে', 'হয়ে যাবে', 'হয়ে যাবে'
}
_BN_MID_CLAUSE_VERBS = {
    'হয়', 'হয়', 'হবে', 'হয়েছে', 'হয়েছে', 'হলো', 'হল', 'যাচ্ছে', 'যাবে',
    'আছে', 'ছিল', 'নেই', 'নয়', 'নয়', 'পারে', 'পারেন', 'পারবে', 'করুন',
    'থাকুন', 'শুনুন', 'দেখুন', 'বলি', 'পাল্টাবে', 'লাগে', 'আসে', 'বদলায়',
    'বদলায়', 'দেখায়', 'দেখায়', 'ফেললেন', 'দেখবেন', 'জানবেন', 'করবেন', 'দিন'
}
_BN_NEW_SENTENCE_STARTERS = {
    'এখন', 'আজ', 'আজকের', 'কিন্তু', 'তবে', 'তাই', 'কারণ', 'মানে', 'ধরুন',
    'ভাবুন', 'শুধু', 'এখানে', 'এবার', 'তাহলে', 'এগুলো', 'ফলে', 'শর্টকাটে',
    'একই', 'নতুন', 'প্রথমটা', 'দ্বিতীয়টা', 'দ্বিতীয়টা', 'সংখ্যাগুলো',
    'বিজ্ঞাপনের', 'যাদের', 'যতক্ষণ', 'সেগুলো', 'সাবস্ক্রাইবার', 'স্টেশন',
    'আমি', 'আপনি', 'আপনার', 'এটা', 'সেটা', 'ওটা', 'এর', 'আর'
}
_BN_NON_TERMINAL_LAST = {
    'এবং', 'আর', 'ও', 'বা', 'যে', 'যদি', 'তাই', 'কিন্তু', 'তবে', 'থেকে',
    'জন্য', 'দিয়ে', 'দিয়ে', 'নিয়ে', 'নিয়ে', 'মধ্যে', 'ক্ষেত্রে', 'একটি',
    'একটা', 'এই', 'সেই', 'তার', 'এর', 'হয়ে', 'হয়ে', 'করে', 'থেকেই'
}


def restore_bengali_punctuation(entries, language='bn'):
    """Add commas, full stops (dari / period), and question marks based on pauses and grammar."""
    if not entries:
        return entries

    import re
    punctuated = []
    total = len(entries)

    for i, (idx, start_sec, end_sec, text) in enumerate(entries):
        t = re.sub(r'\s+', ' ', text).strip()
        if not t:
            continue

        if language != 'bn':
            if t[-1] not in '.?!':
                next_gap = (entries[i + 1][1] - end_sec) if i + 1 < total else 999.0
                if next_gap >= 0.35 or i == total - 1:
                    t += '.'
            punctuated.append((len(punctuated) + 1, start_sec, end_sec, t))
            continue

        # Scan inside the cue for clause conjunctions (comma) and sentence breaks (dari)
        words = t.split(' ')
        if len(words) >= 3:
            rebuilt = [words[0]]
            for w_idx in range(1, len(words)):
                prev_raw = rebuilt[-1]
                prev_clean = prev_raw.strip('।,?!.')
                curr_clean = words[w_idx].strip('।,?!.')

                if not prev_raw.endswith((',', '।', '?', '!')):
                    if curr_clean in _BN_CONJUNCTIONS:
                        rebuilt[-1] = prev_raw + ','
                    elif (
                        prev_clean in _BN_MID_CLAUSE_VERBS
                        and curr_clean in _BN_NEW_SENTENCE_STARTERS
                        and w_idx >= 2
                        and (len(words) - w_idx) >= 2
                    ):
                        # Avoid splitting "করুন না" / "হয় না"
                        if curr_clean not in {'না', 'নি'}:
                            rebuilt[-1] = prev_raw + ('?' if prev_clean in _BN_QUESTION_WORDS else '।')
                rebuilt.append(words[w_idx])
            t = ' '.join(rebuilt)

        if t[-1] in ('।', '?', '!', ',', '.'):
            punctuated.append((len(punctuated) + 1, start_sec, end_sec, t))
            continue

        next_gap = (entries[i + 1][1] - end_sec) if i + 1 < total else 999.0
        t_words = t.split(' ')
        last_word = t_words[-1].strip('।,?!.')
        first_word = t_words[0].strip('।,?!.')

        is_question = (
            last_word in _BN_QUESTION_WORDS
            or (len(t_words) <= 10 and any(w.strip('।,?!.') in {'কোথায়', 'কোথায়', 'কেন', 'কেমন', 'কীভাবে', 'কিভাবে', 'কবে', 'কত'} for w in t_words))
            or (first_word in {'কী', 'কেন', 'কোথায়', 'কোথায়', 'কেমন', 'কীভাবে', 'কিভাবে'} and next_gap >= 0.25)
        )

        if is_question:
            t += '?'
        elif i == total - 1:
            t += '।'
        elif last_word in _BN_SENTENCE_END_WORDS and last_word not in _BN_NON_TERMINAL_LAST:
            t += '।'
        elif next_gap >= 0.45 and last_word not in _BN_NON_TERMINAL_LAST:
            t += '।'
        elif next_gap >= 0.25 and len(t_words) >= 4 and last_word in _BN_NON_TERMINAL_LAST:
            t += ','

        punctuated.append((len(punctuated) + 1, start_sec, end_sec, t))

    return punctuated


def convert_with_google(file_path, language='bn'):
    """Fast Google Speech Recognition for Bengali or English."""
    language_code = {'bn': 'bn-BD', 'en': 'en-US'}.get(language)
    if not language_code:
        raise ValueError("Google Speech-এর জন্য বাংলা বা English ভাষা বেছে নিন।")
    safe_print(f"\n[+] মোড: ⚡ Google Speech Recognition ({language_code})")
    safe_print("[*] অডিও প্রস্তুত ও পরিষ্কার করা হচ্ছে...")

    temp_dir = tempfile.mkdtemp(prefix="audio_to_text_")
    temp_wav = os.path.join(temp_dir, "temp_full.wav")

    try:
        # Extract audio using FFmpeg (-vn ensures any video track is ignored)
        # Apply highpass + dynamic audio normalization so quiet/muffled speech is clear.
        cmd = [
            ffmpeg_bin or 'ffmpeg', '-y', '-i', file_path,
            '-vn',
            '-af', 'highpass=f=80,dynaudnorm=f=150:g=15',
            '-acodec', 'pcm_s16le',
            '-ar', '16000', '-ac', '1', '-f', 'wav',
            temp_wav
        ]
        subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)

        import speech_recognition as sr
        from pydub import AudioSegment
        if ffmpeg_bin and os.path.exists(ffmpeg_bin):
            AudioSegment.converter = ffmpeg_bin

        r = sr.Recognizer()
        r.operation_timeout = 10
        sound = AudioSegment.from_wav(temp_wav)
        duration_sec = len(sound) / 1000.0

        speech_chunks = _build_speech_chunks(sound)
        total_chunks = len(speech_chunks)

        safe_print(f"[*] মোট অডিও দৈর্ঘ্য: {duration_sec:.1f} সেকেন্ড ({total_chunks} টি স্বাভাবিক স্পিচ সেগমেন্ট)")
        safe_print("[*] ভয়েস থেকে টেক্সটে রূপান্তর চলছে...\n")

        raw_entries = []

        for idx, (start_ms, end_ms, chunk) in enumerate(speech_chunks, 1):
            chunk_file = os.path.join(temp_dir, f"chunk_{idx}.wav")
            chunk.export(chunk_file, format="wav")

            cue_start_sec = start_ms / 1000.0
            cue_end_sec = min(end_ms / 1000.0, duration_sec)

            with sr.AudioFile(chunk_file) as source:
                audio_data = r.record(source)
                try:
                    text = r.recognize_google(audio_data, language=language_code)
                    if text.strip():
                        clean_text = text.strip()
                        raw_entries.append((len(raw_entries) + 1, cue_start_sec, cue_end_sec, clean_text))
                        preview = clean_text[:65] + ("..." if len(clean_text) > 65 else "")
                        safe_print(f"  [{idx:02d}/{total_chunks:02d}] ✓ {preview}")
                except sr.UnknownValueError:
                    pass
                except sr.RequestError as e:
                    safe_print(f"  [{idx:02d}/{total_chunks:02d}] ⚠️ রিকোয়েস্ট সমস্যা: {e}")

            try:
                if os.path.exists(chunk_file):
                    os.remove(chunk_file)
            except Exception:
                pass

        srt_entries = restore_bengali_punctuation(raw_entries, language=language)
        final_transcript = " ".join(entry[3] for entry in srt_entries).strip()
        return final_transcript, srt_entries

    finally:
        try:
            shutil.rmtree(temp_dir, ignore_errors=True)
        except Exception:
            pass

def convert_with_whisper(file_path, model_name='small', language='bn'):
    """Offline OpenAI Whisper Recognition"""
    safe_print(f"\n[+] মোড: 🔒 Offline Whisper AI (মডেল: {model_name})")
    safe_print("[*] Whisper AI মডেল লোড করা হচ্ছে... (CPU-তে কিছুটা সময় লাগতে পারে)")

    import whisper
    model = whisper.load_model(model_name)

    safe_print("[*] ট্রান্সক্রিপশন চলছে... দয়া করে অপেক্ষা করুন...")

    # Prime Bengali recognition. Short/noisy recordings otherwise sometimes
    # produce a repeated string of unrelated glyphs instead of no speech.
    prompt = None
    if language == 'bn':
        prompt = 'আমি বাংলায় কথা বলছি, এবং প্রতিটি বাক্যে সঠিক দাঁড়ি, কমা ও প্রশ্নবোধক চিহ্ন ব্যবহার করছি।'

    result = model.transcribe(
        file_path,
        language=None if language == 'auto' else language,
        task='transcribe',
        initial_prompt=prompt,
        condition_on_previous_text=False,
        temperature=0.0,
        compression_ratio_threshold=2.4,
        no_speech_threshold=0.6,
        hallucination_silence_threshold=1.5,
        verbose=False,
    )

    detected_language = result.get('language')
    if language == 'auto' and detected_language:
        language_label = {'bn': 'বাংলা', 'en': 'English'}.get(detected_language, detected_language)
        safe_print(f"[*] শনাক্ত ভাষা: {language_label}")

    final_transcript = result.get('text', '').strip()
    segments = result.get('segments', [])

    # Do not show an invalid Whisper hallucination as a Bengali transcript.
    # Bengali can include English names and numbers, so only reject text that
    # is overwhelmingly another script or is a repeated-character run.
    if language == 'bn' and final_transcript:
        letters = [ch for ch in final_transcript if ch.isalpha()]
        bengali_letters = [ch for ch in letters if '\u0980' <= ch <= '\u09ff']
        repeated_run = any(final_transcript[i] == final_transcript[i - 1] == final_transcript[i - 2]
                           for i in range(2, len(final_transcript)))
        if (len(letters) >= 8 and len(bengali_letters) / len(letters) < 0.45) or repeated_run:
            safe_print('[!] Whisper returned invalid Bengali-looking text; ignoring it.')
            final_transcript = ''
            segments = []

    srt_entries = []
    for i, seg in enumerate(segments, 1):
        clean_text = seg.get('text', '').strip()
        if clean_text:
            srt_entries.append((i, seg['start'], seg['end'], clean_text))

    return final_transcript, srt_entries

def convert_audio_to_text(file_path, engine='auto', model_name='small', no_ui=False, language='bn'):
    file_path = os.path.abspath(file_path.strip('"\' '))
    if not os.path.exists(file_path):
        safe_print(f"\n[ERROR] ফাইলটি খুঁজে পাওয়া যায়নি:\n   {file_path}")
        return False

    ext = os.path.splitext(file_path)[1].lower()
    format_label = ext.replace('.', '').upper()
    if ext == '.m4a':
        format_info = "M4A (MPEG-4 Audio / Apple & Phone Voice)"
    elif ext == '.mp4':
        format_info = "MP4 Audio Container"
    elif ext == '.opus':
        format_info = "OPUS (WhatsApp / Telegram Voice)"
    elif ext == '.mp3':
        format_info = "MP3 Audio"
    elif ext == '.wav':
        format_info = "WAV Lossless Audio"
    else:
        format_info = f"{format_label} Audio"

    safe_print("\n========================================================")
    safe_print("  ⚡ Instant Audio to Text Converter (অডিও থেকে টেক্সট)")
    safe_print("========================================================")
    safe_print(f"[FILE] {file_path}")
    safe_print(f"[FORMAT] {format_info}")

    if language not in {'auto', 'bn', 'en'}:
        safe_print("\n[ERROR] ভাষা নির্বাচনটি বৈধ নয়। auto, bn অথবা en দিন।")
        return False
    if engine == 'google' and language == 'auto':
        safe_print("\n[ERROR] Google Speech-এর জন্য bn অথবা en ভাষা বেছে নিন।")
        return False

    final_text = ""
    srt_entries = []

    # Engine selection
    use_google = (engine == 'google')
    if engine == 'auto':
        if language == 'auto':
            safe_print("[*] ভাষা স্বয়ংক্রিয় শনাক্ত করতে Offline Whisper ব্যবহার করা হবে...")
        else:
            has_net = check_internet()
            if has_net:
                use_google = True
            else:
                safe_print("[!] ইন্টারনেট সংযোগ পাওয়া যায়নি। অফলাইন Whisper AI ব্যবহার করা হচ্ছে...")

    if use_google:
        try:
            final_text, srt_entries = convert_with_google(file_path, language=language)
        except Exception as e:
            safe_print(f"\n[⚠️ Google Engine Error]: {e}")
            safe_print("[*] অফলাইন Whisper মডেলে রূপান্তর করার চেষ্টা করা হচ্ছে...")
            final_text, srt_entries = convert_with_whisper(file_path, model_name=model_name, language=language)
    else:
        final_text, srt_entries = convert_with_whisper(file_path, model_name=model_name, language=language)

    if not final_text:
        safe_print("\n[!] কোনো কথা বা টেক্সট শনাক্ত করা যায়নি। অডিও স্পষ্ট ও কথা আছে কিনা চেক করুন।")
        return False

    # Save output files alongside input audio
    base_name = os.path.splitext(file_path)[0]
    txt_path = os.path.abspath(f"{base_name}_audio_transcript.txt")
    srt_path = os.path.abspath(f"{base_name}_audio_subtitle.srt")

    with open(txt_path, 'w', encoding='utf-8') as f:
        f.write(final_text)

    with open(srt_path, 'w', encoding='utf-8') as f:
        for item in srt_entries:
            idx, s_time, e_time, text = item
            f.write(f"{idx}\n{format_timestamp(s_time)} --> {format_timestamp(e_time)}\n{text}\n\n")

    safe_print("\n========================================================")
    safe_print("[OK] সফল হয়েছে! অডিও থেকে টেক্সট রূপান্তর সম্পন্ন!")
    safe_print("========================================================")
    safe_print(f"[TXT ফাইল] {txt_path}")
    safe_print(f"[SRT ফাইল] {srt_path}\n")
    safe_print("--------------------------------------------------------")
    safe_print("প্রিভিউ (প্রথম ৪০০ অক্ষর):")
    safe_print("--------------------------------------------------------")
    safe_print(final_text[:400] + ("..." if len(final_text) > 400 else ""))
    safe_print("--------------------------------------------------------\n")

    # Automatically highlight file in File Explorer and open in Notepad
    if not no_ui:
        try:
            subprocess.Popen(['explorer', '/select,', txt_path])
        except Exception:
            pass
        try:
            os.startfile(txt_path)
        except Exception:
            pass

    return True

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description="Convert speech to text (Supports MP3, M4A, MP4, AAC, WAV, etc.)")
    parser.add_argument("file", nargs="?", help="Path to audio file (MP3, M4A, MP4, AAC, WAV, etc.)")
    parser.add_argument("--engine", choices=['auto', 'google', 'whisper'], default='auto',
                        help="Speech engine: auto (default), google (online), whisper (offline)")
    parser.add_argument("--model", default="small",
                        help="Whisper model (if offline): tiny/base/small/medium")
    parser.add_argument("--language", choices=['auto', 'bn', 'en'], default='bn',
                        help="Speech language: auto (Whisper only), Bengali, or English")
    parser.add_argument("--no-ui", action="store_true",
                        help="Run without opening explorer/notepad or waiting for ENTER key")
    args = parser.parse_args()

    input_file = args.file

    if not input_file and not args.no_ui:
        # Step 1: Try native GUI file dialog
        safe_print("\n[*] অডিও ফাইল সিলেক্ট করার উইন্ডো ওপেন করা হচ্ছে...")
        input_file = pick_file_with_gui()

    if not input_file:
        # Step 2: Fall back to console input
        safe_print("\n========================================================")
        safe_print("  ⚡ Instant Audio to Text Converter (অডিও থেকে টেক্সট) ")
        safe_print("  সমর্থিত: MP3, M4A, MP4, AAC, WAV, OGG, OPUS, FLAC ইত্যাদি")
        safe_print("========================================================")
        safe_print("[>] অডিও ফাইল ড্র্যাগ করে এনে ছেড়ে দিন অথবা পাথ পেস্ট করুন:")
        try:
            input_file = input("   > ").strip('"\' ')
        except Exception:
            input_file = sys.stdin.readline().strip('"\' \n\r')

    if input_file and os.path.exists(input_file):
        success = convert_audio_to_text(
            input_file,
            engine=args.engine,
            model_name=args.model,
            no_ui=args.no_ui,
            language=args.language,
        )
        if success:
            if not args.no_ui:
                safe_print("[OK] Notepad এবং File Explorer ওপেন হয়েছে!")
        else:
            safe_print("[ERROR] কনভার্ট সম্পন্ন হতে পারেনি।")
    else:
        safe_print("[ERROR] কোনো ফাইল সিলেক্ট করা হয়নি বা ফাইলের পাথ সঠিক নয়।")

    if not args.no_ui:
        try:
            input("\n[>] বন্ধ করতে ENTER চাপুন...")
        except Exception:
            pass
