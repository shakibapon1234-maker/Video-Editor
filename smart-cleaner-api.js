'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');
const cp = require('child_process');

/**
 * Studio Flow — Smart Tutorial Cleaner API
 * Fast low-RAM FFmpeg silence + isolated filler-blip scanner,
 * optional local Whisper transcript/filler word scan,
 * HTTP Range preview streaming, and batch-concat lossless-sync exporter.
 */
module.exports = function registerSmartCleanerApi(app, { ffmpegPath, DATA_DIR, OUTPUT_DIR }) {
    const TEMP_ROOT = path.join(DATA_DIR, 'temp_smart_cleaner');
    if (!fs.existsSync(TEMP_ROOT)) fs.mkdirSync(TEMP_ROOT, { recursive: true });

    const sessions = new Map();

    // Auto-cleanup stale sessions older than 4 hours
    setInterval(() => {
        const cutoff = Date.now() - 4 * 60 * 60 * 1000;
        for (const [id, sess] of sessions.entries()) {
            const busy = (sess.exportJob && sess.exportJob.status === 'running') ||
                         (sess.aiJob && sess.aiJob.status === 'running') ||
                         (sess.contextJob && sess.contextJob.status === 'running');
            if (!busy && sess.lastActive < cutoff) {
                cleanupSession(id);
            }
        }
    }, 30 * 60 * 1000).unref();

    function cleanupDir(dir) {
        if (!dir) return;
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    }

    function cleanupSession(id) {
        const sess = sessions.get(id);
        if (!sess) return;
        try { if (sess.exportJob && sess.exportJob.proc) sess.exportJob.proc.kill('SIGKILL'); } catch (_) {}
        try { if (sess.aiJob && sess.aiJob.proc) sess.aiJob.proc.kill('SIGKILL'); } catch (_) {}
        try { if (sess.contextJob && sess.contextJob.proc) sess.contextJob.proc.kill('SIGKILL'); } catch (_) {}
        cleanupDir(sess.tempDir);
        sessions.delete(id);
    }

    function getSession(req, res) {
        const id = String(req.query.session || (req.body && req.body.sessionId) || '');
        const sess = sessions.get(id);
        if (!sess) {
            res.status(400).json({ error: 'সেশন শেষ হয়ে গেছে। অনুগ্রহ করে ফাইলটি আবার সিলেক্ট করুন।' });
            return null;
        }
        sess.lastActive = Date.now();
        return sess;
    }

    function clampNum(val, min, max, fallback) {
        const n = Number(val);
        return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
    }

    function runFfmpegCapture(args) {
        return new Promise((resolve, reject) => {
            const proc = cp.spawn(ffmpegPath, args, { windowsHide: true });
            let stdout = '';
            let stderr = '';
            proc.stdout.on('data', d => { stdout += d.toString(); });
            proc.stderr.on('data', d => { stderr += d.toString(); });
            proc.on('error', reject);
            proc.on('close', code => resolve({ code, stdout, stderr }));
        });
    }

    function parseMediaInfo(stderr) {
        let duration = 0;
        let startTime = 0;
        const durMatch = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)(?:,\s*start:\s*([-0-9.]+))?/);
        if (durMatch) {
            duration = Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3]);
            if (durMatch[4] !== undefined) {
                const parsedStart = Number(durMatch[4]);
                if (Number.isFinite(parsedStart) && parsedStart >= 0) startTime = parsedStart;
            }
        }
        const hasVideo = /Stream\s+#\d+:\d+.*Video:/i.test(stderr) && !/Video:\s*(?:mjpeg|png|webp|bmp)/i.test(stderr);
        const hasAudio = /Stream\s+#\d+:\d+.*Audio:/i.test(stderr);
        let fps = 30;
        const fpsMatch = stderr.match(/(\d+(?:\.\d+)?)\s*fps/);
        if (fpsMatch) {
            const parsedFps = Number(fpsMatch[1]);
            if (parsedFps >= 10 && parsedFps <= 120) fps = parsedFps;
        }
        return { duration, startTime, hasVideo, hasAudio, fps };
    }

    /**
     * Parses FFmpeg silencedetect output and derives:
     * 1) Long silent gaps (with safety padding kept around real speech)
     * 2) Short isolated sound islands ("ও / আ / উম / ক্লিক" hesitation blips)
     *    that sit between two silence gaps.
     */
    function analyzeSilencedetect(stderr, totalDuration, opts) {
        const rawSilences = [];
        let pendingStart = null;

        for (const line of stderr.split(/\r?\n/)) {
            const mStart = line.match(/silence_start:\s*([0-9.eE+-]+)/);
            if (mStart) {
                pendingStart = Math.max(0, Number(mStart[1]) || 0);
                continue;
            }
            const mEnd = line.match(/silence_end:\s*([0-9.eE+-]+)\s*\|\s*silence_duration:\s*([0-9.eE+-]+)/);
            if (mEnd) {
                const end = Math.min(totalDuration || Number(mEnd[1]), Number(mEnd[1]) || 0);
                const dur = Number(mEnd[2]) || 0;
                const start = pendingStart !== null ? pendingStart : Math.max(0, end - dur);
                if (end > start) {
                    rawSilences.push({ start, end, duration: end - start });
                }
                pendingStart = null;
            }
        }
        if (pendingStart !== null && totalDuration > pendingStart) {
            rawSilences.push({
                start: pendingStart,
                end: totalDuration,
                duration: totalDuration - pendingStart
            });
        }

        rawSilences.sort((a, b) => a.start - b.start);

        // Merge any nearly-touching silences (< 0.03s)
        const silences = [];
        for (const s of rawSilences) {
            if (silences.length && s.start <= silences[silences.length - 1].end + 0.03) {
                const prev = silences[silences.length - 1];
                prev.end = Math.max(prev.end, s.end);
                prev.duration = prev.end - prev.start;
            } else {
                silences.push({ ...s });
            }
        }

        const padding = opts.paddingSec;
        const minSilence = opts.minSilenceSec;
        const maxFillerDur = opts.maxFillerDurSec;
        const minGapAround = opts.minGapAroundFillerSec;

        const silenceItems = [];
        const fillerItems = [];
        let nextId = 1;

        // 1. Long silence gaps
        for (const s of silences) {
            if (s.duration < minSilence) continue;
            const atStart = s.start <= 0.05;
            const atEnd = totalDuration > 0 && s.end >= totalDuration - 0.05;
            const cutStart = atStart ? 0 : s.start + padding;
            const cutEnd = atEnd ? totalDuration : s.end - padding;
            if (cutEnd - cutStart < 0.12) continue;

            silenceItems.push({
                id: `sil_${nextId++}`,
                type: 'silence',
                rawStart: Number(s.start.toFixed(3)),
                rawEnd: Number(s.end.toFixed(3)),
                start: Number(cutStart.toFixed(3)),
                end: Number(cutEnd.toFixed(3)),
                duration: Number((cutEnd - cutStart).toFixed(3)),
                rawDuration: Number(s.duration.toFixed(3)),
                label: 'নীরব গ্যাপ',
                checked: true
            });
        }

        // 2. Isolated short sound islands between silences ("ও / আ / উম / নিঃশ্বাস")
        if (opts.detectFillers && silences.length > 0) {
            for (let i = 0; i < silences.length - 1; i++) {
                const leftSil = silences[i];
                const rightSil = silences[i + 1];
                const islandStart = leftSil.end;
                const islandEnd = rightSil.start;
                const islandDur = islandEnd - islandStart;

                if (islandDur >= 0.05 && islandDur <= maxFillerDur &&
                    leftSil.duration >= minGapAround &&
                    rightSil.duration >= minGapAround) {
                    // Cut from slightly inside left silence to slightly inside right silence
                    // so when removed, it merges seamlessly with the surrounding trimmed gap.
                    const cutStart = Math.max(0, islandStart - 0.04);
                    const cutEnd = Math.min(totalDuration || islandEnd + 0.04, islandEnd + 0.04);
                    fillerItems.push({
                        id: `fil_${nextId++}`,
                        type: 'filler',
                        rawStart: Number(islandStart.toFixed(3)),
                        rawEnd: Number(islandEnd.toFixed(3)),
                        start: Number(cutStart.toFixed(3)),
                        end: Number(cutEnd.toFixed(3)),
                        duration: Number((cutEnd - cutStart).toFixed(3)),
                        rawDuration: Number(islandDur.toFixed(3)),
                        gapBefore: Number(leftSil.duration.toFixed(2)),
                        gapAfter: Number(rightSil.duration.toFixed(2)),
                        label: 'ছোট শব্দ ("ও / আ" হতে পারে — শুনে নিশ্চিত হয়ে টিক দিন)',
                        checked: false
                    });
                }
            }
        }

        return { silenceItems, fillerItems };
    }

    function mergeIntervals(intervals) {
        if (!intervals.length) return [];
        const sorted = intervals
            .map(x => ({ start: Number(x.start) || 0, end: Number(x.end) || 0 }))
            .filter(x => x.end > x.start + 0.04)
            .sort((a, b) => a.start - b.start);
        if (!sorted.length) return [];

        const merged = [sorted[0]];
        for (let i = 1; i < sorted.length; i++) {
            const cur = sorted[i];
            const prev = merged[merged.length - 1];
            // Merge overlapping or tiny < 0.14s slivers between cuts
            if (cur.start <= prev.end + 0.14) {
                prev.end = Math.max(prev.end, cur.end);
            } else {
                merged.push(cur);
            }
        }
        return merged;
    }

    function invertToKeepSegments(cuts, totalDuration) {
        const mergedCuts = mergeIntervals(cuts);
        const keeps = [];
        let cursor = 0;

        for (const cut of mergedCuts) {
            if (cut.start > cursor + 0.14) {
                keeps.push({ start: cursor, end: cut.start });
            }
            cursor = Math.max(cursor, cut.end);
        }
        if (totalDuration > cursor + 0.14) {
            keeps.push({ start: cursor, end: totalDuration });
        }
        return { mergedCuts, keeps };
    }

    function buildAudioEnhancementFilters(opts) {
        const filters = [];
        if (opts.noiseReduce) {
            filters.push('afftdn=nr=12:nf=-45');
        }
        if (opts.voiceClarity) {
            filters.push('highpass=f=80,equalizer=f=250:t=q:w=1:g=-3,equalizer=f=3000:t=q:w=1:g=3');
        }
        return filters;
    }

    function extractFfmpegError(stderr) {
        try {
            fs.writeFileSync(path.join(DATA_DIR, 'ffmpeg_smart_cleaner_error.log'), stderr, 'utf8');
        } catch (_) {}
        const lines = stderr.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        const errLines = lines.filter(l =>
            !l.startsWith('[libx264') &&
            !l.startsWith('[aac') &&
            !l.startsWith('frame=') &&
            /error|invalid|failed|cannot|unable|no such|too many|not divisible|permission|space|mismatch|broken/i.test(l)
        );
        if (errLines.length) return errLines.slice(-4).join(' | ');
        return lines.slice(-6).join(' | ');
    }

    function runBatchFfmpeg(args, job) {
        return new Promise((resolve, reject) => {
            const proc = cp.spawn(ffmpegPath, args, { windowsHide: true });
            job.proc = proc;
            let stderr = '';
            proc.stderr.on('data', d => {
                stderr += d.toString();
                if (stderr.length > 24000) stderr = stderr.slice(-24000);
            });
            proc.on('error', err => {
                job.proc = null;
                reject(err);
            });
            proc.on('close', code => {
                job.proc = null;
                if (job.status === 'cancelled') return reject(new Error('CANCELLED'));
                if (code === 0) resolve();
                else reject(new Error(extractFfmpegError(stderr) || `FFmpeg exited with code ${code}`));
            });
        });
    }

    // 1. Init session
    app.post('/api/smart-cleaner/init', (_req, res) => {
        try {
            const sessionId = `sc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
            const tempDir = path.join(TEMP_ROOT, sessionId);
            fs.mkdirSync(tempDir, { recursive: true });
            sessions.set(sessionId, {
                id: sessionId,
                tempDir,
                inputPath: null,
                isLocalDirect: false,
                originalName: 'video.mp4',
                mediaInfo: null,
                aiJob: null,
                contextJob: null,
                exportJob: null,
                lastActive: Date.now()
            });
            res.json({ sessionId });
        } catch (err) {
            res.status(500).json({ error: String(err.message || err) });
        }
    });

    // 2A. Use local file directly (Electron / desktop zero-copy mode)
    app.post('/api/smart-cleaner/use-local', express.json({ limit: '1mb' }), (req, res) => {
        const sess = getSession(req, res);
        if (!sess) return;
        const { filePath, filename } = req.body || {};
        if (!filePath || !fs.existsSync(filePath)) {
            return res.status(400).json({ error: 'লোকাল ফাইলটি ডিস্কে পাওয়া যায়নি।' });
        }
        sess.inputPath = filePath;
        sess.isLocalDirect = true;
        sess.originalName = filename || path.basename(filePath);
        res.json({ ok: true, filename: sess.originalName, mode: 'local-direct' });
    });

    // 2B. Stream upload (Browser mode)
    app.post('/api/smart-cleaner/upload', (req, res) => {
        const sess = getSession(req, res);
        if (!sess) return;
        const originalName = decodeURIComponent(req.query.filename || 'video.mp4');
        const ext = (path.extname(originalName) || '.mp4').replace(/[^.\w]/g, '').slice(0, 10) || '.mp4';
        const inputPath = path.join(sess.tempDir, `input${ext}`);
        const out = fs.createWriteStream(inputPath);
        let failed = false;
        const fail = err => {
            if (failed) return;
            failed = true;
            try { out.destroy(); } catch (_) {}
            if (!res.headersSent) res.status(500).json({ error: String(err.message || err) });
        };
        req.on('error', fail);
        out.on('error', fail);
        out.on('finish', () => {
            if (!failed) {
                sess.inputPath = inputPath;
                sess.isLocalDirect = false;
                sess.originalName = originalName;
                res.json({ ok: true, bytes: out.bytesWritten, mode: 'uploaded' });
            }
        });
        req.pipe(out);
    });

    // 3. Stream media with Range support for instant seeking during preview
    app.get('/api/smart-cleaner/media', (req, res) => {
        const sess = getSession(req, res);
        if (!sess) return;
        if (!sess.inputPath || !fs.existsSync(sess.inputPath)) {
            return res.status(404).json({ error: 'মিডিয়া ফাইল পাওয়া যায়নি।' });
        }
        res.sendFile(path.resolve(sess.inputPath));
    });

    // 4. Fast low-RAM FFmpeg scan (silences + isolated filler blips)
    app.post('/api/smart-cleaner/scan', express.json({ limit: '1mb' }), async (req, res) => {
        const sess = getSession(req, res);
        if (!sess) return;
        if (!sess.inputPath || !fs.existsSync(sess.inputPath)) {
            return res.status(400).json({ error: 'আগে একটি ভিডিও বা অডিও ফাইল নির্বাচন করুন।' });
        }

        const body = req.body || {};
        const thresholdDb = clampNum(body.thresholdDb, -60, -15, -40);
        const minSilenceSec = clampNum(body.minSilenceSec, 0.25, 5.0, 0.75);
        const paddingSec = clampNum(body.paddingSec, 0.0, 0.5, 0.20);
        const detectFillers = body.detectFillers !== false;
        const maxFillerDurSec = clampNum(body.maxFillerDurSec, 0.25, 1.5, 0.75);
        const minGapAroundFillerSec = clampNum(body.minGapAroundFillerSec, 0.12, 1.5, 0.22);

        // Scan at fine granularity (<= 0.18s) so isolated short filler blips can be spotted cleanly
        const scanMin = Math.min(0.18, minGapAroundFillerSec);

        try {
            const { stderr } = await runFfmpegCapture([
                '-hide_banner',
                '-i', sess.inputPath,
                '-vn',
                '-af', `silencedetect=noise=${thresholdDb}dB:d=${scanMin}`,
                '-f', 'null',
                '-'
            ]);

            const info = parseMediaInfo(stderr);
            if (!info.hasAudio) {
                return res.status(400).json({ error: 'এই ফাইলে কোনো অডিও ট্র্যাক পাওয়া যায়নি।' });
            }
            if (!info.duration || info.duration <= 0) {
                return res.status(400).json({ error: 'ফাইলের সময়কাল নির্ণয় করা যায়নি।' });
            }

            sess.mediaInfo = info;
            const result = analyzeSilencedetect(stderr, info.duration, {
                minSilenceSec,
                paddingSec,
                detectFillers,
                maxFillerDurSec,
                minGapAroundFillerSec
            });

            res.json({
                ok: true,
                duration: Number(info.duration.toFixed(3)),
                hasVideo: info.hasVideo,
                hasAudio: info.hasAudio,
                fps: info.fps,
                silences: result.silenceItems,
                fillers: result.fillerItems
            });
        } catch (err) {
            console.error('[smart-cleaner/scan] error:', err);
            res.status(500).json({ error: 'অডিও স্ক্যান করতে সমস্যা হয়েছে: ' + String(err.message || err) });
        }
    });

    // 5. Optional local Whisper AI scan for transcript + spoken filler words
    app.post('/api/smart-cleaner/ai-scan', express.json({ limit: '1mb' }), (req, res) => {
        const sess = getSession(req, res);
        if (!sess) return;
        if (!sess.inputPath || !fs.existsSync(sess.inputPath)) {
            return res.status(400).json({ error: 'আগে একটি ফাইল নির্বাচন করুন।' });
        }
        if (sess.aiJob && sess.aiJob.status === 'running') {
            return res.status(409).json({ error: 'AI স্ক্যান ইতিমধ্যে চলছে।' });
        }

        const body = req.body || {};
        const modelName = ['tiny', 'base', 'small'].includes(body.model) ? body.model : 'base';
        const language = typeof body.language === 'string' && body.language !== 'auto' ? body.language : '';
        const scriptPath = path.join(__dirname, 'smart_cleaner_ai.py');

        if (!fs.existsSync(scriptPath)) {
            return res.status(500).json({ error: 'smart_cleaner_ai.py পাওয়া যায়নি।' });
        }

        const job = {
            status: 'running',
            percent: 5,
            message: 'AI মডেল ও অডিও প্রস্তুত হচ্ছে...',
            transcript: [],
            fillerWords: [],
            error: null,
            proc: null
        };
        sess.aiJob = job;

        const args = [scriptPath, sess.inputPath, '--model', modelName, '--ffmpeg', ffmpegPath];
        if (language) args.push('--language', language);

        const proc = cp.spawn('python', args, {
            cwd: __dirname,
            windowsHide: true,
            env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
        });
        job.proc = proc;

        let buffer = '';
        let stderrText = '';

        proc.stdout.on('data', chunk => {
            buffer += chunk.toString();
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop();
            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed.startsWith('{')) continue;
                try {
                    const msg = JSON.parse(trimmed);
                    if (msg.type === 'progress') {
                        job.percent = clampNum(msg.percent, 0, 99, job.percent);
                        if (msg.message) job.message = msg.message;
                    } else if (msg.type === 'result') {
                        job.transcript = Array.isArray(msg.segments) ? msg.segments : [];
                        job.fillerWords = Array.isArray(msg.fillers) ? msg.fillers : [];
                    } else if (msg.type === 'error') {
                        job.error = msg.message || 'AI error';
                    }
                } catch (_) {}
            }
        });

        proc.stderr.on('data', d => {
            stderrText += d.toString();
            if (stderrText.length > 4000) stderrText = stderrText.slice(-4000);
        });

        proc.on('close', code => {
            job.proc = null;
            if (job.status === 'cancelled') return;
            if (code === 0 && !job.error) {
                job.status = 'done';
                job.percent = 100;
                job.message = 'AI স্ক্যান সম্পন্ন হয়েছে!';
            } else {
                job.status = 'error';
                job.error = job.error || stderrText.slice(-400) || 'AI ট্রান্সক্রিপ্ট স্ক্যান ব্যর্থ হয়েছে।';
            }
        });

        res.json({ ok: true });
    });

    app.get('/api/smart-cleaner/ai-status', (req, res) => {
        const sess = getSession(req, res);
        if (!sess) return;
        const job = sess.aiJob;
        if (!job) return res.json({ status: 'idle', percent: 0 });
        res.json({
            status: job.status,
            percent: job.percent,
            message: job.message,
            transcript: job.status === 'done' ? job.transcript : [],
            fillerWords: job.status === 'done' ? job.fillerWords : [],
            error: job.error
        });
    });

    app.post('/api/smart-cleaner/ai-cancel', (req, res) => {
        const sess = getSession(req, res);
        if (!sess) return;
        if (sess.aiJob) {
            sess.aiJob.status = 'cancelled';
            if (sess.aiJob.proc) {
                try { sess.aiJob.proc.kill('SIGKILL'); } catch (_) {}
            }
        }
        res.json({ ok: true });
    });

    // 5B. Targeted Context Transcription around flagged cut items
    app.post('/api/smart-cleaner/context-scan', express.json({ limit: '5mb' }), (req, res) => {
        const sess = getSession(req, res);
        if (!sess) return;
        if (!sess.inputPath || !fs.existsSync(sess.inputPath)) {
            return res.status(400).json({ error: 'আগে একটি ফাইল নির্বাচন করুন।' });
        }
        if (sess.contextJob && sess.contextJob.status === 'running') {
            return res.status(409).json({ error: 'কনটেক্সট যাচাই ইতিমধ্যে চলছে।' });
        }

        const body = req.body || {};
        const items = Array.isArray(body.items) ? body.items : [];
        if (!items.length) {
            return res.status(400).json({ error: 'যাচাই করার মতো কোনো আইটেম নেই।' });
        }

        const modelName = ['tiny', 'base', 'small'].includes(body.model) ? body.model : 'base';
        const language = typeof body.language === 'string' && body.language !== 'auto' ? body.language : '';
        const scriptPath = path.join(__dirname, 'smart_cleaner_context.py');
        if (!fs.existsSync(scriptPath)) {
            return res.status(500).json({ error: 'smart_cleaner_context.py পাওয়া যায়নি।' });
        }

        const itemsPath = path.join(sess.tempDir, `ctx_items_${Date.now()}.json`);
        fs.writeFileSync(itemsPath, JSON.stringify(items), 'utf8');

        const job = {
            status: 'running',
            percent: 5,
            message: 'আগে-পরের কথা যাচাই শুরু হচ্ছে...',
            contexts: {},
            error: null,
            proc: null
        };
        sess.contextJob = job;

        const args = [scriptPath, sess.inputPath, itemsPath, '--model', modelName, '--ffmpeg', ffmpegPath];
        if (language) args.push('--language', language);

        const proc = cp.spawn('python', args, {
            cwd: __dirname,
            windowsHide: true,
            env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
        });
        job.proc = proc;

        let buffer = '';
        let stderrText = '';

        proc.stdout.on('data', chunk => {
            buffer += chunk.toString();
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop();
            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed.startsWith('{')) continue;
                try {
                    const msg = JSON.parse(trimmed);
                    if (msg.type === 'progress') {
                        job.percent = clampNum(msg.percent, 0, 99, job.percent);
                        if (msg.message) job.message = msg.message;
                    } else if (msg.type === 'item' && msg.id) {
                        job.contexts[msg.id] = {
                            beforeText: msg.beforeText || '',
                            insideText: msg.insideText || '',
                            afterText: msg.afterText || '',
                            likelySpeech: !!msg.likelySpeech
                        };
                    } else if (msg.type === 'error') {
                        job.error = msg.message || 'Context scan error';
                    }
                } catch (_) {}
            }
        });

        proc.stderr.on('data', d => {
            stderrText += d.toString();
            if (stderrText.length > 4000) stderrText = stderrText.slice(-4000);
        });

        proc.on('close', code => {
            job.proc = null;
            try { fs.unlinkSync(itemsPath); } catch (_) {}
            if (job.status === 'cancelled') return;
            if (code === 0 && !job.error) {
                job.status = 'done';
                job.percent = 100;
                job.message = 'সব আইটেমের কথা যাচাই সম্পন্ন!';
            } else {
                job.status = 'error';
                job.error = job.error || stderrText.slice(-400) || 'কনটেক্সট যাচাই ব্যর্থ হয়েছে।';
            }
        });

        res.json({ ok: true });
    });

    app.get('/api/smart-cleaner/context-status', (req, res) => {
        const sess = getSession(req, res);
        if (!sess) return;
        const job = sess.contextJob;
        if (!job) return res.json({ status: 'idle', percent: 0, contexts: {} });
        res.json({
            status: job.status,
            percent: job.percent,
            message: job.message,
            contexts: job.contexts,
            error: job.error
        });
    });

    app.post('/api/smart-cleaner/context-cancel', (req, res) => {
        const sess = getSession(req, res);
        if (!sess) return;
        if (sess.contextJob) {
            sess.contextJob.status = 'cancelled';
            if (sess.contextJob.proc) {
                try { sess.contextJob.proc.kill('SIGKILL'); } catch (_) {}
            }
        }
        res.json({ ok: true });
    });

    // 6. Low-RAM Batch-Concat Exporter (Video+Audio or Audio-only)
    app.post('/api/smart-cleaner/export', express.json({ limit: '5mb' }), async (req, res) => {
        const sess = getSession(req, res);
        if (!sess) return;
        if (!sess.inputPath || !fs.existsSync(sess.inputPath)) {
            return res.status(400).json({ error: 'ইনপুট ফাইল পাওয়া যায়নি।' });
        }
        if (sess.exportJob && sess.exportJob.status === 'running') {
            return res.status(409).json({ error: 'ইতিমধ্যে একটি এক্সপোর্ট চলছে।' });
        }

        const body = req.body || {};
        const rawCuts = Array.isArray(body.cuts) ? body.cuts : [];
        let info = sess.mediaInfo;
        if (!info) {
            const probe = await runFfmpegCapture(['-hide_banner', '-i', sess.inputPath]);
            info = parseMediaInfo(probe.stderr);
            sess.mediaInfo = info;
        }

        const totalDuration = info.duration;
        const { mergedCuts, keeps } = invertToKeepSegments(rawCuts, totalDuration);
        if (!keeps.length) {
            return res.status(400).json({ error: 'সব অংশ বাদ দিলে ভিডিওতে আর কিছু অবশিষ্ট থাকে না!' });
        }

        const outputFormat = ['same', 'mp4', 'mp3', 'wav'].includes(body.outputFormat) ? body.outputFormat : 'same';
        const isAudioExport = !info.hasVideo || outputFormat === 'mp3' || outputFormat === 'wav';
        const srcExt = path.extname(sess.originalName).replace(/[^.\w]/g, '') || '.mp4';
        const outExt = isAudioExport
            ? (outputFormat === 'wav' ? '.wav' : outputFormat === 'mp3' ? '.mp3' : (['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.opus'].includes(srcExt.toLowerCase()) ? srcExt : '.mp3'))
            : '.mp4';

        const base = (path.basename(sess.originalName, path.extname(sess.originalName)) || 'tutorial')
            .replace(/[\\/:*?"<>|\r\n]/g, '_')
            .slice(0, 75);

        let finalPath = path.join(OUTPUT_DIR, `${base}_cleaned${outExt}`);
        for (let n = 1; fs.existsSync(finalPath); n++) {
            finalPath = path.join(OUTPUT_DIR, `${base}_cleaned_${n}${outExt}`);
        }

        const job = {
            status: 'running',
            percent: 2,
            message: `${keeps.length}টি অংশ একত্রিত করার প্রস্তুতি চলছে...`,
            downloadUrl: null,
            filename: path.basename(finalPath),
            stats: {
                originalDuration: Number(totalDuration.toFixed(2)),
                newDuration: Number(keeps.reduce((s, k) => s + (k.end - k.start), 0).toFixed(2)),
                cutsApplied: mergedCuts.length,
                keptSegments: keeps.length
            },
            error: null,
            proc: null
        };
        sess.exportJob = job;

        res.json({ ok: true });

        // Run export asynchronously
        const batchDir = path.join(sess.tempDir, `export_${Date.now()}`);
        fs.mkdirSync(batchDir, { recursive: true });

        (async () => {
            try {
                const audioEnhance = buildAudioEnhancementFilters({
                    noiseReduce: !!body.noiseReduce,
                    voiceClarity: !!body.voiceClarity
                });
                const normalize = !!body.normalize;
                const BATCH_SIZE = isAudioExport ? 20 : 6;
                const batchFiles = [];
                const totalBatches = Math.ceil(keeps.length / BATCH_SIZE);
                const targetFps = Math.min(60, Math.max(15, Math.round(info.fps || 30)));
                const startOffset = Number(info.startTime) || 0;

                for (let b = 0; b < totalBatches; b++) {
                    if (job.status === 'cancelled') throw new Error('CANCELLED');
                    const slice = keeps.slice(b * BATCH_SIZE, (b + 1) * BATCH_SIZE);
                    const seekFromStart = Math.max(0, slice[0].start - startOffset - 2.5);
                    const readDur = Math.max(1.0, (slice[slice.length - 1].end - (startOffset + seekFromStart)) + 2.5);
                    const batchOut = path.join(batchDir, `batch_${String(b).padStart(4, '0')}${isAudioExport ? '.wav' : '.mp4'}`);
                    batchFiles.push(batchOut);

                    const filterParts = [];
                    const concatInputs = [];

                    if (!isAudioExport) {
                        if (slice.length === 1) {
                            filterParts.push(`[0:v:0]fps=${targetFps},scale=trunc(iw/2)*2:trunc(ih/2)*2[vsrc0]`);
                            filterParts.push('[0:a:0]aformat=sample_rates=48000:channel_layouts=stereo[asrc0]');
                        } else {
                            const vSplits = slice.map((_, i) => `[vsrc${i}]`).join('');
                            const aSplits = slice.map((_, i) => `[asrc${i}]`).join('');
                            filterParts.push(`[0:v:0]fps=${targetFps},scale=trunc(iw/2)*2:trunc(ih/2)*2,split=${slice.length}${vSplits}`);
                            filterParts.push(`[0:a:0]aformat=sample_rates=48000:channel_layouts=stereo,asplit=${slice.length}${aSplits}`);
                        }
                    } else {
                        if (slice.length === 1) {
                            filterParts.push('[0:a:0]aformat=sample_rates=48000:channel_layouts=stereo[asrc0]');
                        } else {
                            const aSplits = slice.map((_, i) => `[asrc${i}]`).join('');
                            filterParts.push(`[0:a:0]aformat=sample_rates=48000:channel_layouts=stereo,asplit=${slice.length}${aSplits}`);
                        }
                    }

                    slice.forEach((seg, idx) => {
                        const segDur = Math.max(0.05, seg.end - seg.start);
                        const fadeD = Math.min(0.012, segDur / 4);
                        const afChain = [
                            `atrim=start=${seg.start.toFixed(3)}:end=${seg.end.toFixed(3)}`,
                            'asetpts=PTS-STARTPTS'
                        ];
                        if (fadeD >= 0.004) {
                            afChain.push(`afade=t=in:st=0:d=${fadeD.toFixed(3)}`);
                            afChain.push(`afade=t=out:st=${Math.max(0, segDur - fadeD).toFixed(3)}:d=${fadeD.toFixed(3)}`);
                        }
                        if (!isAudioExport) {
                            filterParts.push(`[vsrc${idx}]trim=start=${seg.start.toFixed(3)}:end=${seg.end.toFixed(3)},setpts=PTS-STARTPTS[v${idx}]`);
                            filterParts.push(`[asrc${idx}]${afChain.join(',')}[a${idx}]`);
                            concatInputs.push(`[v${idx}][a${idx}]`);
                        } else {
                            filterParts.push(`[asrc${idx}]${afChain.join(',')}[a${idx}]`);
                            concatInputs.push(`[a${idx}]`);
                        }
                    });

                    if (!isAudioExport) {
                        if (slice.length === 1) {
                            filterParts.push('[v0]null[vcat]');
                            filterParts.push('[a0]anull[acat]');
                        } else {
                            filterParts.push(`${concatInputs.join('')}concat=n=${slice.length}:v=1:a=1[vcat][acat]`);
                        }
                        let audioOutLabel = '[acat]';
                        if (audioEnhance.length) {
                            filterParts.push(`[acat]${audioEnhance.join(',')}[aenh]`);
                            audioOutLabel = '[aenh]';
                        }
                        const args = [
                            '-y', '-hide_banner',
                            '-ss', seekFromStart.toFixed(3),
                            '-t', readDur.toFixed(3),
                            '-copyts',
                            '-i', sess.inputPath,
                            '-filter_complex', filterParts.join(';'),
                            '-map', '[vcat]',
                            '-map', audioOutLabel,
                            '-c:v', 'libx264',
                            '-preset', 'veryfast',
                            '-crf', '20',
                            '-pix_fmt', 'yuv420p',
                            '-c:a', 'aac',
                            '-b:a', '192k',
                            '-max_muxing_queue_size', '4096',
                            batchOut
                        ];
                        job.message = `অংশ প্রসেস হচ্ছে (${b + 1}/${totalBatches})...`;
                        await runBatchFfmpeg(args, job);
                    } else {
                        if (slice.length === 1) {
                            filterParts.push('[a0]anull[acat]');
                        } else {
                            filterParts.push(`${concatInputs.join('')}concat=n=${slice.length}:v=0:a=1[acat]`);
                        }
                        let audioOutLabel = '[acat]';
                        if (audioEnhance.length) {
                            filterParts.push(`[acat]${audioEnhance.join(',')}[aenh]`);
                            audioOutLabel = '[aenh]';
                        }
                        const args = [
                            '-y', '-hide_banner',
                            '-ss', seekFromStart.toFixed(3),
                            '-t', readDur.toFixed(3),
                            '-copyts',
                            '-i', sess.inputPath,
                            '-filter_complex', filterParts.join(';'),
                            '-map', audioOutLabel,
                            '-c:a', 'pcm_s16le',
                            batchOut
                        ];
                        job.message = `অডিও প্রসেস হচ্ছে (${b + 1}/${totalBatches})...`;
                        await runBatchFfmpeg(args, job);
                    }

                    job.percent = Math.min(85, Math.round(((b + 1) / totalBatches) * 80) + 5);
                }

                if (job.status === 'cancelled') throw new Error('CANCELLED');
                job.percent = 88;
                job.message = normalize ? 'অডিও লাউডনেস সমান ও ফাইনাল এক্সপোর্ট হচ্ছে...' : 'ফাইনাল ফাইল যুক্ত করা হচ্ছে...';

                const listPath = path.join(batchDir, 'concat_list.txt');
                const listContent = batchFiles.map(f => `file '${f.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n');
                fs.writeFileSync(listPath, listContent, 'utf8');

                const finalArgs = ['-y', '-hide_banner', '-f', 'concat', '-safe', '0', '-i', listPath];
                if (!isAudioExport) {
                    finalArgs.push('-c:v', 'copy');
                    if (normalize) {
                        finalArgs.push('-af', 'loudnorm=I=-16:TP=-1.5:LRA=11', '-c:a', 'aac', '-b:a', '192k');
                    } else {
                        finalArgs.push('-c:a', 'copy');
                    }
                    finalArgs.push('-movflags', '+faststart', finalPath);
                } else {
                    if (normalize) {
                        finalArgs.push('-af', 'loudnorm=I=-16:TP=-1.5:LRA=11');
                    }
                    if (outExt === '.wav') {
                        finalArgs.push('-c:a', 'pcm_s16le');
                    } else if (outExt === '.mp3') {
                        finalArgs.push('-c:a', 'libmp3lame', '-b:a', '192k');
                    } else {
                        finalArgs.push('-c:a', 'aac', '-b:a', '192k');
                    }
                    finalArgs.push(finalPath);
                }

                await runBatchFfmpeg(finalArgs, job);

                // Save copy alongside source if local direct mode? Keep in exports/ and report path
                job.status = 'done';
                job.percent = 100;
                job.message = 'সম্পন্ন হয়েছে!';
                job.downloadUrl = `/exports/${encodeURIComponent(path.basename(finalPath))}`;
                job.filename = path.basename(finalPath);
                job.outputPath = finalPath;
            } catch (err) {
                if (String(err.message) === 'CANCELLED' || job.status === 'cancelled') {
                    job.status = 'cancelled';
                } else {
                    console.error('[smart-cleaner/export] error:', err);
                    job.status = 'error';
                    job.error = 'এক্সপোর্ট ব্যর্থ হয়েছে: ' + String(err.message || err);
                }
                try { if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath); } catch (_) {}
            } finally {
                cleanupDir(batchDir);
            }
        })();
    });

    app.get('/api/smart-cleaner/export-status', (req, res) => {
        const sess = getSession(req, res);
        if (!sess) return;
        const job = sess.exportJob;
        if (!job) return res.json({ status: 'idle', percent: 0 });
        res.json({
            status: job.status,
            percent: job.percent,
            message: job.message,
            downloadUrl: job.downloadUrl,
            filename: job.filename,
            outputPath: job.outputPath,
            stats: job.stats,
            error: job.error
        });
    });

    app.post('/api/smart-cleaner/export-cancel', (req, res) => {
        const sess = getSession(req, res);
        if (!sess) return;
        if (sess.exportJob) {
            sess.exportJob.status = 'cancelled';
            if (sess.exportJob.proc) {
                try { sess.exportJob.proc.kill('SIGKILL'); } catch (_) {}
            }
        }
        res.json({ ok: true });
    });

    app.post('/api/smart-cleaner/cancel', (req, res) => {
        const id = String(req.query.session || '');
        if (id) cleanupSession(id);
        res.json({ ok: true });
    });
};
