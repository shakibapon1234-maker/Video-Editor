const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');
const fs = require('fs');
const cp = require('child_process');
const os = require('os');
const ffmpeg = require('fluent-ffmpeg');
const ffmpegPath = require('ffmpeg-static');

// Set ffmpeg path to the static binary
ffmpeg.setFfmpegPath(ffmpegPath);

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({
    server,
    maxPayload: 2048 * 1024 * 1024 // 2 GB limit (default ws limit is 100MB)
});

wss.on('error', (err) => {
    console.warn('[server.js] WebSocketServer error:', err.message);
});

server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
        console.warn(`[server.js] Port 4000 is already in use.`);
    } else {
        console.error('[server.js] Server error:', err);
    }
});

const PORT = 4000;

// Local, offline speech-to-text. The Whisper model is downloaded once on its
// first use and is then kept in Electron's application-data directory.
const WHISPER_TEMP_DIR = path.join(process.env.SF_DATA_DIR || __dirname, 'temp_whisper');
let whisperTranscriberPromise = null;

// Parse JSON and URL-encoded bodies. High limit (2048mb / 2GB) prevents HTTP 413
// (Payload Too Large) when large clips, audio, or frames are transferred.
app.use(express.json({ limit: '2048mb' }));
app.use(express.urlencoded({ limit: '2048mb', extended: true }));

app.post('/api/log', (req, res) => {
    try {
        const logPath = path.join(process.env.SF_DATA_DIR || __dirname, 'client_debug.log');
        fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${req.body.message}\n`);
        res.sendStatus(200);
    } catch (e) {
        res.status(500).send(e.message);
    }
});

// Auto-transcode incompatible video codecs (e.g. mp4v, mkv, avi, wmv) to Web/Electron H.264
app.post('/api/convert-compat', async (req, res) => {
    try {
        const { filePath } = req.body;
        if (!filePath || !fs.existsSync(filePath)) {
            return res.status(400).json({ error: 'File path invalid or not found.' });
        }
        const tempDir = path.join(__dirname, 'temp_render');
        if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });

        const ext = path.extname(filePath);
        const base = path.basename(filePath, ext);
        const outName = `${base}_compat_${Date.now()}.mp4`;
        const outputPath = path.join(tempDir, outName);

        console.log(`[Auto-Transcode] Converting unsupported video: ${filePath} -> ${outputPath}`);

        ffmpeg(filePath)
            .outputOptions([
                '-c:v libx264',
                '-preset ultrafast',
                '-crf 22',
                '-pix_fmt yuv420p',
                '-c:a aac',
                '-movflags +faststart'
            ])
            .on('end', () => {
                console.log(`[Auto-Transcode] Conversion complete: ${outName}`);
                res.json({
                    success: true,
                    outputPath,
                    url: `http://localhost:${PORT}/temp_render/${outName}`
                });
            })
            .on('error', (err) => {
                console.error('[Auto-Transcode] Error:', err);
                res.status(500).json({ error: err.message });
            })
            .save(outputPath);
    } catch (e) {
        console.error('[Auto-Transcode] Exception:', e);
        res.status(500).json({ error: e.message });
    }
});

async function getWhisperTranscriber() {
    if (!whisperTranscriberPromise) {
        whisperTranscriberPromise = (async () => {
            const { pipeline, env } = await import('@huggingface/transformers');
            env.cacheDir = path.join(process.env.SF_DATA_DIR || __dirname, 'whisper-model-cache');
            console.log('Loading local Whisper model (first use may take a few minutes)...');
            return pipeline('automatic-speech-recognition', 'Xenova/whisper-base', { dtype: 'q8' });
        })().catch((error) => {
            whisperTranscriberPromise = null;
            throw error;
        });
    }
    return whisperTranscriberPromise;
}

function convertRecordingToWhisperAudio(inputPath, outputPath) {
    return new Promise((resolve, reject) => {
        ffmpeg(inputPath)
            .noVideo()
            .audioChannels(1)
            .audioFrequency(16000)
            .format('f32le')
            .on('end', resolve)
            .on('error', reject)
            .save(outputPath);
    });
}

app.post('/api/local-transcribe', express.raw({ type: 'audio/*', limit: '25mb' }), async (req, res) => {
    if (!req.body || !req.body.length) {
        return res.status(400).json({ error: 'No audio data received.' });
    }

    if (!fs.existsSync(WHISPER_TEMP_DIR)) fs.mkdirSync(WHISPER_TEMP_DIR, { recursive: true });
    const recordingId = `voice_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const inputPath = path.join(WHISPER_TEMP_DIR, `${recordingId}.webm`);
    const audioPath = path.join(WHISPER_TEMP_DIR, `${recordingId}.f32`);
    try {
        await fs.promises.writeFile(inputPath, req.body);
        await convertRecordingToWhisperAudio(inputPath, audioPath);
        const buffer = await fs.promises.readFile(audioPath);
        const samples = new Float32Array(buffer.buffer, buffer.byteOffset, Math.floor(buffer.byteLength / 4));
        const transcriber = await getWhisperTranscriber();
        const result = await transcriber(samples, {
            language: req.query.language === 'en-US' ? 'english' : 'bengali',
            task: 'transcribe',
            sampling_rate: 16000,
            chunk_length_s: 30,
            stride_length_s: 5
        });
        res.json({ text: String(result.text || '').trim() });
    } catch (error) {
        console.error('Local Whisper transcription error:', error);
        res.status(500).json({ error: 'Voice typing failed: ' + String(error && error.message ? error.message : error) });
    } finally {
        fs.promises.unlink(inputPath).catch(() => {});
        fs.promises.unlink(audioPath).catch(() => {});
    }
});

// Helper function to split text into chunks of maximum length while keeping words intact.
function splitTextIntoChunks(text, maxLength = 180) {
    const words = text.split(/\s+/);
    const chunks = [];
    let currentChunk = '';

    for (const word of words) {
        if ((currentChunk + ' ' + word).trim().length > maxLength) {
            if (currentChunk.trim()) {
                chunks.push(currentChunk.trim());
            }
            currentChunk = word;
        } else {
            currentChunk = (currentChunk + ' ' + word).trim();
        }
    }
    if (currentChunk.trim()) {
        chunks.push(currentChunk.trim());
    }
    return chunks;
}

// ------------------------------------------------------------
// [10-1] TTS External API — CORS-free proxy
// ------------------------------------------------------------
// The browser cannot call OpenAI/ElevenLabs directly (CORS block),
// so the request is routed through this local server endpoint
// instead. The server adds the API key header and forwards the
// call, then streams the audio back to the browser.
app.post('/api/tts-proxy', async (req, res) => {
    try {
        const { provider, apiKey, voice, text, rate, pitch, studio } = req.body || {};
        if (!text) {
            return res.status(400).json({ error: 'Text is required' });
        }

        if (provider !== 'free-google' && provider !== 'edge-neural' && !apiKey) {
            return res.status(400).json({ error: 'apiKey is required for this provider' });
        }

        let upstreamUrl, headers, body;

        if (provider === 'edge-neural') {
            const safeVoice = /^[a-zA-Z0-9-]+$/.test(String(voice || '')) ? String(voice) : 'bn-BD-NabanitaNeural';
            const numRate = Math.max(0.5, Math.min(2.0, Number(rate) || 1.0));
            const baseRateOffset = studio ? 4 : 0;
            const ratePct = Math.round((numRate - 1.0) * 100) + baseRateOffset;
            const rateArg = `${ratePct >= 0 ? '+' : ''}${ratePct}%`;
            const numPitch = Math.max(0.5, Math.min(2.0, Number(pitch) || 1.0));
            const basePitchOffset = studio ? -3 : 0;
            const pitchHz = Math.round((numPitch - 1.0) * 25) + basePitchOffset;
            const pitchArg = `${pitchHz >= 0 ? '+' : ''}${pitchHz}Hz`;

            const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
            const outMp3 = path.join(os.tmpdir(), `edge_tts_${stamp}.mp3`);
            const studioMp3 = path.join(os.tmpdir(), `edge_tts_studio_${stamp}.mp3`);
            const scriptPath = path.join(__dirname, 'edge_tts_synth.py');

            try {
                await new Promise((resolve, reject) => {
                    const proc = cp.spawn('python', [
                        scriptPath,
                        '--voice', safeVoice,
                        '--rate', rateArg,
                        '--pitch', pitchArg,
                        '--out', outMp3
                    ], { cwd: __dirname, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });

                    let stderr = '';
                    proc.stderr.on('data', d => { stderr += d.toString(); });
                    proc.on('error', reject);
                    proc.on('close', code => {
                        if (code !== 0 || !fs.existsSync(outMp3)) {
                            reject(new Error(stderr.trim().slice(-600) || `Edge TTS exit code ${code}`));
                            return;
                        }
                        resolve();
                    });
                    proc.stdin.write(String(text), 'utf8');
                    proc.stdin.end();
                });

                let finalPath = outMp3;
                if (studio && ffmpegPath) {
                    await new Promise((resolve) => {
                        const ff = cp.spawn(ffmpegPath, [
                            '-y', '-hide_banner', '-loglevel', 'error',
                            '-i', outMp3,
                            '-af', 'silenceremove=stop_periods=-1:stop_duration=0.22:stop_threshold=-42dB,highpass=f=85,equalizer=f=140:t=q:w=1.2:g=2.5,equalizer=f=280:t=q:w=1.4:g=-2.8,equalizer=f=3400:t=q:w=1.3:g=4.2,equalizer=f=7500:t=q:w=1.0:g=2.5,acompressor=threshold=-18dB:ratio=2.8:attack=8:release=100:makeup=2,loudnorm=I=-15:TP=-1.5:LRA=9',
                            '-ar', '44100', '-b:a', '192k',
                            studioMp3
                        ], { windowsHide: true });
                        ff.on('close', code => {
                            if (code === 0 && fs.existsSync(studioMp3)) {
                                finalPath = studioMp3;
                            }
                            resolve();
                        });
                        ff.on('error', () => resolve());
                    });
                }

                const buf = fs.readFileSync(finalPath);
                res.setHeader('Content-Type', 'audio/mpeg');
                res.setHeader('Access-Control-Allow-Origin', '*');
                return res.send(buf);
            } catch (edgeErr) {
                console.warn('[TTS] Edge Neural failed, falling back to Google TTS:', edgeErr.message);
                const fallbackLang = safeVoice.startsWith('en') ? 'en-US' : 'bn-BD';
                const chunks = splitTextIntoChunks(text, 180);
                const buffers = [];
                for (const chunk of chunks) {
                    const url = `https://translate.google.com/translate_tts?ie=UTF-8&tl=${encodeURIComponent(fallbackLang)}&client=tw-ob&q=${encodeURIComponent(chunk)}`;
                    const response = await fetch(url, {
                        headers: {
                            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
                        }
                    });
                    if (!response.ok) {
                        throw edgeErr;
                    }
                    buffers.push(Buffer.from(await response.arrayBuffer()));
                }
                const buf = Buffer.concat(buffers);
                res.setHeader('Content-Type', 'audio/mpeg');
                res.setHeader('X-TTS-Fallback', 'google');
                res.setHeader('Access-Control-Allow-Origin', '*');
                return res.send(buf);
            } finally {
                fs.rmSync(outMp3, { force: true });
                fs.rmSync(studioMp3, { force: true });
            }
        } else if (provider === 'free-google') {
            const lang = voice || 'bn-BD';
            const chunks = splitTextIntoChunks(text, 180);
            const buffers = [];

            for (const chunk of chunks) {
                const url = `https://translate.google.com/translate_tts?ie=UTF-8&tl=${encodeURIComponent(lang)}&client=tw-ob&q=${encodeURIComponent(chunk)}`;
                const response = await fetch(url, {
                    headers: {
                        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
                    }
                });
                if (!response.ok) {
                    const detail = await response.text();
                    throw new Error(`Google Translate TTS failed: ${detail.slice(0, 100)}`);
                }
                buffers.push(Buffer.from(await response.arrayBuffer()));
            }

            const buf = Buffer.concat(buffers);
            res.setHeader('Content-Type', 'audio/mpeg');
            res.setHeader('Access-Control-Allow-Origin', '*');
            return res.send(buf);
        } else if (provider === 'openai') {
            upstreamUrl = 'https://api.openai.com/v1/audio/speech';
            headers = {
                'Authorization': 'Bearer ' + apiKey,
                'Content-Type': 'application/json'
            };
            body = JSON.stringify({
                model: 'tts-1',
                input: text,
                voice: voice || 'alloy',
                response_format: 'mp3'
            });
        } else if (provider === 'elevenlabs') {
            if (!voice) return res.status(400).json({ error: 'ElevenLabs requires a voice id' });
            upstreamUrl = 'https://api.elevenlabs.io/v1/text-to-speech/' + encodeURIComponent(voice);
            headers = {
                'xi-api-key': apiKey,
                'Content-Type': 'application/json'
            };
            body = JSON.stringify({
                text: text,
                model_id: 'eleven_multilingual_v2',
                voice_settings: { stability: 0.5, similarity_boost: 0.5 }
            });
        } else {
            return res.status(400).json({ error: 'Unknown provider' });
        }

        const fetchOptions = {
            method: body ? 'POST' : 'GET',
            headers
        };
        if (body) fetchOptions.body = body;

        const upstream = await fetch(upstreamUrl, fetchOptions);

        if (!upstream.ok) {
            const detail = await upstream.text();
            return res.status(upstream.status).json({ error: detail.slice(0, 300) });
        }

        const buf = Buffer.from(await upstream.arrayBuffer());
        res.setHeader('Content-Type', upstream.headers.get('content-type') || 'audio/mpeg');
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.send(buf);
    } catch (err) {
        console.error('TTS proxy error:', err);
        res.status(500).json({ error: String(err && err.message ? err.message : err) });
    }
});



// ------------------------------------------------------------
// [10-3] AI Thumbnail Generator -- CORS-free proxy
// ------------------------------------------------------------
// Same reasoning as the [10-1] TTS proxy: the browser can't call
// Stability AI / OpenAI directly with an API key attached, so the
// current preview frame (already captured client-side as a PNG data
// URL, overlays baked in) is forwarded here, sent on to the chosen
// image API, and the resulting image is streamed back as a plain PNG.
app.post('/api/thumbnail-proxy', async (req, res) => {
    try {
        const { provider, apiKey, prompt, imageBase64 } = req.body || {};
        if (!imageBase64) return res.status(400).json({ error: 'imageBase64 (current frame) is required' });
        if (!apiKey) return res.status(400).json({ error: 'apiKey is required' });

        const base64Data = imageBase64.replace(/^data:image\/[a-zA-Z+]+;base64,/, '');
        const imageBuffer = Buffer.from(base64Data, 'base64');

        let resultBuffer;

        if (provider === 'openai') {
            const form = new FormData();
            form.append('image', new Blob([imageBuffer], { type: 'image/png' }), 'frame.png');
            form.append('model', 'gpt-image-1');
            form.append('prompt', prompt || 'Enhance this video frame into an eye-catching YouTube thumbnail: vibrant colors, sharp contrast, cinematic look.');
            form.append('size', '1024x1024');

            const upstream = await fetch('https://api.openai.com/v1/images/edits', {
                method: 'POST',
                headers: { 'Authorization': 'Bearer ' + apiKey },
                body: form
            });
            if (!upstream.ok) {
                const detail = await upstream.text();
                return res.status(upstream.status).json({ error: detail.slice(0, 300) });
            }
            const data = await upstream.json();
            const b64 = data && data.data && data.data[0] && data.data[0].b64_json;
            if (!b64) return res.status(500).json({ error: 'OpenAI returned no image data' });
            resultBuffer = Buffer.from(b64, 'base64');
        } else {
            // Default / 'stability': Stability AI image-to-image (SDXL).
            const form = new FormData();
            form.append('init_image', new Blob([imageBuffer], { type: 'image/png' }), 'frame.png');
            form.append('init_image_mode', 'IMAGE_STRENGTH');
            form.append('image_strength', '0.35');
            form.append('text_prompts[0][text]', prompt || 'vibrant colors, cinematic lighting, bold contrast, eye-catching YouTube thumbnail style');
            form.append('text_prompts[0][weight]', '1');
            form.append('cfg_scale', '7');
            form.append('samples', '1');
            form.append('steps', '30');

            const upstream = await fetch('https://api.stability.ai/v1/generation/stable-diffusion-xl-1024-v1-0/image-to-image', {
                method: 'POST',
                headers: { 'Authorization': 'Bearer ' + apiKey, 'Accept': 'application/json' },
                body: form
            });
            if (!upstream.ok) {
                const detail = await upstream.text();
                return res.status(upstream.status).json({ error: detail.slice(0, 300) });
            }
            const data = await upstream.json();
            const b64 = data && data.artifacts && data.artifacts[0] && data.artifacts[0].base64;
            if (!b64) return res.status(500).json({ error: 'Stability AI returned no image data' });
            resultBuffer = Buffer.from(b64, 'base64');
        }

        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.send(resultBuffer);
    } catch (err) {
        console.error('Thumbnail proxy error:', err);
        res.status(500).json({ error: String(err && err.message ? err.message : err) });
    }
});

// Serve favicon to prevent 404 in console
app.get('/favicon.ico', (req, res) => {
    const iconPath = path.join(__dirname, 'icon.png');
    if (fs.existsSync(iconPath)) {
        res.sendFile(iconPath);
    } else {
        res.status(204).end();
    }
});

// Serve editor static files
app.use(express.static(__dirname, {
    etag: false,
    maxAge: 0,
    setHeaders: (res) => {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
    }
}));

// Ensure output and temp directories exist
const DATA_DIR = process.env.SF_DATA_DIR || __dirname;
const OUTPUT_DIR = path.join(DATA_DIR, 'exports');
const TEMP_BASE_DIR = path.join(DATA_DIR, 'temp_render');

if (!fs.existsSync(OUTPUT_DIR)) fs.mkdirSync(OUTPUT_DIR);
if (!fs.existsSync(TEMP_BASE_DIR)) fs.mkdirSync(TEMP_BASE_DIR);

