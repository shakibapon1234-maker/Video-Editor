const express = require('express');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const archiver = require('archiver');

const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_FRAMES = 500;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const SUPPORTED_EXTENSIONS = new Set(['.mp4', '.m4v', '.mov', '.mkv', '.webm', '.avi', '.flv', '.mpeg', '.mpg']);

module.exports = function registerVideoAnalysisApi(app, { ffmpegPath, DATA_DIR }) {
    const tempDir = path.join(DATA_DIR, 'temp_video_analysis');
    const sessions = new Map();
    fs.mkdirSync(tempDir, { recursive: true });

    function scheduleCleanup(session) {
        const timer = setTimeout(() => {
            fs.rmSync(session.dir, { recursive: true, force: true });
            sessions.delete(session.id);
        }, SESSION_TTL_MS);
        if (typeof timer.unref === 'function') timer.unref();
    }

    function probeDuration(filePath) {
        return new Promise((resolve, reject) => {
            cp.execFile(
                ffmpegPath,
                ['-hide_banner', '-i', filePath],
                { windowsHide: true, timeout: 20000, maxBuffer: 1024 * 1024 },
                (_error, _stdout, stderr) => {
                    const output = String(stderr || '');
                    const durationMatch = output.match(/Duration:\s*(\d+):(\d+):([\d.]+)/);
                    if (!/Stream #\d+:\d+.*?Video:/i.test(output)) {
                        reject(new Error('এই ফাইলে ভিডিও ট্র্যাক পাওয়া যায়নি।'));
                        return;
                    }
                    if (!durationMatch) {
                        reject(new Error('ভিডিওর দৈর্ঘ্য পড়া যায়নি। ফাইলটি ক্ষতিগ্রস্ত হতে পারে।'));
                        return;
                    }
                    const duration = Number(durationMatch[1]) * 3600
                        + Number(durationMatch[2]) * 60
                        + Number(durationMatch[3]);
                    if (!Number.isFinite(duration) || duration <= 0) {
                        reject(new Error('ভিডিওর দৈর্ঘ্য বৈধ নয়।'));
                        return;
                    }
                    resolve(duration);
                }
            );
        });
    }

    function extractFrames(session) {
        return new Promise((resolve, reject) => {
            const outputPattern = path.join(session.framesDir, 'frame-%05d.jpg');
            const filter = `fps=1/${session.intervalSeconds}:round=up,scale='min(1280,iw)':-2`;
            const args = [
                '-hide_banner', '-nostdin', '-y', '-i', session.inputPath,
                '-map', '0:v:0',
                '-vf', filter,
                '-fps_mode', 'vfr',
                '-frames:v', String(session.expectedFrameCount),
                '-q:v', '3',
                '-progress', 'pipe:1',
                '-nostats',
                outputPattern
            ];
            const proc = cp.spawn(ffmpegPath, args, { windowsHide: true });
            session.processes.add(proc);

            let stderr = '';
            let progressBuffer = '';
            let settled = false;
            const fail = error => {
                if (settled) return;
                settled = true;
                session.processes.delete(proc);
                reject(error);
            };

            proc.stdout.on('data', chunk => {
                progressBuffer += chunk.toString();
                const lines = progressBuffer.split(/\r?\n/);
                progressBuffer = lines.pop() || '';
                for (const line of lines) {
                    const match = /^out_time_ms=(\d+)/.exec(line);
                    if (!match) continue;
                    const seconds = Number(match[1]) / 1000000;
                    session.frameProgress = Math.max(
                        session.frameProgress || 0,
                        Math.min(100, Math.round(seconds / session.duration * 100))
                    );
                }
            });
            proc.stderr.on('data', chunk => {
                stderr = (stderr + chunk.toString()).slice(-6000);
            });
            proc.on('error', fail);
            proc.on('close', code => {
                if (settled) return;
                settled = true;
                session.processes.delete(proc);
                if (code !== 0) {
                    reject(new Error(`স্ক্রিনশট তৈরি করা যায়নি: ${stderr.trim().slice(-1200) || `FFmpeg exit code ${code}`}`));
                    return;
                }
                const frames = fs.readdirSync(session.framesDir)
                    .filter(name => /^frame-\d{5}\.jpg$/i.test(name))
                    .sort()
                    .map((name, index) => ({
                        name,
                        timeSec: Math.min(session.duration, index * session.intervalSeconds)
                    }));
                if (!frames.length) {
                    reject(new Error('ভিডিও থেকে কোনো screenshot তৈরি হয়নি।'));
                    return;
                }
                session.frameProgress = 100;
                resolve(frames);
            });
        });
    }

    function transcribeVideo(session) {
        return new Promise((resolve, reject) => {
            const runPython = (transcriptionPath) => {
                const scriptPath = path.join(__dirname, 'audio_to_text.py');
                const proc = cp.spawn('python', [
                    scriptPath,
                    transcriptionPath,
                    '--no-ui',
                    '--engine',
                    session.engine,
                    '--language',
                    session.language
                ], {
                    cwd: __dirname,
                    windowsHide: true,
                    env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
                });
                session.processes.add(proc);

                let stdout = '';
                let stderr = '';
                let timedOut = false;
                const timeoutHandle = setTimeout(() => {
                    timedOut = true;
                    try { proc.kill('SIGKILL'); } catch (_) {}
                }, 15 * 60 * 1000);
                proc.stdout.on('data', chunk => {
                    stdout = (stdout + chunk.toString()).slice(-20000);
                });
                proc.stderr.on('data', chunk => {
                    stderr = (stderr + chunk.toString()).slice(-6000);
                });
                proc.on('error', error => {
                    clearTimeout(timeoutHandle);
                    session.processes.delete(proc);
                    reject(error);
                });
                proc.on('close', code => {
                    clearTimeout(timeoutHandle);
                    session.processes.delete(proc);
                    if (timedOut) {
                        reject(new Error('সাবটাইটেল তৈরি করতে ১৫ মিনিট লিমিট শেষ হয়েছে। ভিডিওটি ছোট অংশে ভাগ করে আবার চেষ্টা করুন।'));
                        return;
                    }
                    const outputBase = transcriptionPath.replace(/\.[^/.]+$/, '');
                    const transcriptPath = `${outputBase}_audio_transcript.txt`;
                    const subtitlesPath = `${outputBase}_audio_subtitle.srt`;
                    const transcript = fs.existsSync(transcriptPath)
                        ? fs.readFileSync(transcriptPath, 'utf8')
                        : '';
                    const subtitles = fs.existsSync(subtitlesPath)
                        ? fs.readFileSync(subtitlesPath, 'utf8')
                        : '';
                    if (code !== 0 && !transcript && !subtitles) {
                        reject(new Error((stderr || stdout).trim().slice(-1200) || `Python exit code ${code}`));
                        return;
                    }
                    resolve({ transcript, subtitles });
                });
            };

            const trimStart = Math.max(0, Number(session.trimStart) || 0);
            const trimEnd = Math.max(trimStart, Number(session.trimEnd) || 0);
            if (trimEnd <= trimStart) {
                runPython(session.inputPath);
                return;
            }

            const trimmedPath = path.join(path.dirname(session.inputPath), 'trimmed-speech.wav');
            const trimDuration = trimEnd - trimStart;
            const args = [
                '-y', '-hide_banner', '-loglevel', 'error',
                '-ss', trimStart.toFixed(3),
                '-t', trimDuration.toFixed(3),
                '-i', session.inputPath,
                '-vn', '-acodec', 'pcm_s16le',
                '-ar', '16000', '-ac', '1',
                trimmedPath
            ];
            const proc = cp.spawn(ffmpegPath, args, { cwd: __dirname, windowsHide: true });
            session.processes.add(proc);
            let stderr = '';
            proc.stderr.on('data', chunk => { stderr += chunk.toString(); });
            proc.on('error', error => {
                session.processes.delete(proc);
                reject(error);
            });
            proc.on('close', code => {
                session.processes.delete(proc);
                if (code !== 0 || !fs.existsSync(trimmedPath)) {
                    reject(new Error(stderr.trim().slice(-1200) || `FFmpeg subtitle trim exit code ${code}`));
                    return;
                }
                runPython(trimmedPath);
            });
        });
    }

    // Editor Auto Subtitle: transcribe the actual uploaded video audio.  The
    // browser SpeechRecognition API only hears the microphone, not a video's
    // internal audio, which is why the previous button appeared to run but did
    // not create captions for a tutorial recording.
    app.post('/api/auto-subtitle', express.raw({ type: '*/*', limit: '2gb' }), async (req, res) => {
        if (!req.body || !req.body.length) {
            return res.status(400).json({ error: 'ভিডিও ফাইল পাওয়া যায়নি।' });
        }
        const originalName = path.basename(String(req.query.filename || 'video.mp4'));
        const ext = path.extname(originalName).toLowerCase();
        if (!SUPPORTED_EXTENSIONS.has(ext)) {
            return res.status(400).json({ error: 'সমর্থিত ভিডিও ফাইল দিন।' });
        }
        const language = ['bn', 'en'].includes(String(req.query.language)) ? String(req.query.language) : 'bn';
        const id = `subtitle_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
        const dir = path.join(tempDir, id);
        fs.mkdirSync(dir, { recursive: true });
        const inputPath = path.join(dir, `input${ext}`);
        const trimStart = Number(req.query.trimStart || 0);
        const trimEnd = Number(req.query.trimEnd || 0);
        const session = {
            inputPath,
            engine: 'google',
            language,
            trimStart: Number.isFinite(trimStart) ? trimStart : 0,
            trimEnd: Number.isFinite(trimEnd) ? trimEnd : 0,
            processes: new Set()
        };
        try {
            fs.writeFileSync(inputPath, req.body);
            let transcription;
            try {
                transcription = await transcribeVideo(session);
            } catch (error) {
                // Google Speech can be temporarily unavailable; retain a local
                // fallback rather than returning an empty subtitle result.
                session.engine = 'whisper';
                transcription = await transcribeVideo(session);
            }
            if (!transcription.transcript && !transcription.subtitles) {
                throw new Error('কোনো বক্তব্য শনাক্ত হয়নি। ভিডিওর অডিও আছে কি না পরীক্ষা করুন।');
            }
            res.json({ transcript: transcription.transcript, subtitles: transcription.subtitles, language });
        } catch (error) {
            res.status(500).json({ error: error && error.message ? error.message : String(error) });
        } finally {
            for (const proc of session.processes) { try { proc.kill(); } catch (_) {} }
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    function createArchive(session, frames) {
        const archivePath = path.join(session.dir, 'video-analysis.zip');
        const output = fs.createWriteStream(archivePath);
        const archive = archiver('zip', { zlib: { level: 1 } });
        const manifest = {
            source: session.originalName,
            durationSeconds: session.duration,
            screenshotIntervalSeconds: session.intervalSeconds,
            transcriptionEngine: session.engine,
            transcriptionLanguage: session.language,
            frames: frames.map(frame => ({ file: `screenshots/${frame.name}`, timeSeconds: frame.timeSec }))
        };

        return new Promise((resolve, reject) => {
            output.on('close', () => resolve(archivePath));
            output.on('error', reject);
            archive.on('error', reject);
            archive.pipe(output);
            archive.file(session.transcriptPath, { name: 'transcript.txt' });
            if (fs.existsSync(session.subtitlesPath)) {
                archive.file(session.subtitlesPath, { name: 'subtitles.srt' });
            }
            if (session.transcriptionError) {
                archive.append(`${session.transcriptionError}\n`, { name: 'transcription-error.txt' });
            }
            archive.append(`${JSON.stringify(manifest, null, 2)}\n`, { name: 'analysis.json' });
            archive.directory(session.framesDir, 'screenshots');
            archive.finalize();
        });
    }

    async function processAnalysis(session) {
        try {
            session.stage = 'ভিডিওর দৈর্ঘ্য ও screenshot সংখ্যা যাচাই হচ্ছে';
            session.duration = await probeDuration(session.inputPath);
            session.expectedFrameCount = Math.ceil(session.duration / session.intervalSeconds);
            if (session.expectedFrameCount > MAX_FRAMES) {
                throw new Error(`এই ব্যবধানে ${session.expectedFrameCount}টি screenshot লাগবে। সর্বোচ্চ ${MAX_FRAMES}টি রাখা যায়; interval বাড়ান।`);
            }
            fs.mkdirSync(session.framesDir, { recursive: true });
            session.stage = 'স্ক্রিনশট ও transcript তৈরি হচ্ছে';

            const [frameResult, transcriptResult] = await Promise.allSettled([
                extractFrames(session),
                transcribeVideo(session)
            ]);
            if (frameResult.status === 'rejected') throw frameResult.reason;

            const frames = frameResult.value;
            const transcription = transcriptResult.status === 'fulfilled'
                ? transcriptResult.value
                : { transcript: '', subtitles: '' };
            if (transcriptResult.status === 'rejected') {
                session.transcriptionError = transcriptResult.reason && transcriptResult.reason.message
                    ? transcriptResult.reason.message
                    : String(transcriptResult.reason);
            }

            session.frames = frames;
            session.transcript = transcription.transcript;
            session.subtitles = transcription.subtitles;
            session.warning = session.transcriptionError
                || (!session.transcript ? 'কোনো বক্তব্য শনাক্ত হয়নি; screenshot পাওয়া গেছে।' : '');
            session.transcriptPath = path.join(session.dir, 'transcript.txt');
            session.subtitlesPath = path.join(session.dir, 'subtitles.srt');
            fs.writeFileSync(session.transcriptPath, session.transcript, 'utf8');
            fs.writeFileSync(session.subtitlesPath, session.subtitles, 'utf8');
            session.stage = 'ডাউনলোড প্যাকেজ তৈরি হচ্ছে';
            session.archivePath = await createArchive(session, frames);
            fs.rmSync(session.inputPath, { force: true });
            session.status = 'done';
            session.percent = 100;
            session.stage = 'বিশ্লেষণ সম্পন্ন';
        } catch (error) {
            session.status = 'error';
            session.stage = error && error.message ? error.message : String(error);
            for (const proc of session.processes) proc.kill();
            session.processes.clear();
            fs.rmSync(session.dir, { recursive: true, force: true });
            console.error('[VideoAnalysis] Processing failed:', session.stage);
        }
        scheduleCleanup(session);
    }

    app.post('/api/video-analysis', (req, res) => {
        const originalName = path.basename(String(req.query.filename || 'video.mp4'));
        const ext = path.extname(originalName).toLowerCase();
        if (!SUPPORTED_EXTENSIONS.has(ext)) {
            return res.status(400).json({ error: 'MP4, MOV, MKV, WEBM, AVI বা FLV ভিডিও ফাইল দিন।' });
        }
        const intervalSeconds = Number(req.query.intervalSeconds || 30);
        if (!Number.isInteger(intervalSeconds) || intervalSeconds < 5 || intervalSeconds > 3600) {
            return res.status(400).json({ error: 'Screenshot interval ৫ থেকে ৩৬০০ সেকেন্ডের মধ্যে দিন।' });
        }
        const engine = String(req.query.engine || 'google');
        if (!['whisper', 'google'].includes(engine)) {
            return res.status(400).json({ error: 'Transcription engine নির্বাচনটি বৈধ নয়।' });
        }
        const language = String(req.query.language || 'bn');
        if (!['auto', 'bn', 'en'].includes(language)) {
            return res.status(400).json({ error: 'ভাষা হিসেবে বাংলা, English বা auto বেছে নিন।' });
        }
        if (engine === 'google' && language === 'auto') {
            return res.status(400).json({ error: 'Google Speech-এর জন্য বাংলা বা English বেছে নিন; auto ভাষা শনাক্ত করতে Offline Whisper ব্যবহার করুন।' });
        }

        const id = `va_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
        const dir = path.join(tempDir, id);
        fs.mkdirSync(dir, { recursive: true });
        const session = {
            id,
            dir,
            originalName,
            intervalSeconds,
            engine,
            language,
            inputPath: path.join(dir, `input${ext}`),
            framesDir: path.join(dir, 'screenshots'),
            status: 'uploading',
            stage: 'ভিডিও আপলোড হচ্ছে',
            percent: 0,
            frameProgress: 0,
            processes: new Set(),
            frames: []
        };
        sessions.set(id, session);

        const output = fs.createWriteStream(session.inputPath);
        let receivedBytes = 0;
        let uploadFailed = false;
        const failUpload = (error, statusCode = 500) => {
            if (uploadFailed) return;
            uploadFailed = true;
            output.destroy();
            fs.rmSync(dir, { recursive: true, force: true });
            sessions.delete(id);
            if (!res.headersSent && !res.destroyed) {
                res.status(statusCode).json({ error: error && error.message ? error.message : String(error) });
            }
        };

        req.on('data', chunk => {
            receivedBytes += chunk.length;
            if (receivedBytes > MAX_UPLOAD_BYTES) {
                req.unpipe(output);
                failUpload(new Error('ভিডিও ফাইল ২ GB-এর বেশি হতে পারবে না।'), 413);
                req.resume();
            }
        });
        req.on('aborted', () => failUpload(new Error('ভিডিও আপলোড বাতিল হয়েছে।'), 400));
        req.on('error', error => failUpload(error));
        output.on('error', error => failUpload(error));
        output.on('finish', () => {
            if (uploadFailed) return;
            if (!receivedBytes) {
                failUpload(new Error('কোনো ভিডিও ডেটা পাওয়া যায়নি।'), 400);
                return;
            }
            session.status = 'processing';
            session.stage = 'ভিডিও যাচাই হচ্ছে';
            res.status(202).json({ sessionId: id });
            processAnalysis(session);
        });
        req.pipe(output);
    });

    app.get('/api/video-analysis/:id', (req, res) => {
        const session = sessions.get(req.params.id);
        if (!session) return res.status(404).json({ error: 'এই বিশ্লেষণ সেশনটি পাওয়া যায়নি বা মেয়াদ শেষ হয়েছে।' });
        const response = {
            status: session.status,
            stage: session.stage,
            percent: session.percent,
            frameProgress: session.frameProgress,
            duration: session.duration || null,
            expectedFrameCount: session.expectedFrameCount || null
        };
        if (session.status === 'done') {
            response.frames = session.frames.map((frame, index) => ({
                ...frame,
                url: `/api/video-analysis/${session.id}/frames/${index}`
            }));
            response.transcript = session.transcript;
            response.subtitles = session.subtitles;
            response.warning = session.warning;
            response.downloadUrl = `/api/video-analysis/${session.id}/download`;
        }
        if (session.status === 'error') response.error = session.stage;
        res.json(response);
    });

    app.get('/api/video-analysis/:id/frames/:index', (req, res) => {
        const session = sessions.get(req.params.id);
        const index = Number(req.params.index);
        if (!session || session.status !== 'done' || !Number.isInteger(index) || !session.frames[index]) {
            return res.status(404).json({ error: 'Screenshot পাওয়া যায়নি।' });
        }
        res.sendFile(path.join(session.framesDir, session.frames[index].name), {
            headers: { 'Cache-Control': 'private, max-age=3600' }
        });
    });

    app.get('/api/video-analysis/:id/download', (req, res) => {
        const session = sessions.get(req.params.id);
        if (!session || session.status !== 'done' || !session.archivePath || !fs.existsSync(session.archivePath)) {
            return res.status(404).json({ error: 'ডাউনলোড প্যাকেজ পাওয়া যায়নি।' });
        }
        const baseName = path.basename(session.originalName, path.extname(session.originalName))
            .replace(/[^\w.-]+/g, '_')
            .slice(0, 80) || 'video';
        res.download(session.archivePath, `${baseName}_analysis.zip`);
    });
};
