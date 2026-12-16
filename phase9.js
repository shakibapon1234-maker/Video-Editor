/**
 * Studio Flow — Phase 9 feature module
 * Split/Freeze/PIP were implemented earlier in editor.js.
 * This module adds the remaining Phase 9 plan items.
 */
document.addEventListener('DOMContentLoaded', () => {
    const state = window.VideoEditor;
    if (!state) return;

    function clampClipSpeed(val) {
        return Math.max(0.5, Math.min(4, Number(val) || 1));
    }

    // --- Shared clip defaults (backward compatible) ---
    function ensureClipDefaults(clip) {
        if (!clip) return clip;
        if (clip.speed == null || isNaN(clip.speed)) clip.speed = 1;
        if (!Array.isArray(clip.speedRanges)) clip.speedRanges = [];
        if (!clip.speedRamp || typeof clip.speedRamp !== 'object') {
            clip.speedRamp = { enabled: false, segments: [1, 1, 1] };
        } else {
            if (clip.speedRamp.enabled == null) clip.speedRamp.enabled = false;
            if (!Array.isArray(clip.speedRamp.segments) || clip.speedRamp.segments.length !== 3) {
                clip.speedRamp.segments = [1, 1, 1];
            }
        }
        if (!clip.transitionType) clip.transitionType = 'none';
        if (clip.transitionDuration == null || isNaN(clip.transitionDuration)) clip.transitionDuration = 0.5;
        if (clip.kenBurnsEnabled == null) clip.kenBurnsEnabled = false;
        if (clip.kenBurnsStartZoom == null) clip.kenBurnsStartZoom = 100;
        if (clip.kenBurnsEndZoom == null) clip.kenBurnsEndZoom = 115;
        if (!clip.kenBurnsPan) clip.kenBurnsPan = 'right';
        if (clip.zoom == null || isNaN(clip.zoom)) clip.zoom = 100;
        if (clip.offsetX == null || isNaN(clip.offsetX)) clip.offsetX = 0;
        if (clip.offsetY == null || isNaN(clip.offsetY)) clip.offsetY = 0;
        if (!Array.isArray(clip.punchZooms)) clip.punchZooms = [];
        return clip;
    }

    function ensureAllClips() {
        if (state.clips) state.clips.forEach(ensureClipDefaults);
    }

    function applyPitchPreservingRate(video, rate) {
        if (!video) return;
        try { video.preservesPitch = true; } catch (_) {}
        try { video.webkitPreservesPitch = true; } catch (_) {}
        try { video.mozPreservesPitch = true; } catch (_) {}
        const safeRate = clampClipSpeed(rate);
        if (Math.abs((Number(video.playbackRate) || 1) - safeRate) > 0.001) {
            video.playbackRate = safeRate;
        }
    }
    window.applyPitchPreservingRate = applyPitchPreservingRate;

    function getClipPlayDuration(clip) {
        ensureClipDefaults(clip);
        return getClipOutputDuration(clip);
    }

    // --- Speed Ramping (Phase 11) ---------------------------------------
    // A clip either has a single constant speed (clip.speed, unchanged
    // behavior — this is the default and what every existing project
    // still uses), OR clip.speedRamp.enabled === true, in which case its
    // trimmed [start, end) source range is split into 3 EQUAL-LENGTH
    // source-time segments, each with its own speed multiplier
    // (clip.speedRamp.segments = [s0, s1, s2]). Fixed 3-segment design
    // (per PHASE11 plan: "start with 3-4 segments, not a smooth curve" —
    // keeps export timing 100% predictable and avoids arbitrary-boundary
    // UI complexity).
    //
    // These functions are exposed on `window` and are the SINGLE shared
    // source of truth — exporter.js, audio.js, and multitrack.js all call
    // these instead of re-deriving `trim/speed` inline, so every place
    // that needs "how long does this clip play for" or "what source frame
    // corresponds to this output moment" agrees, including under ramping.
    function getClipSpeedSegments(clip) {
        ensureClipDefaults(clip);
        const srcStart = clip.start || 0;
        const srcEnd = clip.end || 0;
        const baseSpeed = clampClipSpeed(clip.speed);

        if (Array.isArray(clip.speedRanges) && clip.speedRanges.length > 0 && srcEnd > srcStart + 0.02) {
            const validRanges = clip.speedRanges
                .map((r) => ({
                    start: Math.max(srcStart, Math.min(srcEnd, Number(r.start) || 0)),
                    end: Math.max(srcStart, Math.min(srcEnd, Number(r.end) || 0)),
                    speed: clampClipSpeed(r.speed)
                }))
                .filter((r) => r.end > r.start + 0.05)
                .sort((a, b) => a.start - b.start);

            if (validRanges.length > 0) {
                const rawSegs = [];
                let cursor = srcStart;
                validRanges.forEach((r) => {
                    const rs = Math.max(cursor, r.start);
                    const re = Math.min(srcEnd, r.end);
                    if (re <= rs + 0.01) return;
                    if (rs > cursor + 0.01) {
                        rawSegs.push({ srcStart: cursor, srcEnd: rs, speed: baseSpeed });
                    }
                    rawSegs.push({ srcStart: rs, srcEnd: re, speed: r.speed });
                    cursor = re;
                });
                if (cursor < srcEnd - 0.01) {
                    rawSegs.push({ srcStart: cursor, srcEnd: srcEnd, speed: baseSpeed });
                }
                if (rawSegs.length > 0) {
                    // Merge adjacent segments with matching speed
                    const merged = [];
                    rawSegs.forEach((seg) => {
                        const prev = merged[merged.length - 1];
                        if (prev && Math.abs(prev.speed - seg.speed) < 0.001) {
                            prev.srcEnd = seg.srcEnd;
                        } else {
                            merged.push({ ...seg });
                        }
                    });
                    return merged;
                }
            }
        }

        if (clip.speedRamp && clip.speedRamp.enabled) {
            const segLen = Math.max(0, srcEnd - srcStart) / 3;
            const speeds = clip.speedRamp.segments.map(clampClipSpeed);
            return [
                { srcStart: srcStart, srcEnd: srcStart + segLen, speed: speeds[0] },
                { srcStart: srcStart + segLen, srcEnd: srcStart + 2 * segLen, speed: speeds[1] },
                { srcStart: srcStart + 2 * segLen, srcEnd: srcEnd, speed: speeds[2] }
            ];
        }
        return [{ srcStart: srcStart, srcEnd: srcEnd, speed: baseSpeed }];
    }

    // Total OUTPUT (rendered-timeline) duration of the clip — replaces
    // `trim/speed` wherever ramping needs to be respected.
    function getClipOutputDuration(clip) {
        const segs = getClipSpeedSegments(clip);
        return segs.reduce((sum, s) => sum + Math.max(0, s.srcEnd - s.srcStart) / s.speed, 0);
    }

    // Given `outputElapsed` seconds measured from the START of this clip's
    // OWN output timeline (0 = clip's first output frame), returns the
    // corresponding SOURCE time to seek/draw. Monotonic and clamped to
    // [srcStart, srcEnd] of the last segment.
    function getClipSourceTimeForOutputElapsed(clip, outputElapsed) {
        const segs = getClipSpeedSegments(clip);
        let cum = 0;
        for (let i = 0; i < segs.length; i++) {
            const s = segs[i];
            const segOutDur = Math.max(0, s.srcEnd - s.srcStart) / s.speed;
            const isLast = (i === segs.length - 1);
            if (outputElapsed <= cum + segOutDur || isLast) {
                const within = Math.max(0, outputElapsed - cum);
                return Math.min(s.srcEnd, s.srcStart + within * s.speed);
            }
            cum += segOutDur;
        }
        return segs[segs.length - 1].srcEnd;
    }

    // Which segment's speed applies at a given SOURCE time (used for live
    // preview: video.currentTime is already source time, so this avoids
    // needing an output-elapsed calculation during normal playback).
    function getClipSpeedAtSourceTime(clip, sourceTime) {
        const segs = getClipSpeedSegments(clip);
        for (let i = 0; i < segs.length; i++) {
            const s = segs[i];
            const isLast = (i === segs.length - 1);
            if (sourceTime < s.srcEnd || isLast) return s.speed;
        }
        return segs[segs.length - 1].speed;
    }

    // Inverse of getClipSourceTimeForOutputElapsed: given a SOURCE time within
    // this clip, returns how much OUTPUT time has elapsed since the clip's
    // first output frame. Used by multitrack.js to keep extra tracks synced
    // to the main timeline while a ramped clip is playing/scrubbing.
    function getClipOutputElapsedForSourceTime(clip, sourceTime) {
        const segs = getClipSpeedSegments(clip);
        let cum = 0;
        for (let i = 0; i < segs.length; i++) {
            const s = segs[i];
            const segOutDur = Math.max(0, s.srcEnd - s.srcStart) / s.speed;
            const isLast = (i === segs.length - 1);
            if (sourceTime <= s.srcEnd || isLast) {
                const withinSrc = Math.max(0, sourceTime - s.srcStart);
                return cum + withinSrc / s.speed;
            }
            cum += segOutDur;
        }
        return cum;
    }

    window.getClipSpeedSegments = getClipSpeedSegments;
    window.getClipOutputDuration = getClipOutputDuration;
    window.getClipSourceTimeForOutputElapsed = getClipSourceTimeForOutputElapsed;
    window.getClipSpeedAtSourceTime = getClipSpeedAtSourceTime;
    window.getClipOutputElapsedForSourceTime = getClipOutputElapsedForSourceTime;

    function getActiveClipIndex() {
        return state.clips.findIndex(c => c.id === state.activeClipId);
    }

    function getNextClip(index) {
        if (index < 0 || index >= state.clips.length - 1) return null;
        return state.clips[index + 1];
    }

    // Hidden video element for clip-to-clip transition preview
    const transitionVideoEl = document.createElement('video');
    transitionVideoEl.crossOrigin = 'anonymous';
    transitionVideoEl.preload = 'auto';
    transitionVideoEl.style.display = 'none';
    document.body.appendChild(transitionVideoEl);
    const transitionCanvas = document.createElement('canvas');
    const transitionCtx = transitionCanvas.getContext('2d');

    if (state.previewTransitionsEnabled == null) state.previewTransitionsEnabled = true;
    if (state.chromaKeyEnabled == null) state.chromaKeyEnabled = false;
    if (!state.chromaKeyColor) state.chromaKeyColor = '#00ff00';
    if (state.chromaKeyThreshold == null) state.chromaKeyThreshold = 45;
    if (state.chromaKeyPreviewQuality == null) state.chromaKeyPreviewQuality = true;

    // --- Undo / Redo history ---
    state.undoStack = state.undoStack || [];
    state.redoStack = state.redoStack || [];
    state.historyLabels = state.historyLabels || [];
    state.redoLabels = state.redoLabels || [];
    // Keep the same number of undo snapshots and visible history entries, and
    // persist that complete window with the project on each history change.
    // Keep more than the promised 50 actions.  The project store persists this
    // same window, so restart does not silently shorten the undo history.
    const MAX_HISTORY = 100;
    let historySuspended = false;
    let cachedLogoImg = null;
    let cachedLogoFile = null;

    function serializeForHistory() {
        return JSON.stringify({
            settings: {
                startTime: state.startTime,
                endTime: state.endTime,
                aspectRatio: state.aspectRatio,
                cropX: state.cropX, cropY: state.cropY, cropW: state.cropW, cropH: state.cropH,
                filterPreset: state.filterPreset,
                brightness: state.brightness, contrast: state.contrast, saturation: state.saturation,
                introTransitionType: state.introTransitionType,
                introTransitionDuration: state.introTransitionDuration,
                chromaKeyEnabled: state.chromaKeyEnabled,
                chromaKeyColor: state.chromaKeyColor,
                chromaKeyThreshold: state.chromaKeyThreshold,
                logoX: state.logoX,
                logoY: state.logoY,
                logoSize: state.logoSize,
                logoOpacity: state.logoOpacity,
                logoRemoved: !state.logoImg
            },
            clips: state.clips.map(c => {
                const copy = { ...c };
                delete copy.imageImg;
                delete copy.file;
                return copy;
            }),
            activeClipId: state.activeClipId,
            
            // Added support for all overlays and annotations
            textOverlays: state.textOverlays || [],
            highlights: state.highlights || [],
            fillRegions: state.fillRegions || [],
            stickers: state.stickers || [],
            symbolOverlays: state.symbolOverlays || [],
            shapeOverlays: state.shapeOverlays || [],
            brollOverlays: (state.brollOverlays || []).map(b => {
                const copy = { ...b };
                delete copy.imageImg;
                delete copy.file;
                delete copy.videoEl;
                return copy;
            }),
            blurRegions: state.blurRegions || [],
            subtitles: state.subtitles || []
        });
    }

    function applyHistorySnapshot(jsonStr) {
        historySuspended = true;
        try {
            const data = JSON.parse(jsonStr);
            const oldClips = state.clips || []; // keep reference to current clips in memory
            const oldBrolls = state.brollOverlays || [];
            Object.assign(state, data.settings);
            state.clips = (data.clips || []).map(c => {
                const existing = oldClips.find(oc => oc.id === c.id);
                const restored = ensureClipDefaults({ ...c });
                if (existing) {
                    restored.file = existing.file;
                    restored.imageImg = existing.imageImg;
                }
                return restored;
            });
            state.activeClipId = data.activeClipId;

            // Restore all overlays and annotations
            state.textOverlays = data.textOverlays || [];
            state.highlights = data.highlights || [];
            state.fillRegions = data.fillRegions || [];
            state.stickers = data.stickers || [];
            state.symbolOverlays = data.symbolOverlays || [];
            state.shapeOverlays = data.shapeOverlays || [];
            state.blurRegions = data.blurRegions || [];
            state.subtitles = data.subtitles || [];

            state.brollOverlays = (data.brollOverlays || []).map((b, idx) => {
                const restored = { ...b };
                if (!restored.id) restored.id = 'broll_' + Date.now() + '_' + idx + '_' + Math.floor(Math.random() * 10000);
                const existing = oldBrolls.find(ob => ob.id === restored.id);
                if (existing) {
                    restored.file = existing.file;
                    restored.imageImg = existing.imageImg;
                    if (existing.type === 'video') {
                        restored.videoEl = existing.videoEl;
                    }
                } else if ((b.type === 'image' || b.type === 'gif') && b.imageUrl) {
                    const img = new Image();
                    img.onload = () => { restored.imageImg = img; if (window.drawEditorFrame) window.drawEditorFrame(); };
                    img.src = b.imageUrl;
                    // Animated GIFs must stay in the DOM to keep decoding.
                    if (b.type === 'gif') {
                        const host = document.getElementById('gif-host');
                        if (host) host.appendChild(img);
                        if (window.ensureAnimatedGifPreview) window.ensureAnimatedGifPreview();
                    }
                    restored.imageImg = img;
                } else if (b.type === 'video' && b.videoUrl) {
                    const vid = document.createElement('video');
                    vid.muted = true;
                    vid.playsInline = true;
                    vid.preload = 'auto';
                    vid.style.position = 'absolute';
                    vid.style.width = '1px';
                    vid.style.height = '1px';
                    vid.style.opacity = '0';
                    vid.style.pointerEvents = 'none';
                    document.body.appendChild(vid);
                    Object.defineProperty(vid, 'naturalWidth', { get: () => vid.videoWidth });
                    Object.defineProperty(vid, 'naturalHeight', { get: () => vid.videoHeight });
                    vid.src = b.videoUrl;
                    vid.load();
                    restored.videoEl = vid;
                    restored.imageImg = vid;
                }
                return restored;
            });

            // Restore logo image elements and file objects if not removed
            const logoPreviewBox = document.getElementById('logo-preview-box');
            const logoDropzone = document.getElementById('logo-dropzone');
            const logoControlCard = document.getElementById('logo-control-card');
            const logoInput = document.getElementById('logo-input');
            const logoImgPreview = document.getElementById('logo-img-preview');
            
            if (data.settings.logoRemoved) {
                state.logoImg = null;
                state.logoFile = null;
                if (logoPreviewBox) logoPreviewBox.style.display = 'none';
                if (logoDropzone) logoDropzone.style.display = 'flex';
                if (logoControlCard) logoControlCard.style.display = 'none';
                if (logoInput) logoInput.value = '';
            } else if (cachedLogoImg) {
                state.logoImg = cachedLogoImg;
                state.logoFile = cachedLogoFile;
                if (logoPreviewBox) logoPreviewBox.style.display = 'block';
                if (logoDropzone) logoDropzone.style.display = 'none';
                if (logoControlCard) logoControlCard.style.display = 'block';
                if (logoImgPreview) logoImgPreview.src = state.logoImg.src;
            }

            // Sync logo UI controls
            const logoSizeSlider = document.getElementById('logo-size-slider');
            const logoSizeVal = document.getElementById('logo-size-val');
            const logoOpacitySlider = document.getElementById('logo-opacity-slider');
            const logoOpacityVal = document.getElementById('logo-opacity-val');
            if (logoSizeSlider && state.logoSize !== undefined) {
                logoSizeSlider.value = state.logoSize;
                if (logoSizeVal) logoSizeVal.innerText = state.logoSize + '%';
            }
            if (logoOpacitySlider && state.logoOpacity !== undefined) {
                logoOpacitySlider.value = Math.round(state.logoOpacity * 100);
                if (logoOpacityVal) logoOpacityVal.innerText = Math.round(state.logoOpacity * 100) + '%';
            }

            const active = state.clips.find(c => c.id === state.activeClipId);
            if (active) {
                state.duration = active.duration;
                state.startTime = active.start;
                state.endTime = active.end;
                state.cropX = active.cropX || 0;
                state.cropY = active.cropY || 0;
                state.cropW = active.cropW != null ? active.cropW : 1;
                state.cropH = active.cropH != null ? active.cropH : 1;
                if (active.type === 'image' && active.url) {
                    const img = new Image();
                    img.onload = () => { active.imageImg = img; if (window.drawEditorFrame) window.drawEditorFrame(); };
                    img.src = active.url;
                } else if (active.url && state.video) {
                    // Clear any stale onloadedmetadata handler from switchActiveClip
                    // to prevent it from firing after undo/redo and corrupting state.
                    state.video.onloadedmetadata = null;
                    let isSameSrc = false;
                    try {
                        const absVideoSrc = new URL(state.video.src, window.location.href).href;
                        const absClipUrl = new URL(active.url, window.location.href).href;
                        isSameSrc = (absVideoSrc === absClipUrl);
                    } catch (e) {
                        isSameSrc = (state.video.src === active.url);
                    }
                    if (!isSameSrc) {
                        state.video.src = active.url;
                        state.video.load();
                    }
                    // Seek to the clip's start position
                    state.video.currentTime = active.start || 0;
                }
            }
            if (window.renderClipTimeline) window.renderClipTimeline();
            if (window.syncPhase9ClipUI) window.syncPhase9ClipUI();
            
            // Re-render all annotation/overlay UI lists
            if (window.renderBlurRegionList) window.renderBlurRegionList();
            if (window.renderHighlightList) window.renderHighlightList();
            if (window.renderFillList) window.renderFillList();
            if (window.renderTextOverlayList) window.renderTextOverlayList();
            if (window.renderBrollList) window.renderBrollList();
            if (window.renderStickerList) window.renderStickerList();
            if (window.renderSymbolList) window.renderSymbolList();
            if (window.renderShapeOverlayList) window.renderShapeOverlayList();

            if (window.drawEditorFrame) window.drawEditorFrame();
        } finally {
            historySuspended = false;
        }
    }

    let pendingUndoSnapshot = null; // pre-action snapshot captured before the action is applied

    // Call this BEFORE applying an action to save the pre-action state.
    function captureUndoCheckpoint() {
        if (historySuspended) return;
        const hasContent = (state.clips && state.clips.length > 0) ||
                          state.video || state.logoImg || state.image ||
                          (state.textOverlays && state.textOverlays.length > 0) ||
                          state.bgImage || state.audioBuffer;
        if (!hasContent) return;
        if (state.logoImg) {
            cachedLogoImg = state.logoImg;
            cachedLogoFile = state.logoFile;
        }
        pendingUndoSnapshot = serializeForHistory();
    }
    window.captureUndoCheckpoint = captureUndoCheckpoint;

    // History metadata helper — resolves string labels into rich objects
    // This allows existing plain-string calls from editor.js to automatically
    // receive proper categories and Bangla translations.
    const HISTORY_STRING_MAP = {
        // Video / Clip
        'Video added':              { labelBn: 'ভিডিও যোগ হয়েছে',             category: 'video' },
        'Clip added':               { labelBn: 'ক্লিপ যোগ হয়েছে',             category: 'clip'  },
        'Clip removed':             { labelBn: 'ক্লিপ মুছে ফেলা হয়েছে',        category: 'clip'  },
        'Clips reordered':          { labelBn: 'ক্লিপ পুনর্বিন্যস্ত হয়েছে',     category: 'clip'  },
        'Clip split':               { labelBn: 'ক্লিপ কাটা হয়েছে',            category: 'clip'  },
        'Freeze frame added':       { labelBn: 'ফ্রিজ ফ্রেম যোগ হয়েছে',       category: 'clip'  },
        'Trim changed':             { labelBn: 'ট্রিম পরিবর্তন হয়েছে',         category: 'clip'  },
        'Video crop saved':         { labelBn: 'ভিডিও ক্রপ সংরক্ষিত',         category: 'crop'  },
        'Crop changed':             { labelBn: 'ক্রপ পরিবর্তন হয়েছে',         category: 'crop'  },
        'Crop reset':               { labelBn: 'ক্রপ রিসেট হয়েছে',            category: 'crop'  },
        'Auto-reframe applied':     { labelBn: 'অটো রিফ্রেম প্রয়োগ হয়েছে',    category: 'crop'  },
        // Logo / Image
        'Logo added':               { labelBn: 'লোগো যোগ হয়েছে',             category: 'logo'  },
        'Logo removed':             { labelBn: 'লোগো মুছে ফেলা হয়েছে',        category: 'logo'  },
        'Background image added':   { labelBn: 'ব্যাকগ্রাউন্ড ছবি যোগ হয়েছে', category: 'logo'  },
        'B-roll image added':       { labelBn: 'B-roll ছবি যোগ হয়েছে',        category: 'logo'  },
        'B-roll video added':       { labelBn: 'B-roll ভিডিও যোগ হয়েছে',      category: 'video' },
        'B-roll text added':        { labelBn: 'B-roll টেক্সট যোগ হয়েছে',     category: 'text'  },
        'B-roll deleted':           { labelBn: 'B-roll মুছে ফেলা হয়েছে',       category: 'logo'  },
        'B-roll removed':           { labelBn: 'B-roll সরানো হয়েছে',          category: 'logo'  },
        // Text / Subtitle
        'Text overlay deleted':     { labelBn: 'টেক্সট ওভারলে মুছে ফেলা হয়েছে', category: 'text' },
        'Highlight added':          { labelBn: 'হাইলাইট যোগ হয়েছে',           category: 'effect' },
        // Filter / Effect
        'Blur region added':        { labelBn: 'ব্লার এরিয়া যোগ হয়েছে',       category: 'effect' },
        'Blur region modified':     { labelBn: 'ব্লার এরিয়া পরিবর্তন হয়েছে',  category: 'effect' },
        'Background fill added':    { labelBn: 'ব্যাকগ্রাউন্ড ফিল যোগ হয়েছে', category: 'effect' },
        'Background fill modified': { labelBn: 'ব্যাকগ্রাউন্ড ফিল পরিবর্তন',  category: 'effect' },
        'Punch zoom removed':       { labelBn: 'পাঞ্চ জুম সরানো হয়েছে',       category: 'effect' },
        'Punch zoom added':         { labelBn: 'পাঞ্চ জুম যোগ হয়েছে',         category: 'effect' },
        'Punch zoom updated':       { labelBn: 'পাঞ্চ জুম আপডেট হয়েছে',      category: 'effect' },
        'Lower-third added':        { labelBn: 'লোয়ার থার্ড যোগ হয়েছে',      category: 'text'  },
        // Layout
        'Background mode changed to blur':     { labelBn: 'ব্যাকগ্রাউন্ড: ব্লার',   category: 'layout' },
        'Background mode changed to color':    { labelBn: 'ব্যাকগ্রাউন্ড: রঙ',      category: 'layout' },
        'Background mode changed to image':    { labelBn: 'ব্যাকগ্রাউন্ড: ছবি',     category: 'layout' },
        // Initial state
        'Initial state':            { labelBn: 'প্রাথমিক অবস্থা',              category: 'init'  },
        'Project loaded':           { labelBn: 'প্রজেক্ট লোড হয়েছে',           category: 'video' },
    };

    function resolveHistoryMeta(labelOrObj) {
        if (labelOrObj && typeof labelOrObj === 'object') return labelOrObj;
        const str = labelOrObj || 'Change';
        const now = Date.now();
        // Direct match
        if (HISTORY_STRING_MAP[str]) {
            return { label: str, labelBn: HISTORY_STRING_MAP[str].labelBn, category: HISTORY_STRING_MAP[str].category, timestamp: now };
        }
        // Prefix match for dynamic strings (e.g. "Clip split at 00:12", "Text overlay added: ...")
        for (const [key, val] of Object.entries(HISTORY_STRING_MAP)) {
            if (str.startsWith(key)) {
                // Append the dynamic suffix to the Bangla label
                const suffix = str.slice(key.length);
                return { label: str, labelBn: val.labelBn + suffix, category: val.category, timestamp: now };
            }
        }
        // Auto-categorise by keyword scanning
        const lower = str.toLowerCase();
        let category = 'default';
        if (lower.includes('video') || lower.includes('clip') || lower.includes('trim') || lower.includes('split') || lower.includes('freeze') || lower.includes('reorder')) category = 'clip';
        else if (lower.includes('audio') || lower.includes('music') || lower.includes('volume') || lower.includes('noise') || lower.includes('voice')) category = 'audio';
        else if (lower.includes('filter') || lower.includes('brightness') || lower.includes('contrast') || lower.includes('saturation') || lower.includes('color') || lower.includes('chroma')) category = 'filter';
        else if (lower.includes('crop') || lower.includes('reframe')) category = 'crop';
        else if (lower.includes('logo') || lower.includes('image') || lower.includes('broll') || lower.includes('b-roll')) category = 'logo';
        else if (lower.includes('text') || lower.includes('subtitle') || lower.includes('banner') || lower.includes('ticker') || lower.includes('lower')) category = 'text';
        else if (lower.includes('transition') || lower.includes('intro') || lower.includes('outro')) category = 'transition';
        else if (lower.includes('blur') || lower.includes('highlight') || lower.includes('fill') || lower.includes('effect') || lower.includes('zoom') || lower.includes('ken')) category = 'effect';
        else if (lower.includes('layout') || lower.includes('format') || lower.includes('platform') || lower.includes('background') || lower.includes('flip')) category = 'layout';
        return { label: str, labelBn: str, category, timestamp: now };
    }

    function recordEditorHistory(labelOrObj) {
        if (historySuspended) return;
        const hasContent = (state.clips && state.clips.length > 0) ||
                          state.video || state.logoImg || state.image ||
                          (state.textOverlays && state.textOverlays.length > 0) ||
                          state.bgImage || state.audioBuffer;
        if (!hasContent) return;
        if (state.logoImg) {
            cachedLogoImg = state.logoImg;
            cachedLogoFile = state.logoFile;
        }
        // Use the pre-action snapshot if one was captured, otherwise fall back to
        // post-action snapshot (old behavior kept for safety).
        const snap = pendingUndoSnapshot || serializeForHistory();
        pendingUndoSnapshot = null;
        state.undoStack.push(snap);
        const meta = resolveHistoryMeta(labelOrObj);
        meta.timestamp = meta.timestamp || Date.now();
        state.historyLabels.push(meta);
        if (state.undoStack.length > MAX_HISTORY) {
            state.undoStack.shift();
            state.historyLabels.shift();
        }
        state.redoStack = [];
        state.redoLabels = [];
        updateHistoryUI();
        if (typeof window.triggerAutoSave === 'function') window.triggerAutoSave();
    }
    window.recordEditorHistory = recordEditorHistory;
    window.updateHistoryUI = updateHistoryUI;

    function undoEditor() {
        if (state.undoStack.length === 0) return;
        state.redoStack.push(serializeForHistory());
        const snap = state.undoStack.pop();
        const meta = state.historyLabels.pop();
        state.redoLabels.push(meta || { label: 'Change', labelBn: 'পরিবর্তন', category: 'default', timestamp: Date.now() });
        applyHistorySnapshot(snap);
        updateHistoryUI();
        if (typeof window.triggerAutoSave === 'function') window.triggerAutoSave();
        const metaResolved = resolveHistoryMeta(meta);
        console.log('Undo:', metaResolved.label);
    }

    function redoEditor() {
        if (state.redoStack.length === 0) return;
        state.undoStack.push(serializeForHistory());
        const redoMeta = state.redoLabels.pop();
        state.historyLabels.push(resolveHistoryMeta(redoMeta));
        const snap = state.redoStack.pop();
        applyHistorySnapshot(snap);
        updateHistoryUI();
        if (typeof window.triggerAutoSave === 'function') window.triggerAutoSave();
    }

    const undoBtn = document.getElementById('undo-btn');
    const redoBtn = document.getElementById('redo-btn');
    const historyPanelToggle = document.getElementById('history-panel-toggle');
    const historyPanelList = document.getElementById('history-panel-list');

    if (undoBtn) undoBtn.addEventListener('click', undoEditor);
    if (redoBtn) redoBtn.addEventListener('click', redoEditor);

    // Category → icon mapping
    const HISTORY_CATEGORY_ICONS = {
        video:      'fa-film',
        audio:      'fa-music',
        text:       'fa-font',
        filter:     'fa-sliders',
        crop:       'fa-crop-simple',
        clip:       'fa-scissors',
        effect:     'fa-wand-magic-sparkles',
        layout:     'fa-table-cells-large',
        logo:       'fa-image',
        transition: 'fa-shuffle',
        init:       'fa-flag',
        default:    'fa-pen-to-square'
    };

    function formatHistoryTime(ts) {
        if (!ts) return '';
        const d = new Date(ts);
        const h = d.getHours().toString().padStart(2, '0');
        const m = d.getMinutes().toString().padStart(2, '0');
        const s = d.getSeconds().toString().padStart(2, '0');
        return `${h}:${m}:${s}`;
    }

    function updateHistoryUI() {
        if (undoBtn) undoBtn.disabled = state.undoStack.length === 0;
        if (redoBtn) redoBtn.disabled = state.redoStack.length === 0;

        // Update count badge
        const countBadge = document.getElementById('history-count-badge');
        const totalCount = state.historyLabels.length;
        if (countBadge) {
            countBadge.textContent = totalCount;
            countBadge.classList.toggle('hidden', totalCount === 0);
        }

        if (!historyPanelList) return;
        const isOpen = historyPanelToggle && historyPanelToggle.classList.contains('open');
        historyPanelList.style.display = isOpen ? 'block' : 'none';
        if (!isOpen) return;

        // Position the panel
        if (document.body && historyPanelList.parentElement !== document.body) {
            document.body.appendChild(historyPanelList);
        }
        const rect = historyPanelToggle.getBoundingClientRect();
        historyPanelList.style.position = 'fixed';
        historyPanelList.style.top = (rect.bottom + 6) + 'px';
        historyPanelList.style.right = Math.max(12, window.innerWidth - rect.right) + 'px';
        historyPanelList.style.left = 'auto';
        historyPanelList.style.zIndex = '99999999';

        historyPanelList.innerHTML = '';

        // ── Header ──────────────────────────────────────────────────
        const header = document.createElement('div');
        header.className = 'history-panel-header';
        const undoCount = state.undoStack.length;
        const redoCount = state.redoStack.length;
        header.innerHTML = `
            <div class="history-panel-title">
                <i class="fa-solid fa-clock-rotate-left"></i>
                হিস্ট্রি
            </div>
            <div class="history-panel-step-count">${undoCount} ধাপ · ${redoCount} redo</div>
        `;
        historyPanelList.appendChild(header);

        // ── Scrollable body ──────────────────────────────────────────
        const body = document.createElement('div');
        body.className = 'history-panel-body';
        historyPanelList.appendChild(body);

        // Build combined list: undo stack (oldest first) + redo stack (next first)
        // Display order: most recent at top
        const undoMetas  = state.historyLabels.map(m => resolveHistoryMeta(m));  // oldest→newest
        const redoMetasR = [...state.redoLabels].reverse().map(m => resolveHistoryMeta(m)); // next redo first

        if (undoMetas.length === 0 && redoMetasR.length === 0) {
            // Empty state
            const empty = document.createElement('div');
            empty.className = 'history-empty-state';
            empty.innerHTML = `
                <i class="fa-regular fa-clock"></i>
                <p>এখনো কোনো কাজ রেকর্ড হয়নি।<br>কিছু এডিট করুন, তাহলে এখানে দেখাবে।</p>
            `;
            body.appendChild(empty);
        } else {
            // "Current state" row (shown at top — represents the latest committed state)
            const currentMeta = undoMetas.length > 0
                ? undoMetas[undoMetas.length - 1]
                : { label: 'Current State', labelBn: 'বর্তমান অবস্থা', category: 'init', timestamp: Date.now() };
            {
                const li = buildHistoryItem(currentMeta, 0, true, false);
                body.appendChild(li);
            }

            // Undo stack items (newest to oldest, skipping the last which is current)
            const undoDisplay = [...undoMetas].reverse().slice(1); // skip index=last (already shown as current)
            undoDisplay.forEach((meta, i) => {
                const stepsBack = i + 1;
                const li = buildHistoryItem(meta, stepsBack, false, false);
                li.addEventListener('click', (e) => {
                    e.stopPropagation();
                    for (let j = 0; j < stepsBack; j++) undoEditor();
                    if (historyPanelToggle) historyPanelToggle.classList.remove('open');
                    updateHistoryUI();
                });
                body.appendChild(li);
            });

            // Redo divider + items (if any)
            if (redoMetasR.length > 0) {
                const divider = document.createElement('div');
                divider.className = 'history-redo-divider';
                divider.innerHTML = `
                    <div class="history-redo-divider-line"></div>
                    <span class="history-redo-divider-label"><i class="fa-solid fa-rotate-right" style="margin-right:4px;"></i>Redo তালিকা</span>
                    <div class="history-redo-divider-line"></div>
                `;
                body.appendChild(divider);

                redoMetasR.forEach((meta, i) => {
                    const li = buildHistoryItem(meta, 0, false, true);
                    body.appendChild(li);
                });
            }
        }

        // ── Footer ──────────────────────────────────────────────────
        const footer = document.createElement('div');
        footer.className = 'history-panel-footer';
        const clearBtn = document.createElement('button');
        clearBtn.className = 'history-clear-btn';
        clearBtn.innerHTML = '<i class="fa-solid fa-trash-can"></i> হিস্ট্রি মুছুন';
        clearBtn.title = 'সব হিস্ট্রি মুছে ফেলুন (undo/redo পাওয়া যাবে না)';
        clearBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (confirm('সব হিস্ট্রি মুছে ফেলবেন? Undo/Redo আর কাজ করবে না।')) {
                state.undoStack = [];
                state.historyLabels = [];
                state.redoStack = [];
                state.redoLabels = [];
                if (historyPanelToggle) historyPanelToggle.classList.remove('open');
                updateHistoryUI();
                if (typeof window.triggerAutoSave === 'function') window.triggerAutoSave();
            }
        });
        footer.appendChild(clearBtn);
        const footerInfo = document.createElement('span');
        footerInfo.className = 'history-panel-footer-info';
        footerInfo.textContent = 'ক্লিক করুন ঐ ধাপে ফিরতে';
        footer.appendChild(footerInfo);
        historyPanelList.appendChild(footer);
    }

    function buildHistoryItem(meta, stepsBack, isCurrent, isUndone) {
        const li = document.createElement('div');
        li.className = 'history-item' +
            (isCurrent ? ' is-current' : '') +
            (isUndone  ? ' is-undone'  : '') +
            (meta.category === 'init' ? ' is-init' : '');
        li.title = isCurrent
            ? 'এটি বর্তমান অবস্থা'
            : `এই ধাপে ফিরে যান (${stepsBack} ধাপ undo)`;

        const catIcon = HISTORY_CATEGORY_ICONS[meta.category] || HISTORY_CATEGORY_ICONS.default;
        const catClass = 'cat-' + (meta.category || 'default');
        const timeStr  = formatHistoryTime(meta.timestamp);

        li.innerHTML = `
            <div class="history-item-icon ${catClass}">
                <i class="fa-solid ${catIcon}"></i>
            </div>
            <div class="history-item-content">
                <div class="history-item-label-bn">
                    ${escapeHtml(meta.labelBn || meta.label)}
                    ${isCurrent ? '<span class="history-current-badge"><i class="fa-solid fa-circle" style="font-size:6px;"></i> বর্তমান</span>' : ''}
                </div>
                ${meta.detail ? `<div class="history-item-detail">${escapeHtml(meta.detail)}</div>` : ''}
                <div class="history-item-label-en">${escapeHtml(meta.label)}</div>
            </div>
            <div class="history-item-time">${timeStr}</div>
        `;
        return li;
    }

    function escapeHtml(str) {
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }
    // Expose globally so editor.js and other scripts can use it
    if (!window.escapeHtml) window.escapeHtml = escapeHtml;

    if (historyPanelToggle) {
        historyPanelToggle.addEventListener('click', (e) => {
            e.stopPropagation();
            historyPanelToggle.classList.toggle('open');
            updateHistoryUI();
        });
        if (historyPanelList) {
            historyPanelList.addEventListener('click', (e) => {
                e.stopPropagation();
            });
        }
        document.addEventListener('click', (e) => {
            if (historyPanelToggle && !historyPanelToggle.contains(e.target) && historyPanelList && !historyPanelList.contains(e.target)) {
                historyPanelToggle.classList.remove('open');
                updateHistoryUI();
            }
        });
    }

    // --- UI: clip speed, transition, ken burns, chroma ---
    const clipSpeedSlider = document.getElementById('clip-speed-slider');
    const clipSpeedVal = document.getElementById('clip-speed-val');
    const speedRangeStartInput = document.getElementById('speed-range-start');
    const speedRangeEndInput = document.getElementById('speed-range-end');
    const speedRangeSetStartBtn = document.getElementById('speed-range-set-start-btn');
    const speedRangeSetEndBtn = document.getElementById('speed-range-set-end-btn');
    const speedRangeSpeedSlider = document.getElementById('speed-range-speed');
    const speedRangeSpeedVal = document.getElementById('speed-range-speed-val');
    const addSpeedRangeBtn = document.getElementById('add-speed-range-btn');
    const speedRangesListEl = document.getElementById('speed-ranges-list');
    const speedRampToggle = document.getElementById('speed-ramp-toggle');
    const speedRampControls = document.getElementById('speed-ramp-controls');
    const speedRampSegSliders = [0, 1, 2].map(i => document.getElementById(`speed-ramp-seg-${i}`));
    const speedRampSegVals = [0, 1, 2].map(i => document.getElementById(`speed-ramp-seg-${i}-val`));
    const clipTransitionType = document.getElementById('clip-transition-type');
    const clipTransitionDuration = document.getElementById('clip-transition-duration');
    const clipTransitionDurationVal = document.getElementById('clip-transition-duration-val');
    const previewTransitionsToggle = document.getElementById('preview-transitions-toggle');
    const kenBurnsToggle = document.getElementById('ken-burns-toggle');
    const kenBurnsStartZoom = document.getElementById('ken-burns-start-zoom');
    const kenBurnsEndZoom = document.getElementById('ken-burns-end-zoom');
    const kenBurnsPan = document.getElementById('ken-burns-pan');
    const kenBurnsControls = document.getElementById('ken-burns-controls');
    const chromaKeyToggle = document.getElementById('chroma-key-toggle');
    const chromaKeyColor = document.getElementById('chroma-key-color');
    const chromaKeyThreshold = document.getElementById('chroma-key-threshold');
    const chromaKeyThresholdVal = document.getElementById('chroma-key-threshold-val');

    function getActiveClip() {
        return state.clips.find(c => c.id === state.activeClipId);
    }

    function syncPhase9ClipUI() {
        ensureAllClips();
        const clip = getActiveClip();
        const idx = getActiveClipIndex();
        const next = getNextClip(idx);
        const showTransition = idx >= 0 && idx < state.clips.length - 1;

        if (showTransition && next && next.transitionType !== 'none') {
            preloadTransitionVideo(next);
        }

        if (clipTransitionType) {
            clipTransitionType.disabled = !showTransition;
            clipTransitionType.value = showTransition && next ? (next.transitionType || 'none') : 'none';
        }
        if (clipTransitionDuration) {
            clipTransitionDuration.disabled = !showTransition || !next || next.transitionType === 'none';
            clipTransitionDuration.value = showTransition && next ? (next.transitionDuration || 0.5) : 0.5;
            if (clipTransitionDurationVal) {
                clipTransitionDurationVal.textContent = (parseFloat(clipTransitionDuration.value) || 0.5).toFixed(1) + 's';
            }
        }

        if (clipSpeedSlider && clip) {
            clipSpeedSlider.value = clip.speed || 1;
            if (clipSpeedVal) clipSpeedVal.textContent = (clip.speed || 1).toFixed(2) + 'x';
        }

        renderSpeedRangesList(clip);

        if (clip) {
            if (speedRampToggle) speedRampToggle.checked = !!(clip.speedRamp && clip.speedRamp.enabled);
            if (speedRampControls) speedRampControls.style.display = (clip.speedRamp && clip.speedRamp.enabled) ? 'block' : 'none';
            const segs = (clip.speedRamp && clip.speedRamp.segments) || [1, 1, 1];
            speedRampSegSliders.forEach((el, i) => {
                if (!el) return;
                el.value = segs[i] != null ? segs[i] : 1;
                if (speedRampSegVals[i]) speedRampSegVals[i].textContent = (parseFloat(el.value) || 1).toFixed(2) + 'x';
            });
        }

        // Static Zoom & Position Sync
        const clipZoomSlider = document.getElementById('clip-zoom-slider');
        const clipZoomVal = document.getElementById('clip-zoom-val');
        const clipOffsetXSlider = document.getElementById('clip-offset-x-slider');
        const clipOffsetXVal = document.getElementById('clip-offset-x-val');
        const clipOffsetYSlider = document.getElementById('clip-offset-y-slider');
        const clipOffsetYVal = document.getElementById('clip-offset-y-val');

        if (clip && clipZoomSlider) {
            clipZoomSlider.value = clip.zoom || 100;
            if (clipZoomVal) clipZoomVal.textContent = (clip.zoom || 100) + '%';
        }
        if (clip && clipOffsetXSlider) {
            clipOffsetXSlider.value = clip.offsetX || 0;
            if (clipOffsetXVal) clipOffsetXVal.textContent = (clip.offsetX || 0) + '%';
        }
        if (clip && clipOffsetYSlider) {
            clipOffsetYSlider.value = clip.offsetY || 0;
            if (clipOffsetYVal) clipOffsetYVal.textContent = (clip.offsetY || 0) + '%';
        }

        const isImage = clip && clip.type === 'image';
        if (kenBurnsControls) kenBurnsControls.style.display = isImage ? 'block' : 'none';
        if (kenBurnsToggle && clip) kenBurnsToggle.checked = !!clip.kenBurnsEnabled;
        if (kenBurnsStartZoom && clip) kenBurnsStartZoom.value = clip.kenBurnsStartZoom || 100;
        if (kenBurnsEndZoom && clip) kenBurnsEndZoom.value = clip.kenBurnsEndZoom || 115;
        if (kenBurnsPan && clip) kenBurnsPan.value = clip.kenBurnsPan || 'right';

        if (chromaKeyToggle) chromaKeyToggle.checked = !!state.chromaKeyEnabled;
        if (chromaKeyColor) chromaKeyColor.value = state.chromaKeyColor || '#00ff00';
        if (chromaKeyThreshold) chromaKeyThreshold.value = state.chromaKeyThreshold || 45;
        if (chromaKeyThresholdVal) chromaKeyThresholdVal.textContent = String(state.chromaKeyThreshold || 45);
    }
    window.syncPhase9ClipUI = syncPhase9ClipUI;

    // Static Zoom & Position Bindings
    const clipZoomSlider = document.getElementById('clip-zoom-slider');
    const clipZoomVal = document.getElementById('clip-zoom-val');
    const clipOffsetXSlider = document.getElementById('clip-offset-x-slider');
    const clipOffsetXVal = document.getElementById('clip-offset-x-val');
    const clipOffsetYSlider = document.getElementById('clip-offset-y-slider');
    const clipOffsetYVal = document.getElementById('clip-offset-y-val');

    if (clipZoomSlider) {
        clipZoomSlider.addEventListener('input', (e) => {
            const clip = getActiveClip();
            if (!clip) return;
            clip.zoom = parseInt(e.target.value) || 100;
            if (clipZoomVal) clipZoomVal.textContent = clip.zoom + '%';
            if (window.drawEditorFrame) window.drawEditorFrame();
        });
        clipZoomSlider.addEventListener('change', () => recordEditorHistory('Clip zoom changed'));
    }

    if (clipOffsetXSlider) {
        clipOffsetXSlider.addEventListener('input', (e) => {
            const clip = getActiveClip();
            if (!clip) return;
            clip.offsetX = parseInt(e.target.value) || 0;
            if (clipOffsetXVal) clipOffsetXVal.textContent = clip.offsetX + '%';
            if (window.drawEditorFrame) window.drawEditorFrame();
        });
        clipOffsetXSlider.addEventListener('change', () => recordEditorHistory('Clip horizontal offset changed'));
    }

    if (clipOffsetYSlider) {
        clipOffsetYSlider.addEventListener('input', (e) => {
            const clip = getActiveClip();
            if (!clip) return;
            clip.offsetY = parseInt(e.target.value) || 0;
            if (clipOffsetYVal) clipOffsetYVal.textContent = clip.offsetY + '%';
            if (window.drawEditorFrame) window.drawEditorFrame();
        });
        clipOffsetYSlider.addEventListener('change', () => recordEditorHistory('Clip vertical offset changed'));
    }

    function formatSpeedTime(seconds) {
        const s = Math.max(0, Number(seconds) || 0);
        const mins = Math.floor(s / 60);
        const rem = (s % 60).toFixed(1);
        return `${String(mins).padStart(2, '0')}:${parseFloat(rem) < 10 ? '0' + rem : rem}`;
    }

    function parseSpeedTime(val) {
        if (typeof val === 'number') return isFinite(val) ? val : NaN;
        const str = String(val || '').trim();
        if (!str) return NaN;
        const parts = str.split(':');
        if (parts.length === 2) {
            const m = parseInt(parts[0], 10);
            const s = parseFloat(parts[1]);
            if (!isNaN(m) && !isNaN(s)) return m * 60 + s;
        }
        return parseFloat(str);
    }

    function renderSpeedRangesList(clip) {
        if (!speedRangesListEl) return;
        speedRangesListEl.innerHTML = '';
        if (!clip || !Array.isArray(clip.speedRanges) || clip.speedRanges.length === 0) {
            return;
        }
        const sorted = clip.speedRanges.slice().sort((a, b) => a.start - b.start);
        sorted.forEach((r) => {
            const row = document.createElement('div');
            row.style.cssText = 'display:flex; align-items:center; justify-content:space-between; gap:6px; padding:6px 8px; border-radius:6px; background:rgba(15,23,42,0.55); border:1px solid rgba(56,189,248,0.22); font-size:12px;';
            const info = document.createElement('span');
            info.style.cssText = 'color:#e2e8f0; cursor:pointer; flex:1;';
            info.title = 'ক্লিক করলে ভিডিওটি এই সময়ে যাবে';
            info.textContent = `${formatSpeedTime(r.start)} – ${formatSpeedTime(r.end)}  →  ${clampClipSpeed(r.speed).toFixed(2)}x`;
            info.addEventListener('click', () => {
                if (state.video && clip.type !== 'image') {
                    state.video.currentTime = Math.max(clip.start || 0, Math.min(clip.end || state.duration || 0, r.start));
                    state.currentTime = state.video.currentTime;
                    if (window.drawEditorFrame) window.drawEditorFrame();
                }
            });
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'btn btn-sm';
            delBtn.style.cssText = 'background:rgba(239,68,68,0.16); color:#fca5a5; border:1px solid rgba(239,68,68,0.35); padding:2px 7px; font-size:11px; border-radius:4px; cursor:pointer;';
            delBtn.innerHTML = '<i class="fa-solid fa-trash-can"></i>';
            delBtn.title = 'এই স্পিড রেঞ্জ মুছুন';
            delBtn.addEventListener('click', () => {
                clip.speedRanges = (clip.speedRanges || []).filter((item) => item.id !== r.id);
                renderSpeedRangesList(clip);
                syncLiveClipPlaybackRate();
                if (window.renderClipTimeline) window.renderClipTimeline();
                if (window.drawEditorFrame) window.drawEditorFrame();
                if (window.triggerAutoSave) window.triggerAutoSave();
                recordEditorHistory('Timed speed range removed');
            });
            row.appendChild(info);
            row.appendChild(delBtn);
            speedRangesListEl.appendChild(row);
        });
    }

    if (speedRangeSpeedSlider) {
        speedRangeSpeedSlider.addEventListener('input', (e) => {
            const val = clampClipSpeed(e.target.value);
            if (speedRangeSpeedVal) speedRangeSpeedVal.textContent = val.toFixed(2) + 'x';
        });
    }

    if (speedRangeSetStartBtn && speedRangeStartInput) {
        speedRangeSetStartBtn.addEventListener('click', () => {
            const t = (state.video && !isNaN(state.video.currentTime)) ? state.video.currentTime : (state.currentTime || 0);
            speedRangeStartInput.value = formatSpeedTime(t);
        });
    }

    if (speedRangeSetEndBtn && speedRangeEndInput) {
        speedRangeSetEndBtn.addEventListener('click', () => {
            const t = (state.video && !isNaN(state.video.currentTime)) ? state.video.currentTime : (state.currentTime || 0);
            speedRangeEndInput.value = formatSpeedTime(t);
        });
    }

    if (addSpeedRangeBtn) {
        addSpeedRangeBtn.addEventListener('click', () => {
            const clip = getActiveClip();
            if (!clip) {
                alert('প্রথমে একটি ভিডিও ক্লিপ লোড করুন।');
                return;
            }
            ensureClipDefaults(clip);
            const clipStart = clip.start || 0;
            const clipEnd = clip.end || state.duration || 0;
            let s = parseSpeedTime(speedRangeStartInput ? speedRangeStartInput.value : 0);
            let e = parseSpeedTime(speedRangeEndInput ? speedRangeEndInput.value : 0);
            if (!isFinite(s) || !isFinite(e)) {
                alert('সঠিক Start এবং End সময় লিখুন (যেমন 00:10.0 বা 10)।');
                return;
            }
            s = Math.max(clipStart, Math.min(clipEnd, s));
            e = Math.max(clipStart, Math.min(clipEnd, e));
            if (e <= s + 0.05) {
                alert(`End সময় অবশ্যই Start সময়ের চেয়ে বড় এবং ক্লিপের সীমার (${formatSpeedTime(clipStart)} – ${formatSpeedTime(clipEnd)}) মধ্যে হতে হবে।`);
                return;
            }
            const spd = clampClipSpeed(speedRangeSpeedSlider ? speedRangeSpeedSlider.value : 1.5);
            clip.speedRanges.push({
                id: 'sr_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
                start: s,
                end: e,
                speed: spd
            });
            renderSpeedRangesList(clip);
            syncLiveClipPlaybackRate();
            if (window.renderClipTimeline) window.renderClipTimeline();
            if (window.drawEditorFrame) window.drawEditorFrame();
            if (window.triggerAutoSave) window.triggerAutoSave();
            recordEditorHistory('Timed speed range added');
        });
    }

    if (clipSpeedSlider) {
        clipSpeedSlider.addEventListener('input', (e) => {
            const clip = getActiveClip();
            if (!clip) return;
            clip.speed = clampClipSpeed(e.target.value);
            if (clipSpeedVal) clipSpeedVal.textContent = clip.speed.toFixed(2) + 'x';
            syncLiveClipPlaybackRate();
            if (window.renderClipTimeline) window.renderClipTimeline();
            if (window.drawEditorFrame) window.drawEditorFrame();
        });
        clipSpeedSlider.addEventListener('change', () => recordEditorHistory('Clip speed changed'));
    }

    const normalizeAllClipsSpeedBtn = document.getElementById('normalize-all-clips-speed-btn');
    const normalizeAllClipsSpeedStatus = document.getElementById('normalize-all-clips-speed-status');
    const normalizeTargetWpmInput = document.getElementById('normalize-target-wpm');
    const normalizeTargetWpmSlider = document.getElementById('normalize-target-wpm-slider');
    const normalizeAllClipsSpeedBtnLabel = document.getElementById('normalize-all-clips-speed-btn-label');

    if (normalizeTargetWpmInput && normalizeTargetWpmSlider) {
        const syncNormalizeWpmButtonLabel = () => {
            if (!normalizeAllClipsSpeedBtnLabel) return;
            const wpm = Math.max(50, Math.min(300, parseFloat(normalizeTargetWpmInput.value) || 130));
            normalizeAllClipsSpeedBtnLabel.textContent = `${wpm} WPM-এ গড় টেম্পো নর্মালাইজ করুন`;
        };
        normalizeTargetWpmInput.addEventListener('input', () => {
            if (normalizeTargetWpmInput.value === '') return;
            const wpm = Math.max(50, Math.min(300, parseFloat(normalizeTargetWpmInput.value) || 130));
            normalizeTargetWpmSlider.value = String(wpm);
            syncNormalizeWpmButtonLabel();
        });
        normalizeTargetWpmInput.addEventListener('change', () => {
            const wpm = Math.max(50, Math.min(300, parseFloat(normalizeTargetWpmInput.value) || 130));
            normalizeTargetWpmInput.value = String(wpm);
            normalizeTargetWpmSlider.value = String(wpm);
            syncNormalizeWpmButtonLabel();
        });
        normalizeTargetWpmSlider.addEventListener('input', () => {
            normalizeTargetWpmInput.value = normalizeTargetWpmSlider.value;
            syncNormalizeWpmButtonLabel();
        });
    }

    if (normalizeAllClipsSpeedBtn) {
        normalizeAllClipsSpeedBtn.addEventListener('click', () => {
            ensureAllClips();
            const subtitles = Array.isArray(state.subtitles) ? state.subtitles : [];
            const videoClips = (state.clips || []).filter(clip => {
                if (!clip || clip.type === 'image') return false;
                return Math.max(0, (clip.end || 0) - (clip.start || 0)) > 0.01;
            });

            if (videoClips.length === 0) {
                if (normalizeAllClipsSpeedStatus) {
                    normalizeAllClipsSpeedStatus.style.display = 'block';
                    normalizeAllClipsSpeedStatus.style.color = '#fca5a5';
                    normalizeAllClipsSpeedStatus.textContent = 'Normalization করার জন্য একটি ভিডিও ক্লিপ প্রয়োজন।';
                }
                return;
            }

            const spokenCues = subtitles
                .map(cue => ({
                    ...cue,
                    startSec: Number(cue._sourceStartSec ?? cue.startSec) || 0,
                    endSec: Number(cue._sourceEndSec ?? cue.endSec) || 0,
                    text: String(cue.text || '').trim()
                }))
                .filter(cue => cue.endSec > cue.startSec + 0.05 && cue.text);

            if (spokenCues.length === 0) {
                if (normalizeAllClipsSpeedStatus) {
                    normalizeAllClipsSpeedStatus.style.display = 'block';
                    normalizeAllClipsSpeedStatus.style.color = '#fca5a5';
                    normalizeAllClipsSpeedStatus.textContent =
                        'প্রথমে Auto Subtitle বা Import SRT/VTT করুন। ট্রান্সক্রিপ্ট ছাড়া WPM স্বয়ংক্রিয়ভাবে হিসাব করা যায় না।';
                }
                return;
            }

            const countWords = text =>
                String(text)
                    .replace(/[^\p{L}\p{N}'’_-]+/gu, ' ')
                    .trim()
                    .split(/\s+/)
                    .filter(Boolean).length;

            const totalWords = spokenCues.reduce((sum, cue) => sum + countWords(cue.text), 0);
            const cueIntervals = spokenCues
                .map(cue => [Math.max(0, cue.startSec), Math.max(cue.startSec + 0.05, cue.endSec)])
                .sort((a, b) => a[0] - b[0]);
            let totalSpeechDuration = 0;
            if (cueIntervals.length > 0) {
                let unionStart = cueIntervals[0][0];
                let unionEnd = cueIntervals[0][1];
                for (let i = 1; i < cueIntervals.length; i++) {
                    if (cueIntervals[i][0] <= unionEnd) {
                        unionEnd = Math.max(unionEnd, cueIntervals[i][1]);
                    } else {
                        totalSpeechDuration += unionEnd - unionStart;
                        unionStart = cueIntervals[i][0];
                        unionEnd = cueIntervals[i][1];
                    }
                }
                totalSpeechDuration += unionEnd - unionStart;
            }
            const transcriptAverageWpm = totalSpeechDuration > 0
                ? (totalWords * 60) / totalSpeechDuration
                : 130;

            const targetWpm = Math.max(50, Math.min(300,
                parseFloat(normalizeTargetWpmInput ? normalizeTargetWpmInput.value : 130) ||
                transcriptAverageWpm
            ));
            const normalizedTargetWpm = normalizeTargetWpmInput
                ? (normalizeTargetWpmInput.value = String(Math.round(targetWpm)))
                : targetWpm;

            let rangeCountAdjusted = 0;
            let slowestAppliedSpeed = 4;
            let fastestAppliedSpeed = 0.5;
            videoClips.forEach((clip, clipIndex) => {
                const clipStart = clip.start || 0;
                const clipEnd = clip.end || clipStart;
                const clipCues = spokenCues.filter(cue =>
                    cue.endSec > clipStart && cue.startSec < clipEnd
                );

                clip.speed = 1;
                clip.speedRamp = { enabled: false, segments: [1, 1, 1] };
                clip.speedRanges = [];

                if (clipCues.length === 0) return;

                clipCues.forEach(cue => {
                    const overlapStart = Math.max(clipStart, cue.startSec);
                    const overlapEnd = Math.min(clipEnd, cue.endSec);
                    const overlapDuration = Math.max(0.05, overlapEnd - overlapStart);
                    const fullDuration = Math.max(0.05, cue.endSec - cue.startSec);
                    const cueWords = countWords(cue.text);
                    const clippedWords = cueWords * (overlapDuration / fullDuration);
                    const sourceWpm = (clippedWords * 60) / overlapDuration;
                    if (sourceWpm <= 0 || overlapDuration < 0.05) return;

                    // Target WPM / source WPM gives the exact playback factor:
                    // source 216 WPM at target 275 WPM needs 275/216 = 1.27x.
                    const speed = clampClipSpeed(targetWpm / sourceWpm);
                    if (Math.abs(speed - 1) < 0.01) return;
                    clip.speedRanges.push({
                        id: 'wpm_' + Date.now() + '_' + clipIndex + '_' + rangeCountAdjusted++,
                        start: overlapStart,
                        end: overlapEnd,
                        speed: Math.round(speed * 100) / 100
                    });
                    slowestAppliedSpeed = Math.min(slowestAppliedSpeed, speed);
                    fastestAppliedSpeed = Math.max(fastestAppliedSpeed, speed);
                });
            });

            const remapSubtitleTrack = track => {
                if (!Array.isArray(track)) return;
                track.forEach(cue => {
                    const sourceStart = Number(cue._sourceStartSec ?? cue.startSec) || 0;
                    const sourceEnd = Number(cue._sourceEndSec ?? cue.endSec) || sourceStart;
                    cue._sourceStartSec = sourceStart;
                    cue._sourceEndSec = sourceEnd;
                    let mappedStart = sourceStart;
                    let mappedEnd = sourceEnd;

                    for (let i = 0; i < (state.clips || []).length; i++) {
                        const clip = state.clips[i];
                        if (!clip || clip.type === 'image') continue;
                        const clipStart = clip.start || 0;
                        const clipEnd = clip.end || clipStart;
                        if (sourceStart >= clipStart && sourceStart < clipEnd) {
                            const timelineBase = getTimelineOffsetBeforeClip(i);
                            mappedStart = timelineBase +
                                getClipOutputElapsedForSourceTime(clip, sourceStart);
                        }
                        if (sourceEnd > clipStart && sourceEnd <= clipEnd) {
                            const timelineBase = getTimelineOffsetBeforeClip(i);
                            mappedEnd = timelineBase +
                                getClipOutputElapsedForSourceTime(clip, sourceEnd);
                        }
                    }
                    cue.startSec = Math.max(0, mappedStart);
                    cue.endSec = Math.max(cue.startSec + 0.05, mappedEnd);
                });
            };

            remapSubtitleTrack(state.subtitles);
            remapSubtitleTrack(state.translatedSubtitles);

            if (clipSpeedVal) clipSpeedVal.textContent = '1.00x';
            if (clipSpeedSlider) clipSpeedSlider.value = 1;
            syncLiveClipPlaybackRate();
            syncPhase9ClipUI();
            if (window.renderClipTimeline) window.renderClipTimeline();
            if (typeof window.renderSubtitleList === 'function') window.renderSubtitleList();
            if (window.drawEditorFrame) window.drawEditorFrame();
            if (window.triggerAutoSave) window.triggerAutoSave();
            recordEditorHistory('Clip tempos normalized by transcript WPM');

            if (normalizeAllClipsSpeedStatus) {
                normalizeAllClipsSpeedStatus.style.display = 'block';
                normalizeAllClipsSpeedStatus.style.color = '#86efac';
                normalizeAllClipsSpeedStatus.textContent =
                    `ট্রান্সক্রিপ্টের গড়: ${Math.round(transcriptAverageWpm)} WPM; ` +
                    `${rangeCountAdjusted}টি speech range ` +
                    `${Math.round(normalizedTargetWpm)} WPM টার্গেটে সেট হয়েছে ` +
                    `(প্রয়োগিত স্পিড: ${slowestAppliedSpeed.toFixed(2)}x–${fastestAppliedSpeed.toFixed(2)}x)।`;
            }
        });
    }

    if (speedRampToggle) {
        speedRampToggle.addEventListener('change', (e) => {
            const clip = getActiveClip();
            if (!clip) return;
            ensureClipDefaults(clip);
            clip.speedRamp.enabled = e.target.checked;
            if (speedRampControls) speedRampControls.style.display = clip.speedRamp.enabled ? 'block' : 'none';
            if (clip.type !== 'image' && state.video) {
                state.video.playbackRate = getClipSpeedAtSourceTime(clip, state.video.currentTime || clip.start || 0);
            }
            if (window.drawEditorFrame) window.drawEditorFrame();
            recordEditorHistory('Speed ramping toggled');
        });
    }

    speedRampSegSliders.forEach((el, i) => {
        if (!el) return;
        el.addEventListener('input', (e) => {
            const clip = getActiveClip();
            if (!clip) return;
            ensureClipDefaults(clip);
            clip.speedRamp.segments[i] = parseFloat(e.target.value) || 1;
            if (speedRampSegVals[i]) speedRampSegVals[i].textContent = clip.speedRamp.segments[i].toFixed(2) + 'x';
            if (clip.type !== 'image' && state.video && clip.speedRamp.enabled) {
                state.video.playbackRate = getClipSpeedAtSourceTime(clip, state.video.currentTime || clip.start || 0);
            }
            if (window.drawEditorFrame) window.drawEditorFrame();
        });
        el.addEventListener('change', () => recordEditorHistory('Speed ramp segment changed'));
    });

    if (clipTransitionType) {
        clipTransitionType.addEventListener('focus', captureUndoCheckpoint);
        clipTransitionType.addEventListener('change', () => {
            const idx = getActiveClipIndex();
            const next = getNextClip(idx);
            if (!next) return;
            next.transitionType = clipTransitionType.value;
            if (clipTransitionDuration) clipTransitionDuration.disabled = next.transitionType === 'none';
            if (next.transitionType !== 'none') preloadTransitionVideo(next);
            recordEditorHistory('Clip transition changed');
            if (window.drawEditorFrame) window.drawEditorFrame();
        });
    }

    if (clipTransitionDuration) {
        clipTransitionDuration.addEventListener('focus', captureUndoCheckpoint);
        clipTransitionDuration.addEventListener('input', (e) => {
            const idx = getActiveClipIndex();
            const next = getNextClip(idx);
            if (!next) return;
            next.transitionDuration = parseFloat(e.target.value) || 0.5;
            if (clipTransitionDurationVal) clipTransitionDurationVal.textContent = next.transitionDuration.toFixed(1) + 's';
        });
        clipTransitionDuration.addEventListener('change', () => recordEditorHistory('Transition duration changed'));
    }

    if (previewTransitionsToggle) {
        previewTransitionsToggle.addEventListener('change', (e) => {
            state.previewTransitionsEnabled = e.target.checked;
        });
    }

    function bindKenBurnsControl(el, prop, label) {
        if (!el) return;
        el.addEventListener('input', () => {
            const clip = getActiveClip();
            if (!clip || clip.type !== 'image') return;
            if (prop === 'enabled') clip.kenBurnsEnabled = el.checked;
            else if (prop === 'start') clip.kenBurnsStartZoom = parseFloat(el.value) || 100;
            else if (prop === 'end') clip.kenBurnsEndZoom = parseFloat(el.value) || 115;
            else if (prop === 'pan') clip.kenBurnsPan = el.value;
            if (window.drawEditorFrame) window.drawEditorFrame();
        });
        el.addEventListener('change', () => recordEditorHistory(label));
    }
    bindKenBurnsControl(kenBurnsToggle, 'enabled', 'Ken Burns toggled');
    bindKenBurnsControl(kenBurnsStartZoom, 'start', 'Ken Burns start zoom');
    bindKenBurnsControl(kenBurnsEndZoom, 'end', 'Ken Burns end zoom');
    bindKenBurnsControl(kenBurnsPan, 'pan', 'Ken Burns pan');

    if (chromaKeyToggle) {
        chromaKeyToggle.addEventListener('change', (e) => {
            state.chromaKeyEnabled = e.target.checked;
            recordEditorHistory('Chroma key toggled');
            if (window.drawEditorFrame) window.drawEditorFrame();
        });
    }
    if (chromaKeyColor) {
        chromaKeyColor.addEventListener('input', (e) => {
            state.chromaKeyColor = e.target.value;
            if (window.drawEditorFrame) window.drawEditorFrame();
        });
        chromaKeyColor.addEventListener('change', () => recordEditorHistory('Chroma key color'));
    }
    if (chromaKeyThreshold) {
        chromaKeyThreshold.addEventListener('input', (e) => {
            state.chromaKeyThreshold = parseInt(e.target.value, 10) || 45;
            if (chromaKeyThresholdVal) chromaKeyThresholdVal.textContent = String(state.chromaKeyThreshold);
            if (window.drawEditorFrame) window.drawEditorFrame();
        });
        chromaKeyThreshold.addEventListener('change', () => recordEditorHistory('Chroma key threshold'));
    }

    // --- Ken Burns transform ---
    function applyKenBurnsTransform(drawX, drawY, drawW, drawH, clip, effectiveTime) {
        if (!clip || clip.type !== 'image' || !clip.kenBurnsEnabled) {
            return { drawX, drawY, drawW, drawH };
        }
        const span = Math.max(0.01, (state.endTime || clip.end) - (state.startTime || clip.start));
        const t = Math.max(0, Math.min(1, (effectiveTime - state.startTime) / span));
        const startZ = (clip.kenBurnsStartZoom || 100) / 100;
        const endZ = (clip.kenBurnsEndZoom || 115) / 100;
        const z = startZ + (endZ - startZ) * t;
        const panPx = (z - 1) * Math.min(drawW, drawH) * 0.35;
        let ox = 0, oy = 0;
        const pan = clip.kenBurnsPan || 'right';
        if (pan === 'left') ox = -panPx * t;
        else if (pan === 'right') ox = panPx * t;
        else if (pan === 'up') oy = -panPx * t;
        else if (pan === 'down') oy = panPx * t;
        const nw = drawW * z;
        const nh = drawH * z;
        const nx = drawX - (nw - drawW) / 2 + ox;
        const ny = drawY - (nh - drawH) / 2 + oy;
        return { drawX: nx, drawY: ny, drawW: nw, drawH: nh };
    }

    // --- Punch Zoom: momentary zoom-into-a-point effect ---
    // Unlike Ken Burns (image-only, runs across the whole clip), a punch zoom
    // is a short, timed zoom-in-then-out at a specific moment — e.g. "at 3s
    // into this clip, zoom in on this spot for 2 seconds" — and works on both
    // video and image clips. clip.punchZooms is an array of:
    //   { time: <seconds from clip start>, duration: <seconds>,
    //     scale: <e.g. 1.4 for 40% zoomed in>, focusX: <0-1>, focusY: <0-1> }
    // A smooth bell-curve eases in and back out over `duration`, so the point
    // stays visually fixed on screen while everything around it grows and
    // shrinks back — no in/out segment bookkeeping needed.
    function applyPunchZoomTransform(drawX, drawY, drawW, drawH, clip, effectiveTime) {
        // Live-editing preview: while the user is dragging the scale/duration/
        // focus sliders in the Punch Zoom panel, show the effect at full
        // strength (bell = 1) regardless of the playhead position, so drags
        // are reflected on the canvas immediately instead of only becoming
        // visible once the timeline happens to cross the zoom's time window.
        const preview = state.punchZoomLivePreview;
        if (preview && clip && (!preview.clipId || preview.clipId === clip.id)) {
            const maxZoom = Math.max(1, preview.scale != null ? preview.scale : 1.4);
            const focusX = preview.focusX != null ? preview.focusX : 0.5;
            const focusY = preview.focusY != null ? preview.focusY : 0.5;
            const nw = drawW * maxZoom;
            const nh = drawH * maxZoom;
            const nx = drawX + focusX * drawW * (1 - maxZoom);
            const ny = drawY + focusY * drawH * (1 - maxZoom);
            return { drawX: nx, drawY: ny, drawW: nw, drawH: nh };
        }
        if (!clip || !Array.isArray(clip.punchZooms) || !clip.punchZooms.length) {
            return { drawX, drawY, drawW, drawH };
        }
        const elapsed = effectiveTime - (state.startTime || clip.start || 0);
        let best = null;
        for (let i = 0; i < clip.punchZooms.length; i++) {
            const pz = clip.punchZooms[i];
            const dur = Math.max(0.1, pz.duration || 1.5);
            const t0 = pz.time || 0;
            if (elapsed >= t0 && elapsed <= t0 + dur) {
                const lt = (elapsed - t0) / dur; // 0..1 across this punch zoom's window
                const bell = Math.sin(Math.PI * Math.max(0, Math.min(1, lt))); // 0 -> 1 -> 0
                if (!best || bell > best.bell) best = { pz, bell };
            }
        }
        if (!best) return { drawX, drawY, drawW, drawH };

        const maxZoom = Math.max(1, (best.pz.scale != null ? best.pz.scale : 1.4));
        const z = 1 + (maxZoom - 1) * best.bell;
        const focusX = (best.pz.focusX != null) ? best.pz.focusX : 0.5;
        const focusY = (best.pz.focusY != null) ? best.pz.focusY : 0.5;

        const nw = drawW * z;
        const nh = drawH * z;
        // Zoom-toward-point: keeps (focusX, focusY) fixed on screen while the
        // frame scales up/down around it.
        const nx = drawX + focusX * drawW * (1 - z);
        const ny = drawY + focusY * drawH * (1 - z);
        return { drawX: nx, drawY: ny, drawW: nw, drawH: nh };
    }
    window.phase9ApplyPunchZoomTransform = applyPunchZoomTransform;

    // --- Static Zoom/Position and Ken Burns combined helper ---
    function applyStaticAndDynamicTransform(baseDrawX, baseDrawY, baseDrawW, baseDrawH, clip, effectiveTime) {
        // clip can be undefined for a stray frame if state.activeClipId momentarily
        // doesn't match anything in state.clips (e.g. a race with the preview loop
        // during export). Fall back to the un-transformed rect instead of crashing.
        if (!clip) return { drawX: baseDrawX, drawY: baseDrawY, drawW: baseDrawW, drawH: baseDrawH };
        ensureClipDefaults(clip);
        let drawX = baseDrawX, drawY = baseDrawY, drawW = baseDrawW, drawH = baseDrawH;

        // 1. Static clip zoom and positions (both video and image)
        const zoom = (clip.zoom || 100) / 100;
        const offsetX = clip.offsetX || 0;
        const offsetY = clip.offsetY || 0;

        if (zoom !== 1 || offsetX !== 0 || offsetY !== 0) {
            drawW = baseDrawW * zoom;
            drawH = baseDrawH * zoom;
            drawX = baseDrawX - (drawW - baseDrawW) / 2 + (offsetX * baseDrawW / 100);
            drawY = baseDrawY - (drawH - baseDrawH) / 2 + (offsetY * baseDrawH / 100);
        }

        // 2. Ken Burns zoom/pan (only image clips)
        const kb = applyKenBurnsTransform(drawX, drawY, drawW, drawH, clip, effectiveTime);

        // 3. Punch zoom — timed zoom-into-a-point (video and image clips)
        const pz = applyPunchZoomTransform(kb.drawX, kb.drawY, kb.drawW, kb.drawH, clip, effectiveTime);
        return pz;
    }
    window.phase9ApplyStaticAndDynamicTransform = applyStaticAndDynamicTransform;

    // --- Chroma key (preview quality: half resolution) ---
    function parseChromaRGB(hex) {
        const safe = String(hex || '#00ff00').replace('#', '');
        const v = parseInt(safe.length === 3 ? safe.split('').map(c => c + c).join('') : safe, 16);
        return { r: (v >> 16) & 255, g: (v >> 8) & 255, b: v & 255 };
    }

    function applyChromaKeyToImageData(imageData, keyColor, threshold) {
        const key = parseChromaRGB(keyColor);
        const data = imageData.data;
        const thresh = threshold * threshold;
        for (let i = 0; i < data.length; i += 4) {
            const dr = data[i] - key.r;
            const dg = data[i + 1] - key.g;
            const db = data[i + 2] - key.b;
            if (dr * dr + dg * dg + db * db < thresh) {
                data[i + 3] = 0;
            }
        }
        return imageData;
    }

    function drawMediaWithChroma(ctx, mediaSource, sx, sy, sw, sh, drawX, drawY, drawW, drawH, isFullCanvas) {
        if (!mediaSource) return;
        if (typeof mediaSource === 'string') return;
        if (!(mediaSource instanceof HTMLImageElement || mediaSource instanceof HTMLVideoElement || mediaSource instanceof HTMLCanvasElement || mediaSource instanceof ImageBitmap || (typeof OffscreenCanvas !== 'undefined' && mediaSource instanceof OffscreenCanvas) || (typeof CSSImageValue !== 'undefined' && mediaSource instanceof CSSImageValue))) {
            return;
        }
        if (mediaSource instanceof HTMLImageElement && (!mediaSource.complete || mediaSource.naturalWidth === 0)) return;
        if (mediaSource instanceof HTMLVideoElement && (mediaSource.readyState < 2 || mediaSource.videoWidth === 0)) return;

        try {
            if (!state.chromaKeyEnabled) {
                ctx.drawImage(mediaSource, sx, sy, sw, sh, drawX, drawY, drawW, drawH);
                return;
            }
            const scale = state.chromaKeyPreviewQuality ? 0.5 : 1;
            const tw = Math.max(2, Math.round(drawW * scale));
            const th = Math.max(2, Math.round(drawH * scale));
            transitionCanvas.width = tw;
            transitionCanvas.height = th;
            transitionCtx.clearRect(0, 0, tw, th);
            transitionCtx.drawImage(mediaSource, sx, sy, sw, sh, 0, 0, tw, th);
            const id = transitionCtx.getImageData(0, 0, tw, th);
            applyChromaKeyToImageData(id, state.chromaKeyColor, state.chromaKeyThreshold);
            transitionCtx.putImageData(id, 0, 0);
            ctx.drawImage(transitionCanvas, 0, 0, tw, th, drawX, drawY, drawW, drawH);
        } catch (err) {
            // Silently swallow decodable frame errors to prevent loop crash
        }
    }

    // --- Clip-to-clip transition state for drawFrame hook ---
    let transitionBlend = null;

    function computeTransitionBlend(effectiveTime, activeClip, clipIndex) {
        transitionBlend = null;
        if (!state.previewTransitionsEnabled && state.customExportTime === undefined) return;
        const next = getNextClip(clipIndex);
        if (!activeClip || !next || !next.transitionType || next.transitionType === 'none') return;

        const transDur = Math.min(next.transitionDuration || 0.5, Math.max(0.2, (activeClip.end - activeClip.start) * 0.4));
        const zoneStart = activeClip.end - transDur;
        if (effectiveTime < zoneStart || effectiveTime > activeClip.end + 0.001) return;

        const p = Math.max(0, Math.min(1, (effectiveTime - zoneStart) / transDur));
        transitionBlend = {
            type: next.transitionType,
            progress: p,
            outgoing: activeClip,
            incoming: next,
            incomingTime: next.start + (effectiveTime - zoneStart)
        };
    }

    let transitionSeekInFlight = false;
    let pendingTransitionSeek = null;
    let liveTransitionKey = null;

    async function seekTransitionVideo(url, time) {
        if (transitionVideoEl.src !== url) {
            transitionVideoEl.src = url;
            transitionVideoEl.load();
            await new Promise(r => { transitionVideoEl.onloadeddata = r; setTimeout(r, 2000); });
        }
        transitionVideoEl.currentTime = Math.max(0, time);
        await new Promise(r => {
            const done = () => { transitionVideoEl.removeEventListener('seeked', done); r(); };
            transitionVideoEl.addEventListener('seeked', done);
            setTimeout(done, 500);
        });
    }

    function requestTransitionFrame(url, time, shouldPlay = false, playbackRate = 1) {
        pendingTransitionSeek = { url, time, shouldPlay, playbackRate };
        if (transitionSeekInFlight) return;
        transitionSeekInFlight = true;
        const run = async () => {
            try {
                while (pendingTransitionSeek) {
                    const request = pendingTransitionSeek;
                    pendingTransitionSeek = null;
                    await seekTransitionVideo(request.url, request.time);
                    if (request.shouldPlay && state.isPlaying) {
                        transitionVideoEl.playbackRate = playbackRate || 1;
                        transitionVideoEl.play().catch(() => {});
                    }
                    if (state.isPlaying && window.drawEditorFrame) window.drawEditorFrame();
                }
            } finally {
                transitionSeekInFlight = false;
                if (pendingTransitionSeek) {
                    const nextRequest = pendingTransitionSeek;
                    pendingTransitionSeek = null;
                    requestTransitionFrame(nextRequest.url, nextRequest.time, nextRequest.shouldPlay, nextRequest.playbackRate);
                }
            }
        };
        run();
    }

    function preloadTransitionVideo(clip) {
        if (!clip || clip.type === 'image' || !clip.url) return;
        if (transitionVideoEl.src !== clip.url) {
            transitionVideoEl.src = clip.url;
            transitionVideoEl.load();
            requestTransitionFrame(clip.url, clip.start || 0);
        }
    }

    function startLiveTransition(incoming, incomingTime) {
        if (!incoming || incoming.type === 'image' || !incoming.url) return;
        const key = `${incoming.id}:${incomingTime.toFixed(3)}`;
        if (liveTransitionKey) return;
        liveTransitionKey = key;
        requestTransitionFrame(incoming.url, incomingTime, true, incoming.speed || 1);
    }

    window.phase9PrepareTransitionFrame = async function (activeClip, effectiveTime) {
        if (!activeClip || !state.clips || !state.clips.length) return;
        const clipIndex = state.clips.findIndex(c => c.id === activeClip.id);
        const next = getNextClip(clipIndex);
        if (!next || next.type === 'image' || !next.url || !next.transitionType || next.transitionType === 'none') return;

        const duration = Math.min(next.transitionDuration || 0.5, Math.max(0.2, (activeClip.end - activeClip.start) * 0.4));
        const zoneStart = activeClip.end - duration;
        if (effectiveTime < zoneStart || effectiveTime > activeClip.end + 0.001) return;
        await seekTransitionVideo(next.url, next.start + (effectiveTime - zoneStart));
    };

    /**
     * Called from editor.js drawFrame instead of plain drawImage when phase9 is active.
     */
    window.phase9DrawMainMedia = function (ctx, mediaSource, sx, sy, sw, sh, baseDrawX, baseDrawY, baseDrawW, baseDrawH, activeClip, effectiveTime, videoW, videoH) {
        ensureClipDefaults(activeClip);
        const clipIndex = getActiveClipIndex();
        computeTransitionBlend(effectiveTime, activeClip, clipIndex);

        const outKb = applyStaticAndDynamicTransform(baseDrawX, baseDrawY, baseDrawW, baseDrawH, activeClip, effectiveTime);
        const drawOutgoing = () => drawMediaWithChroma(ctx, mediaSource, sx, sy, sw, sh, outKb.drawX, outKb.drawY, outKb.drawW, outKb.drawH);

        if (!transitionBlend || transitionBlend.type === 'none') {
            liveTransitionKey = null;
            if (!transitionVideoEl.paused) transitionVideoEl.pause();
            drawOutgoing();
            return;
        }

        const p = transitionBlend.progress;
        const type = transitionBlend.type;
        const incoming = transitionBlend.incoming;
        const incKb = applyStaticAndDynamicTransform(baseDrawX, baseDrawY, baseDrawW, baseDrawH, incoming, transitionBlend.incomingTime);
        const drawIncoming = () => {
            if (incoming.type === 'image' && incoming.imageImg) {
                drawMediaWithChroma(ctx, incoming.imageImg, 0, 0, incoming.imageImg.naturalWidth, incoming.imageImg.naturalHeight, incKb.drawX, incKb.drawY, incKb.drawW, incKb.drawH);
            } else if (transitionVideoEl.readyState >= 2) {
                const inSx = (incoming.cropX || 0) * (transitionVideoEl.videoWidth || videoW);
                const inSy = (incoming.cropY || 0) * (transitionVideoEl.videoHeight || videoH);
                const inSw = (incoming.cropW != null ? incoming.cropW : 1) * (transitionVideoEl.videoWidth || videoW);
                const inSh = (incoming.cropH != null ? incoming.cropH : 1) * (transitionVideoEl.videoHeight || videoH);
                drawMediaWithChroma(ctx, transitionVideoEl, inSx, inSy, inSw, inSh, incKb.drawX, incKb.drawY, incKb.drawW, incKb.drawH);
            }
        };
        if (state.isPlaying && state.customExportTime === undefined) {
            startLiveTransition(incoming, transitionBlend.incomingTime);
        }

        if (type === 'dip_black') {
            ctx.save();
            ctx.globalAlpha = 1 - p;
            drawOutgoing();
            ctx.restore();
            ctx.save();
            ctx.fillStyle = '#000';
            ctx.globalAlpha = p < 0.5 ? p * 2 : (1 - p) * 2;
            ctx.fillRect(0, 0, state.canvas.width, state.canvas.height);
            ctx.restore();
            if (p > 0.5) {
                ctx.save();
                ctx.globalAlpha = (p - 0.5) * 2;
                drawIncoming();
                ctx.restore();
            }
            return;
        }

        if (['zoom_in', 'zoom_out', 'spin_in', 'spin_out', 'zoom_rotate'].includes(type)) {
            let scale = 1;
            let rotation = 0;
            if (type === 'zoom_in') scale = 0.2 + (0.8 * p);
            else if (type === 'zoom_out') scale = 1.65 - (0.65 * p);
            else if (type === 'spin_in') {
                scale = 0.35 + (0.65 * p);
                rotation = (1 - p) * Math.PI * 2;
            } else if (type === 'spin_out') {
                scale = 1.55 - (0.55 * p);
                rotation = -(1 - p) * Math.PI * 2;
            } else {
                scale = 0.2 + (0.8 * p);
                rotation = -(1 - p) * Math.PI * 2;
            }
            ctx.save();
            drawOutgoing();
            ctx.restore();
            ctx.save();
            ctx.globalAlpha = p;
            ctx.translate(state.canvas.width / 2, state.canvas.height / 2);
            ctx.scale(scale, scale);
            ctx.rotate(rotation);
            ctx.translate(-state.canvas.width / 2, -state.canvas.height / 2);
            drawIncoming();
            ctx.restore();
            return;
        }

        if (type === 'glitch') {
            const w = state.canvas.width, h = state.canvas.height;
            // Intensity peaks in the middle of the transition and eases out at both ends.
            const intensity = Math.sin(Math.min(1, Math.max(0, p)) * Math.PI);

            // Base crossfade between outgoing and incoming.
            ctx.save();
            ctx.globalAlpha = 1;
            drawOutgoing();
            ctx.restore();
            ctx.save();
            ctx.globalAlpha = p;
            drawIncoming();
            ctx.restore();

            if (intensity > 0.03) {
                // Snapshot the composited frame so far — glitch layers sample from it.
                transitionCanvas.width = w;
                transitionCanvas.height = h;
                transitionCtx.clearRect(0, 0, w, h);
                transitionCtx.drawImage(state.canvas, 0, 0, w, h);

                // Cheap chromatic-aberration look: two hue-shifted ghost copies
                // offset in opposite directions, blended with 'screen'.
                const shift = intensity * w * 0.02;
                ctx.save();
                ctx.globalCompositeOperation = 'screen';
                ctx.globalAlpha = intensity * 0.5;
                try {
                    ctx.filter = 'hue-rotate(-40deg) saturate(4)';
                    ctx.drawImage(transitionCanvas, -shift, 0, w, h);
                    ctx.filter = 'hue-rotate(160deg) saturate(4)';
                    ctx.drawImage(transitionCanvas, shift, 0, w, h);
                    ctx.filter = 'none';
                } catch (e) {
                    // ctx.filter unsupported — skip the color-split layer, tearing still shows.
                }
                ctx.restore();

                // Random horizontal slice tearing.
                const sliceCount = 14;
                const sliceH = h / sliceCount;
                for (let i = 0; i < sliceCount; i++) {
                    if (Math.random() < intensity * 0.5) {
                        const y = i * sliceH;
                        const xOffset = (Math.random() - 0.5) * intensity * w * 0.12;
                        ctx.drawImage(transitionCanvas, 0, y, w, sliceH, xOffset, y, w, sliceH);
                    }
                }
            }
            return;
        }

        if (type === 'shatter') {
            const w = state.canvas.width, h = state.canvas.height;
            ctx.save();
            drawOutgoing();
            ctx.restore();

            transitionCanvas.width = w;
            transitionCanvas.height = h;
            transitionCtx.clearRect(0, 0, w, h);
            transitionCtx.drawImage(state.canvas, 0, 0, w, h);

            ctx.clearRect(0, 0, w, h);
            ctx.save();
            drawIncoming();
            ctx.restore();

            const shards = 20;
            const shardAlpha = Math.max(0, 1 - p * 1.5);
            for (let i = 0; i < shards; i++) {
                const seed = i * 43.17;
                const angle = ((seed * 7.3) % (Math.PI * 2));
                const dist = p * Math.min(w, h) * (0.3 + ((seed % 10) / 10) * 0.5);
                const rot = (p * ((seed % 5) - 2) * Math.PI);
                const sx = ((i % 5) / 5) * w;
                const sy = (Math.floor(i / 5) / 4) * h;
                const sw = w / 5;
                const sh = h / 4;
                const cx = sx + sw / 2;
                const cy = sy + sh / 2;
                const tx = cx + Math.cos(angle) * dist;
                const ty = cy + Math.sin(angle) * dist;

                ctx.save();
                ctx.globalAlpha = shardAlpha;
                ctx.translate(tx, ty);
                ctx.rotate(rot);
                ctx.scale(Math.max(0.01, 1 - p * 0.4), Math.max(0.01, 1 - p * 0.4));
                ctx.translate(-cx, -cy);
                ctx.beginPath();
                ctx.rect(sx, sy, sw, sh);
                ctx.clip();
                ctx.drawImage(transitionCanvas, 0, 0, w, h);
                ctx.restore();
            }
            return;
        }

        if (type === 'warp_zoom') {
            const w = state.canvas.width, h = state.canvas.height;
            const cx = w / 2, cy = h / 2;
            ctx.save();
            drawOutgoing();
            ctx.restore();

            const layers = 5;
            for (let i = 0; i < layers; i++) {
                const layerP = i / (layers - 1);
                const scale = 0.15 + p * (1.2 + layerP * 0.6);
                const alpha = (p > 0.05 ? (1 / layers) : 0) * (1 - layerP * 0.5) * Math.min(1, p * 2);
                if (alpha <= 0.01) continue;
                ctx.save();
                ctx.globalAlpha = alpha;
                ctx.translate(cx, cy);
                ctx.scale(scale, scale);
                ctx.translate(-cx, -cy);
                drawIncoming();
                ctx.restore();
            }
            if (p > 0.6) {
                ctx.save();
                ctx.globalAlpha = (p - 0.6) / 0.4;
                drawIncoming();
                ctx.restore();
            }
            return;
        }

        if (type === 'portal_ripple') {
            const w = state.canvas.width, h = state.canvas.height;
            const cx = w / 2, cy = h / 2;
            const maxR = Math.sqrt(w * w + h * h) / 2;
            const radius = Math.max(0.1, p * maxR);
            ctx.save();
            drawOutgoing();
            ctx.restore();

            ctx.save();
            ctx.beginPath();
            ctx.arc(cx, cy, radius, 0, Math.PI * 2);
            ctx.clip();
            drawIncoming();
            ctx.restore();

            ctx.save();
            ctx.strokeStyle = '#22d3ee';
            ctx.shadowColor = '#22d3ee';
            ctx.shadowBlur = 16;
            ctx.lineWidth = Math.max(2, 6 * (1 - p));
            ctx.globalAlpha = Math.max(0, 1 - p * 1.2);
            ctx.beginPath();
            ctx.arc(cx, cy, radius, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
            return;
        }

        if (['flip_3d_y', 'flip_3d_x', 'spin_3d'].includes(type)) {
            const w = state.canvas.width, h = state.canvas.height;
            const cx = w / 2, cy = h / 2;
            const isFirstHalf = p < 0.5;
            const halfP = isFirstHalf ? p * 2 : (p - 0.5) * 2;
            const cosVal = Math.cos(halfP * (Math.PI / 2));

            ctx.save();
            ctx.translate(cx, cy);
            if (type === 'flip_3d_y') {
                ctx.scale(isFirstHalf ? cosVal : (1 - cosVal), 1);
            } else if (type === 'flip_3d_x') {
                ctx.scale(1, isFirstHalf ? cosVal : (1 - cosVal));
            } else if (type === 'spin_3d') {
                ctx.scale(isFirstHalf ? cosVal : (1 - cosVal), isFirstHalf ? cosVal : (1 - cosVal));
                ctx.rotate(p * Math.PI * 2);
            }
            ctx.translate(-cx, -cy);

            if (isFirstHalf) {
                drawOutgoing();
            } else {
                drawIncoming();
            }
            ctx.restore();
            return;
        }

        // Crossfade / push / wipe — draw outgoing then incoming with composite
        ctx.save();
        if (type === 'crossfade') ctx.globalAlpha = 1 - p;
        else if (type === 'push_right') ctx.translate(-baseDrawW * p, 0);
        else if (type === 'push_left') ctx.translate(baseDrawW * p, 0);
        drawOutgoing();
        ctx.restore();

        ctx.save();
        if (type === 'crossfade') ctx.globalAlpha = p;
        else if (type === 'push_right') ctx.translate(baseDrawW * (1 - p), 0);
        else if (type === 'push_left') ctx.translate(-baseDrawW * (1 - p), 0);
        else if (type === 'wipe_right') {
            ctx.beginPath();
            ctx.rect(0, 0, state.canvas.width * p, state.canvas.height);
            ctx.clip();
        } else if (type === 'wipe_left') {
            ctx.beginPath();
            ctx.rect(state.canvas.width * (1 - p), 0, state.canvas.width * p, state.canvas.height);
            ctx.clip();
        }

        drawIncoming();
        ctx.restore();
    };
    let lastRampSpeedApplied = null;
    function syncLiveClipPlaybackRate() {
        const clip = getActiveClip();
        if (!clip || clip.type === 'image' || !state.video) {
            lastRampSpeedApplied = null;
            return;
        }
        const t = state.video.currentTime != null ? state.video.currentTime : (clip.start || 0);
        const targetSpeed = getClipSpeedAtSourceTime(clip, t);
        if (lastRampSpeedApplied === null || Math.abs(state.video.playbackRate - targetSpeed) > 0.001) {
            applyPitchPreservingRate(state.video, targetSpeed);
            lastRampSpeedApplied = targetSpeed;
        }
    }
    window.syncLiveClipPlaybackRate = syncLiveClipPlaybackRate;

    if (state.video) {
        state.video.addEventListener('timeupdate', syncLiveClipPlaybackRate);
    }

    // Apply playback rate when switching clips
    const origSwitch = window.switchActiveClipGlobal;
    if (typeof origSwitch === 'function') {
        window.switchActiveClipGlobal = function (...args) {
            origSwitch.apply(this, args);
            liveTransitionKey = null;
            const clip = getActiveClip();
            if (clip && clip.type !== 'image' && state.video) {
                state.video.playbackRate = getClipSpeedAtSourceTime(clip, state.video.currentTime || clip.start || 0);
            }
            syncPhase9ClipUI();
        };
    }

    // Keyboard undo/redo
    window.addEventListener('keydown', (e) => {
        const isInputTarget = e.target && (
            e.target.tagName === 'INPUT' || 
            e.target.tagName === 'TEXTAREA' || 
            e.target.tagName === 'SELECT' || 
            e.target.isContentEditable ||
            (typeof e.target.closest === 'function' && !!e.target.closest('input, textarea, select, [contenteditable="true"]'))
        );
        const isInputActive = document.activeElement && (
            document.activeElement.tagName === 'INPUT' || 
            document.activeElement.tagName === 'TEXTAREA' || 
            document.activeElement.tagName === 'SELECT' || 
            document.activeElement.isContentEditable
        );
        if (isInputTarget || isInputActive) return;
        if (e.ctrlKey || e.metaKey) {
            if (e.key.toLowerCase() === 'z' && !e.shiftKey) {
                e.preventDefault();
                undoEditor();
            } else if (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey)) {
                e.preventDefault();
                redoEditor();
            }
        }
    });

    // --- SRT / VTT export ---
    function formatSrtTime(sec) {
        const h = Math.floor(sec / 3600);
        const m = Math.floor((sec % 3600) / 60);
        const s = Math.floor(sec % 60);
        const ms = Math.round((sec % 1) * 1000);
        return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0') + ',' + String(ms).padStart(3, '0');
    }

    function formatVttTime(sec) {
        return formatSrtTime(sec).replace(',', '.');
    }

    function getTimelineOffsetBeforeClip(clipIndex) {
        let t = 0;
        for (let i = 0; i < clipIndex; i++) {
            t += getClipPlayDuration(state.clips[i]);
            const next = state.clips[i + 1];
            if (next && next.transitionType && next.transitionType !== 'none') {
                t -= Math.min(next.transitionDuration || 0.5, getClipPlayDuration(state.clips[i]) * 0.4);
            }
        }
        return t;
    }

    function exportSubtitles(format, which) {
        const list = which === 'translated' ? state.translatedSubtitles : state.subtitles;
        if (!list || list.length === 0) {
            if (which === 'translated') {
                alert('কোনো অনুবাদ করা সাবটাইটেল নেই — আগে Auto-Caption Translate দিয়ে অনুবাদ করুন।');
            } else {
                alert('কোনো সাবটাইটেল নেই — আগে Auto Subtitle দিয়ে তৈরি করুন।');
            }
            return;
        }
        const clipIndex = getActiveClipIndex();
        const offset = clipIndex >= 0 ? getTimelineOffsetBeforeClip(clipIndex) : 0;
        let body = '';
        if (format === 'vtt') body += 'WEBVTT\n\n';
        list.forEach((sub, i) => {
            const start = offset + (sub.startSec || 0);
            const end = offset + (sub.endSec || start + 2);
            const text = (sub.text || '').trim();
            if (!text) return;
            if (format === 'srt') {
                body += (i + 1) + '\n';
                body += formatSrtTime(start) + ' --> ' + formatSrtTime(end) + '\n';
                body += text + '\n\n';
            } else {
                body += formatVttTime(start) + ' --> ' + formatVttTime(end) + '\n';
                body += text + '\n\n';
            }
        });
        const blob = new Blob([body], { type: 'text/plain;charset=utf-8' });
        const a = document.createElement('a');
        const suffix = which === 'translated' ? ('_' + (state.translatedSubtitlesLang || 'translated')) : '';
        a.href = URL.createObjectURL(blob);
        a.download = format === 'srt' ? ('subtitles' + suffix + '.srt') : ('subtitles' + suffix + '.vtt');
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }

    const exportSrtBtn = document.getElementById('export-srt-btn');
    const exportVttBtn = document.getElementById('export-vtt-btn');
    if (exportSrtBtn) exportSrtBtn.addEventListener('click', () => exportSubtitles('srt'));
    if (exportVttBtn) exportVttBtn.addEventListener('click', () => exportSubtitles('vtt'));

    // --- Auto-Caption Translate (Phase 10-2, experimental) ---
    // Uses the free MyMemory Translation API (no key required, CORS-enabled)
    // to translate each existing subtitle line into a new "translated" track,
    // kept fully separate from state.subtitles so the original is never lost.
    const subtitleTranslateBtn = document.getElementById('subtitle-translate-btn');
    const subtitleTranslateStatus = document.getElementById('subtitle-translate-status');
    const subtitleTranslateSourceLang = document.getElementById('subtitle-translate-source-lang');
    const subtitleTranslateTargetLang = document.getElementById('subtitle-translate-target-lang');
    const translatedSubtitleListEl = document.getElementById('translated-subtitle-list');
    const subtitleTranslatePreviewToggleContainer = document.getElementById('subtitle-translate-preview-toggle-container');
    const subtitleTranslatePreviewToggle = document.getElementById('subtitle-translate-preview-toggle');
    const subtitleTranslateExportActions = document.getElementById('subtitle-translate-export-actions');
    const exportSrtTranslatedBtn = document.getElementById('export-srt-translated-btn');
    const exportVttTranslatedBtn = document.getElementById('export-vtt-translated-btn');
    const subtitleShowBothToggleContainer = document.getElementById('subtitle-show-both-toggle-container');
    const subtitleShowBothToggle = document.getElementById('subtitle-show-both-toggle');

    state.translatedSubtitles = state.translatedSubtitles || [];
    state.translatedSubtitlesLang = state.translatedSubtitlesLang || null;
    state.subtitlesUseTranslated = false;
    state.showBothSubtitles = false;

    function setTranslateStatus(msg, isError) {
        if (!subtitleTranslateStatus) return;
        subtitleTranslateStatus.style.display = msg ? 'block' : 'none';
        subtitleTranslateStatus.textContent = msg || '';
        subtitleTranslateStatus.style.color = isError ? '#f87171' : '';
    }

    async function translateOneLine(text, sourceLang, targetLang) {
        const url = 'https://api.mymemory.translated.net/get?q=' + encodeURIComponent(text) +
            '&langpair=' + encodeURIComponent(sourceLang) + '|' + encodeURIComponent(targetLang);
        const res = await fetch(url);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        if (data && data.responseData && data.responseData.translatedText) {
            return data.responseData.translatedText;
        }
        throw new Error('empty response');
    }

    function renderTranslatedSubtitlesList() {
        if (!translatedSubtitleListEl) return;
        translatedSubtitleListEl.innerHTML = '';
        state.translatedSubtitles.forEach((sub) => {
            const row = document.createElement('div');
            row.style.display = 'flex';
            row.style.alignItems = 'center';
            row.style.justifyContent = 'space-between';
            row.style.gap = '8px';
            row.style.padding = '8px 12px';
            row.style.borderRadius = '6px';
            row.style.marginBottom = '6px';
            row.style.background = 'rgba(255,255,255,0.04)';

            const label = document.createElement('span');
            label.innerText = sub.text + (sub.failed ? ' (অনুবাদ ব্যর্থ হয়েছে — মূল টেক্সট দেখানো হচ্ছে)' : '');
            label.style.fontSize = '13px';
            label.style.flex = '1';
            if (sub.failed) label.style.color = '#f87171';

            const timeLabel = document.createElement('span');
            timeLabel.innerText = `${sub.startSec.toFixed(1)}s`;
            timeLabel.style.fontSize = '11px';
            timeLabel.style.opacity = '0.6';

            row.appendChild(label);
            row.appendChild(timeLabel);
            translatedSubtitleListEl.appendChild(row);
        });
    }

    async function translateSubtitlesTrack() {
        if (!state.subtitles || state.subtitles.length === 0) {
            alert('কোনো সাবটাইটেল নেই — আগে Auto Subtitle দিয়ে তৈরি করুন।');
            return;
        }
        const sourceLang = subtitleTranslateSourceLang ? subtitleTranslateSourceLang.value : 'bn';
        const targetLang = subtitleTranslateTargetLang ? subtitleTranslateTargetLang.value : 'en';
        if (sourceLang === targetLang) {
            alert('মূল ভাষা ও টার্গেট ভাষা একই — অনুবাদ করার কিছু নেই।');
            return;
        }
        if (subtitleTranslateBtn) subtitleTranslateBtn.disabled = true;
        state.translatedSubtitles = [];
        let failCount = 0;
        for (let i = 0; i < state.subtitles.length; i++) {
            const sub = state.subtitles[i];
            setTranslateStatus(`অনুবাদ হচ্ছে... (${i + 1}/${state.subtitles.length})`);
            const text = (sub.text || '').trim();
            let translatedText = text;
            let failed = false;
            if (text) {
                try {
                    translatedText = await translateOneLine(text, sourceLang, targetLang);
                } catch (err) {
                    failed = true;
                    failCount++;
                    translatedText = text;
                }
            }
            state.translatedSubtitles.push({
                id: 'tr_' + sub.id,
                sourceId: sub.id,
                text: translatedText,
                startSec: sub.startSec,
                endSec: sub.endSec,
                failed: failed
            });
            // Small delay between calls so we stay gentle on the free public API.
            await new Promise((resolve) => setTimeout(resolve, 300));
        }
        state.translatedSubtitlesLang = targetLang;
        if (subtitleTranslateBtn) subtitleTranslateBtn.disabled = false;
        renderTranslatedSubtitlesList();
        if (subtitleTranslatePreviewToggleContainer) subtitleTranslatePreviewToggleContainer.style.display = 'flex';
        if (subtitleShowBothToggleContainer) subtitleShowBothToggleContainer.style.display = 'flex';
        if (subtitleTranslateExportActions) subtitleTranslateExportActions.style.display = 'block';
        if (failCount > 0) {
            setTranslateStatus(`⚠️ সম্পন্ন হয়েছে, তবে ${failCount}টি লাইন অনুবাদ ব্যর্থ হয়েছে (মূল টেক্সট রাখা হয়েছে)।`, true);
        } else {
            setTranslateStatus(`✅ অনুবাদ সম্পন্ন — মোট ${state.subtitles.length}টি লাইন।`);
        }
    }

    if (subtitleTranslateBtn) subtitleTranslateBtn.addEventListener('click', () => { translateSubtitlesTrack(); });
    if (subtitleTranslatePreviewToggle) {
        subtitleTranslatePreviewToggle.addEventListener('change', () => {
            state.subtitlesUseTranslated = !!subtitleTranslatePreviewToggle.checked;
            if (window.drawEditorFrame) window.drawEditorFrame();
        });
    }
    if (subtitleShowBothToggle) {
        subtitleShowBothToggle.addEventListener('change', () => {
            state.showBothSubtitles = !!subtitleShowBothToggle.checked;
            if (window.drawEditorFrame) window.drawEditorFrame();
        });
    }
    if (exportSrtTranslatedBtn) exportSrtTranslatedBtn.addEventListener('click', () => exportSubtitles('srt', 'translated'));
    if (exportVttTranslatedBtn) exportVttTranslatedBtn.addEventListener('click', () => exportSubtitles('vtt', 'translated'));

    // --- History capture for the rest of the editor (plan 9-2) ---
    // The editor's own controls don't call recordEditorHistory, so we capture
    // committed ("change") events on known editor inputs via delegation. This
    // keeps Undo/Redo consistent across filters, trims, overlays, banners, etc.
    // We deliberately ignore "input" (live drag) events to avoid flooding the
    // stack, and we skip the phase9 controls which already record on change.
    const PHASE9_CONTROL_IDS = new Set([
        'clip-speed-slider', 'clip-transition-type', 'clip-transition-duration',
        'ken-burns-toggle', 'ken-burns-start-zoom', 'ken-burns-end-zoom', 'ken-burns-pan',
        'chroma-key-toggle', 'chroma-key-color', 'chroma-key-threshold',
        'clip-zoom-slider', 'clip-offset-x-slider', 'clip-offset-y-slider'
    ]);

    // Rich history metadata map: id → { label (EN), labelBn (বাংলা), category }
    const HISTORY_LABEL_MAP = {
        // ── Video / Clip ────────────────────────────────────────────
        'video-input':                { label: 'Video added',                  labelBn: 'ভিডিও যোগ হয়েছে',             category: 'video' },
        'add-clip-input':             { label: 'Clip added',                   labelBn: 'ক্লিপ যোগ হয়েছে',             category: 'clip'  },
        'split-clip-btn':             { label: 'Clip split',                   labelBn: 'ক্লিপ কাটা হয়েছে',            category: 'clip'  },
        'freeze-frame-btn':           { label: 'Freeze frame added',           labelBn: 'ফ্রিজ ফ্রেম যোগ হয়েছে',       category: 'clip'  },
        'start-time':                 { label: 'Trim changed',                 labelBn: 'ট্রিম পরিবর্তন হয়েছে',         category: 'clip'  },
        'end-time':                   { label: 'Trim changed',                 labelBn: 'ট্রিম পরিবর্তন হয়েছে',         category: 'clip'  },
        'clip-speed-slider':          { label: 'Clip speed changed',           labelBn: 'ক্লিপের গতি পরিবর্তন',         category: 'clip'  },
        'clip-zoom-slider':           { label: 'Clip zoom changed',            labelBn: 'ক্লিপ জুম পরিবর্তন',           category: 'clip'  },
        'clip-offset-x-slider':       { label: 'Clip horizontal offset',       labelBn: 'ক্লিপ আড়াআড়ি সরানো হয়েছে',   category: 'clip'  },
        'clip-offset-y-slider':       { label: 'Clip vertical offset',         labelBn: 'ক্লিপ উপর-নিচে সরানো হয়েছে', category: 'clip'  },
        // ── Audio ───────────────────────────────────────────────────
        'bgmusic-volume-slider':      { label: 'Music volume changed',         labelBn: 'মিউজিকের ভলিউম পরিবর্তন',     category: 'audio' },
        'video-volume-slider':        { label: 'Video volume changed',         labelBn: 'ভিডিও ভলিউম পরিবর্তন',        category: 'audio' },
        'video-volume-slider-step2':  { label: 'Video volume changed',         labelBn: 'ভিডিও ভলিউম পরিবর্তন',        category: 'audio' },
        'noise-cancel-toggle':        { label: 'Noise cancellation toggled',   labelBn: 'নয়েজ কান্সেলেশন চালু/বন্ধ',   category: 'audio' },
        'ai-denoise-toggle':          { label: 'AI denoise toggled',           labelBn: 'AI ডিনয়েজ চালু/বন্ধ',         category: 'audio' },
        'bgmusic-ducking-toggle':     { label: 'Music ducking toggled',        labelBn: 'মিউজিক ডাকিং চালু/বন্ধ',      category: 'audio' },
        'bgmusic-mute-original-toggle': { label: 'Mute original video audio toggled', labelBn: 'ভিডিওর নিজস্ব অডিও মিউট চালু/বন্ধ', category: 'audio' },
        'voice-changer-apply-video-toggle': { label: 'Voice changer toggled',  labelBn: 'ভয়েস চেঞ্জার চালু/বন্ধ',     category: 'audio' },
        'addaudio-shortest-toggle':   { label: 'Match shortest track toggled', labelBn: 'শর্টেস্ট ট্র্যাক মিলানো চালু/বন্ধ', category: 'audio' },
        // ── Filter / Color ──────────────────────────────────────────
        'filter-preset':              { label: 'Filter changed',               labelBn: 'ফিল্টার পরিবর্তন হয়েছে',       category: 'filter' },
        'color-grade-toggle':         { label: 'Color grading toggled',        labelBn: 'কালার গ্রেডিং চালু/বন্ধ',     category: 'filter' },
        'brightness-slider':          { label: 'Brightness changed',           labelBn: 'উজ্জ্বলতা পরিবর্তন',           category: 'filter' },
        'contrast-slider':            { label: 'Contrast changed',             labelBn: 'কনট্রাস্ট পরিবর্তন',           category: 'filter' },
        'saturation-slider':          { label: 'Saturation changed',           labelBn: 'স্যাচুরেশন পরিবর্তন',          category: 'filter' },
        'chroma-key-toggle':          { label: 'Chroma key toggled',           labelBn: 'ক্রোমা কী চালু/বন্ধ',         category: 'filter' },
        'chroma-key-color':           { label: 'Chroma key color changed',     labelBn: 'ক্রোমা কী রং পরিবর্তন',       category: 'filter' },
        'chroma-key-threshold':       { label: 'Chroma key threshold',         labelBn: 'ক্রোমা কী থ্রেশহোল্ড পরিবর্তন', category: 'filter' },
        // ── Crop / Layout ───────────────────────────────────────────
        'crop-tool-toggle':           { label: 'Crop tool toggled',            labelBn: 'ক্রপ টুল চালু/বন্ধ',          category: 'crop' },
        // ── Logo / Image ────────────────────────────────────────────
        'logo-input':                 { label: 'Logo changed',                 labelBn: 'লোগো পরিবর্তন হয়েছে',          category: 'logo' },
        'logo-size-slider':           { label: 'Logo size changed',            labelBn: 'লোগোর আকার পরিবর্তন',          category: 'logo' },
        'logo-opacity-slider':        { label: 'Logo opacity changed',         labelBn: 'লোগোর স্বচ্ছতা পরিবর্তন',      category: 'logo' },
        'broll-input':                { label: 'B-roll image added',           labelBn: 'B-roll ছবি যোগ হয়েছে',         category: 'logo' },
        'broll-anim-style':           { label: 'B-roll animation changed',     labelBn: 'B-roll অ্যানিমেশন পরিবর্তন',   category: 'effect' },
        'broll-visual-template':      { label: 'B-roll visual template changed', labelBn: 'B-roll ভিজ্যুয়াল টেমপ্লেট পরিবর্তন', category: 'logo' },
        'broll-auto-repeat':          { label: 'B-roll auto-repeat changed',   labelBn: 'B-roll অটো-রিপিট পরিবর্তন',    category: 'logo' },
        'broll-start':                { label: 'B-roll start time changed',    labelBn: 'B-roll শুরুর সময় পরিবর্তন',    category: 'logo' },
        'broll-end':                  { label: 'B-roll end time changed',      labelBn: 'B-roll শেষের সময় পরিবর্তন',    category: 'logo' },
        'broll-text-bg-enabled':      { label: 'B-roll text background toggled', labelBn: 'B-roll টেক্সট ব্যাকগ্রাউন্ড',  category: 'text' },
        'broll-text-highlight-enabled': { label: 'B-roll text highlight toggled', labelBn: 'B-roll টেক্সট হাইলাইট',     category: 'text' },
        'broll-transparent-bg':       { label: 'B-roll transparent bg toggled', labelBn: 'B-roll স্বচ্ছ ব্যাকগ্রাউন্ড', category: 'logo' },
        'broll-edit-text-bg-enabled': { label: 'B-roll text background toggled', labelBn: 'B-roll টেক্সট ব্যাকগ্রাউন্ড', category: 'text' },
        'broll-edit-text-highlight-enabled': { label: 'B-roll text highlight toggled', labelBn: 'B-roll টেক্সট হাইলাইট', category: 'text' },
        // ── Transition ──────────────────────────────────────────────
        'intro-transition-type':      { label: 'Intro transition changed',     labelBn: 'ইন্ট্রো ট্রানজিশন পরিবর্তন',   category: 'transition' },
        'clip-transition-type':       { label: 'Clip transition changed',      labelBn: 'ক্লিপ ট্রানজিশন পরিবর্তন',    category: 'transition' },
        'clip-transition-duration':   { label: 'Transition duration changed',  labelBn: 'ট্রানজিশন সময় পরিবর্তন',      category: 'transition' },
        'preview-transitions-toggle': { label: 'Preview transitions toggled',  labelBn: 'ট্রানজিশন প্রিভিউ চালু/বন্ধ', category: 'transition' },
        // ── Text / Subtitle ─────────────────────────────────────────
        'subtitle-enabled-toggle':    { label: 'Subtitle toggled',             labelBn: 'সাবটাইটেল চালু/বন্ধ',          category: 'text' },
        'subtitle-highlight-toggle':  { label: 'Subtitle word highlight toggled', labelBn: 'সাবটাইটেল হাইলাইট চালু/বন্ধ', category: 'text' },
        'subtitle-bgpill-toggle':     { label: 'Subtitle bg pill toggled',     labelBn: 'সাবটাইটেল পিল ব্যাকগ্রাউন্ড', category: 'text' },
        'banner-style':               { label: 'Banner changed',               labelBn: 'ব্যানার পরিবর্তন হয়েছে',        category: 'text' },
        'ticker-text':                { label: 'News ticker changed',          labelBn: 'নিউজ টিকার পরিবর্তন হয়েছে',    category: 'text' },
        'ticker-enable-toggle':       { label: 'News ticker toggled',          labelBn: 'নিউজ টিকার চালু/বন্ধ',        category: 'text' },
        // ── Effect / Special ────────────────────────────────────────
        'blur-tool-toggle':           { label: 'Blur tool toggled',            labelBn: 'ব্লার টুল চালু/বন্ধ',         category: 'effect' },
        'highlight-tool-toggle':      { label: 'Highlight tool toggled',       labelBn: 'হাইলাইট টুল চালু/বন্ধ',      category: 'effect' },
        'fill-tool-toggle':           { label: 'Background fill toggled',      labelBn: 'ব্যাকগ্রাউন্ড ফিল চালু/বন্ধ', category: 'effect' },
        'progress-bar-toggle':        { label: 'Progress bar toggled',         labelBn: 'প্রগ্রেস বার চালু/বন্ধ',       category: 'effect' },
        'ken-burns-toggle':           { label: 'Ken Burns effect toggled',     labelBn: 'কেন বার্নস ইফেক্ট চালু/বন্ধ', category: 'effect' },
        'ken-burns-start-zoom':       { label: 'Ken Burns start zoom changed', labelBn: 'কেন বার্নস শুরুর জুম পরিবর্তন', category: 'effect' },
        'ken-burns-end-zoom':         { label: 'Ken Burns end zoom changed',   labelBn: 'কেন বার্নস শেষের জুম পরিবর্তন', category: 'effect' },
        'ken-burns-pan':              { label: 'Ken Burns pan changed',        labelBn: 'কেন বার্নস প্যান পরিবর্তন',   category: 'effect' },
        // ── Layout ──────────────────────────────────────────────────
        'intro-enabled-toggle':       { label: 'Intro toggled',                labelBn: 'ইন্ট্রো চালু/বন্ধ',            category: 'layout' },
        'outro-enabled-toggle':       { label: 'Outro toggled',                labelBn: 'আউট্রো চালু/বন্ধ',            category: 'layout' },
        // ── Project ─────────────────────────────────────────────────
        'project-file-input':         { label: 'Project loaded',               labelBn: 'প্রজেক্ট লোড হয়েছে',           category: 'video' },
    };

    // Reads the actual value a control was changed to, so the history panel
    // can show not just *that* something changed but *what* it changed to
    // (e.g. which B-roll template was picked, not just "Setting changed").
    function captureElementValueDetail(el) {
        try {
            if (el.tagName === 'SELECT') {
                const opt = el.options[el.selectedIndex];
                const txt = opt ? opt.textContent.trim() : String(el.value || '');
                return txt.length > 60 ? txt.slice(0, 60) + '…' : txt;
            }
            if (el.type === 'checkbox') {
                return el.checked ? 'চালু (ON)' : 'বন্ধ (OFF)';
            }
            if (el.type === 'color') {
                return el.value;
            }
            if (el.type === 'range' || el.type === 'number') {
                // Many sliders already show a formatted value next to them
                // (e.g. "1.4s", "80%") in a sibling span id="<id>-val" —
                // prefer that exact display text when it's there.
                const valEl = document.getElementById(el.id + '-val');
                if (valEl && valEl.textContent && valEl.textContent.trim()) {
                    return valEl.textContent.trim();
                }
                return String(el.value);
            }
            if (el.tagName === 'TEXTAREA' || el.type === 'text' || el.type === 'search' || el.type === undefined) {
                const v = (el.value || '').trim();
                if (!v) return '';
                return v.length > 60 ? v.slice(0, 60) + '…' : v;
            }
        } catch (e) { /* ignore, detail is best-effort */ }
        return '';
    }

    function historyLabelFor(el) {
        const id = el.id || '';
        const now = Date.now();
        const detail = captureElementValueDetail(el);
        if (HISTORY_LABEL_MAP[id]) {
            return { ...HISTORY_LABEL_MAP[id], detail, detailBn: detail, timestamp: now };
        }
        // Try to derive from wrapping label element
        const lbl = el.closest('label');
        if (lbl && lbl.textContent && lbl.textContent.trim()) {
            const txt = lbl.textContent.trim().slice(0, 50);
            return { label: txt, labelBn: txt, category: 'default', detail, detailBn: detail, timestamp: now };
        }
        // Last-resort fallback: include element id so entries are distinguishable
        const fallback = id ? `সেটিং পরিবর্তন (${id})` : 'সেটিং পরিবর্তন';
        const fallbackEn = id ? `Setting changed (${id})` : 'Setting changed';
        return { label: fallbackEn, labelBn: fallback, category: 'default', detail, detailBn: detail, timestamp: now };
    }

    document.addEventListener('change', (e) => {
        const el = e.target;
        if (!el || !el.id) return;
        if (PHASE9_CONTROL_IDS.has(el.id)) return; // recorded by phase9 itself
        // Only record meaningful committed changes on inputs/selects/checkboxes
        const tag = el.tagName;
        if (tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'TEXTAREA') return;
        if (el.type === 'range' && (el.id === 'seek-slider' || el.id === 'preview-volume-slider')) return;
        
        setTimeout(() => {
            recordEditorHistory(historyLabelFor(el));
        }, 50);
    }, true);

    // Trim sliders (range) fire "change" on release — capture those commits.
    ['start-time', 'end-time'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.addEventListener('change', () => recordEditorHistory('Trim changed'));
    });
    const trimRangeStart = document.getElementById('trim-start');
    const trimRangeEnd = document.getElementById('trim-end');
    if (trimRangeStart) trimRangeStart.addEventListener('change', () => recordEditorHistory('Trim changed'));
    if (trimRangeEnd) trimRangeEnd.addEventListener('change', () => recordEditorHistory('Trim changed'));

    // --- Multi-Aspect Batch Export (plan 9-6) ---
    function computeCanvasDimsForRatio(ratio, quality = '720p') {
        const is1080p = quality === '1080p';
        const is480p = quality === '480p';
        switch (ratio) {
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
                const videoWidth = state.video ? state.video.videoWidth : 640;
                const videoHeight = state.video ? state.video.videoHeight : 360;
                const cw = (state.cropW || 1) * videoWidth;
                const ch = (state.cropH || 1) * videoHeight;
                const maxDim = is480p ? 854 : (is1080p ? 1920 : 1280);
                let w = cw, h = ch;
                if (w > maxDim || h > maxDim) {
                    if (w > h) { h = Math.round((h * maxDim) / w); w = maxDim; }
                    else { w = Math.round((w * maxDim) / h); h = maxDim; }
                }
                return { w: Math.round(w / 2) * 2, h: Math.round(h / 2) * 2 };
            }
        }
    }

    async function runMultiAspectExport(items, quality = '720p') {
        if (!state.duration || !state.clips || state.clips.length === 0) {
            alert('এক্সপোর্ট করার আগে একটি ভিডিও লোড করুন।');
            return;
        }

        const progressBox = document.getElementById('multi-aspect-progress-box');
        const statusText = document.getElementById('multi-aspect-status-text');
        const pctText = document.getElementById('multi-aspect-percentage');
        const progressFill = document.getElementById('multi-aspect-progress-fill');
        const ratioDetail = document.getElementById('multi-aspect-ratio-detail');
        const batchSummary = document.getElementById('multi-aspect-batch-summary');
        const successBox = document.getElementById('multi-aspect-success-box');
        const successDesc = document.getElementById('multi-aspect-success-desc');
        const resultsList = document.getElementById('multi-aspect-results-list');
        const openFolderBtn = document.getElementById('multi-aspect-open-folder-btn');
        const errorBox = document.getElementById('multi-aspect-error-box');
        const errorDesc = document.getElementById('multi-aspect-error-desc');
        const exportBtn = document.getElementById('multi-aspect-export-btn');

        if (progressBox) progressBox.style.display = 'block';
        if (successBox) successBox.style.display = 'none';
        if (errorBox) errorBox.style.display = 'none';
        if (progressFill) progressFill.style.width = '0%';
        if (pctText) pctText.innerText = '0%';
        if (statusText) statusText.innerText = 'রেন্ডার শুরু হচ্ছে... (Starting batch render)';
        if (resultsList) resultsList.innerHTML = '';
        if (exportBtn) {
            exportBtn.disabled = true;
            exportBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> রেন্ডার হচ্ছে...';
        }

        // Prevent live loops & editor resize during export
        state.isExportingVideo = true;
        if (window.stopBgAnimLoop) window.stopBgAnimLoop();
        if (state.isPlaying && state.video) {
            state.isPlaying = false;
            state.video.pause();
        }

        // Save editor layout so we can restore afterward
        const savedAspect = state.aspectRatio;
        const savedCanvasW = state.canvas ? state.canvas.width : 1280;
        const savedCanvasH = state.canvas ? state.canvas.height : 720;
        const savedActiveClipId = state.activeClipId;
        const savedLayoutMode = state.layoutMode;
        const savedBackgroundMode = state.backgroundMode;

        // Check if project has animated text overlays, intro/outro, or extra video tracks
        const hasBrollOverlays = Array.isArray(state.brollOverlays) && state.brollOverlays.length > 0;
        const hasSymbolOverlays = Array.isArray(state.symbolOverlays) && state.symbolOverlays.length > 0;
        const hasShapeOverlays = Array.isArray(state.shapeOverlays) && state.shapeOverlays.length > 0;
        const hasSubtitles = Array.isArray(state.subtitles) && state.subtitles.length > 0;
        const hasIntroOutro = !!(state.introEnabled || state.outroEnabled);
        // Simple (animation-free, solid-color, no-box) text can be rendered via FFmpeg drawtext in Ultra-Fast
        const simpleTextOverlays = (Array.isArray(state.textOverlays) ? state.textOverlays : [])
            .filter(t => t && t.text
                && (!t.animStyle || t.animStyle === 'none' || t.animStyle === '')
                && (!t.textAnimStyle || t.textAnimStyle === 'none' || t.textAnimStyle === '')
                && (!t.boxStyle || t.boxStyle === 'none')
                && (!t.colorMode || t.colorMode === 'solid')
                && (!t.curve || t.curve === 0)
                && t.visualTemplate === 'standard');
        const hasComplexTextOverlays = (Array.isArray(state.textOverlays) ? state.textOverlays.length : 0) > simpleTextOverlays.length
            || (Array.isArray(state.textOverlays) && state.textOverlays.length > 0 && simpleTextOverlays.length === 0 && state.textOverlays.length > 0);
        const hasTextOverlays = hasComplexTextOverlays; // only complex text forces Canvas pipeline now
        // Simple image/video extra tracks (standard/shadow design) can go through Ultra-Fast
        const hasExtraVideoTracks = Array.isArray(state.extraTracks) && state.extraTracks.some(t => {
            if (t.type !== 'video' && t.type !== 'image') return false;
            return (t.clips || []).some(c => {
                const d = c.imageDesign || c.visualTemplate || 'standard';
                return d !== 'standard' && d !== 'shadow'; // complex 3D/circle frames force Canvas
            });
        });
        const needsCanvasPipeline = hasTextOverlays || hasBrollOverlays || hasSymbolOverlays || hasShapeOverlays || hasSubtitles || hasIntroOutro || hasExtraVideoTracks;

        const exportedResults = [];

        try {
            const totalDuration = state.clips.reduce((sum, c) => {
                return sum + (window.getClipOutputDuration ? window.getClipOutputDuration(c) : (Math.max(0, c.end - c.start) / Math.max(0.5, Math.min(2, Number(c.speed) || 1))));
            }, 0);

            // Prepare offline audio mix once for all ratios if extra tracks / music exist
            let sharedAudioBase64 = null;
            const hasVoiceover = !!(state.voiceoverRecorded && state.voiceoverBlob);
            const hasBgMusic = Array.isArray(state.bgMusicTracks) && state.bgMusicTracks.length > 0;
            const hasExtraAudioTracks = Array.isArray(state.extraTracks) && state.extraTracks.some(t => !t.muted && (t.type === 'audio' || t.type === 'video') && (t.clips || []).length > 0);
            const hasExtraAudio = hasVoiceover || hasBgMusic || hasExtraAudioTracks;

            if (!needsCanvasPipeline && hasExtraAudio && window.renderAudioOffline) {
                if (statusText) statusText.innerText = 'অডিও মিক্স করা হচ্ছে... (Mixing project audio...)';
                try {
                    const grandTotalFrames = Math.ceil(totalDuration * 30);
                    const audioBuffer = await window.renderAudioOffline(grandTotalFrames / 30);
                    if (audioBuffer && window.v2aAudioBufferToWavBlob) {
                        const audioBlob = window.v2aAudioBufferToWavBlob(audioBuffer);
                        sharedAudioBase64 = await new Promise((resolve) => {
                            const reader = new FileReader();
                            reader.onloadend = () => resolve(reader.result);
                            reader.readAsDataURL(audioBlob);
                        });
                    }
                } catch (aErr) {
                    console.warn('Multi-aspect audio offline mix warning:', aErr);
                }
            }

            for (let i = 0; i < items.length; i++) {
                const item = items[i];
                const ratio = item.ratio;
                const fitMode = item.fitMode || 'fit-blur';
                const dims = computeCanvasDimsForRatio(ratio, quality);

                let ratioTitle = '9:16 Reel / Shorts';
                if (ratio === '16-9') ratioTitle = '16:9 Landscape / YouTube';
                else if (ratio === '1-1') ratioTitle = '1:1 Square / Post';
                else if (ratio === '4-5') ratioTitle = '4:5 Portrait / FB Feed';

                const modeLabel = fitMode === 'crop' ? 'Crop to Fill (ফুল স্ক্রিন)' : (fitMode === 'fit-blur' ? 'Fit + Blur (ব্লার)' : 'Black Bars (কালো বার)');

                if (statusText) {
                    statusText.innerText = `রেন্ডার হচ্ছে (${i + 1}/${items.length}): ${ratioTitle} — ${dims.w}×${dims.h}`;
                }
                if (batchSummary) {
                    batchSummary.innerText = `রেশিও: ${i + 1}/${items.length}`;
                }
                if (ratioDetail) {
                    ratioDetail.innerText = `বর্তমান ফাইল: ${ratioTitle}`;
                }

                if (!needsCanvasPipeline) {
                    // --- Ultra-Fast Native FFmpeg Direct Pipeline ---
                    const clipsPayload = [];
                    for (let ci = 0; ci < state.clips.length; ci++) {
                        const c = state.clips[ci];
                        let resolvedPath = c.filePath || '';
                        if (!resolvedPath && c.file) {
                            try {
                                if (window.electronAPI && typeof window.electronAPI.getPathForFile === 'function') {
                                    resolvedPath = window.electronAPI.getPathForFile(c.file) || '';
                                }
                            } catch (_) {}
                            if (!resolvedPath && c.file.path) resolvedPath = c.file.path;
                        }
                        if (!resolvedPath && state.clips[0] && state.clips[0].filePath) {
                            resolvedPath = state.clips[0].filePath;
                        }
                        if (resolvedPath) c.filePath = resolvedPath;

                        const clipObj = {
                            id: c.id,
                            name: c.name || `clip_${ci + 1}.mp4`,
                            start: c.start || 0,
                            end: c.end || c.duration,
                            speed: c.speed || 1,
                            cropX: c.cropX !== undefined ? c.cropX : (state.cropX || 0),
                            cropY: c.cropY !== undefined ? c.cropY : (state.cropY || 0),
                            cropW: c.cropW !== undefined ? c.cropW : (state.cropW || 1),
                            cropH: c.cropH !== undefined ? c.cropH : (state.cropH || 1),
                            filePath: resolvedPath || ''
                        };
                        if (!clipObj.filePath) {
                            const blobToRead = c.file || c.blob || (c.url ? await fetch(c.url).then(r => r.blob()).catch(() => null) : null);
                            if (blobToRead) {
                                clipObj.base64 = await new Promise((resB64) => {
                                    const reader = new FileReader();
                                    reader.onloadend = () => resB64(reader.result);
                                    reader.readAsDataURL(blobToRead);
                                });
                            }
                        }
                        clipsPayload.push(clipObj);
                    }

                    const effectiveLayout = fitMode === 'crop' ? 'fill' : 'fit';
                    const effectiveBg = fitMode === 'fit-blur' ? 'blur' : 'none';

                    // Compute blur regions positioning scaled to output target dims
                    let outDrawW = dims.w;
                    let outDrawH = dims.h;
                    let outDrawX = 0;
                    let outDrawY = 0;
                    const mediaSrcW = (state.video && state.video.videoWidth) || 1280;
                    const mediaSrcH = (state.video && state.video.videoHeight) || 720;
                    const mediaAspect = (mediaSrcW && mediaSrcH) ? (mediaSrcW / mediaSrcH) : (16 / 9);
                    const targetAspect = (dims.w && dims.h) ? (dims.w / dims.h) : mediaAspect;

                    if (effectiveLayout !== 'fill' && Math.abs(mediaAspect - targetAspect) > 0.01) {
                        if (mediaAspect > targetAspect) {
                            outDrawW = dims.w;
                            outDrawH = Math.round(dims.w / mediaAspect);
                            outDrawX = 0;
                            outDrawY = Math.round((dims.h - outDrawH) / 2);
                        } else {
                            outDrawH = dims.h;
                            outDrawW = Math.round(dims.h * mediaAspect);
                            outDrawX = Math.round((dims.w - outDrawW) / 2);
                            outDrawY = 0;
                        }
                    }

                    const rawBlurs = Array.isArray(state.blurRegions) ? state.blurRegions : [];
                    const blurRegionsPayload = rawBlurs
                        .map(r => {
                            let rawX = r.x !== undefined ? Number(r.x) : 0;
                            let rawY = r.y !== undefined ? Number(r.y) : 0;
                            let rawW = r.w !== undefined ? Number(r.w) : 0;
                            let rawH = r.h !== undefined ? Number(r.h) : 0;
                            if (rawW < 0) { rawX += rawW; rawW = Math.abs(rawW); }
                            if (rawH < 0) { rawY += rawH; rawH = Math.abs(rawH); }
                            if (rawW < 0.002 || rawH < 0.002) return null;

                            let rx = Math.round(outDrawX + rawX * outDrawW);
                            let ry = Math.round(outDrawY + rawY * outDrawH);
                            let rw = Math.round(rawW * outDrawW);
                            let rh = Math.round(rawH * outDrawH);

                            rx = Math.max(0, Math.min(dims.w - 4, rx));
                            ry = Math.max(0, Math.min(dims.h - 4, ry));
                            rw = Math.max(4, Math.min(dims.w - rx, rw));
                            rh = Math.max(4, Math.min(dims.h - ry, rh));

                            // Build tracking keyframes scaled to output pixel coords
                            let trackKfs = null;
                            if (Array.isArray(r.trackKeyframes) && r.trackKeyframes.length > 0) {
                                trackKfs = r.trackKeyframes.map(kf => {
                                    let kfRawX = kf.x !== undefined ? Number(kf.x) : rawX;
                                    let kfRawY = kf.y !== undefined ? Number(kf.y) : rawY;
                                    let kfRx = Math.round(outDrawX + kfRawX * outDrawW);
                                    let kfRy = Math.round(outDrawY + kfRawY * outDrawH);
                                    kfRx = Math.max(0, Math.min(dims.w - 4, kfRx));
                                    kfRy = Math.max(0, Math.min(dims.h - 4, kfRy));
                                    return {
                                        t: typeof kf.t === 'number' ? kf.t : 0,
                                        x: Math.floor(kfRx / 2) * 2,
                                        y: Math.floor(kfRy / 2) * 2
                                    };
                                });
                            }

                            return {
                                x: Math.floor(rx / 2) * 2,
                                y: Math.floor(ry / 2) * 2,
                                w: Math.floor(rw / 2) * 2,
                                h: Math.floor(rh / 2) * 2,
                                startSec: typeof r.startSec === 'number' ? r.startSec : 0,
                                endSec: typeof r.endSec === 'number' ? r.endSec : 999999,
                                intensity: r.intensity || 25,
                                trackKeyframes: trackKfs
                            };
                        })
                        .filter(Boolean);

                    const timestamp = new Date().toISOString().slice(0, 16).replace('T', '_').replace(':', '-');
                    const outFilename = `video_${ratio}_${quality}_${timestamp}.mp4`;

                    const duckIntervals = (typeof window.getMultitrackAudioDuckingIntervals === 'function')
                        ? window.getMultitrackAudioDuckingIntervals()
                        : [];

                    const resp = await fetch('/api/fast-direct-render', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            clips: clipsPayload,
                            audioBase64: sharedAudioBase64,
                            blurRegions: blurRegionsPayload,
                            duckIntervals,
                            totalDuration,
                            filename: outFilename,
                            quality,
                            aspectRatio: ratio,
                            layoutMode: effectiveLayout,
                            backgroundMode: effectiveBg,
                            targetWidth: dims.w,
                            targetHeight: dims.h
                        })
                    });

                    if (!resp.ok) {
                        const text = await resp.text().catch(() => '');
                        throw new Error(text || 'Direct render server error');
                    }

                    const { renderId } = await resp.json();
                    let finished = false;
                    let renderResult = null;

                    while (!finished) {
                        await new Promise(r => setTimeout(r, 600));
                        const statusResp = await fetch(`/api/fast-direct-render/status/${renderId}`);
                        if (!statusResp.ok) throw new Error('Status poll failed');
                        const sData = await statusResp.json();

                        if (sData.status === 'rendering') {
                            const curPct = Math.min(99, Math.max(1, sData.percent || 0));
                            const overallPct = Math.min(99, Math.round(((i + (curPct / 100)) / items.length) * 100));
                            if (progressFill) progressFill.style.width = overallPct + '%';
                            if (pctText) pctText.innerText = overallPct + '%';
                            if (ratioDetail) ratioDetail.innerText = `বর্তমান ফাইল (${ratioTitle}): ${curPct}%`;
                        } else if (sData.status === 'done') {
                            finished = true;
                            renderResult = sData;
                        } else if (sData.status === 'error') {
                            throw new Error(sData.error || 'FFmpeg direct render failed');
                        }
                    }

                    if (renderResult) {
                        exportedResults.push({
                            ratio,
                            ratioTitle,
                            modeLabel,
                            dims,
                            filename: renderResult.filename || outFilename,
                            downloadUrl: renderResult.downloadUrl || `/exports/${outFilename}`
                        });
                    }

                } else {
                    // --- Canvas Frame-by-Frame Pipeline (for projects with text overlays / intro / outro) ---
                    state.aspectRatio = ratio;
                    state.canvas.width = dims.w;
                    state.canvas.height = dims.h;

                    if (fitMode === 'crop') {
                        state.layoutMode = 'fill';
                        state.backgroundMode = 'none';
                    } else if (fitMode === 'fit-blur') {
                        state.layoutMode = 'fit';
                        state.backgroundMode = 'blur';
                    } else if (fitMode === 'fit-black') {
                        state.layoutMode = 'fit';
                        state.backgroundMode = 'none';
                    }

                    if (window.syncPhase9ClipUI) window.syncPhase9ClipUI();
                    if (window.drawEditorFrame) window.drawEditorFrame();
                    else if (window.drawFrame) window.drawFrame();

                    // Attach per-frame progress listener
                    window.onExportPipelineProgress = (percent) => {
                        const currentVideoPct = Math.min(100, Math.max(0, Math.round(percent || 0)));
                        const overallPct = Math.min(99, Math.round(((i + (currentVideoPct / 100)) / items.length) * 100));
                        if (progressFill) progressFill.style.width = overallPct + '%';
                        if (pctText) pctText.innerText = overallPct + '%';
                        if (ratioDetail) ratioDetail.innerText = `বর্তমান ফাইল (${ratioTitle}): ${currentVideoPct}% সম্পন্ন`;
                        if (batchSummary) batchSummary.innerText = `সর্বমোট: ${overallPct}% (${i + 1}/${items.length})`;
                    };

                    const exportFilename = `video_${ratio}_${quality}`;
                    const pipelineResult = await window.runExportPipeline(totalDuration, true, exportFilename, i + 1, items.length, quality);

                    // In browser WASM mode, pipelineResult may contain { blobUrl, filename }
                    const wasmBlobUrl = (pipelineResult && pipelineResult.blobUrl) ? pipelineResult.blobUrl : null;
                    exportedResults.push({
                        ratio,
                        ratioTitle,
                        modeLabel,
                        dims,
                        filename: (pipelineResult && pipelineResult.filename) || `${exportFilename}_edited.mp4`,
                        downloadUrl: wasmBlobUrl || `/exports/${exportFilename}_edited.mp4`,
                        isBlobUrl: !!wasmBlobUrl
                    });
                }

                const ratioDonePct = Math.round(((i + 1) / items.length) * 100);
                if (progressFill) progressFill.style.width = ratioDonePct + '%';
                if (pctText) pctText.innerText = ratioDonePct + '%';
            }

            if (progressFill) progressFill.style.width = '100%';
            if (pctText) pctText.innerText = '100%';
            if (statusText) statusText.innerText = 'সব রেন্ডার সফলভাবে সম্পন্ন হয়েছে!';

            setTimeout(() => {
                if (progressBox) progressBox.style.display = 'none';
            }, 600);

            if (successBox) {
                successBox.style.display = 'block';
                if (successDesc) {
                    successDesc.innerText = `সবগুলো (${exportedResults.length}টি) রেশিওর ভিডিও ফাইল সফলভাবে রেন্ডার হয়েছে। নিচে ক্লিক করে সংরক্ষণ করুন:`;
                }

                // Populate results list with interactive Download / Save & Open Folder buttons
                if (resultsList) {
                    resultsList.innerHTML = '';
                    const isElectron = !!(window.electronAPI && typeof window.electronAPI.saveExportedVideo === 'function');

                    exportedResults.forEach((res) => {
                        const card = document.createElement('div');
                        card.style.cssText = 'background: rgba(15, 23, 42, 0.7); border: 1px solid rgba(99, 102, 241, 0.35); border-radius: 8px; padding: 10px 12px; display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-bottom: 6px;';

                        const infoDiv = document.createElement('div');
                        infoDiv.style.cssText = 'flex: 1; min-width: 0;';
                        infoDiv.innerHTML = `
                            <div style="font-size: 13px; font-weight: 700; color: #38bdf8; display: flex; align-items: center; gap: 6px;">
                                <i class="fa-solid fa-layer-group"></i> ${res.ratioTitle} (${res.dims.w}×${res.dims.h})
                            </div>
                            <div style="font-size: 11px; color: #94a3b8; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 2px;">
                                ${res.filename} • ${res.modeLabel}
                            </div>
                        `;

                        const actionsDiv = document.createElement('div');
                        actionsDiv.style.cssText = 'display: flex; gap: 6px; flex-shrink: 0; align-items: center;';

                        const downloadBtn = document.createElement('button');
                        downloadBtn.className = 'btn btn-primary btn-sm';
                        downloadBtn.type = 'button';
                        downloadBtn.style.cssText = 'padding: 6px 12px; font-size: 12px; font-weight: 600; display: inline-flex; align-items: center; gap: 5px;';
                        downloadBtn.innerHTML = '<i class="fa-solid fa-download"></i> Save / Download';
                        downloadBtn.onclick = async () => {
                            if (isElectron && !res.isBlobUrl) {
                                await window.electronAPI.saveExportedVideo(res.downloadUrl, res.filename);
                            } else {
                                // In browser WASM mode (res.isBlobUrl=true) or Electron with blob URL:
                                // downloadUrl is already a valid blob: URL — just trigger download
                                const a = document.createElement('a');
                                a.href = res.downloadUrl;
                                a.download = res.filename;
                                document.body.appendChild(a);
                                a.click();
                                document.body.removeChild(a);
                            }
                        };
                        actionsDiv.appendChild(downloadBtn);

                        if (isElectron) {
                            const openBtn = document.createElement('button');
                            openBtn.className = 'btn btn-outline btn-sm';
                            openBtn.type = 'button';
                            openBtn.style.cssText = 'padding: 6px 10px; font-size: 12px; color: #cbd5e1;';
                            openBtn.title = 'ফোল্ডারে দেখুন (Show in Folder)';
                            openBtn.innerHTML = '<i class="fa-solid fa-folder-open"></i>';
                            openBtn.onclick = () => {
                                if (window.electronAPI && window.electronAPI.openExportsFolder) {
                                    window.electronAPI.openExportsFolder(res.filename);
                                }
                            };
                            actionsDiv.appendChild(openBtn);
                        }

                        card.appendChild(infoDiv);
                        card.appendChild(actionsDiv);
                        resultsList.appendChild(card);
                    });
                }

                if (openFolderBtn) {
                    const isElectron = !!(window.electronAPI && typeof window.electronAPI.openExportsFolder === 'function');
                    openFolderBtn.style.display = isElectron ? 'block' : 'none';
                    openFolderBtn.onclick = () => {
                        if (isElectron) window.electronAPI.openExportsFolder();
                    };
                }
            }

        } catch (err) {
            console.error('Multi-Aspect export error:', err);
            if (errorBox) {
                errorBox.style.display = 'block';
                if (errorDesc) {
                    errorDesc.innerText = `রেন্ডারে সমস্যা হয়েছে: ${err.message || err}`;
                }
            }
        } finally {
            state.isExportingVideo = false;
            window.onExportPipelineProgress = null;
            state.aspectRatio = savedAspect;
            if (state.canvas) {
                state.canvas.width = savedCanvasW;
                state.canvas.height = savedCanvasH;
            }
            state.activeClipId = savedActiveClipId;
            state.layoutMode = savedLayoutMode;
            state.backgroundMode = savedBackgroundMode;

            if (window.updateCanvasDimensions) window.updateCanvasDimensions();
            if (window.syncPhase9ClipUI) window.syncPhase9ClipUI();
            if (window.drawEditorFrame) window.drawEditorFrame();
            else if (window.drawFrame) window.drawFrame();
            if (window.startBgAnimLoop) window.startBgAnimLoop();

            const statusEl = document.getElementById('multi-aspect-current');
            if (statusEl) statusEl.style.display = 'none';
            if (exportBtn) {
                exportBtn.innerHTML = '<i class="fa-solid fa-layer-group"></i> Export Selected Ratios (<span id="multi-aspect-count">' + items.length + '</span>)';
            }
        }
    }

    const multiAspectCheckboxes = document.querySelectorAll('.multi-aspect-checkbox');
    const multiAspectBtn = document.getElementById('multi-aspect-export-btn');
    const multiAspectCount = document.getElementById('multi-aspect-count');
    function updateMultiAspectCount() {
        if (!multiAspectCount || !multiAspectBtn) return;
        const n = [...multiAspectCheckboxes].filter(c => c.checked).length;
        multiAspectCount.textContent = String(n);
        multiAspectBtn.disabled = n === 0;
    }
    multiAspectCheckboxes.forEach(c => c.addEventListener('change', updateMultiAspectCount));
    updateMultiAspectCount();

    if (multiAspectBtn) {
        multiAspectBtn.addEventListener('click', () => {
            const items = [];
            const quality = document.getElementById('multi-aspect-quality')?.value || '720p';
            multiAspectCheckboxes.forEach(cb => {
                if (cb.checked) {
                    const ratio = cb.value;
                    const row = cb.closest('.multi-aspect-row');
                    const fitMode = row ? (row.querySelector('.multi-aspect-fit-mode')?.value || 'fit-blur') : 'fit-blur';
                    items.push({ ratio, fitMode });
                }
            });
            if (items.length === 0) return;
            multiAspectBtn.disabled = true;
            runMultiAspectExport(items, quality).finally(() => {
                updateMultiAspectCount();
            });
        });
    }

    // --- Multi-aspect batch export (exposed for exporter.js) ---
    window.phase9GetClipPlayDuration = getClipPlayDuration;
    window.phase9EnsureClipDefaults = ensureClipDefaults;
    window.phase9TransitionVideoEl = transitionVideoEl;
    window.phase9DrawMediaWithChroma = drawMediaWithChroma;
    window.phase9ApplyKenBurns = applyKenBurnsTransform;
    window.phase9GetTimelineOffsetBeforeClip = getTimelineOffsetBeforeClip;

    ensureAllClips();
    syncPhase9ClipUI();

    // Refresh history UI on startup
    setTimeout(() => {
        if (typeof updateHistoryUI === 'function') updateHistoryUI();
    }, 1200);
});