wss.on('connection', (ws) => {
    console.log('Client connected for offline render');

    let renderId = null;
    let tempDir = null;
    let frameCount = 0;
    let totalFrames = 0;
    let expectedFilename = 'output.mp4';
    let enhanceQuality = false;
    let renderQuality = '1080p';
    let mode = 'idle'; // idle, frames, audio

    ws.on('message', async (message, isBinary) => {
        try {
            try {
                const logPath = path.join(DATA_DIR, 'ws_debug.log');
                if (!isBinary) {
                    fs.appendFileSync(logPath, `[${new Date().toISOString()}] TEXT: ${message.toString()}\n`);
                } else {
                    fs.appendFileSync(logPath, `[${new Date().toISOString()}] BINARY: len=${message.length}, mode=${mode}, nextFrameIndex=${frameCount + 1}\n`);
                }
            } catch (logErr) {
                console.error('Failed to write ws_debug.log:', logErr);
            }

            if (!isBinary) {
                // Handle JSON control messages
                const data = JSON.parse(message.toString());
                console.log('Received control message:', data);

                if (data.type === 'ping') {
                    ws.send(JSON.stringify({ type: 'pong' }));
                    return;
                }

                if (data.type === 'init') {
                    renderId = `render_${Date.now()}`;
                    tempDir = path.join(TEMP_BASE_DIR, renderId);
                    fs.mkdirSync(tempDir);
                    
                    frameCount = 0;
                    totalFrames = data.totalFrames;
                    expectedFilename = data.filename || 'output.mp4';
                    enhanceQuality = !!data.enhanceQuality;
                    renderQuality = data.quality || '1080p';
                    if (data.customThumbnailData) {
                        const imageData = data.customThumbnailData.replace(/^data:image\/[a-zA-Z+]+;base64,/, '');
                        fs.writeFileSync(path.join(tempDir, 'custom-thumbnail.jpg'), Buffer.from(imageData, 'base64'));
                    }
                    mode = 'frames';

                    console.log(`Starting render session ${renderId}. Expecting ${totalFrames} frames.`);
                    ws.send(JSON.stringify({ type: 'init_ok', renderId }));
                }                 else if (data.type === 'audio_start') {
                    mode = 'audio';
                    if (tempDir) {
                        const audioPath = path.join(tempDir, 'audio.wav');
                        if (fs.existsSync(audioPath)) {
                            try { fs.unlinkSync(audioPath); } catch (e) {}
                        }
                    }
                    console.log('Ready to receive audio file (chunked streaming enabled).');
                    ws.send(JSON.stringify({ type: 'audio_ready' }));
                }
                else if (data.type === 'audio_end') {
                    console.log('Finished receiving audio file chunks.');
                    mode = 'frames';
                    ws.send(JSON.stringify({ type: 'audio_ok' }));
                }
                else if (data.type === 'compile') {
                    console.log(`Starting compile... Received ${frameCount} frames.`);
                    mode = 'idle';
                    const diskFrames = fs.existsSync(tempDir) ? fs.readdirSync(tempDir).filter(f => f.startsWith('frame_')).length : frameCount;
                    const finalFrameCount = Math.max(diskFrames, frameCount, totalFrames || 0);
                    compileVideo(ws, tempDir, expectedFilename, finalFrameCount, enhanceQuality, renderQuality);
                }
            } else {
                // Handle binary payloads
                if (mode === 'frames') {
                    frameCount++;
                    const framePath = path.join(tempDir, `frame_${String(frameCount).padStart(5, '0')}.jpg`);
                    fs.writeFileSync(framePath, message);
                    
                    if (frameCount % 30 === 0 || frameCount === totalFrames) {
                        console.log(`Saved frame ${frameCount}/${totalFrames}`);
                        ws.send(JSON.stringify({ type: 'progress', step: 'frames', current: frameCount, total: totalFrames }));
                    }
                } 
                else if (mode === 'audio') {
                    if (tempDir) {
                        const audioPath = path.join(tempDir, 'audio.wav');
                        fs.appendFileSync(audioPath, message);
                    }
                }
            }
        } catch (err) {
            console.error('WS Message error:', err);
            ws.send(JSON.stringify({ type: 'error', message: err.message }));
        }
    });

    ws.on('close', () => {
        console.log('Client disconnected.');
        // Cleanup temp files if compilation didn't complete
        if (mode !== 'idle' && tempDir && fs.existsSync(tempDir)) {
            console.log('Cleaning up incomplete render files:', tempDir);
            cleanupDir(tempDir);
        }
    });
});

function cleanupDir(dirPath) {
    if (fs.existsSync(dirPath)) {
        fs.readdirSync(dirPath).forEach((file) => {
            const curPath = path.join(dirPath, file);
            if (fs.lstatSync(curPath).isDirectory()) {
                cleanupDir(curPath);
            } else {
                fs.unlinkSync(curPath);
            }
        });
        fs.rmdirSync(dirPath);
    }
}

function getFfmpegEncodingOptions(quality = '1080p', enhanceQuality = false, isDirect = false) {
    const q = String(quality || '1080p').toLowerCase().trim();
    let crf = 18;
    let maxrate = '12M';
    let bufsize = '20M';
    let audioBitrate = '192k';
    let preset = isDirect ? 'veryfast' : (enhanceQuality ? 'slow' : 'medium');

    if (q === '480p') {
        crf = enhanceQuality ? 20 : 22;
        maxrate = '2500k';
        bufsize = '5000k';
        audioBitrate = '128k';
    } else if (q === '720p') {
        crf = enhanceQuality ? 18 : 20;
        maxrate = '6M';
        bufsize = '10M';
        audioBitrate = '160k';
    } else { // 1080p or default
        crf = enhanceQuality ? 15 : 17;
        maxrate = enhanceQuality ? '18M' : '15M';
        bufsize = enhanceQuality ? '28M' : '24M';
        audioBitrate = '320k';
    }

    return {
        videoOptions: [
            '-c:v', 'libx264',
            '-pix_fmt', 'yuv420p',
            '-preset', preset,
            '-crf', String(crf),
            '-maxrate', maxrate,
            '-bufsize', bufsize
        ],
        audioOptions: [
            '-c:a', 'aac',
            '-b:a', audioBitrate,
            '-ar', '48000'
        ]
    };
}

function compileVideo(ws, tempDir, filename, totalFrames, enhanceQuality = false, quality = '1080p') {
    const audioPath = path.join(tempDir, 'audio.wav');
    const customThumbnailPath = path.join(tempDir, 'custom-thumbnail.jpg');
    const finalOutputPath = path.join(OUTPUT_DIR, filename);

    // Count exact number of frame files on disk to guarantee zero truncated frames
    const diskFrames = fs.existsSync(tempDir) ? fs.readdirSync(tempDir).filter(f => f.startsWith('frame_')).length : 0;
    const actualFrames = diskFrames > 0 ? diskFrames : totalFrames;

    // If file already exists, generate unique name
    let compiledPath = finalOutputPath;
    let baseName = path.basename(filename, path.extname(filename));
    let ext = path.extname(filename);
    let counter = 1;
    while (fs.existsSync(compiledPath)) {
        compiledPath = path.join(OUTPUT_DIR, `${baseName}_${counter}${ext}`);
        counter++;
    }

    console.log(`Compiling video at ${compiledPath} (totalFrames=${totalFrames}, actualFrames=${actualFrames})`);
    ws.send(JSON.stringify({ type: 'progress', step: 'compiling', current: 0, total: 100 }));

    // Duplicate the last frame to pad the image sequence by exactly 1 frame.
    const lastFramePath = path.join(tempDir, `frame_${String(actualFrames).padStart(5, '0')}.jpg`);
    const extraFramePath = path.join(tempDir, `frame_${String(actualFrames + 1).padStart(5, '0')}.jpg`);
    if (fs.existsSync(lastFramePath)) {
        try {
            fs.copyFileSync(lastFramePath, extraFramePath);
            console.log(`Padded video sequence: duplicated frame ${actualFrames} to ${actualFrames + 1}`);
        } catch (e) {
            console.error('Failed to duplicate frame for padding:', e);
        }
    }

    const hasAudio = fs.existsSync(audioPath);
    const inputPattern = path.join(tempDir, 'frame_%05d.jpg').replace(/\\/g, '/');
    // H.264/yuv420p only requires even dimensions.  Rounding to a multiple of
    // 16 silently converted a 1920x1080 master into 1920x1072 (and other
    // non-standard sizes), which makes platforms scale it again.  Keep the
    // requested Full-HD canvas intact while still guaranteeing valid encoding.
    const videoFilterChain = enhanceQuality
        ? 'hqdn3d=1.5:1.5:4:4,scale=trunc(iw/2)*2:trunc(ih/2)*2,unsharp=5:5:0.8:5:5:0.4,setsar=1'
        : 'scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1';

    let command = ffmpeg()
        .input(inputPattern)
        .inputOptions(['-framerate 30'])
        .fps(30)
        .videoFilters(videoFilterChain);

    if (hasAudio) {
        command = command.input(audioPath.replace(/\\/g, '/'));
    }

    // Set output duration explicitly from actual frames so outro is never cut
    const duration = actualFrames / 30 + 0.05;

    // Canvas export is the final master for text-heavy tutorials.  Preserve
    // small UI text before YouTube performs its own transcode: use a high
    // quality 1080p profile even when the optional source-enhancement filter
    // is not selected.  "slow" is intentional; it trades overnight render
    // time for a more efficient, cleaner H.264 file.
    const encoding = getFfmpegEncodingOptions(quality, enhanceQuality, false);

    command
        .outputOptions([
            ...encoding.videoOptions,
            '-r', '30',
            '-fps_mode', 'cfr',
            '-g', '60',
            '-keyint_min', '30',
            '-sc_threshold', '0',
            '-movflags', '+faststart',
            '-t', duration.toFixed(3)
        ])
        .output(compiledPath.replace(/\\/g, '/'));

    if (hasAudio) {
        command = command.outputOptions(encoding.audioOptions);
    }

    command
        .on('progress', (progress) => {
            // progress.frames tells us how many frames have been processed
            const percent = Math.min(99, Math.round((progress.frames / totalFrames) * 100)) || 0;
            ws.send(JSON.stringify({ type: 'progress', step: 'compiling', current: percent, total: 100 }));
        })
        .on('end', () => {
            console.log('Compilation complete!');
            const finish = () => {
                const downloadUrl = `/exports/${path.basename(compiledPath)}`;
                ws.send(JSON.stringify({ type: 'complete', downloadUrl, filename: path.basename(compiledPath) }));
                setTimeout(() => cleanupDir(tempDir), 5000);
            };
            finish();
        })
        .on('error', (err, stdout, stderr) => {
            console.error('FFmpeg compile error:', err);
            console.error('FFmpeg stderr:', stderr);
            try {
                const files = fs.existsSync(tempDir) ? fs.readdirSync(tempDir) : [];
                fs.writeFileSync(
                    path.join(DATA_DIR, 'ffmpeg_error.log'),
                    `Error: ${err.message}\n` +
                    `TempDir exists: ${fs.existsSync(tempDir)}\n` +
                    `TempDir path: ${tempDir}\n` +
                    `TempDir files count: ${files.length}\n` +
                    `Files snippet: ${files.slice(0, 50).join(', ')}\n` +
                    `Stdout:\n${stdout}\nStderr:\n${stderr}`
                );
            } catch (writeErr) {
                console.error('Failed to write ffmpeg_error.log:', writeErr);
            }
            ws.send(JSON.stringify({ type: 'error', message: `FFmpeg error: ${err.message}` }));
            cleanupDir(tempDir);
        })
        .run();
}

// ─────────────────────────────────────────────────────────────────────────────
// CHUNKED UPLOAD INFRASTRUCTURE
// Large files (1 GB+) can't be sent as a single HTTP body without freezing the
// browser and PC RAM. Instead the client slices the File into ~20 MB chunks,
// uploads them one at a time, and only then triggers the FFmpeg operation.
// Flow:
//   1. POST /api/chunk-upload/init          creates session + empty temp file
//   2. POST /api/chunk-upload/:id/chunk     appends one raw chunk to the file
//   3. GET  /api/chunk-upload/:id/status    returns { received, total, done }
//   4. POST /api/chunk-upload/:id/finalize  marks upload done, returns filePath
//   5. POST /api/chunk-upload/:id/cleanup   deletes temp file after processing
// ─────────────────────────────────────────────────────────────────────────────
const CHUNK_TEMP_DIR = path.join(DATA_DIR, 'temp_chunks');
if (!fs.existsSync(CHUNK_TEMP_DIR)) fs.mkdirSync(CHUNK_TEMP_DIR, { recursive: true });
const chunkSessions = new Map(); // sessionId -> { filePath, totalChunks, receivedChunks, done, createdAt }

// Auto-cleanup stale chunk sessions every hour
setInterval(() => {
    const cutoff = Date.now() - 4 * 60 * 60 * 1000; // 4 hours
    for (const [id, s] of chunkSessions) {
        if (s.createdAt < cutoff) {
            try { if (fs.existsSync(s.filePath)) fs.unlinkSync(s.filePath); } catch (e) {}
            chunkSessions.delete(id);
        }
    }
}, 60 * 60 * 1000).unref?.();

