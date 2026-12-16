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

def convert_with_google(file_path, language='bn'):
    """Fast Google Speech Recognition for Bengali or English."""
    language_code = {'bn': 'bn-BD', 'en': 'en-US'}.get(language)
    if not language_code:
        raise ValueError("Google Speech-এর জন্য বাংলা বা English ভাষা বেছে নিন।")
    safe_print(f"\n[+] মোড: ⚡ Google Speech Recognition ({language_code})")
    safe_print("[*] অডিও প্রস্তুত করা হচ্ছে...")

    temp_dir = tempfile.mkdtemp(prefix="audio_to_text_")
    temp_wav = os.path.join(temp_dir, "temp_full.wav")

    try:
        # Extract audio using FFmpeg (-vn ensures any video track is ignored)
        cmd = [
            'ffmpeg', '-y', '-i', file_path,
            '-vn',
            '-acodec', 'pcm_s16le',
            '-ar', '16000', '-ac', '1', '-f', 'wav',
            temp_wav
        ]
        subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)

        import speech_recognition as sr
        from pydub import AudioSegment
        from pydub.silence import detect_nonsilent
        if os.path.exists(ffmpeg_bin):
            AudioSegment.converter = ffmpeg_bin

        r = sr.Recognizer()
        # Prevent one unavailable Google request from blocking the whole
        # transcription indefinitely.
        r.operation_timeout = 8
        sound = AudioSegment.from_wav(temp_wav)

        # Short requests make subtitle timing useful.  A 12-second request
        # made a sentence spoken after a 5-second intro appear from 00:00:00,
        # because Google returns text but no word-level timestamps.  Five
        # seconds keeps the first spoken cue close to where speech begins.
        chunk_length_ms = 5000
        chunks = [sound[i:i + chunk_length_ms] for i in range(0, len(sound), chunk_length_ms)]
        total_chunks = len(chunks)

        duration_sec = len(sound) / 1000.0
        safe_print(f"[*] মোট অডিও দৈর্ঘ্য: {duration_sec:.1f} সেকেন্ড ({total_chunks} টি সেগমেন্ট)")
        safe_print("[*] ভয়েস থেকে টেক্সটে রূপান্তর চলছে...\n")

        full_text = []
        srt_entries = []

        for idx, chunk in enumerate(chunks, 1):
            chunk_file = os.path.join(temp_dir, f"chunk_{idx}.wav")
            chunk.export(chunk_file, format="wav")

            start_sec = ((idx - 1) * chunk_length_ms) / 1000.0
            end_sec = min((idx * chunk_length_ms) / 1000.0, duration_sec)

            # Google returns text for a whole 12-second request but does not
            # return word timestamps.  Find the audible window inside that
            # request so an opening silent intro does not display the first
            # spoken sentence at 00:00:00.
            cue_start_sec, cue_end_sec = start_sec, end_sec
            if chunk.dBFS != float('-inf'):
                threshold = max(-45.0, chunk.dBFS - 18.0)
                audible_ranges = detect_nonsilent(
                    chunk, min_silence_len=350, silence_thresh=threshold, seek_step=10
                )
                if audible_ranges:
                    cue_start_sec = start_sec + audible_ranges[0][0] / 1000.0
                    cue_end_sec = start_sec + audible_ranges[-1][1] / 1000.0

            with sr.AudioFile(chunk_file) as source:
                audio_data = r.record(source)
                try:
                    text = r.recognize_google(audio_data, language=language_code)
                    if text.strip():
                        clean_text = text.strip()
                        full_text.append(clean_text)
                        srt_entries.append((len(srt_entries) + 1, cue_start_sec, cue_end_sec, clean_text))
                        preview = clean_text[:65] + ("..." if len(clean_text) > 65 else "")
                        safe_print(f"  [{idx:02d}/{total_chunks:02d}] ✓ {preview}")
                except sr.UnknownValueError:
                    # Silence or background noise
                    pass
                except sr.RequestError as e:
                    safe_print(f"  [{idx:02d}/{total_chunks:02d}] ⚠️ রিকোয়েস্ট সমস্যা: {e}")

            try:
                if os.path.exists(chunk_file):
                    os.remove(chunk_file)
            except Exception:
                pass

        final_transcript = " ".join(full_text).strip()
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
        prompt = '\u09ac\u09be\u0982\u09b2\u09be \u09ad\u09be\u09b7\u09be\u09b0 \u09b8\u09c1\u09a8\u09bf\u09b0\u09cd\u09a6\u09bf\u09b7\u09cd\u099f \u09b2\u09bf\u09aa\u09bf\u09a8\u09cd\u09a4\u09b0 \u0995\u09b0\u09c1\u09a8\u0964'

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