app.post('/api/chunk-upload/init', express.json({ limit: '1mb' }), (req, res) => {
    try {
        const { filename, totalChunks } = req.body || {};
        if (!filename || !totalChunks || totalChunks < 1 || totalChunks > 5000) {
            return res.status(400).json({ error: 'filename and totalChunks required.' });
        }
        const sessionId = `chunk_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const ext = path.extname(String(filename || 'video.mp4').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_')).toLowerCase() || '.mp4';
        const filePath = path.join(CHUNK_TEMP_DIR, `${sessionId}${ext}`);
        fs.writeFileSync(filePath, Buffer.alloc(0)); // create empty file
        chunkSessions.set(sessionId, {
            filePath,
            originalName: String(filename).replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,150),
            totalChunks: Number(totalChunks),
            receivedChunks: 0,
            done: false,
            createdAt: Date.now()
        });
        res.json({ sessionId });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/chunk-upload/:id/chunk', express.raw({ type: '*/*', limit: '50mb' }), (req, res) => {
    const session = chunkSessions.get(req.params.id);
    if (!session || session.done) return res.status(400).json({ error: 'Invalid or finalised session.' });
    if (!req.body || !req.body.length) return res.status(400).json({ error: 'Empty chunk.' });
    try {
        fs.appendFileSync(session.filePath, req.body);
        session.receivedChunks++;
        res.json({ ok: true, received: session.receivedChunks, total: session.totalChunks });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/chunk-upload/:id/status', (req, res) => {
    const session = chunkSessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'Session not found.' });
    res.json({ received: session.receivedChunks, total: session.totalChunks, done: session.done });
});

app.post('/api/chunk-upload/:id/finalize', (req, res) => {
    const session = chunkSessions.get(req.params.id);
    if (!session) return res.status(404).json({ error: 'Session not found.' });
    if (session.receivedChunks < session.totalChunks) {
        return res.status(400).json({ error: `Only ${session.receivedChunks}/${session.totalChunks} chunks received.` });
    }
    session.done = true;
    res.json({ ok: true, filePath: session.filePath, filename: session.originalName });
});

app.post('/api/chunk-upload/:id/cleanup', (req, res) => {
    const session = chunkSessions.get(req.params.id);
    if (session) {
        try { if (fs.existsSync(session.filePath)) fs.unlinkSync(session.filePath); } catch (e) {}
        chunkSessions.delete(req.params.id);
    }
    res.json({ ok: true });
});

// ─────────────────────────────────────────────────────────────────────────────

// Chunked-session-based remove-audio (called by /api/remove-audio-from-session)
// The video was already uploaded via chunk-upload; we just need the session ID.
app.post('/api/remove-audio-from-session', express.json({ limit: '1mb' }), (req, res) => {
    const { sessionId, mode = 'full', start = 0, end = 0 } = req.body || {};
    const session = chunkSessions.get(sessionId);
    if (!session || !session.done) return res.status(400).json({ error: 'Chunk session not ready.' });
    if (!fs.existsSync(session.filePath)) return res.status(400).json({ error: 'Uploaded file not found.' });

    const inputPath = session.filePath;
    const ext = path.extname(inputPath) || '.mp4';
    const baseName = path.basename(session.originalName, path.extname(session.originalName)) || 'video';
    let outputPath = path.join(OUTPUT_DIR, `${baseName}_no_audio${ext}`);
    let counter = 1;
    while (fs.existsSync(outputPath)) {
        outputPath = path.join(OUTPUT_DIR, `${baseName}_no_audio_${counter}${ext}`);
        counter++;
    }

    const startSec = parseFloat(start) || 0;
    const endSec = parseFloat(end) || 0;
    const outputOptions = ['-c:v copy', '-movflags +faststart'];
    if (mode === 'range' && endSec > startSec) {
        outputOptions.push('-af', `volume=0:enable='between(t,${startSec.toFixed(3)},${endSec.toFixed(3)})'`);
        outputOptions.push('-c:a', 'aac');
    } else {
        outputOptions.push('-an');
    }

    ffmpeg(inputPath)
        .outputOptions(outputOptions)
        .output(outputPath)
        .on('end', () => {
            res.json({ downloadUrl: `/exports/${path.basename(outputPath)}`, filename: path.basename(outputPath) });
            // cleanup chunk session file
            try { fs.unlinkSync(inputPath); } catch (e) {}
            chunkSessions.delete(sessionId);
        })
        .on('error', (err) => {
            if (!res.headersSent) res.status(500).json({ error: `FFmpeg error: ${err.message}` });
            try { fs.unlinkSync(inputPath); } catch (e) {}
            chunkSessions.delete(sessionId);
        })
        .run();
});

// --- Remove Audio (Mute Video) ---
// Strips the audio track from an uploaded video entirely. This is a plain
// remux (-c:v copy -an), not a re-encode -- we never touch the video pixels,
// so it doesn't need the frame-by-frame WebSocket render pipeline the main
// exporter uses. It's just a raw file upload -> ffmpeg -> download link.
const MUTE_TEMP_DIR = path.join(DATA_DIR, 'temp_mute');
if (!fs.existsSync(MUTE_TEMP_DIR)) fs.mkdirSync(MUTE_TEMP_DIR);

app.post('/api/remove-audio', express.raw({ type: '*/*', limit: '2gb' }), (req, res) => {
    if (!req.body || !req.body.length) {
        return res.status(400).json({ error: 'No video data received.' });
    }
    const originalName = decodeURIComponent(req.query.filename || 'video.mp4');
    const mode = req.query.mode || 'full';
    const startSec = parseFloat(req.query.start) || 0;
    const endSec = parseFloat(req.query.end) || 0;

    const ext = path.extname(originalName) || '.mp4';
    const baseName = path.basename(originalName, ext) || 'video';
    const inputPath = path.join(MUTE_TEMP_DIR, `mute_in_${Date.now()}${ext}`);

    fs.writeFile(inputPath, req.body, (writeErr) => {
        if (writeErr) {
            console.error('Failed to save uploaded video for audio removal:', writeErr);
            return res.status(500).json({ error: writeErr.message });
        }

        // Same "find a free filename" pattern as compileVideo().
        let outputPath = path.join(OUTPUT_DIR, `${baseName}_no_audio${ext}`);
        let counter = 1;
        while (fs.existsSync(outputPath)) {
            outputPath = path.join(OUTPUT_DIR, `${baseName}_no_audio_${counter}${ext}`);
            counter++;
        }

        console.log(`Removing audio (mode: ${mode}): ${inputPath} -> ${outputPath}`);

        const outputOptions = [
            '-c:v copy', // don't re-encode video -- fast copy
            '-movflags +faststart'
        ];

        if (mode === 'range' && endSec > startSec) {
            outputOptions.push(`-af`, `volume=0:enable='between(t,${startSec.toFixed(3)},${endSec.toFixed(3)})'`);
            outputOptions.push('-c:a', 'aac');
        } else {
            outputOptions.push('-an'); // "-an" = no audio at all
        }

        ffmpeg(inputPath)
            .outputOptions(outputOptions)
            .output(outputPath)
            .on('end', () => {
                console.log('Audio removed successfully:', outputPath);
                res.json({ downloadUrl: `/exports/${path.basename(outputPath)}`, filename: path.basename(outputPath) });
                fs.unlink(inputPath, () => {});
            })
            .on('error', (err, stdout, stderr) => {
                console.error('Remove-audio ffmpeg error:', err.message);
                console.error('FFmpeg stderr:', stderr);
                res.status(500).json({ error: `FFmpeg error: ${err.message}` });
                fs.unlink(inputPath, () => {});
            })
            .run();
    });
});

// --- Add Audio to Video ---
// Takes a video file and a separate audio file and produces a new video
// with the audio either replacing the original track entirely, or mixed
// together with it. Like Remove Audio, this needs ffmpeg (the browser can't
// remux/mix audio into an existing video container), but this tool needs
// TWO files instead of one, so it's a 3-step session flow instead of a
// single raw upload:
//   1. POST /api/add-audio/init            -> creates a temp session dir
//   2. POST /api/add-audio/upload-video    -> raw video bytes, saved to session dir
//   3. POST /api/add-audio/upload-audio    -> raw audio bytes, saved to session dir
//   4. POST /api/add-audio/compile         -> runs ffmpeg, returns download link
// Kept as raw uploads (no multer) to match the rest of this file's style.
const ADDAUDIO_TEMP_DIR = path.join(DATA_DIR, 'temp_addaudio');
if (!fs.existsSync(ADDAUDIO_TEMP_DIR)) fs.mkdirSync(ADDAUDIO_TEMP_DIR);

// Fast joining for already-rendered chunks. Files are streamed to disk and
// FFmpeg uses stream copy, so no frames are decoded or re-encoded.
const FASTJOIN_TEMP_DIR = path.join(DATA_DIR, 'temp_fastjoin');
if (!fs.existsSync(FASTJOIN_TEMP_DIR)) fs.mkdirSync(FASTJOIN_TEMP_DIR, { recursive: true });
const fastJoinSessions = new Map();
function safeJoinName(name) {
    const safe = path.basename(String(name || 'video.mp4')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 150);
    return !safe || safe === '.' || safe === '..' ? 'video.mp4' : safe;
}
function fastJoinSession(req, res) {
    const session = fastJoinSessions.get(req.params.sessionId);
    if (!session) res.status(404).json({ error: 'Joining session expired. Please select the files again.' });
    return session;
}
function checkFileHasAudio(filePath) {
    return new Promise((resolve) => {
        const cp = require('child_process').spawn(ffmpegPath, ['-i', filePath]);
        let stderr = '';
        cp.stderr.on('data', (d) => { stderr += d; });
        cp.on('close', () => resolve(/Stream #\d+:\d+.*Audio:/.test(stderr)));
        cp.on('error', () => resolve(false));
    });
}
app.post('/api/fast-join/init', (req, res) => {
    try {
        const names = req.body && req.body.files;
        if (!Array.isArray(names) || names.length < 2 || names.length > 50) return res.status(400).json({ error: 'Select between 2 and 50 video files.' });
        const sessionId = `fastjoin_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const tempDir = path.join(FASTJOIN_TEMP_DIR, sessionId);
        fs.mkdirSync(tempDir);
        const session = { tempDir, files: names.map(safeJoinName), uploaded: new Set(), status: 'uploading', percent: 0 };
        session.expiryTimer = setTimeout(() => {
            if (fastJoinSessions.get(sessionId) === session && session.status !== 'joining') {
                cleanupDir(tempDir);
                fastJoinSessions.delete(sessionId);
            }
        }, 6 * 60 * 60 * 1000);
        if (session.expiryTimer.unref) session.expiryTimer.unref();
        fastJoinSessions.set(sessionId, session);
        res.json({ sessionId });
    } catch (error) { res.status(500).json({ error: error.message }); }
});
app.post('/api/fast-join/:sessionId/upload/:index', (req, res) => {
    const session = fastJoinSession(req, res);
    if (!session) return;
    const index = Number(req.params.index);
    if (!Number.isInteger(index) || index < 0 || index >= session.files.length || session.status !== 'uploading') return res.status(400).json({ error: 'Invalid upload request.' });
    const ext = path.extname(session.files[index]).toLowerCase();
    if (!['.mp4', '.m4v', '.mov', '.webm', '.mkv'].includes(ext)) return res.status(400).json({ error: 'Unsupported video file type.' });
    const out = fs.createWriteStream(path.join(session.tempDir, `part_${String(index).padStart(3, '0')}${ext}`));
    req.on('error', (error) => out.destroy(error));
    out.on('error', (error) => { if (!res.headersSent) res.status(500).json({ error: error.message }); });
    out.on('finish', () => { session.uploaded.add(index); res.json({ ok: true }); });
    req.pipe(out);
});
function probeFastJoinClip(filePath) {
    return new Promise((resolve) => {
        cp.execFile(ffmpegPath, ['-i', filePath], (err, stdout, stderr) => {
            const out = stderr || '';
            const durMatch = out.match(/Duration:\s*(\d+):(\d+):([\d.]+)/);
            let duration = 0;
            if (durMatch) {
                duration = parseInt(durMatch[1], 10) * 3600 + parseInt(durMatch[2], 10) * 60 + parseFloat(durMatch[3]);
            }
            const vLine = (out.match(/Stream #\d+:\d+.*?Video:[^\n]+/i) || [''])[0];
            const codecMatch = vLine.match(/Video:\s*([a-z0-9_]+)/i);
            const videoCodec = codecMatch ? codecMatch[1].toLowerCase() : '';
            const hasAlpha = /alpha_mode\s*:\s*1/i.test(out) || /\byuva\w*/i.test(vLine);
            const resMatch = vLine.match(/,\s*(\d{2,5})x(\d{2,5})/);
            const fpsMatch = vLine.match(/([\d.]+)\s*fps/);
            const tbnMatch = vLine.match(/([\d.]+(?:k)?)\s*tbn/);
            
            const aLine = (out.match(/Stream #\d+:\d+.*?Audio:[^\n]+/i) || [''])[0];
            const srMatch = aLine.match(/(\d{4,6})\s*Hz/i);
            const chMatch = aLine.match(/(mono|stereo|\d+\.?\d?\s*channels)/i);

            let tbn = 15360;
            if (tbnMatch) {
                const s = tbnMatch[1];
                tbn = s.endsWith('k') ? Math.round(parseFloat(s) * 1000) : parseInt(s, 10);
            }

            resolve({
                filePath,
                duration,
                hasVideo: !!vLine,
                videoCodec,
                hasAlpha,
                width: resMatch ? parseInt(resMatch[1], 10) : 1920,
                height: resMatch ? parseInt(resMatch[2], 10) : 1080,
                fps: fpsMatch ? parseFloat(fpsMatch[1]) : 30,
                tbn,
                hasAudio: !!aLine,
                sampleRate: srMatch ? parseInt(srMatch[1], 10) : 44100,
                channels: chMatch ? (chMatch[1].toLowerCase().includes('stereo') ? 2 : (chMatch[1].toLowerCase().includes('mono') ? 1 : 2)) : 2
            });
        });
    });
}

function normalizeFastJoinClip(srcPath, outPath, target, clipProbe) {
    return new Promise((resolve, reject) => {
        const args = ['-i', srcPath];
        if (!clipProbe.hasAudio) {
            args.push('-f', 'lavfi', '-i', `anullsrc=channel_layout=stereo:sample_rate=${target.sampleRate}`);
        }
        const vf = `scale=${target.width}:${target.height}:force_original_aspect_ratio=decrease,pad=${target.width}:${target.height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${target.fps}`;
        args.push(
            '-vf', vf,
            '-video_track_timescale', String(target.tbn),
            '-c:v', 'libx264',
            '-preset', 'ultrafast',
            '-crf', '18',
            '-c:a', 'aac',
            '-b:a', '192k',
            '-ar', String(target.sampleRate),
            '-ac', String(target.channels)
        );
        if (!clipProbe.hasAudio) args.push('-shortest');
        args.push('-movflags', '+faststart', '-y', outPath);

        const child = cp.spawn(ffmpegPath, args);
        child.on('close', (code) => {
            if (code === 0) resolve();
            else reject(new Error(`Normalizing clip failed with code ${code}`));
        });
        child.on('error', reject);
    });
}

app.post('/api/fast-join/:sessionId/compile', async (req, res) => {
    const session = fastJoinSession(req, res);
    if (!session) return;
    if (session.uploaded.size !== session.files.length || session.status !== 'uploading') return res.status(400).json({ error: 'Upload all selected videos first.' });
    const ext = path.extname(session.files[0]).toLowerCase();
    if (session.files.some((name) => path.extname(name).toLowerCase() !== ext)) return res.status(400).json({ error: 'All clips must use the same container format (for example, all MP4).' });
    session.outputName = safeJoinName((req.body && req.body.outputName) || `joined-video${ext}`);
    if (path.extname(session.outputName).toLowerCase() !== ext) session.outputName = `${path.basename(session.outputName, path.extname(session.outputName))}${ext}`;
    session.outputPath = path.join(session.tempDir, session.outputName);
    session.status = 'joining';
    session.percent = 10;

    try {
        const inputPaths = session.files.map((name, i) => path.join(session.tempDir, `part_${String(i).padStart(3, '0')}${ext}`));
        const probes = await Promise.all(inputPaths.map(probeFastJoinClip));

        // Target specs: select the longest clip (main video)
        let target = probes[0];
        for (const p of probes) {
            if (p.duration > target.duration) target = p;
        }

        const readyPaths = [];
        for (let i = 0; i < probes.length; i++) {
            const p = probes[i];
            const matches = (
                p.width === target.width &&
                p.height === target.height &&
                Math.abs(p.fps - target.fps) < 0.2 &&
                p.tbn === target.tbn &&
                p.hasAudio &&
                p.sampleRate === target.sampleRate &&
                p.channels === target.channels
            );

            if (matches) {
                readyPaths.push(p.filePath);
            } else {
                session.percent = Math.min(80, 10 + Math.round(((i + 1) / probes.length) * 60));
                const normPath = path.join(session.tempDir, `norm_${String(i).padStart(3, '0')}${ext}`);
                await normalizeFastJoinClip(p.filePath, normPath, target, p);
                readyPaths.push(normPath);
            }
        }

        session.percent = 80;
        const listPath = path.join(session.tempDir, 'concat.txt');
        const list = readyPaths.map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n');
        fs.writeFileSync(listPath, list, 'utf8');

        ffmpeg()
            .input(listPath).inputOptions(['-f concat', '-safe 0'])
            .outputOptions(['-c copy', ...(ext === '.mp4' || ext === '.m4v' || ext === '.mov' ? ['-movflags +faststart'] : [])])
            .output(session.outputPath)
            .on('progress', (progress) => {
                session.percent = Math.min(99, 80 + Math.round((progress.percent || 0) * 0.19));
            })
            .on('end', () => {
                session.percent = 100;
                session.status = 'done';
            })
            .on('error', (error, stdout, stderr) => {
                session.status = 'error';
                session.error = error.message;
                clearTimeout(session.expiryTimer);
                setTimeout(() => { cleanupDir(session.tempDir); fastJoinSessions.delete(req.params.sessionId); }, 10 * 60 * 1000).unref?.();
            })
            .run();

        res.json({ ok: true });
    } catch (err) {
        session.status = 'error';
        session.error = err.message || 'Error processing clips for join';
        res.status(500).json({ error: session.error });
    }
});
app.get('/api/fast-join/:sessionId/status', (req, res) => {
    const session = fastJoinSession(req, res);
    if (!session) return;
    res.json({ status: session.status, percent: session.percent, error: session.error || null, downloadUrl: session.status === 'done' ? `/api/fast-join/${encodeURIComponent(req.params.sessionId)}/download` : null, filename: session.outputName || null });
});
app.get('/api/fast-join/:sessionId/download', (req, res) => {
    const session = fastJoinSession(req, res);
    if (!session) return;
    if (session.status !== 'done' || !fs.existsSync(session.outputPath)) return res.status(409).send('Joined video is not ready.');
    res.download(session.outputPath, session.outputName, () => setTimeout(() => {
        cleanupDir(session.tempDir);
        fastJoinSessions.delete(req.params.sessionId);
    }, 30000));
});

// In-memory session registry: sessionId -> { tempDir, videoPath, audioPath, videoOriginalName }
const addAudioSessions = new Map();

function addAudioSessionOrError(req, res) {
    const sessionId = req.query.session;
    const session = sessionId && addAudioSessions.get(sessionId);
    if (!session) {
        res.status(400).json({ error: 'Invalid or expired session. Please start over.' });
        return null;
    }
    return session;
}

app.post('/api/add-audio/init', (req, res) => {
    try {
        const sessionId = `addaudio_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const tempDir = path.join(ADDAUDIO_TEMP_DIR, sessionId);
        fs.mkdirSync(tempDir);
        addAudioSessions.set(sessionId, { tempDir, videoPath: null, audioPath: null, videoOriginalName: 'video.mp4', createdAt: Date.now() });
        res.json({ sessionId });
    } catch (err) {
        console.error('add-audio init error:', err);
        res.status(500).json({ error: String(err && err.message ? err.message : err) });
    }
});

app.post('/api/add-audio/upload-video', express.raw({ type: '*/*', limit: '2gb' }), (req, res) => {
    const session = addAudioSessionOrError(req, res);
    if (!session) return;
    if (!req.body || !req.body.length) {
        return res.status(400).json({ error: 'No video data received.' });
    }
    const originalName = decodeURIComponent(req.query.filename || 'video.mp4');
    const ext = path.extname(originalName) || '.mp4';
    const videoPath = path.join(session.tempDir, `video${ext}`);
    fs.writeFile(videoPath, req.body, (writeErr) => {
        if (writeErr) {
            console.error('Failed to save uploaded video:', writeErr);
            return res.status(500).json({ error: writeErr.message });
        }
        session.videoPath = videoPath;
        session.videoOriginalName = originalName;
        res.json({ ok: true });
    });
});

app.post('/api/add-audio/upload-audio', express.raw({ type: '*/*', limit: '2gb' }), (req, res) => {
    const session = addAudioSessionOrError(req, res);
    if (!session) return;
    if (!req.body || !req.body.length) {
        return res.status(400).json({ error: 'No audio data received.' });
    }
    const originalName = decodeURIComponent(req.query.filename || 'audio.mp3');
    const ext = path.extname(originalName) || '.mp3';
    const audioPath = path.join(session.tempDir, `audio${ext}`);
    fs.writeFile(audioPath, req.body, (writeErr) => {
        if (writeErr) {
            console.error('Failed to save uploaded audio:', writeErr);
            return res.status(500).json({ error: writeErr.message });
        }
        session.audioPath = audioPath;
        res.json({ ok: true });
    });
});

app.post('/api/add-audio/compile', async (req, res) => {
    const sessionId = req.query.session;
    const session = sessionId && addAudioSessions.get(sessionId);
    if (!session || !session.videoPath || !session.audioPath) {
        return res.status(400).json({ error: 'Upload both a video and an audio file before compiling.' });
    }

    let { mode = 'ducking', videoVolume = 1, audioVolume = 0.18, duckingRatio = 5, offsetSec = 0, shortest = true, loopAudio = true } = req.body || {};
    shortest = (shortest === true || shortest === 'true');
    loopAudio = (loopAudio === true || loopAudio === 'true');

    // Auto-fallback to 'replace' mode if original video has no audio track
    if (mode === 'mix' || mode === 'ducking') {
        const hasAudio = await checkFileHasAudio(session.videoPath);
        if (!hasAudio) {
            console.log('Original video has no audio stream, falling back mode to replace');
            mode = 'replace';
        }
    }
    const offsetMs = Math.max(0, Math.round((parseFloat(offsetSec) || 0) * 1000));
    const vVol = Math.max(0, parseFloat(videoVolume));
    const aVol = Math.max(0, parseFloat(audioVolume));
    const ratio = Math.max(2, Math.min(20, parseFloat(duckingRatio) || 5));
    const delayFilter = offsetMs > 0 ? `adelay=${offsetMs}:all=1,` : '';

    const originalName = req.body.filename || session.videoOriginalName || 'video.mp4';
    const ext = path.extname(originalName) || '.mp4';
    const baseName = path.basename(originalName, ext) || 'video';

    let outputPath = path.join(OUTPUT_DIR, `${baseName}_with_audio${ext}`);
    let counter = 1;
    while (fs.existsSync(outputPath)) {
        outputPath = path.join(OUTPUT_DIR, `${baseName}_with_audio_${counter}${ext}`);
        counter++;
    }

    let filterStr, mapArgs;
    if (mode === 'ducking') {
        // Auto-ducking sidechain compression:
        // [0:a] is voice dialogue from video.
        // [1:a] is background music.
        // When speech is detected on [voice_side] (threshold=0.03), music is ducked by ratio (e.g. 5x).
        // When speech stops, release=700ms smoothly restores music volume.
        filterStr = `[0:a]volume=${vVol},asplit=2[voice_main][voice_side];[1:a]${delayFilter}volume=${aVol}[music_raw];[music_raw][voice_side]sidechaincompress=threshold=0.03:ratio=${ratio}:attack=150:release=700:makeup=1[ducked_music];[voice_main][ducked_music]amix=inputs=2:duration=${(shortest || loopAudio) ? 'first' : 'longest'}:dropout_transition=0:normalize=0,alimiter=limit=-1dB[aout]`;
        mapArgs = ['-map', '0:v:0', '-map', '[aout]'];
    } else if (mode === 'mix') {
        // Mix the new audio with the video's existing audio track (flat levels).
        filterStr = `[0:a]volume=${vVol}[va];[1:a]${delayFilter}volume=${aVol}[na];[va][na]amix=inputs=2:duration=${(shortest || loopAudio) ? 'first' : 'longest'}:dropout_transition=0:normalize=0,alimiter=limit=-1dB[aout]`;
        mapArgs = ['-map', '0:v:0', '-map', '[aout]'];
    } else {
        // Replace mode: drop the video's own audio, use only the new track.
        filterStr = `[1:a]${delayFilter}volume=${aVol}[aout]`;
        mapArgs = ['-map', '0:v:0', '-map', '[aout]'];
    }

    console.log(`Adding audio (${mode}, loop=${loopAudio}): ${session.videoPath} + ${session.audioPath} -> ${outputPath}`);

    const outputOptions = [
        '-filter_complex', filterStr,
        ...mapArgs,
        '-c:v', 'copy',
        '-c:a', 'aac',
        '-b:a', '192k',
        '-movflags', '+faststart'
    ];
    if (shortest || loopAudio) outputOptions.push('-shortest');

    let command = ffmpeg().input(session.videoPath);
    if (loopAudio) {
        command = command.input(session.audioPath).inputOptions(['-stream_loop', '-1']);
    } else {
        command = command.input(session.audioPath);
    }

    command
        .outputOptions(outputOptions)
        .output(outputPath)
        .on('end', () => {
            console.log('Add-audio compile complete:', outputPath);
            res.json({ downloadUrl: `/exports/${path.basename(outputPath)}`, filename: path.basename(outputPath) });
            setTimeout(() => cleanupDir(session.tempDir), 5000);
            addAudioSessions.delete(sessionId);
        })
        .on('error', (err, stdout, stderr) => {
            console.error('Add-audio ffmpeg error:', err.message);
            console.error('FFmpeg stderr:', stderr);
            let message = `FFmpeg error: ${err.message}`;
            if (mode === 'mix' && /Stream map .*0:a.* matches no streams|does not contain any stream/i.test(stderr || '')) {
                message = 'মূল ভিডিওতে কোনো অডিও ট্র্যাক নেই, তাই Mix করা যায়নি। "Replace Original Audio" মোড ব্যবহার করুন।';
            }
            res.status(500).json({ error: message });
            cleanupDir(session.tempDir);
            addAudioSessions.delete(sessionId);
        })
        .run();
});

// --- Fast Direct Timeline Render ---
// Renders the timeline directly with native FFmpeg in 1-2 minutes without
// canvas frame-by-frame seeking. Guarantees 0% jitter on VFR screen recordings.
const DIRECT_RENDER_TEMP_DIR = path.join(DATA_DIR, 'temp_direct_render');
if (!fs.existsSync(DIRECT_RENDER_TEMP_DIR)) fs.mkdirSync(DIRECT_RENDER_TEMP_DIR, { recursive: true });
const directRenderSessions = new Map();

function parseTimemarkToSeconds(tm) {
    if (!tm || typeof tm !== 'string') return 0;
    const parts = tm.split(':');
    if (parts.length === 3) {
        return parseFloat(parts[0]) * 3600 + parseFloat(parts[1]) * 60 + parseFloat(parts[2]);
    }
    return 0;
}

function computeDirectRenderDimensions(aspectRatio, quality = '1080p') {
    const is1080p = quality === '1080p';
    const is480p = quality === '480p';
    const ratioStr = String(aspectRatio || 'original').replace(':', '-').trim().toLowerCase();

    switch (ratioStr) {
        case '9-16':
            if (is480p) return { w: 480, h: 854 };
            return is1080p ? { w: 1080, h: 1920 } : { w: 720, h: 1280 };
        case '16-9':
            if (is480p) return { w: 854, h: 480 };
            return is1080p ? { w: 1920, h: 1080 } : { w: 1280, h: 720 };
        case '1-1':
            if (is480p) return { w: 480, h: 480 };
            return is1080p ? { w: 1080, h: 1080 } : { w: 720, h: 720 };
        case '4-5':
            if (is480p) return { w: 480, h: 600 };
            return is1080p ? { w: 1080, h: 1350 } : { w: 720, h: 900 };
        case 'original':
        default: {
            return is1080p ? { w: 1920, h: 1080 } : (is480p ? { w: 854, h: 480 } : { w: 1280, h: 720 });
        }
    }
}

app.post('/api/fast-direct-render', express.json({ limit: '2048mb' }), async (req, res) => {
    try {
        const {
            clips,
            audioBase64,
            blurRegions,
            duckIntervals,
            textOverlays,
            subtitles,
            subtitleStyle,
            newsTicker,
            extraTracks: extraTracksReq,
            filename: reqFilename,
            totalDuration,
            quality,
            aspectRatio,
            layoutMode,
            backgroundMode,
            targetWidth: reqTargetWidth,
            targetHeight: reqTargetHeight
        } = req.body || {};
        if (!Array.isArray(clips) || clips.length === 0) {
            return res.status(400).json({ error: 'No clips provided for direct render.' });
        }

        const renderId = `direct_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const tempDir = path.join(DIRECT_RENDER_TEMP_DIR, renderId);
        fs.mkdirSync(tempDir, { recursive: true });

        const session = {
            status: 'rendering',
            percent: 0,
            tempDir,
            downloadUrl: null,
            filename: null,
            error: null
        };
        directRenderSessions.set(renderId, session);

        // Auto-cleanup session memory after 2 hours
        setTimeout(() => {
            if (directRenderSessions.has(renderId)) {
                cleanupDir(tempDir);
                directRenderSessions.delete(renderId);
            }
        }, 2 * 60 * 60 * 1000);

        // Return renderId immediately so client can poll
        res.json({ ok: true, renderId });

        // Asynchronous FFmpeg processing
        (async () => {
            try {
                let targetW = parseInt(reqTargetWidth) || 0;
                let targetH = parseInt(reqTargetHeight) || 0;
                if (!targetW || !targetH) {
                    const dims = computeDirectRenderDimensions(aspectRatio, quality || '1080p');
                    targetW = dims.w;
                    targetH = dims.h;
                }
                targetW = Math.round(targetW / 2) * 2;
                targetH = Math.round(targetH / 2) * 2;

                const effectiveLayout = layoutMode || 'fit';
                const effectiveBg = backgroundMode || 'blur';

                let audioPath = null;
                if (audioBase64) {
                    audioPath = path.join(tempDir, 'audio.wav');
                    const cleanB64 = audioBase64.replace(/^data:[^;]+;base64,/, '');
                    fs.writeFileSync(audioPath, Buffer.from(cleanB64, 'base64'));
                }

                // Verify clips exist on disk or save base64
                const inputPaths = [];
                for (let i = 0; i < clips.length; i++) {
                    const c = clips[i];
                    let resolvedClipPath = null;
                    if (c.filePath && fs.existsSync(c.filePath)) {
                        resolvedClipPath = c.filePath;
                    } else if (c.filePath) {
                        const candidate = path.resolve(__dirname, c.filePath);
                        if (fs.existsSync(candidate)) resolvedClipPath = candidate;
                    }
                    if (!resolvedClipPath) {
                        const baseName = path.basename(c.filePath || c.name || '');
                        const candidates = [
                            path.join(require('os').homedir(), 'Downloads', baseName),
                            path.join(OUTPUT_DIR, baseName),
                            path.join(DATA_DIR, 'exports', baseName),
                            path.join(__dirname, 'assets', 'branding', baseName)
                        ];
                        for (const cand of candidates) {
                            if (cand && fs.existsSync(cand)) {
                                resolvedClipPath = cand;
                                break;
                            }
                        }
                    }
                    if (!resolvedClipPath) {
                        if (c.name && /intro/i.test(c.name) && fs.existsSync(path.join(__dirname, 'assets', 'branding', 'intro.mp4'))) {
                            resolvedClipPath = path.join(__dirname, 'assets', 'branding', 'intro.mp4');
                        } else if (c.name && /outro/i.test(c.name) && fs.existsSync(path.join(__dirname, 'assets', 'branding', 'outro.mp4'))) {
                            resolvedClipPath = path.join(__dirname, 'assets', 'branding', 'outro.mp4');
                        }
                    }
                    if (!resolvedClipPath && c.size) {
                        const blobBase = path.join(DATA_DIR, 'IndexedDB', 'http_localhost_4000.indexeddb.blob');
                        if (fs.existsSync(blobBase)) {
                            const findBlobBySize = (dir, targetSize) => {
                                try {
                                    const entries = fs.readdirSync(dir, { withFileTypes: true });
                                    for (const entry of entries) {
                                        const full = path.join(dir, entry.name);
                                        if (entry.isDirectory()) {
                                            const sub = findBlobBySize(full, targetSize);
                                            if (sub) return sub;
                                        } else if (entry.isFile()) {
                                            const st = fs.statSync(full);
                                            if (st.size === targetSize) return full;
                                        }
                                    }
                                } catch (_) {}
                                return null;
                            };
                            const matchBlob = findBlobBySize(blobBase, c.size);
                            if (matchBlob) resolvedClipPath = matchBlob;
                        }
                    }
                    if (resolvedClipPath && fs.existsSync(resolvedClipPath)) {
                        inputPaths.push(resolvedClipPath);
                    } else if (c.base64) {
                        const ext = path.extname(c.name || 'clip.mp4') || '.mp4';
                        const p = path.join(tempDir, `clip_${i}${ext}`);
                        const cleanB64 = c.base64.replace(/^data:[^;]+;base64,/, '');
                        fs.writeFileSync(p, Buffer.from(cleanB64, 'base64'));
                        inputPaths.push(p);
                    } else {
                        throw new Error(`সোর্স ভিডিও ফাইল খুঁজে পাওয়া যায়নি: ${c.name || 'ক্লিপ ' + (i + 1)}`);
                    }
                }

                // Probe each input clip to check if it has native audio
                const probes = await Promise.all(inputPaths.map(p => probeFastJoinClip(p)));
                const anyInputHasAudio = probes.some(p => p && p.hasAudio);
                let hasExtraAudioFile = !!(audioPath && fs.existsSync(audioPath));
                if (hasExtraAudioFile) {
                    try {
                        if (fs.statSync(audioPath).size <= 1000) hasExtraAudioFile = false;
                    } catch (_) { hasExtraAudioFile = false; }
                }

                // If audioBase64 (master audio rendered by Web Audio API) was provided,
                // we use it as the complete master audio and skip native clip audio extraction in FFmpeg.
                const useNativeClipAudio = !hasExtraAudioFile && anyInputHasAudio;

                const filterParts = [];
                const videoLabels = [];
                const audioLabels = [];
                inputPaths.forEach((inp, i) => {
                    const clip = clips[i];
                    const s = Math.max(0, parseFloat(clip.start) || 0);
                    const e = Math.max(s + 0.05, parseFloat(clip.end) || 99999);
                    const fallbackSpd = Math.max(0.25, Math.min(4, parseFloat(clip.speed) || 1));

                    const rawSegs = Array.isArray(clip.speedSegments) && clip.speedSegments.length > 0
                        ? clip.speedSegments
                            .map(seg => ({
                                s: Math.max(0, parseFloat(seg.srcStart) || 0),
                                e: Math.max(0, parseFloat(seg.srcEnd) || 0),
                                spd: Math.max(0.25, Math.min(4, parseFloat(seg.speed) || 1))
                            }))
                            .filter(seg => seg.e > seg.s + 0.02)
                        : [{ s, e, spd: fallbackSpd }];
                    const segs = rawSegs.length > 0 ? rawSegs : [{ s, e, spd: fallbackSpd }];

                    let cropFilter = '';
                    const cx = parseFloat(clip.cropX) || 0;
                    const cy = parseFloat(clip.cropY) || 0;
                    const cw = parseFloat(clip.cropW) || 1;
                    const ch = parseFloat(clip.cropH) || 1;
                    if ((cw > 0 && cw < 0.999) || (ch > 0 && ch < 0.999) || cx > 0.001 || cy > 0.001) {
                        cropFilter = `crop=trunc(iw*${cw.toFixed(4)}/2)*2:trunc(ih*${ch.toFixed(4)}/2)*2:trunc(iw*${cx.toFixed(4)}/2)*2:trunc(ih*${cy.toFixed(4)}/2)*2,`;
                    }

                    // Split source pads when a clip has multiple timed speed segments
                    const vSrcPads = [];
                    if (segs.length === 1) {
                        vSrcPads.push(`[${i}:v]`);
                    } else {
                        const splitLabels = segs.map((_, k) => `[vsrc_${i}_${k}]`);
                        filterParts.push(`[${i}:v]split=${segs.length}${splitLabels.join('')}`);
                        vSrcPads.push(...splitLabels);
                    }

                    const p = probes[i];
                    const aSrcPads = [];
                    if (useNativeClipAudio && p && p.hasAudio) {
                        if (segs.length === 1) {
                            aSrcPads.push(`[${i}:a]`);
                        } else {
                            const asplitLabels = segs.map((_, k) => `[asrc_${i}_${k}]`);
                            filterParts.push(`[${i}:a]asplit=${segs.length}${asplitLabels.join('')}`);
                            aSrcPads.push(...asplitLabels);
                        }
                    }

                    segs.forEach((seg, k) => {
                        const tag = `${i}_${k}`;
                        const baseTrim = `${vSrcPads[k]}${cropFilter}trim=start=${seg.s.toFixed(3)}:end=${seg.e.toFixed(3)},setpts=(PTS-STARTPTS)/${seg.spd.toFixed(3)},fps=30`;

                        if (effectiveLayout === 'fit' && effectiveBg === 'blur') {
                            filterParts.push(`${baseTrim},split=2[fg${tag}][bg${tag}]`);
                            filterParts.push(`[bg${tag}]scale=${targetW}:${targetH}:force_original_aspect_ratio=increase,crop=${targetW}:${targetH},boxblur=25:5[blurred${tag}]`);
                            filterParts.push(`[fg${tag}]scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease[fgscaled${tag}]`);
                            filterParts.push(`[blurred${tag}][fgscaled${tag}]overlay=(W-w)/2:(H-h)/2,setsar=1[v${tag}]`);
                        } else if (effectiveLayout === 'fill') {
                            filterParts.push(`${baseTrim},scale=${targetW}:${targetH}:force_original_aspect_ratio=increase,crop=${targetW}:${targetH},setsar=1[v${tag}]`);
                        } else {
                            filterParts.push(`${baseTrim},scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease,pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2:black,setsar=1[v${tag}]`);
                        }
                        videoLabels.push(`[v${tag}]`);

                        // Audio stream extraction per segment from native video files (pitch-preserving atempo)
                        if (useNativeClipAudio) {
                            if (p && p.hasAudio) {
                                let aFilter = `${aSrcPads[k]}atrim=start=${seg.s.toFixed(3)}:end=${seg.e.toFixed(3)},asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo`;
                                if (Math.abs(seg.spd - 1.0) > 0.01) {
                                    let remSpd = seg.spd;
                                    const tempoFilters = [];
                                    while (remSpd > 2.0) { tempoFilters.push('atempo=2.0'); remSpd /= 2.0; }
                                    while (remSpd < 0.5) { tempoFilters.push('atempo=0.5'); remSpd /= 0.5; }
                                    tempoFilters.push(`atempo=${remSpd.toFixed(3)}`);
                                    aFilter += `,${tempoFilters.join(',')}`;
                                }
                                aFilter += `[a${tag}]`;
                                filterParts.push(aFilter);
                            } else {
                                const segDur = Math.max(0.05, (seg.e - seg.s) / seg.spd);
                                filterParts.push(`aevalsrc=0:d=${segDur.toFixed(3)}:s=48000:c=stereo[a${tag}]`);
                            }
                            audioLabels.push(`[a${tag}]`);
                        }
                    });
                });

                filterParts.push(`${videoLabels.join('')}concat=n=${videoLabels.length}:v=1:a=0[vout]`);

                console.log(`[FastDirectRender] Request received: ${clips.length} clips, ${(blurRegions || []).length} blur regions`);
                let finalVideoLabel = '[vout]';
                if (Array.isArray(blurRegions) && blurRegions.length > 0) {
                    let currentVLabel = '[vout]';
                    let validBlurCount = 0;
                    blurRegions.forEach((br) => {
                        const rawX = parseFloat(br.x) || 0;
                        const rawY = parseFloat(br.y) || 0;
                        const rawW = parseFloat(br.w) || 0;
                        const rawH = parseFloat(br.h) || 0;

                        // Clamping and even-number alignment
                        let rx = Math.max(0, Math.min(targetW - 4, Math.floor(rawX / 2) * 2));
                        let ry = Math.max(0, Math.min(targetH - 4, Math.floor(rawY / 2) * 2));
                        let rw = Math.max(4, Math.min(targetW - rx, Math.floor(rawW / 2) * 2));
                        let rh = Math.max(4, Math.min(targetH - ry, Math.floor(rawH / 2) * 2));

                        if (rw < 4 || rh < 4) return;

                        const sSec = Math.max(0, parseFloat(br.startSec !== undefined ? br.startSec : (br.start !== undefined ? br.start : 0)) || 0);
                        const eSec = Math.max(sSec + 0.05, parseFloat(br.endSec !== undefined ? br.endSec : (br.end !== undefined ? br.end : 999999)) || 999999);
                        const rawIntensity = parseFloat(br.intensity) || 25;
                        const blurSize = Math.max(8, Math.min(Math.min(rw, rh), Math.round(rawIntensity * (targetW / 1280))));

                        // --- Tracking Keyframes: build dynamic x/y FFmpeg expressions ---
                        const kfs = Array.isArray(br.trackKeyframes) && br.trackKeyframes.length >= 2
                            ? br.trackKeyframes.slice().sort((a, b) => a.t - b.t)
                            : null;

                        let cropXExpr, cropYExpr, overlayXExpr, overlayYExpr;

                        if (kfs) {
                            // Build piecewise-linear FFmpeg expression for x and y
                            // FFmpeg expression: if(lt(t,t1), lerp(x0,x1,t), if(lt(t,t2), lerp(x1,x2,t), ...))
                            // We use: x0 + (x1-x0)*(t-t0)/(t1-t0) clamped to segment bounds
                            const buildExpr = (axis) => {
                                // Build from innermost outward (last segment first)
                                let expr = String(Math.round(kfs[kfs.length - 1][axis] / 2) * 2);
                                for (let ki = kfs.length - 2; ki >= 0; ki--) {
                                    const a = kfs[ki], b = kfs[ki + 1];
                                    const ax = Math.round(a[axis] / 2) * 2;
                                    const bx = Math.round(b[axis] / 2) * 2;
                                    const span = b.t - a.t;
                                    if (span <= 0) continue;
                                    // Linear interp: ax + (bx-ax)*(t-at)/span
                                    const delta = bx - ax;
                                    const interpExpr = delta === 0
                                        ? String(ax)
                                        : `(${ax}+${delta}*(t-${a.t.toFixed(3)})/${span.toFixed(3)})`;
                                    expr = `if(between(t,${a.t.toFixed(3)},${b.t.toFixed(3)}),${interpExpr},${expr})`;
                                }
                                // Before first keyframe: use first kf value
                                const firstVal = Math.round(kfs[0][axis] / 2) * 2;
                                expr = `if(lt(t,${kfs[0].t.toFixed(3)}),${firstVal},${expr})`;
                                return expr;
                            };
                            cropXExpr = buildExpr('x');
                            cropYExpr = buildExpr('y');
                            overlayXExpr = cropXExpr;
                            overlayYExpr = cropYExpr;
                        } else {
                            cropXExpr = String(rx);
                            cropYExpr = String(ry);
                            overlayXExpr = String(rx);
                            overlayYExpr = String(ry);
                        }

                        const nextVLabel = `[vblur_${validBlurCount}]`;
                        filterParts.push(`${currentVLabel}split=2[vb_${validBlurCount}][vc_${validBlurCount}]`);
                        if (kfs) {
                            // Dynamic crop: use 'x' and 'y' as eval expressions
                            filterParts.push(`[vc_${validBlurCount}]crop=${rw}:${rh}:${cropXExpr}:${cropYExpr}:exact=1,avgblur=sizeX=${blurSize}:sizeY=${blurSize}[vbl_${validBlurCount}]`);
                            filterParts.push(`[vb_${validBlurCount}][vbl_${validBlurCount}]overlay=${overlayXExpr}:${overlayYExpr}:enable='between(t,${sSec.toFixed(3)},${eSec.toFixed(3)})'${nextVLabel}`);
                        } else {
                            filterParts.push(`[vc_${validBlurCount}]crop=${rw}:${rh}:${rx}:${ry},avgblur=sizeX=${blurSize}:sizeY=${blurSize}[vbl_${validBlurCount}]`);
                            filterParts.push(`[vb_${validBlurCount}][vbl_${validBlurCount}]overlay=${rx}:${ry}:enable='between(t,${sSec.toFixed(3)},${eSec.toFixed(3)})'${nextVLabel}`);
                        }
                        currentVLabel = nextVLabel;
                        validBlurCount++;
                    });
                    if (validBlurCount > 0) {
                        finalVideoLabel = currentVLabel;
                    }
                }

                // ══════════════════════════════════════════════════════════════════
                // Ultra-Fast: Extra Track Image / Video Overlays
                // ══════════════════════════════════════════════════════════════════
                const extraTrackList = Array.isArray(extraTracksReq) ? extraTracksReq : [];
                const extraTrackInputPaths = [];

                for (let eti = 0; eti < extraTrackList.length; eti++) {
                    const et = extraTrackList[eti];
                    if (!et) continue;
                    let etPath = '';
                    if (et.filePath && fs.existsSync(et.filePath)) {
                        etPath = et.filePath;
                    } else if (et.filePath) {
                        const candidate = path.resolve(__dirname, et.filePath);
                        if (fs.existsSync(candidate)) etPath = candidate;
                    }
                    if (!etPath && et.base64) {
                        let ext = et.type === 'gif' ? '.gif' : (et.type === 'image' ? '.png' : '.mp4');
                        const mimeMatch = String(et.base64).match(/^data:(image|video)\/([a-z0-9+.-]+);base64,/i);
                        if (mimeMatch) {
                            const sub = mimeMatch[2].toLowerCase();
                            if (sub === 'webm') ext = '.webm';
                            else if (sub === 'quicktime') ext = '.mov';
                            else if (sub === 'x-matroska') ext = '.mkv';
                            else if (sub === 'mp4') ext = '.mp4';
                            else if (sub === 'gif') ext = '.gif';
                            else if (sub === 'png') ext = '.png';
                            else if (sub === 'jpeg' || sub === 'jpg') ext = '.jpg';
                            else if (sub === 'webp') ext = '.webp';
                        } else if (et.name && path.extname(et.name)) {
                            ext = path.extname(et.name).toLowerCase();
                        }
                        etPath = path.join(tempDir, `extra_${eti}${ext}`);
                        const cleanB64 = et.base64.replace(/^data:[^;]+;base64,/, '');
                        fs.writeFileSync(etPath, Buffer.from(cleanB64, 'base64'));
                    }
                    if (etPath) {
                        extraTrackInputPaths.push({ path: etPath, meta: et, probe: null });
                    }
                }

                // Probe video extra tracks (e.g., to detect VP8/VP9 WebM alpha streams)
                await Promise.all(extraTrackInputPaths.map(async (et) => {
                    if (et.meta && et.meta.type === 'video') {
                        et.probe = await probeFastJoinClip(et.path);
                    }
                }));

                // Apply extra track overlays on top of finalVideoLabel
                // Each extra track clip is overlaid with time-based enable expressions
                for (let eti = 0; eti < extraTrackInputPaths.length; eti++) {
                    const { path: etPath, meta: et } = extraTrackInputPaths[eti];
                    const etInputIdx = inputPaths.length + (hasExtraAudioFile ? 1 : 0) + eti;
                    const etStart = Math.max(0, parseFloat(et.timelineOffset) || 0);
                    const etSrcStart = Math.max(0, parseFloat(et.sourceStart) || 0);
                    const etSrcEnd = Math.max(etSrcStart + 0.1, parseFloat(et.sourceEnd) || 5);
                    const etDur = etSrcEnd - etSrcStart;
                    const etEnd = etStart + etDur;

                    // Calculate pixel position: support exact Top-Left (matching Canvas coordinate system)
                    // or legacy center-anchored positioning.
                    const hasTransform = !!et.hasTransform;
                    const isTopLeft = !!et.isTopLeft || (typeof et.posX === 'number' && typeof et.posY === 'number');

                    const cw = Math.max(0.02, typeof et.posW === 'number' ? et.posW : (typeof et.transformW === 'number' ? et.transformW : 1.0));
                    const overlayW = Math.round(cw * targetW / 2) * 2;

                    let overlayPos = '0:0';
                    if (isTopLeft) {
                        // Exact top-left normalized coordinates (0,0 is top-left, matching Canvas exactly)
                        const px = Math.max(-0.5, Math.min(1.5, typeof et.posX === 'number' ? et.posX : (et.transformX || 0)));
                        const py = Math.max(-0.5, Math.min(1.5, typeof et.posY === 'number' ? et.posY : (et.transformY || 0)));
                        overlayPos = `(W*${px.toFixed(4)}):(H*${py.toFixed(4)})`;
                    } else if (hasTransform) {
                        const cx = typeof et.transformX === 'number' ? et.transformX : 0.5;
                        const cy = typeof et.transformY === 'number' ? et.transformY : 0.5;
                        overlayPos = `(W*${cx.toFixed(4)}-w/2):(H*${cy.toFixed(4)}-h/2)`;
                    }

                    const opacity = (typeof et.opacity === 'number' && et.opacity >= 0 && et.opacity <= 1.0) ? et.opacity : 1.0;
                    const opacityFilter = (opacity < 0.99) ? `,colorchannelmixer=aa=${opacity.toFixed(2)}` : '';

                    const nextLabel = `[etv_${eti}]`;
                    const scaledLabel = `[etscaled_${eti}]`;

                    if (et.type === 'gif') {
                        // Animated GIF: scale with lanczos + format=rgba + optional opacity
                        // GIF inputs are added with -ignore_loop 0 -stream_loop -1 via inputOptions
                        if (hasTransform) {
                            filterParts.push(`[${etInputIdx}:v]scale=${overlayW}:-2:flags=lanczos,format=rgba${opacityFilter}${scaledLabel}`);
                            filterParts.push(`${finalVideoLabel}${scaledLabel}overlay=${overlayPos}:enable='between(t,${etStart.toFixed(3)},${etEnd.toFixed(3)})'${nextLabel}`);
                        } else {
                            filterParts.push(`[${etInputIdx}:v]scale=${targetW}:${targetH}:force_original_aspect_ratio=increase,crop=${targetW}:${targetH},format=rgba${opacityFilter},setsar=1${scaledLabel}`);
                            filterParts.push(`${finalVideoLabel}${scaledLabel}overlay=0:0:enable='between(t,${etStart.toFixed(3)},${etEnd.toFixed(3)})'${nextLabel}`);
                        }
                    } else if (et.type === 'image') {
                        // Static image: loop + monotonic PTS + scale + format=rgba + optional opacity
                        if (hasTransform) {
                            filterParts.push(`[${etInputIdx}:v]loop=loop=-1:size=1:start=0,setpts=N/FRAME_RATE/TB,scale=${overlayW}:-2:flags=lanczos,format=rgba${opacityFilter}${scaledLabel}`);
                            filterParts.push(`${finalVideoLabel}${scaledLabel}overlay=${overlayPos}:enable='between(t,${etStart.toFixed(3)},${etEnd.toFixed(3)})'${nextLabel}`);
                        } else {
                            // Full-cover: scale to fill canvas and center-crop
                            filterParts.push(`[${etInputIdx}:v]loop=loop=-1:size=1:start=0,setpts=N/FRAME_RATE/TB,scale=${targetW}:${targetH}:force_original_aspect_ratio=increase,crop=${targetW}:${targetH},format=rgba${opacityFilter},setsar=1${scaledLabel}`);
                            filterParts.push(`${finalVideoLabel}${scaledLabel}overlay=0:0:enable='between(t,${etStart.toFixed(3)},${etEnd.toFixed(3)})'${nextLabel}`);
                        }
                    } else {
                        // Video clip: trim, normalize VFR/timestamps, preserve RGBA alpha, scale
                        const videoSetup = `trim=start=${etSrcStart.toFixed(3)}:end=${etSrcEnd.toFixed(3)},setpts=PTS-STARTPTS,fps=30,setpts=PTS+${etStart.toFixed(3)}/TB,format=rgba${opacityFilter}`;
                        if (hasTransform) {
                            filterParts.push(`[${etInputIdx}:v]${videoSetup},scale=${overlayW}:-2:flags=lanczos${scaledLabel}`);
                            filterParts.push(`${finalVideoLabel}${scaledLabel}overlay=${overlayPos}:enable='between(t,${etStart.toFixed(3)},${etEnd.toFixed(3)})'${nextLabel}`);
                        } else {
                            filterParts.push(`[${etInputIdx}:v]${videoSetup},scale=${targetW}:${targetH}:force_original_aspect_ratio=increase,crop=${targetW}:${targetH},setsar=1${scaledLabel}`);
                            filterParts.push(`${finalVideoLabel}${scaledLabel}overlay=0:0:enable='between(t,${etStart.toFixed(3)},${etEnd.toFixed(3)})'${nextLabel}`);
                        }
                    }
                    finalVideoLabel = nextLabel;
                }

                // ══════════════════════════════════════════════════════════════════
                // Ultra-Fast: Normal Text Overlays (FFmpeg drawtext filter)
                // Only simple/solid-color text with no animation/box/curve
                // ══════════════════════════════════════════════════════════════════
                const textOverlayList = Array.isArray(textOverlays) ? textOverlays : [];
                const textFontDirectories = [
                    path.join(process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows', 'Fonts'),
                    path.join(os.homedir(), 'AppData', 'Local', 'Microsoft', 'Windows', 'Fonts'),
                    '/usr/share/fonts/truetype/noto',
                    '/usr/share/fonts/truetype/lohit-bengali',
                    '/Library/Fonts'
                ];
                const resolveTextFont = (names) => {
                    for (const directory of textFontDirectories) {
                        for (const name of names) {
                            const candidate = path.join(directory, name);
                            if (fs.existsSync(candidate)) return candidate;
                        }
                    }
                    return null;
                };
                const bengaliRegularFont = resolveTextFont([
                    'Nirmala.ttf',
                    'NotoSansBengali-Regular.ttf',
                    'Lohit-Bengali.ttf'
                ]);
                const bengaliBoldFont = resolveTextFont([
                    'NirmalaB.ttf',
                    'NotoSansBengali-Bold.ttf'
                ]) || bengaliRegularFont;
                for (let toi = 0; toi < textOverlayList.length; toi++) {
                    const to = textOverlayList[toi];
                    if (!to || !to.text) continue;

                    // Convert normalized x/y (0-1 canvas fraction) to pixel position
                    const toX = Math.round((parseFloat(to.x) || 0.5) * targetW);
                    const toY = Math.round((parseFloat(to.y) || 0.5) * targetH);
                    const toFontSize = Math.round((parseFloat(to.fontSize) || 36) * (targetW / 1280));
                    const toStartSec = Math.max(0, parseFloat(to.startSec) || 0);
                    const toEndSec = Math.max(toStartSec + 0.1, parseFloat(to.endSec) || 9999);

                    // Sanitize color: FFmpeg wants 0xRRGGBB or 0xAARRGGBB format
                    let toColor = (to.color || '#ffffff').replace('#', '0x');
                    if (toColor.length === 4) toColor = '0x' + toColor[2] + toColor[2] + toColor[3] + toColor[3] + toColor[4] + toColor[4]; // expand short hex
                    
                    // Sanitize text: escape FFmpeg special chars
                    const toText = String(to.text || '')
                        .replace(/\\/g, '\\\\')
                        .replace(/'/g, "\\'")
                        .replace(/:/g, '\\:')
                        .replace(/,/g, '\\,')
                        .replace(/\[/g, '\\[')
                        .replace(/]/g, '\\]');

                    const isBold = !!to.isBold ? 1 : 0;
                    const isItalic = !!to.isItalic ? 1 : 0;
                    const hasBengaliText = /[\u0980-\u09FF]/.test(String(to.text));
                    const bengaliFont = hasBengaliText
                        ? (isBold ? bengaliBoldFont : bengaliRegularFont)
                        : null;
                    const fontFileOption = bengaliFont
                        ? `:fontfile='${bengaliFont.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'")}'`
                        : '';
                    const textShapingOption = hasBengaliText ? ':text_shaping=1' : '';

                    // FFmpeg drawtext: x/y relative to output canvas (anchor=center via x-tw/2, y-th/2)
                    const drawtextFilter = `drawtext=text='${toText}'${fontFileOption}:fontsize=${toFontSize}:fontcolor=${toColor}:x=(w*${(parseFloat(to.x)||0.5).toFixed(4)}-tw/2):y=(h*${(parseFloat(to.y)||0.5).toFixed(4)}-th/2)${textShapingOption}:enable='between(t,${toStartSec.toFixed(3)},${toEndSec.toFixed(3)})'`;

                    const nextTLabel = `[txt_${toi}]`;
                    filterParts.push(`${finalVideoLabel}${drawtextFilter}${nextTLabel}`);
                    finalVideoLabel = nextTLabel;
                }

                // Ultra-Fast: Timestamped subtitles.  Use libass rather than
                // drawtext: libass uses HarfBuzz for Bengali conjuncts/car
                // shaping, matching the browser preview. drawtext can render
                // each Unicode glyph separately in some Windows builds.
                const subtitleList = Array.isArray(subtitles) ? subtitles : [];
                const subtitleCfg = subtitleStyle && typeof subtitleStyle === 'object' ? subtitleStyle : {};
                const subtitleFontSize = Math.max(18, Math.round((Number(subtitleCfg.fontSizePct) || 0.045) * targetH));
                const assColor = (hex, fallback) => {
                    const value = /^#[0-9a-f]{6}$/i.test(String(hex || '')) ? String(hex).slice(1) : fallback;
                    return `&H00${value.slice(4, 6)}${value.slice(2, 4)}${value.slice(0, 2)}`;
                };
                const subtitleColor = assColor(subtitleCfg.color, 'FFFFFF');
                const subtitleHighlightColor = assColor(subtitleCfg.highlightColor, 'FFE600');
                const subtitleLineHighlightColor = assColor(subtitleCfg.lineHighlightColor, 'FFE600');
                const wordHighlightEnabled = !!subtitleCfg.highlightEnabled;
                const subtitleOutline = assColor(subtitleCfg.outlineColor, '000000');
                const subtitleBorder = Math.max(1, Math.min(8, Number(subtitleCfg.outlineWidth) || 3));
                const subtitleAlignment = subtitleCfg.position === 'top' ? 8 : (subtitleCfg.position === 'middle' ? 5 : 2);
                const assTimestamp = seconds => {
                    const cs = Math.max(0, Math.round(seconds * 100));
                    const h = Math.floor(cs / 360000);
                    const m = Math.floor((cs % 360000) / 6000);
                    const s = Math.floor((cs % 6000) / 100);
                    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
                };
                const assEscape = text => String(text || '')
                    .replace(/\\/g, '\\\\')
                    .replace(/[{}]/g, '')
                    .replace(/[\r\n]+/g, '\\N');
                // ASS karaoke tags keep the browser preview's simple, evenly
                // paced word-by-word animation.  PrimaryColour is the colour
                // after a word has been spoken; SecondaryColour is its colour
                // while it is waiting to be highlighted.
                const assKaraokeText = (text, cueStart, cueEnd) => {
                    const words = String(text || '').trim().split(/\s+/).filter(Boolean);
                    if (!wordHighlightEnabled || words.length < 2) return assEscape(text);
                    const durationCs = Math.max(words.length, Math.round(Math.max(0.01, cueEnd - cueStart) * 100));
                    const baseDuration = Math.floor(durationCs / words.length);
                    let extraCs = durationCs % words.length;
                    return words.map(word => {
                        const wordDuration = baseDuration + (extraCs-- > 0 ? 1 : 0);
                        return `{\\k${wordDuration}}${assEscape(word)}`;
                    }).join(' ');
                };
                const validSubtitleCues = subtitleList.filter(cue => cue && String(cue.text || '').trim());
                if (validSubtitleCues.length) {
                    const assLines = [
                        '[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${targetW}`, `PlayResY: ${targetH}`,
                        '', '[V4+ Styles]',
                        'Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding',
                        `Style: Bengali,Nirmala UI,${subtitleFontSize},${wordHighlightEnabled ? subtitleHighlightColor : subtitleColor},${subtitleColor},${subtitleOutline},&H80000000,1,0,0,0,100,100,0,0,1,${subtitleBorder},0,${subtitleAlignment},48,48,${Math.round(targetH * 0.08)},1`,
                        '', '[Events]', 'Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text'
                    ];
                    validSubtitleCues.forEach(cue => {
                        const cueStart = Math.max(0, Number(cue.startSec) || 0);
                        const cueEnd = Math.max(cueStart + 0.1, Number(cue.endSec) || cueStart + 3);
                        const lineColorOverride = cue.lineHighlight
                            ? `{\\c${subtitleLineHighlightColor}}`
                            : '';
                        assLines.push(`Dialogue: 0,${assTimestamp(cueStart)},${assTimestamp(cueEnd)},Bengali,,0,0,0,,${lineColorOverride}${assKaraokeText(cue.text, cueStart, cueEnd)}`);
                    });
                    const subtitleAssPath = path.join(tempDir, 'subtitles.ass');
                    fs.writeFileSync(subtitleAssPath, `\ufeff${assLines.join('\r\n')}\r\n`, 'utf8');
                    const assFilterPath = subtitleAssPath.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
                    const fontDirectory = path.join(process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows', 'Fonts')
                        .replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
                    const nextSubtitleLabel = '[subtitles_ass]';
                    filterParts.push(`${finalVideoLabel}ass=filename='${assFilterPath}':fontsdir='${fontDirectory}'${nextSubtitleLabel}`);
                    finalVideoLabel = nextSubtitleLabel;
                }

                const tickerSpriteInputPaths = [];
                if (newsTicker && (newsTicker.text || newsTicker.label)) {
                    const tickerStartSec = Math.max(0, Number(newsTicker.startSec) || 0);
                    const requestedTickerEndSec = Number(newsTicker.endSec);
                    const tickerEndSec = Number.isFinite(requestedTickerEndSec)
                        ? Math.max(tickerStartSec, requestedTickerEndSec)
                        : Math.max(tickerStartSec, parseFloat(totalDuration) || tickerStartSec);
                    const tickerHeightPercent = Math.max(4, Math.min(18, Number(newsTicker.heightPercent) || 8));
                    const tickerHeight = Math.max(24, Math.min(targetH, Math.round(targetH * tickerHeightPercent / 100)));
                    const tickerY = newsTicker.position === 'top' ? 0 : targetH - tickerHeight;
                    const tickerFontScale = targetW / 1280;
                    const tickerFontSize = Math.max(1, Math.round((Number(newsTicker.fontSize) || 24) * tickerFontScale));
                    const tickerLabelFontSize = Math.max(1, Math.round(tickerFontSize * 0.95));
                    const tickerSpeed = Math.max(10, Math.min(1000, Number(newsTicker.speed) || 90));
                    const tickerGap = Math.max(60, Math.round(targetW * 0.15));
                    const sanitizeTickerColor = (value, fallback) => /^#[0-9a-f]{6}$/i.test(String(value || ''))
                        ? `0x${String(value).slice(1).toUpperCase()}`
                        : fallback;
                    const tickerTextColor = sanitizeTickerColor(newsTicker.textColor, '0xFFFFFF');
                    const tickerBackgroundColor = sanitizeTickerColor(newsTicker.backgroundColor, '0xDC2626');
                    const tickerText = String(newsTicker.text || '').replace(/[\r\n]+/g, ' ');
                    const tickerLabel = String(newsTicker.label || '').replace(/[\r\n]+/g, ' ');
                    const tickerTextPath = path.join(tempDir, 'news-ticker-text.txt');
                    const tickerLabelPath = path.join(tempDir, 'news-ticker-label.txt');
                    fs.writeFileSync(tickerTextPath, tickerText, 'utf8');
                    fs.writeFileSync(tickerLabelPath, tickerLabel, 'utf8');

                    const escapeFfmpegPath = (filePath) => filePath
                        .replace(/\\/g, '/')
                        .replace(/:/g, '\\:')
                        .replace(/'/g, "\\'");
                    const regularTickerFont = bengaliRegularFont;
                    const boldTickerFont = bengaliBoldFont;
                    const tickerFontOption = regularTickerFont
                        ? `fontfile='${escapeFfmpegPath(regularTickerFont)}'`
                        : `font='Arial'`;
                    const tickerBoldFontOption = boldTickerFont
                        ? `fontfile='${escapeFfmpegPath(boldTickerFont)}'`
                        : `font='Arial'`;
                    const tickerEnable = `between(t,${tickerStartSec.toFixed(3)},${tickerEndSec.toFixed(3)})`;

                    const nextTickerBackgroundLabel = '[ticker_bg]';
                    filterParts.push(
                        `${finalVideoLabel}drawbox=x=0:y=${tickerY}:w=${targetW}:h=${tickerHeight}:color=${tickerBackgroundColor}:t=fill:enable='${tickerEnable}'${nextTickerBackgroundLabel}`
                    );
                    finalVideoLabel = nextTickerBackgroundLabel;

                    const hasTickerSprites = (!tickerText || (
                        typeof newsTicker.scrollSpriteBase64 === 'string'
                        && Number.isFinite(Number(newsTicker.scrollCycleWidth))
                        && Number(newsTicker.scrollCycleWidth) > 0
                    )) && (!tickerLabel || (
                        typeof newsTicker.labelSpriteBase64 === 'string'
                        && Number.isFinite(Number(newsTicker.labelWidth))
                        && Number(newsTicker.labelWidth) > 0
                    ));
                    if (hasTickerSprites) {
                        const writeTickerSprite = (dataUrl, filename) => {
                            const match = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
                            if (!match) throw new Error('Invalid ticker sprite image in Ultra-Fast export request.');
                            const imageBuffer = Buffer.from(match[1], 'base64');
                            if (!imageBuffer.length) throw new Error('Ticker sprite image is empty.');
                            const spritePath = path.join(tempDir, filename);
                            fs.writeFileSync(spritePath, imageBuffer);
                            tickerSpriteInputPaths.push(spritePath);
                            return inputPaths.length + (hasExtraAudioFile ? 1 : 0)
                                + extraTrackInputPaths.length + tickerSpriteInputPaths.length - 1;
                        };

                        if (tickerText) {
                            const scrollCycleWidth = Math.max(1, Math.round(Number(newsTicker.scrollCycleWidth) || 0));
                            const scrollInputIndex = writeTickerSprite(newsTicker.scrollSpriteBase64, 'news-ticker-scroll.png');
                            const scrollSourceLabel = '[ticker_scroll_source]';
                            filterParts.push(
                                `[${scrollInputIndex}:v]loop=loop=-1:size=1:start=0,setpts=N/(30*TB),format=rgba${scrollSourceLabel}`
                            );
                            const nextTickerTextLabel = '[ticker_scroll]';
                            const scrollSpriteOffset = Math.max(0, Math.round(Number(newsTicker.scrollSpriteOffset) || 0));
                            filterParts.push(
                                `${finalVideoLabel}${scrollSourceLabel}overlay=x=-(${scrollSpriteOffset}+mod((t-${tickerStartSec.toFixed(3)})*${tickerSpeed}\\,${scrollCycleWidth})):y=${tickerY}:enable='${tickerEnable}'${nextTickerTextLabel}`
                            );
                            finalVideoLabel = nextTickerTextLabel;
                        }

                        if (tickerLabel) {
                            const labelWidth = Math.max(1, Math.min(targetW, Math.round(Number(newsTicker.labelWidth) || 1)));
                            const nextTickerLabelCover = '[ticker_label_cover]';
                            filterParts.push(
                                `${finalVideoLabel}drawbox=x=0:y=${tickerY}:w=${labelWidth}:h=${tickerHeight}:color=${tickerBackgroundColor}:t=fill:enable='${tickerEnable}'${nextTickerLabelCover}`
                            );
                            const nextTickerLabelBackground = '[ticker_label_bg]';
                            filterParts.push(
                                `${nextTickerLabelCover}drawbox=x=0:y=${tickerY}:w=${labelWidth}:h=${tickerHeight}:color=black@0.35:t=fill:enable='${tickerEnable}'${nextTickerLabelBackground}`
                            );
                            const labelInputIndex = writeTickerSprite(newsTicker.labelSpriteBase64, 'news-ticker-label.png');
                            const labelSourceLabel = '[ticker_label_source]';
                            filterParts.push(
                                `[${labelInputIndex}:v]loop=loop=-1:size=1:start=0,setpts=N/(30*TB),format=rgba${labelSourceLabel}`
                            );
                            const nextTickerLabel = '[ticker_label]';
                            filterParts.push(
                                `${nextTickerLabelBackground}${labelSourceLabel}overlay=x=0:y=${tickerY}:enable='${tickerEnable}'${nextTickerLabel}`
                            );
                            finalVideoLabel = nextTickerLabel;
                        }
                    } else if (tickerText) {
                        const copyCount = Math.min(12, Math.ceil(targetW / tickerGap) + 2);
                        for (let copyIndex = 0; copyIndex < copyCount; copyIndex++) {
                            const nextTickerTextLabel = `[ticker_text_${copyIndex}]`;
                            const tickerTextFilter = `drawtext=textfile='${escapeFfmpegPath(tickerTextPath)}':${tickerFontOption}:fontsize=${tickerFontSize}:fontcolor=${tickerTextColor}:x=w-mod((t-${tickerStartSec.toFixed(3)})*${tickerSpeed}\\,tw+${tickerGap})-${copyIndex}*(tw+${tickerGap}):y=${tickerY}+(${tickerHeight}-th)/2:enable='${tickerEnable}'`;
                            filterParts.push(`${finalVideoLabel}${tickerTextFilter}${nextTickerTextLabel}`);
                            finalVideoLabel = nextTickerTextLabel;
                        }
                    }

                    if (tickerLabel && !hasTickerSprites) {
                        const labelWidth = Math.min(
                            targetW,
                            Math.max(
                                tickerHeight,
                                Math.round(Array.from(tickerLabel).length * tickerLabelFontSize * 0.6 + tickerHeight * 0.7)
                            )
                        );
                        const nextTickerLabelBackground = '[ticker_label_bg]';
                        filterParts.push(
                            `${finalVideoLabel}drawbox=x=0:y=${tickerY}:w=${labelWidth}:h=${tickerHeight}:color=black@0.35:t=fill:enable='${tickerEnable}'${nextTickerLabelBackground}`
                        );
                        const nextTickerLabel = '[ticker_label]';
                        const tickerLabelFilter = `drawtext=textfile='${escapeFfmpegPath(tickerLabelPath)}':${tickerBoldFontOption}:fontsize=${tickerLabelFontSize}:fontcolor=${tickerTextColor}:x=${Math.round(tickerHeight * 0.35)}:y=${tickerY}+(${tickerHeight}-th)/2:enable='${tickerEnable}'`;
                        filterParts.push(`${nextTickerLabelBackground}${tickerLabelFilter}${nextTickerLabel}`);
                        finalVideoLabel = nextTickerLabel;
                    }
                }

                let currentALabel = null;
                if (useNativeClipAudio && audioLabels.length > 0) {
                    filterParts.push(`${audioLabels.join('')}concat=n=${audioLabels.length}:v=0:a=1[aclipout]`);
                    currentALabel = '[aclipout]';
                    if (Array.isArray(duckIntervals) && duckIntervals.length > 0) {
                        let volExpr = '1';
                        duckIntervals.forEach(di => {
                            const s = Math.max(0, parseFloat(di.start) || 0);
                            const e = Math.max(s + 0.05, parseFloat(di.end) || 0);
                            const r = Math.max(0, Math.min(1, parseFloat(di.ratio) || 0));
                            volExpr = `if(between(t\\,${s.toFixed(3)}\\,${e.toFixed(3)})\\,${r.toFixed(3)}\\,${volExpr})`;
                        });
                        filterParts.push(`${currentALabel}volume=eval=frame:volume='${volExpr}'[aclipducked]`);
                        currentALabel = '[aclipducked]';
                    }
                }

                if (hasExtraAudioFile) {
                    const audioIdx = inputPaths.length;
                    // Master mixed audio rendered by Web Audio API -- map cleanly with zero distortion or dynaudnorm artifacts
                    filterParts.push(`[${audioIdx}:a]aformat=sample_rates=48000:channel_layouts=stereo[aout]`);
                } else if (useNativeClipAudio && currentALabel) {
                    // No extra audio tracks or effects -- use native video audio pass-through cleanly
                    filterParts.push(`${currentALabel}aformat=sample_rates=48000:channel_layouts=stereo[aout]`);
                } else {
                    // No audio at all -- generate silence matching totalDuration so FFmpeg output mapping does not fail
                    const silenceDur = Math.max(0.1, parseFloat(totalDuration) || 1);
                    filterParts.push(`aevalsrc=0:d=${silenceDur.toFixed(3)}:s=48000:c=stereo[aout]`);
                }

                let outFilename = safeJoinName(reqFilename || `direct-render-${Date.now()}.mp4`);
                if (!outFilename.toLowerCase().endsWith('.mp4')) outFilename += '.mp4';
                let compiledPath = path.join(OUTPUT_DIR, outFilename);
                let counter = 1;
                const baseName = path.basename(outFilename, '.mp4');
                while (fs.existsSync(compiledPath)) {
                    compiledPath = path.join(OUTPUT_DIR, `${baseName}_${counter}.mp4`);
                    counter++;
                }

                const cmd = ffmpeg();
                inputPaths.forEach(p => cmd.input(p));
                if (hasExtraAudioFile) {
                    cmd.input(audioPath);
                }
                // Add extra track image/video inputs
                // GIF files need -ignore_loop 0 and -stream_loop -1 so they animate properly.
                // VP8/VP9 WebM inputs require libvpx/libvpx-vp9 explicitly so FFmpeg decodes their alpha channel.
                extraTrackInputPaths.forEach(et => {
                    const isGifInput = et.meta && et.meta.type === 'gif';
                    const isVideoInput = et.meta && et.meta.type === 'video';
                    const opts = [];
                    if (isGifInput) {
                        opts.push('-ignore_loop', '0', '-stream_loop', '-1');
                    } else if (isVideoInput) {
                        const codec = (et.probe && et.probe.videoCodec) || '';
                        if (codec === 'vp9' || (!codec && /\.webm$/i.test(et.path))) {
                            opts.push('-c:v', 'libvpx-vp9');
                        } else if (codec === 'vp8') {
                            opts.push('-c:v', 'libvpx');
                        }
                        if (et.meta.loopVideo) {
                            opts.push('-stream_loop', '-1');
                        }
                    }
                    if (opts.length > 0) {
                        cmd.input(et.path).inputOptions(opts);
                    } else {
                        cmd.input(et.path);
                    }
                });
                tickerSpriteInputPaths.forEach(spritePath => cmd.input(spritePath));

                const estDuration = Math.max(0.1, parseFloat(totalDuration) || 0);

                const encoding = getFfmpegEncodingOptions(quality || '1080p', false, true);

                // Hundreds of subtitle cues create a filter graph longer than
                // Windows' CreateProcess command-line limit, which crashes
                // Fast Render with "spawn ENAMETOOLONG".  Give FFmpeg the
                // graph in a temporary script instead of passing it inline.
                const filterScriptPath = path.join(tempDir, 'render-filtergraph.txt');
                fs.writeFileSync(filterScriptPath, `${filterParts.join(';\n')}\n`, 'utf8');

                const outputOptions = [
                    '-filter_complex_script', filterScriptPath,
                    '-map', finalVideoLabel,
                    '-map', '[aout]',
                    ...encoding.audioOptions,
                    ...encoding.videoOptions,
                    '-r', '30',
                    '-fps_mode', 'cfr',
                    '-g', '60',
                    '-keyint_min', '30',
                    '-sc_threshold', '0',
                    '-movflags', '+faststart'
                ];
                if (estDuration > 0) {
                    outputOptions.push('-t', estDuration.toFixed(3));
                }

                cmd
                    .outputOptions(outputOptions)
                    .output(compiledPath)
                    .on('progress', (prog) => {
                        const sec = prog.timemark ? parseTimemarkToSeconds(prog.timemark) : 0;
                        const pct = Math.min(99, Math.max(1, Math.round((sec / estDuration) * 100)));
                        session.percent = pct;
                    })
                    .on('end', () => {
                        session.status = 'done';
                        session.percent = 100;
                        session.downloadUrl = `/exports/${path.basename(compiledPath)}`;
                        session.filename = path.basename(compiledPath);
                        setTimeout(() => cleanupDir(tempDir), 5000);
                    })
                    .on('error', (err, stdout, stderr) => {
                        console.error('Direct render FFmpeg error:', err.message);
                        if (stderr) console.error('Direct render FFmpeg stderr:', stderr);
                        session.status = 'error';
                        session.error = (stderr && stderr.trim()) ? `${err.message}: ${stderr.slice(-250).trim()}` : err.message;
                        cleanupDir(tempDir);
                    })
                    .run();

            } catch (renderErr) {
                console.error('Direct render initialization error:', renderErr);
                session.status = 'error';
                session.error = renderErr.message;
                cleanupDir(tempDir);
            }
        })();

    } catch (err) {
        console.error('fast-direct-render route error:', err);
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/fast-direct-render/status/:renderId', (req, res) => {
    const session = directRenderSessions.get(req.params.renderId);
    if (!session) {
        return res.status(404).json({ error: 'Render session not found or expired.' });
    }
    res.json({
        status: session.status,
        percent: session.percent,
        downloadUrl: session.downloadUrl,
        filename: session.filename,
        error: session.error
    });
});

// ============================================================================
// Audio EQ tool  (/api/audio-eq/*)
// Standalone: upload any audio/video -> apply EQ (+ optional compressor,
// de-esser, loudness normalize) with ffmpeg -> download WAV / MP3 / the same
// video with its audio replaced (video stream is copied, never re-encoded).
// The filter chain comes from eq-core.js, which the browser uses for the live
// preview too, so preview and final render use ONE settings object.
// Flow: init -> upload (streamed to disk) -> render (async) -> status (poll)
//       -> download via /exports/<file>
// ============================================================================
const EQCore = require('./eq-core.js');
const AUDIOEQ_TEMP_DIR = path.join(DATA_DIR, 'temp_audioeq');
if (!fs.existsSync(AUDIOEQ_TEMP_DIR)) fs.mkdirSync(AUDIOEQ_TEMP_DIR);
const audioEqSessions = new Map();

function audioEqSession(req, res) {
    const id = String(req.query.session || '');
    const s = audioEqSessions.get(id);
    if (!s) {
        res.status(400).json({ error: 'Session expired or invalid. Please upload the file again.' });
        return null;
    }
    s.lastActive = Date.now();
    return s;
}

app.post('/api/audio-eq/init', (req, res) => {
    try {
        const sessionId = `audioeq_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const tempDir = path.join(AUDIOEQ_TEMP_DIR, sessionId);
        fs.mkdirSync(tempDir);
        audioEqSessions.set(sessionId, {
            tempDir, inputPath: null, originalName: 'audio', status: 'idle', percent: 0,
            downloadUrl: null, filename: null, error: null, command: null,
            createdAt: Date.now(), lastActive: Date.now()
        });
        res.json({ sessionId });
    } catch (err) {
        console.error('audio-eq init error:', err);
        res.status(500).json({ error: String(err && err.message ? err.message : err) });
    }
});

// Streamed to disk (no 2 GB RAM buffer) so long tutorial videos are fine.
app.post('/api/audio-eq/upload', (req, res) => {
    const session = audioEqSession(req, res);
    if (!session) return;
    const originalName = decodeURIComponent(req.query.filename || 'audio.wav');
    const ext = (path.extname(originalName) || '.bin').replace(/[^\.\w]/g, '').slice(0, 8) || '.bin';
    const inputPath = path.join(session.tempDir, `input${ext}`);
    const out = fs.createWriteStream(inputPath);
    let failed = false;
    const fail = (err) => {
        if (failed) return;
        failed = true;
        console.error('audio-eq upload error:', err);
        try { out.destroy(); } catch (_) {}
        if (!res.headersSent) res.status(500).json({ error: String(err && err.message ? err.message : err) });
    };
    req.on('error', fail);
    out.on('error', fail);
    out.on('finish', () => {
        if (failed) return;
        session.inputPath = inputPath;
        session.originalName = originalName;
        session.status = 'uploaded';
        res.json({ ok: true, bytes: out.bytesWritten });
    });
    req.pipe(out);
});

app.post('/api/audio-eq/render', express.json({ limit: '1mb' }), (req, res) => {
    const session = audioEqSession(req, res);
    if (!session) return;
    if (!session.inputPath || !fs.existsSync(session.inputPath)) return res.status(400).json({ error: 'Upload a file first.' });
    if (session.status === 'rendering') return res.status(409).json({ error: 'Render already running.' });

    const body = req.body || {};
    const settings = EQCore.sanitize(body.settings);
    const outputKind = ['wav', 'mp3', 'video'].includes(body.output) ? body.output : 'wav';
    const durationSec = Number(body.durationSec) > 0 ? Number(body.durationSec) : 0;
    const filterStr = EQCore.toFfmpegFilter(settings);

    const base = (path.basename(session.originalName, path.extname(session.originalName)) || 'audio')
        .replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 80);
    const outExt = outputKind === 'video' ? (path.extname(session.originalName).replace(/[^\.\w]/g, '') || '.mp4') : `.${outputKind}`;
    let outputPath = path.join(OUTPUT_DIR, `${base}_eq${outExt}`);
    for (let n = 1; fs.existsSync(outputPath); n++) outputPath = path.join(OUTPUT_DIR, `${base}_eq_${n}${outExt}`);

    const opts = ['-af', filterStr];
    // loudnorm internally upsamples to 192 kHz -> force a normal rate when it is on
    if (settings.normalize.enabled) opts.push('-ar', '48000');
    if (outputKind === 'wav') {
        opts.push('-vn', '-c:a', 'pcm_s16le');
    } else if (outputKind === 'mp3') {
        opts.push('-vn', '-c:a', 'libmp3lame', '-b:a', '192k');
    } else {
        opts.push('-map', '0:v:0', '-map', '0:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart');
        if (!settings.normalize.enabled) opts.push('-ar', '48000');
    }

    console.log(`Audio EQ render (${outputKind}): ${session.inputPath} -> ${outputPath}\n  -af ${filterStr}`);
    session.status = 'rendering';
    session.percent = 0;
    session.error = null;
    session.downloadUrl = null;

    session.command = ffmpeg(session.inputPath)
        .outputOptions(opts)
        .output(outputPath)
        .on('progress', (p) => {
            let pct = Number(p.percent);
            if (!Number.isFinite(pct) && durationSec && p.timemark) {
                const [h, m, s] = String(p.timemark).split(':').map(Number);
                pct = ((h * 3600 + m * 60 + s) / durationSec) * 100;
            }
            if (Number.isFinite(pct)) session.percent = Math.max(0, Math.min(99, Math.round(pct)));
        })
        .on('end', () => {
            session.status = 'done';
            session.percent = 100;
            session.filename = path.basename(outputPath);
            session.downloadUrl = `/exports/${encodeURIComponent(session.filename)}`;
            session.command = null;
            console.log('Audio EQ render complete:', outputPath);
        })
        .on('error', (err, stdout, stderr) => {
            if (session.status === 'cancelled') return;
            console.error('Audio EQ ffmpeg error:', err.message);
            console.error('FFmpeg stderr:', stderr);
            let message = `FFmpeg error: ${err.message}`;
            if (/Stream map .*0:(v|a):0.* matches no streams|does not contain any stream/i.test(stderr || '')) {
                message = outputKind === 'video'
                    ? 'এই ফাইলে ভিডিও বা অডিও ট্র্যাক নেই, তাই ভিডিও আউটপুট করা যায়নি। WAV/MP3 বেছে নিন।'
                    : 'ফাইলে কোনো অডিও ট্র্যাক পাওয়া যায়নি।';
            }
            session.status = 'error';
            session.error = message;
            session.command = null;
            try { fs.unlinkSync(outputPath); } catch (_) {}
        })
        .run();

    res.json({ ok: true });
});

app.get('/api/audio-eq/status', (req, res) => {
    const session = audioEqSession(req, res);
    if (!session) return;
    res.json({
        status: session.status, percent: session.percent,
        downloadUrl: session.downloadUrl, filename: session.filename, error: session.error
    });
});

app.post('/api/audio-eq/cancel', (req, res) => {
    const id = String(req.query.session || '');
    const session = audioEqSessions.get(id);
    if (session) {
        if (session.command) { session.status = 'cancelled'; try { session.command.kill('SIGKILL'); } catch (_) {} }
        cleanupDir(session.tempDir);
        audioEqSessions.delete(id);
    }
    res.json({ ok: true });
});

// Drop abandoned sessions (browser closed mid-way) after 3 hours.
setInterval(() => {
    const cutoff = Date.now() - 3 * 60 * 60 * 1000;
    for (const [id, s] of audioEqSessions) {
        if (s.lastActive < cutoff && s.status !== 'rendering') {
            cleanupDir(s.tempDir);
            audioEqSessions.delete(id);
        }
    }
}, 30 * 60 * 1000).unref();

// ============================================================================
// Audio Studio (/api/audio-studio/*)
// A single-purpose audio editor.  It deliberately has its own sessions so the
// existing EQ tool and video-editor audio controls remain completely unchanged.
// ============================================================================
const AUDIO_STUDIO_TEMP_DIR = path.join(DATA_DIR, 'temp_audio_studio');
if (!fs.existsSync(AUDIO_STUDIO_TEMP_DIR)) fs.mkdirSync(AUDIO_STUDIO_TEMP_DIR);
const audioStudioSessions = new Map();
const studioNum = (v, lo, hi, d) => Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d;

function audioStudioSession(req, res) {
    const session = audioStudioSessions.get(String(req.query.session || ''));
    if (!session) { res.status(400).json({ error: 'Session expired. Please select the file again.' }); return null; }
    session.lastActive = Date.now();
    return session;
}

app.post('/api/audio-studio/init', (req, res) => {
    try {
        const sessionId = `audiostudio_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const tempDir = path.join(AUDIO_STUDIO_TEMP_DIR, sessionId);
        fs.mkdirSync(tempDir);
        audioStudioSessions.set(sessionId, { tempDir, inputPath: null, originalName: 'audio', status: 'idle', percent: 0, lastActive: Date.now() });
        res.json({ sessionId });
    } catch (err) { res.status(500).json({ error: String(err.message || err) }); }
});

app.post('/api/audio-studio/upload', (req, res) => {
    const session = audioStudioSession(req, res); if (!session) return;
    const originalName = decodeURIComponent(req.query.filename || 'audio.wav');
    const ext = (path.extname(originalName) || '.bin').replace(/[^.\w]/g, '').slice(0, 10) || '.bin';
    const inputPath = path.join(session.tempDir, `input${ext}`);
    const output = fs.createWriteStream(inputPath);
    let failed = false;
    const fail = err => { if (failed) return; failed = true; try { output.destroy(); } catch (_) {} if (!res.headersSent) res.status(500).json({ error: String(err.message || err) }); };
    req.on('error', fail); output.on('error', fail);
    output.on('finish', () => { if (!failed) { session.inputPath = inputPath; session.originalName = originalName; session.status = 'uploaded'; res.json({ ok: true, bytes: output.bytesWritten }); } });
    req.pipe(output);
});

app.post('/api/audio-studio/upload-music', (req, res) => {
    const session = audioStudioSession(req, res); if (!session) return;
    const originalName = decodeURIComponent(req.query.filename || 'music.mp3');
    const ext = (path.extname(originalName) || '.bin').replace(/[^.\w]/g, '').slice(0, 10) || '.bin';
    const uploadIndex = Math.max(0, Math.min(7, Number(req.query.index) || 0));
    const output = fs.createWriteStream(path.join(session.tempDir, `music_${uploadIndex}${ext}`));
    let failed = false;
    const fail = err => { if (failed) return; failed = true; try { output.destroy(); } catch (_) {} if (!res.headersSent) res.status(500).json({ error: String(err.message || err) }); };
    req.on('error', fail); output.on('error', fail);
    output.on('finish', () => { if (!failed) { session.musicPaths = session.musicPaths || []; session.musicPaths[uploadIndex] = output.path; session.musicPath = output.path; res.json({ ok: true }); } });
    req.pipe(output);
});

app.post('/api/audio-studio/render', express.json({ limit: '1mb' }), (req, res) => {
    const session = audioStudioSession(req, res); if (!session) return;
    if (!session.inputPath || !fs.existsSync(session.inputPath)) return res.status(400).json({ error: 'Select a file first.' });
    if (session.status === 'rendering') return res.status(409).json({ error: 'Render already running.' });
    const s = req.body || {}, duration = studioNum(s.durationSec, 0, 864000, 0);
    const start = studioNum(s.trimStart, 0, Math.max(0, duration - 0.01), 0);
    const end = studioNum(s.trimEnd, start + 0.01, duration || 864000, duration || 864000);
    const volume = studioNum(s.volume, 0, 3, 1), speed = studioNum(s.speed, 0.5, 2, 1);
    const fadeIn = studioNum(s.fadeIn, 0, 30, 0), fadeOut = studioNum(s.fadeOut, 0, 30, 0);
    const clipDuration = Math.max(0.01, (end - start) / speed);
    const filters = [`atrim=start=${start.toFixed(3)}:end=${end.toFixed(3)}`, 'asetpts=PTS-STARTPTS', 'aformat=sample_rates=48000:channel_layouts=stereo'];
    if (speed !== 1) filters.push(`atempo=${speed.toFixed(3)}`);
    if (s.mute || s.removeVideoAudio) filters.push('volume=0'); else if (volume !== 1) filters.push(`volume=${volume.toFixed(3)}`);
    if (s.noiseReduce) filters.push(`afftdn=nr=${studioNum(s.noiseAmount, 1, 30, 12).toFixed(1)}:nf=-${studioNum(s.noiseFloor, 20, 80, 45).toFixed(1)}`);
    if (s.voiceGate) filters.push(`agate=threshold=${Math.pow(10, studioNum(s.gateDb, -70, -10, -42) / 20).toFixed(6)}:ratio=10:attack=20:release=250`);
    if (s.eq === 'voice') filters.push('highpass=f=80,equalizer=f=250:t=q:w=1:g=-3,equalizer=f=3000:t=q:w=1:g=3');
    if (s.eq === 'bass') filters.push('lowshelf=f=120:g=6,highshelf=f=7000:g=-2');
    if (s.eq === 'bright') filters.push('highpass=f=70,highshelf=f=4500:g=5');
    if (s.normalize) filters.push('loudnorm=I=-16:TP=-1.5:LRA=11');
    if (s.mono) filters.push('pan=mono|c0=0.5*c0+0.5*c1');
    if (fadeIn) filters.push(`afade=t=in:st=0:d=${Math.min(fadeIn, clipDuration).toFixed(3)}`);
    if (fadeOut) filters.push(`afade=t=out:st=${Math.max(0, clipDuration - fadeOut).toFixed(3)}:d=${Math.min(fadeOut, clipDuration).toFixed(3)}`);
    const muteFrom = studioNum(s.muteFrom, 0, clipDuration, 0), muteTo = studioNum(s.muteTo, muteFrom, clipDuration, muteFrom);
    if (s.rangeMute && muteTo > muteFrom) filters.push(`volume=enable='between(t,${muteFrom.toFixed(3)},${muteTo.toFixed(3)})':volume=0`);
    let filterComplex = `[0:a]${filters.join(',')}[edited]`, audioMap = '[edited]';
    const musicPaths = (session.musicPaths || [session.musicPath]).filter(p => p && fs.existsSync(p)).slice(0, 8);
    const useMusic = !!s.hasMusic && musicPaths.length > 0;
    if (useMusic) {
        const musicVol = studioNum(s.musicVolume, 0, 1, 0.25);
        const musicStart = studioNum(s.musicStart, 0, clipDuration, 0);
        const musicFadeIn = studioNum(s.musicFadeIn, 0, 30, 1);
        const musicFadeOut = studioNum(s.musicFadeOut, 0, 30, 2);
        // Normalize, optionally loop, delay, and trim the music to the edited clip.
        let musicFilters = ['aformat=sample_rates=48000:channel_layouts=stereo'];
        if (s.musicLoop) musicFilters.push('aloop=loop=-1:size=2147483647');
        musicFilters.push(`atrim=end=${Math.max(0.01, clipDuration - musicStart).toFixed(3)}`, 'asetpts=PTS-STARTPTS');
        if (musicFadeIn) musicFilters.push(`afade=t=in:st=0:d=${Math.min(musicFadeIn, clipDuration).toFixed(3)}`);
        if (musicFadeOut) musicFilters.push(`afade=t=out:st=${Math.max(0, clipDuration - musicStart - musicFadeOut).toFixed(3)}:d=${Math.min(musicFadeOut, clipDuration).toFixed(3)}`);
        musicFilters.push(`volume=${musicVol.toFixed(3)}`);
        const musicLabels = [];
        musicPaths.forEach((_, i) => { const label = `music${i}`; filterComplex += `;[${i + 1}:a]${musicFilters.join(',')},adelay=${Math.round(musicStart * 1000)}|${Math.round(musicStart * 1000)}[${label}]`; musicLabels.push(`[${label}]`); });
        if (musicLabels.length > 1) filterComplex += `;${musicLabels.join('')}amix=inputs=${musicLabels.length}:duration=longest:normalize=0[music]`;
        else filterComplex += `;${musicLabels[0]}anull[music]`;
        if (s.musicDuck) filterComplex += ';[music][edited]sidechaincompress=threshold=0.04:ratio=8:attack=25:release=450[ducked];[edited][ducked]amix=inputs=2:duration=first:normalize=0[mixed]';
        else filterComplex += ';[edited][music]amix=inputs=2:duration=first:normalize=0[mixed]';
        audioMap = '[mixed]';
    }
    const pauseAt = studioNum(s.pauseAt, 0, clipDuration, 0), pauseFor = studioNum(s.pauseFor, 0, 30, 0);
    if (pauseFor > 0.01 && pauseAt > 0.01 && pauseAt < clipDuration) {
        filterComplex += `;[edited]asplit=2[beforeSrc][afterSrc];[beforeSrc]atrim=end=${pauseAt.toFixed(3)},asetpts=PTS-STARTPTS[before];[afterSrc]atrim=start=${pauseAt.toFixed(3)},asetpts=PTS-STARTPTS[after];anullsrc=r=48000:cl=stereo,atrim=end=${pauseFor.toFixed(3)}[pause];[before][pause][after]concat=n=3:v=0:a=1[aout]`;
        audioMap = '[aout]';
    }
    const outputKind = ['wav', 'mp3', 'video'].includes(s.output) ? s.output : 'mp3';
    const base = (path.basename(session.originalName, path.extname(session.originalName)) || 'audio').replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 80);
    const sourceExt = path.extname(session.originalName).replace(/[^.\w]/g, '') || '.mp4';
    const outExt = outputKind === 'video' ? sourceExt : `.${outputKind}`;
    let outputPath = path.join(OUTPUT_DIR, `${base}_audio_studio${outExt}`);
    for (let n = 1; fs.existsSync(outputPath); n++) outputPath = path.join(OUTPUT_DIR, `${base}_audio_studio_${n}${outExt}`);
    const options = ['-filter_complex', filterComplex];
    if (outputKind === 'video') {
        if (s.removeVideoAudio && !useMusic) options.push('-map', '0:v:0', '-c:v', 'copy', '-an', '-movflags', '+faststart');
        else options.push('-map', '0:v:0', '-map', audioMap, '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart');
    }
    else if (outputKind === 'wav') options.push('-map', audioMap, '-vn', '-c:a', 'pcm_s16le');
    else options.push('-map', audioMap, '-vn', '-c:a', 'libmp3lame', '-b:a', '192k');
    session.status = 'rendering'; session.percent = 0; session.error = null;
    let studioCommand = ffmpeg(session.inputPath);
    if (useMusic) musicPaths.forEach(p => { studioCommand = studioCommand.input(p); });
    session.command = studioCommand.outputOptions(options).output(outputPath)
        .on('progress', p => { const pct = Number(p.percent); if (Number.isFinite(pct)) session.percent = Math.min(99, Math.max(0, Math.round(pct))); })
        .on('end', () => { session.status = 'done'; session.percent = 100; session.filename = path.basename(outputPath); session.downloadUrl = `/exports/${encodeURIComponent(session.filename)}`; session.command = null; })
        .on('error', (err, _out, stderr) => { if (session.status === 'cancelled') return; console.error('Audio Studio render error:', stderr || err.message); session.status = 'error'; session.error = `FFmpeg error: ${err.message}`; session.command = null; try { fs.unlinkSync(outputPath); } catch (_) {} })
        .run();
    res.json({ ok: true });
});

app.get('/api/audio-studio/status', (req, res) => { const s = audioStudioSession(req, res); if (s) res.json({ status: s.status, percent: s.percent, downloadUrl: s.downloadUrl, filename: s.filename, error: s.error }); });
app.post('/api/audio-studio/cancel', (req, res) => { const s = audioStudioSessions.get(String(req.query.session || '')); if (s) { s.status = 'cancelled'; try { if (s.command) s.command.kill('SIGKILL'); } catch (_) {} cleanupDir(s.tempDir); audioStudioSessions.delete(String(req.query.session || '')); } res.json({ ok: true }); });

// --- AUTO-BLUR SENSITIVE INFO (YOUTUBE POLICY PROTECTION) ---
const autoBlurJobs = new Map();

app.post('/api/auto-blur/detect', express.json({ limit: '10mb' }), (req, res) => {
    try {
        const { videoPath, categories, customWords, intensity, sampleRate } = req.body || {};
        if (!videoPath || !fs.existsSync(videoPath)) {
            return res.status(400).json({ error: 'ভিডিও ফাইল খুঁজে পাওয়া যায়নি। দয়া করে টাইমলাইনে একটি বৈধ ভিডিও লোড করুন।' });
        }

        const jobId = `autoblur_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const job = {
            status: 'running',
            percent: 0,
            message: 'মডেল ও ফ্রেম স্ক্যান শুরু হচ্ছে...',
            regions: [],
            error: null,
            process: null,
            createdAt: Date.now()
        };
        autoBlurJobs.set(jobId, job);

        setTimeout(() => autoBlurJobs.delete(jobId), 60 * 60 * 1000);

        const scriptPath = path.join(__dirname, 'auto_blur_pii.py');
        const catArg = Array.isArray(categories) ? categories.join(',') : (categories || 'email,phone,dob,id,url');
        const wordsArg = Array.isArray(customWords) ? customWords.join(',') : (customWords || '');
        const intensityArg = String(parseInt(intensity) || 28);
        const rateArg = String(parseFloat(sampleRate) || 1.0);

        const args = [
            scriptPath,
            '--video', videoPath,
            '--categories', catArg,
            '--custom-words', wordsArg,
            '--intensity', intensityArg,
            '--sample-rate', rateArg
        ];

        console.log(`[AutoBlur] Starting detection for ${videoPath}`);
        const pyProc = cp.spawn('python', args, {
            windowsHide: true,
            env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
        });
        job.process = pyProc;

        let outputBuffer = '';
        pyProc.stdout.on('data', (chunk) => {
            const lines = chunk.toString().split('\n');
            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed) continue;
                if (trimmed.startsWith('{') && trimmed.includes('"progress"')) {
                    try {
                        const parsed = JSON.parse(trimmed);
                        job.percent = parsed.progress || job.percent;
                        if (parsed.message) job.message = parsed.message;
                    } catch (_) {}
                } else {
                    outputBuffer += trimmed + '\n';
                }
            }
        });

        pyProc.stderr.on('data', (data) => {
            console.warn('[AutoBlur PyStderr]', data.toString().slice(0, 200));
        });

        pyProc.on('close', (code) => {
            job.process = null;
            if (job.status === 'cancelled') return;

            if (code !== 0) {
                job.status = 'error';
                job.error = 'ভিডিও স্ক্যান করতে ব্যর্থ হয়েছে। দয়া করে পাইথন ও ডিপেনডেন্সি চেক করুন।';
                return;
            }

            const startTag = '###RESULT_START###';
            const endTag = '###RESULT_END###';
            const sIdx = outputBuffer.indexOf(startTag);
            const eIdx = outputBuffer.indexOf(endTag);

            if (sIdx !== -1 && eIdx !== -1) {
                const jsonStr = outputBuffer.substring(sIdx + startTag.length, eIdx).trim();
                try {
                    const result = JSON.parse(jsonStr);
                    if (result.status === 'error') {
                        job.status = 'error';
                        job.error = result.error || 'Unknown scanner error';
                    } else {
                        job.status = 'completed';
                        job.percent = 100;
                        job.message = `সম্পন্ন! ${result.regions.length}টি সংবেদনশীল এলাকা চিহ্নিত করা হয়েছে।`;
                        job.regions = result.regions || [];
                    }
                } catch (parseErr) {
                    job.status = 'error';
                    job.error = `রেজাল্ট প্রসেস করতে ব্যর্থ হয়েছে: ${parseErr.message}`;
                }
            } else {
                job.status = 'error';
                job.error = 'স্ক্যানার থেকে কোনো আউটপুট পাওয়া যায়নি।';
            }
        });

        res.json({ ok: true, jobId });

    } catch (err) {
        console.error('[AutoBlur] Route error:', err);
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/auto-blur/status/:jobId', (req, res) => {
    const job = autoBlurJobs.get(req.params.jobId);
    if (!job) {
        return res.status(404).json({ error: 'Job not found or expired.' });
    }
    res.json({
        status: job.status,
        percent: job.percent,
        message: job.message,
        regions: job.regions,
        error: job.error
    });
});

app.post('/api/auto-blur/cancel/:jobId', (req, res) => {
    const job = autoBlurJobs.get(req.params.jobId);
    if (job) {
        job.status = 'cancelled';
        if (job.process) {
            try { job.process.kill('SIGKILL'); } catch (_) {}
        }
        autoBlurJobs.delete(req.params.jobId);
    }
    res.json({ ok: true });
});


// ==========================================
// Standalone Audio to Text API
// Supports: MP3, M4A, MP4 (Audio), AAC, WAV, OGG, OPUS, FLAC, WEBM etc.
// ==========================================
app.post('/api/audio-to-text', (req, res) => {
    const originalName = decodeURIComponent(req.query.filename || 'recording.m4a');
    const safeExt = (path.extname(originalName) || '.m4a').replace(/[^\.\w]/g, '').slice(0, 8) || '.m4a';
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf_audio_to_text_'));
    const inputPath = path.join(tempDir, `audio_${Date.now()}${safeExt}`);
    const out = fs.createWriteStream(inputPath);
    let failed = false;

    const fail = (err) => {
        if (failed) return;
        failed = true;
        console.error('audio-to-text upload error:', err);
        try { out.destroy(); } catch (_) {}
        try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (_) {}
        if (!res.headersSent) res.status(500).json({ error: String(err && err.message ? err.message : err) });
    };

    req.on('error', fail);
    out.on('error', fail);
    out.on('finish', () => {
        if (failed) return;
        const scriptPath = path.join(__dirname, 'audio_to_text.py');
        const proc = cp.spawn('python', [scriptPath, inputPath, '--no-ui'], {
            cwd: __dirname,
            env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
        });

        let stdout = '';
        let stderr = '';
        proc.stdout.on('data', d => { stdout += d.toString(); });
        proc.stderr.on('data', d => { stderr += d.toString(); });

        proc.on('close', code => {
            const base = inputPath.replace(/\.[^/.]+$/, "");
            const txtPath = `${base}_audio_transcript.txt`;
            const srtPath = `${base}_audio_subtitle.srt`;

            let transcript = '';
            let srt = '';
            if (fs.existsSync(txtPath)) {
                try { transcript = fs.readFileSync(txtPath, 'utf8'); } catch (_) {}
            }
            if (fs.existsSync(srtPath)) {
                try { srt = fs.readFileSync(srtPath, 'utf8'); } catch (_) {}
            }

            // Clean up temporary files
            try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (_) {}

            if (transcript || srt) {
                res.json({
                    success: true,
                    text: transcript,
                    srt: srt,
                    originalName: originalName
                });
            } else {
                console.warn('audio-to-text failed. Stdout:', stdout, 'Stderr:', stderr);
                res.status(500).json({
                    error: 'অডিও থেকে কোনো কথা শনাক্ত করা যায়নি। অডিও স্পষ্ট কিনা চেক করুন।',
                    stdout: stdout,
                    stderr: stderr
                });
            }
        });
    });

    req.pipe(out);
});

// ==========================================
// Standalone Silence Muter & Voice Gate API
// Fast lossless video stream copy (-c:v copy) + agate audio filter
// Supports: MP4, MKV, MOV, WEBM, AVI, MP3, WAV, M4A, AAC, etc.
// ==========================================
app.post('/api/silence-muter-direct', (req, res) => {
    const { filePath, filename, threshold } = req.body || {};
    if (!filePath || !fs.existsSync(filePath)) {
        return res.status(400).json({ error: 'ফাইলটি ডিস্কে পাওয়া যায়নি।' });
    }

    const originalName = filename || path.basename(filePath);
    const thresholdDb = parseFloat(threshold || '-38') || -38;
    const safeExt = (path.extname(originalName) || '.mp4').replace(/[^\.\w]/g, '').slice(0, 8) || '.mp4';
    const baseName = path.basename(originalName, safeExt);

    let outFilename = `${baseName}_silence_muted${safeExt}`;
    let finalDest = path.join(OUTPUT_DIR, outFilename);
    let counter = 1;
    while (fs.existsSync(finalDest)) {
        outFilename = `${baseName}_silence_muted_${counter}${safeExt}`;
        finalDest = path.join(OUTPUT_DIR, outFilename);
        counter++;
    }

    const scriptPath = path.join(__dirname, 'audio_silence_muter.py');
    const proc = cp.spawn('python', [scriptPath, filePath, String(thresholdDb)], {
        cwd: __dirname,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
    });

    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', d => { stdout += d.toString(); });
    proc.stderr.on('data', d => { stderr += d.toString(); });

    proc.on('close', code => {
        const inputDir = path.dirname(filePath);
        const generatedPath = path.join(inputDir, `${baseName}_silence_muted${safeExt}`);

        if (fs.existsSync(generatedPath)) {
            try { fs.copyFileSync(generatedPath, finalDest); } catch (_) {}
            res.json({
                success: true,
                downloadUrl: `/exports/${encodeURIComponent(outFilename)}`,
                filename: outFilename,
                localPath: generatedPath
            });
        } else {
            console.error('silence-muter-direct failed:', stdout, stderr);
            res.status(500).json({ error: 'প্রসেসিং সম্পন্ন করা যায়নি।', details: stderr || stdout });
        }
    });
});

app.post('/api/silence-muter', (req, res) => {
    const originalName = decodeURIComponent(req.query.filename || 'media.mp4');
    const thresholdDb = parseFloat(req.query.threshold || '-38') || -38;
    const safeExt = (path.extname(originalName) || '.mp4').replace(/[^\.\w]/g, '').slice(0, 8) || '.mp4';
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf_silence_muter_'));
    const inputPath = path.join(tempDir, `input_${Date.now()}${safeExt}`);
    const out = fs.createWriteStream(inputPath);
    let failed = false;

    const fail = (err) => {
        if (failed) return;
        failed = true;
        console.error('silence-muter error:', err);
        try { out.destroy(); } catch (_) {}
        try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (_) {}
        if (!res.headersSent) res.status(500).json({ error: String(err && err.message ? err.message : err) });
    };

    req.on('error', fail);
    out.on('error', fail);
    out.on('finish', () => {
        if (failed) return;
        const scriptPath = path.join(__dirname, 'audio_silence_muter.py');
        const proc = cp.spawn('python', [scriptPath, inputPath, String(thresholdDb)], {
            cwd: __dirname,
            env: { ...process.env, PYTHONIOENCODING: 'utf-8' }
        });

        let stdout = '';
        let stderr = '';
        proc.stdout.on('data', d => { stdout += d.toString(); });
        proc.stderr.on('data', d => { stderr += d.toString(); });

        proc.on('close', code => {
            const base = inputPath.replace(/\.[^/.]+$/, "");
            const outPath = `${base}_silence_muted${safeExt}`;

            if (fs.existsSync(outPath)) {
                const baseName = path.basename(originalName, safeExt);
                let outFilename = `${baseName}_silence_muted${safeExt}`;
                let finalDest = path.join(OUTPUT_DIR, outFilename);
                let counter = 1;
                while (fs.existsSync(finalDest)) {
                    outFilename = `${baseName}_silence_muted_${counter}${safeExt}`;
                    finalDest = path.join(OUTPUT_DIR, outFilename);
                    counter++;
                }

                fs.copyFileSync(outPath, finalDest);
                try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (_) {}

                res.json({
                    success: true,
                    downloadUrl: `/exports/${encodeURIComponent(outFilename)}`,
                    filename: outFilename
                });
            } else {
                console.error('silence-muter failed. Stdout:', stdout, 'Stderr:', stderr);
                try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (_) {}
                res.status(500).json({ error: 'প্রসেসিং সম্পন্ন করা যায়নি। ফাইলটি চেক করুন।' });
            }
        });
    });

    req.pipe(out);
});

// ==========================================
// Blur Template Tracking API
// Accepts: { videoPath, templateBase64, regionX, regionY, regionW, regionH,
//            startSec, endSec, searchMargin, sampleRate }
// Returns job id; poll /api/blur-track/status/:jobId
// ==========================================
const blurTrackJobs = new Map();

app.post('/api/blur-track/start', express.json({ limit: '20mb' }), (req, res) => {
    try {
        const {
            videoPath, templateBase64,
            regionX, regionY, regionW, regionH,
            startSec = 0, endSec = 999999,
            searchMargin = 400, sampleRate = 0.25
        } = req.body || {};

        if (!videoPath || !fs.existsSync(videoPath)) {
            return res.status(400).json({ error: 'ভিডিও ফাইল পাওয়া যায়নি।' });
        }
        if (!templateBase64) {
            return res.status(400).json({ error: 'Template image দেওয়া হয়নি।' });
        }

        // Write template PNG to temp file
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf_blur_track_'));
        const templatePath = path.join(tempDir, 'template.png');
        const cleanB64 = templateBase64.replace(/^data:[^;]+;base64,/, '');
        fs.writeFileSync(templatePath, Buffer.from(cleanB64, 'base64'));

        const jobId = `blurtrack_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const job = {
            status: 'running',
            percent: 0,
            message: 'ট্র্যাকিং শুরু হচ্ছে...',
            keyframes: [],
            error: null,
            process: null,
            tempDir,
            createdAt: Date.now()
        };
        blurTrackJobs.set(jobId, job);
        setTimeout(() => blurTrackJobs.delete(jobId), 60 * 60 * 1000);

        const scriptPath = path.join(__dirname, 'blur_template_track.py');
        const args = [
            scriptPath,
            '--video', videoPath,
            '--template', templatePath,
            '--region-x', String(Math.round(regionX || 0)),
            '--region-y', String(Math.round(regionY || 0)),
            '--region-w', String(Math.round(regionW || 100)),
            '--region-h', String(Math.round(regionH || 50)),
            '--start-sec', String(parseFloat(startSec) || 0),
            '--end-sec', String(parseFloat(endSec) || 999999),
            '--search-margin', String(parseInt(searchMargin) || 400),
            '--sample-rate', String(parseFloat(sampleRate) || 0.25),
        ];

        const pyProc = cp.spawn('python', args, {
            cwd: __dirname,
            windowsHide: true,
            env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
        });
        job.process = pyProc;

        let outputBuffer = '';
        pyProc.stdout.on('data', (chunk) => {
            const lines = chunk.toString().split('\n');
            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed) continue;
                if (trimmed.startsWith('{') && trimmed.includes('"progress"')) {
                    try {
                        const parsed = JSON.parse(trimmed);
                        job.percent = parsed.progress || job.percent;
                        if (parsed.message) job.message = parsed.message;
                    } catch (_) {}
                } else {
                    outputBuffer += trimmed + '\n';
                }
            }
        });
        pyProc.stderr.on('data', (d) => {
            console.warn('[BlurTrack PyStderr]', d.toString().slice(0, 300));
        });
        pyProc.on('close', (code) => {
            try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (_) {}
            const startMarker = outputBuffer.indexOf('###RESULT_START###');
            const endMarker = outputBuffer.indexOf('###RESULT_END###');
            if (startMarker !== -1 && endMarker !== -1) {
                const jsonStr = outputBuffer.slice(startMarker + 18, endMarker).trim();
                try {
                    const result = JSON.parse(jsonStr);
                    if (result.status === 'success') {
                        job.status = 'done';
                        job.keyframes = result.keyframes || [];
                        job.percent = 100;
                        job.message = `সম্পন্ন! ${job.keyframes.length}টি ট্র্যাকিং পয়েন্ট।`;
                    } else {
                        job.status = 'error';
                        job.error = result.error || 'অজানা ত্রুটি';
                    }
                } catch (e) {
                    job.status = 'error';
                    job.error = 'JSON parse error: ' + e.message;
                }
            } else {
                job.status = code === 0 ? 'done' : 'error';
                job.error = code !== 0 ? `Python exited with code ${code}` : null;
            }
        });

        res.json({ ok: true, jobId });
    } catch (err) {
        console.error('[BlurTrack] Route error:', err);
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/blur-track/status/:jobId', (req, res) => {
    const job = blurTrackJobs.get(req.params.jobId);
    if (!job) return res.status(404).json({ error: 'Job not found or expired.' });
    res.json({
        status: job.status,
        percent: job.percent,
        message: job.message,
        keyframes: job.keyframes,
        error: job.error
    });
});

app.post('/api/blur-track/cancel/:jobId', (req, res) => {
    const job = blurTrackJobs.get(req.params.jobId);
    if (job) {
        job.status = 'cancelled';
        if (job.process) { try { job.process.kill('SIGKILL'); } catch (_) {} }
        blurTrackJobs.delete(req.params.jobId);
    }
    res.json({ ok: true });
});

// Register Smart Tutorial Cleaner API (FFmpeg silence + filler-blip scan & batch exporter)
require('./smart-cleaner-api')(app, { ffmpegPath, DATA_DIR, OUTPUT_DIR });
require('./video-analysis-api')(app, { ffmpegPath, DATA_DIR });

// Serve downloads folder
app.use('/exports', express.static(OUTPUT_DIR));

server.listen(PORT, () => {
    console.log(`Studio Flow Video Editor is running on http://localhost:${PORT}`);
});

module.exports = { app, server, PORT };
