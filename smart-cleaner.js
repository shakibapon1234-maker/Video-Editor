(() => {
    'use strict';

    const $ = id => document.getElementById(id);

    const els = {
        serverNotice: $('serverNotice'),
        openServerBtn: $('openServerBtn'),
        dropzone: $('dropzone'),
        fileInput: $('fileInput'),
        workspace: $('workspace'),
        fileName: $('fileName'),
        fileState: $('fileState'),
        changeFileBtn: $('changeFileBtn'),
        previewPlayer: $('previewPlayer'),
        previewPhaseBadge: $('previewPhaseBadge'),
        previewContextCheck: $('previewContextCheck'),
        previewSpeedSelect: $('previewSpeedSelect'),
        thresholdSlider: $('thresholdSlider'),
        thresholdVal: $('thresholdVal'),
        minSilenceSlider: $('minSilenceSlider'),
        minSilenceVal: $('minSilenceVal'),
        paddingSlider: $('paddingSlider'),
        paddingVal: $('paddingVal'),
        detectFillersCheck: $('detectFillersCheck'),
        fillerMaxBox: $('fillerMaxBox'),
        maxFillerSlider: $('maxFillerSlider'),
        maxFillerVal: $('maxFillerVal'),
        scanBtn: $('scanBtn'),
        optNoiseReduce: $('optNoiseReduce'),
        optVoiceClarity: $('optVoiceClarity'),
        optNormalize: $('optNormalize'),
        outputFormat: $('outputFormat'),
        exportBtn: $('exportBtn'),
        exportProgressBox: $('exportProgressBox'),
        exportStatus: $('exportStatus'),
        exportPercent: $('exportPercent'),
        exportMeter: $('exportMeter'),
        exportCancelBtn: $('exportCancelBtn'),
        exportDoneBox: $('exportDoneBox'),
        exportSummaryText: $('exportSummaryText'),
        downloadLink: $('downloadLink'),
        statOriginal: $('statOriginal'),
        statRemoved: $('statRemoved'),
        statFinal: $('statFinal'),
        statCount: $('statCount'),
        countAll: $('countAll'),
        countSilence: $('countSilence'),
        countFiller: $('countFiller'),
        countAi: $('countAi'),
        bulkBar: $('bulkBar'),
        selectAllBtn: $('selectAllBtn'),
        selectSilencesOnlyBtn: $('selectSilencesOnlyBtn'),
        deselectAllBtn: $('deselectAllBtn'),
        contextBar: $('contextBar'),
        contextScopeSelect: $('contextScopeSelect'),
        contextScanBtn: $('contextScanBtn'),
        contextProgressBox: $('contextProgressBox'),
        contextStatusText: $('contextStatusText'),
        contextPercent: $('contextPercent'),
        contextMeter: $('contextMeter'),
        contextCancelBtn: $('contextCancelBtn'),
        aiPanel: $('aiPanel'),
        aiModelSelect: $('aiModelSelect'),
        aiLangSelect: $('aiLangSelect'),
        aiScanBtn: $('aiScanBtn'),
        aiProgressBox: $('aiProgressBox'),
        aiStatusText: $('aiStatusText'),
        aiPercent: $('aiPercent'),
        aiMeter: $('aiMeter'),
        aiCancelBtn: $('aiCancelBtn'),
        itemsList: $('itemsList')
    };

    let sessionId = null;
    let totalDuration = 0;
    let hasVideo = true;
    let silences = [];
    let fillers = [];
    let aiFillers = [];
    let aiTranscript = []; // { id, start, end, duration, text, checked }
    let activeTab = 'all';
    let previewRange = null; // { mode: 'before'|'after', cutStart, cutEnd, stopAt, jumped }
    let previewRowEl = null;
    let exportPoller = null;
    let aiPoller = null;
    let contextPoller = null;

    if (location.protocol === 'file:') {
        els.serverNotice.hidden = false;
        els.openServerBtn.addEventListener('click', () => {
            location.href = 'http://localhost:4000/smart-cleaner.html';
        });
    }

    function fmtTime(sec) {
        sec = Math.max(0, Number(sec) || 0);
        const h = Math.floor(sec / 3600);
        const m = Math.floor((sec % 3600) / 60);
        const s = Math.floor(sec % 60);
        const ms = Math.floor((sec % 1) * 10);
        if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${ms}`;
        return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${ms}`;
    }

    function fmtClock(sec) {
        sec = Math.max(0, Number(sec) || 0);
        const h = Math.floor(sec / 3600);
        const m = Math.floor((sec % 3600) / 60);
        const s = Math.floor(sec % 60);
        if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
        return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    }

    function setFileState(msg, cls = '') {
        els.fileState.textContent = msg;
        els.fileState.className = `file-state ${cls}`.trim();
    }

    // Bind sliders
    els.thresholdSlider.addEventListener('input', e => { els.thresholdVal.textContent = `${e.target.value} dB`; });
    els.minSilenceSlider.addEventListener('input', e => { els.minSilenceVal.textContent = `${Number(e.target.value).toFixed(2)}s`; });
    els.paddingSlider.addEventListener('input', e => { els.paddingVal.textContent = `${Number(e.target.value).toFixed(2)}s`; });
    els.maxFillerSlider.addEventListener('input', e => { els.maxFillerVal.textContent = `${Number(e.target.value).toFixed(2)}s`; });
    els.detectFillersCheck.addEventListener('change', () => {
        els.fillerMaxBox.style.display = els.detectFillersCheck.checked ? 'block' : 'none';
    });

    // Dropzone & file selection
    els.dropzone.addEventListener('click', () => els.fileInput.click());
    els.changeFileBtn.addEventListener('click', () => {
        els.fileInput.value = '';
        els.fileInput.click();
    });

    ['dragenter', 'dragover'].forEach(ev => {
        els.dropzone.addEventListener(ev, e => {
            e.preventDefault();
            els.dropzone.classList.add('over');
        });
    });
    ['dragleave', 'drop'].forEach(ev => {
        els.dropzone.addEventListener(ev, e => {
            e.preventDefault();
            els.dropzone.classList.remove('over');
        });
    });
    els.dropzone.addEventListener('drop', e => {
        if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
            loadFile(e.dataTransfer.files[0]);
        }
    });
    els.fileInput.addEventListener('change', e => {
        if (e.target.files && e.target.files[0]) loadFile(e.target.files[0]);
    });

    async function loadFile(file) {
        if (location.protocol === 'file:') {
            alert('অনুগ্রহ করে http://localhost:4000/smart-cleaner.html থেকে খুলুন।');
            return;
        }
        if (sessionId) {
            navigator.sendBeacon(`/api/smart-cleaner/cancel?session=${encodeURIComponent(sessionId)}`);
        }

        clearInterval(contextPoller);
        clearInterval(aiPoller);
        clearInterval(exportPoller);
        previewRange = null;
        if (els.previewPhaseBadge) els.previewPhaseBadge.hidden = true;
        if (els.contextProgressBox) els.contextProgressBox.hidden = true;
        if (els.contextScanBtn) els.contextScanBtn.disabled = false;
        silences = [];
        fillers = [];
        aiFillers = [];
        aiTranscript = [];
        totalDuration = 0;
        els.exportDoneBox.hidden = true;
        els.exportProgressBox.hidden = true;
        els.exportBtn.disabled = true;

        els.dropzone.hidden = true;
        els.workspace.hidden = false;
        const sizeMB = (file.size / (1024 * 1024)).toFixed(1);
        els.fileName.textContent = `${file.name} (${sizeMB} MB)`;
        setFileState('সেশন তৈরি হচ্ছে...');

        try {
            const initRes = await fetch('/api/smart-cleaner/init', { method: 'POST' });
            const initData = await initRes.json();
            if (!initRes.ok) throw new Error(initData.error || 'Init failed');
            sessionId = initData.sessionId;

            let localPath = file.path || '';
            if (!localPath && window.electronAPI && typeof window.electronAPI.getPathForFile === 'function') {
                try { localPath = window.electronAPI.getPathForFile(file) || ''; } catch (_) {}
            }

            if (localPath) {
                setFileState('⚡ লোকাল ফাইল সরাসরি সংযুক্ত হচ্ছে...');
                const res = await fetch(`/api/smart-cleaner/use-local?session=${encodeURIComponent(sessionId)}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ filePath: localPath, filename: file.name })
                });
                const data = await res.json();
                if (!res.ok) throw new Error(data.error || 'Local attach failed');
            } else {
                setFileState(`সার্ভারে স্ট্রিম হচ্ছে (${sizeMB} MB)...`);
                const res = await fetch(`/api/smart-cleaner/upload?session=${encodeURIComponent(sessionId)}&filename=${encodeURIComponent(file.name)}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/octet-stream' },
                    body: file
                });
                const data = await res.json();
                if (!res.ok) throw new Error(data.error || 'Upload failed');
            }

            els.previewPlayer.src = `/api/smart-cleaner/media?session=${encodeURIComponent(sessionId)}`;
            setFileState('✓ প্রস্তুত — এখন "দ্রুত স্ক্যান শুরু করুন" চাপুন', 'ready');
            renderList();
            updateStats();
        } catch (err) {
            setFileState(`⚠ ${err.message}`, 'error');
        }
    }

    // Preview playback auto-stop, After-Cut jump, & live cut/keep indicator
    if (els.previewSpeedSelect) {
        els.previewSpeedSelect.addEventListener('change', () => {
            els.previewPlayer.playbackRate = Number(els.previewSpeedSelect.value) || 1;
        });
    }

    els.previewPlayer.addEventListener('timeupdate', () => {
        if (!previewRange) return;
        const t = els.previewPlayer.currentTime;

        if (previewRange.mode === 'after' && !previewRange.jumped && t >= previewRange.cutStart - 0.02) {
            previewRange.jumped = true;
            els.previewPlayer.currentTime = previewRange.cutEnd;
            if (els.previewPhaseBadge) {
                els.previewPhaseBadge.hidden = false;
                els.previewPhaseBadge.className = 'preview-phase';
                els.previewPhaseBadge.textContent = '⏭ মাঝের অংশ বাদ দিয়ে পরের কথা বাজছে...';
            }
            return;
        }

        if (t >= previewRange.stopAt) {
            els.previewPlayer.pause();
            previewRange = null;
            if (els.previewPhaseBadge) els.previewPhaseBadge.hidden = true;
            if (previewRowEl) {
                previewRowEl.classList.remove('playing');
                previewRowEl = null;
            }
            return;
        }
        if (els.previewPhaseBadge) {
            els.previewPhaseBadge.hidden = false;
            if (previewRange.mode === 'after') {
                els.previewPhaseBadge.className = 'preview-phase';
                els.previewPhaseBadge.textContent = previewRange.jumped
                    ? '⏭ কাটার পরের অংশ (এটি থাকবে)'
                    : '👂 কাটার আগের অংশ (এরপর মাঝেরটুকু বাদ পড়বে)...';
            } else if (t >= previewRange.cutStart && t <= previewRange.cutEnd) {
                els.previewPhaseBadge.className = 'preview-phase cutting';
                els.previewPhaseBadge.textContent = `✂️ এখন যেটুকু চলছে এটা বাদ যাবে (${fmtTime(previewRange.cutStart)} → ${fmtTime(previewRange.cutEnd)})`;
            } else if (t < previewRange.cutStart) {
                els.previewPhaseBadge.className = 'preview-phase';
                els.previewPhaseBadge.textContent = '👂 আগের কথা — এটি ভিডিওতে রাখা হবে';
            } else {
                els.previewPhaseBadge.className = 'preview-phase';
                els.previewPhaseBadge.textContent = '👂 পরের কথা — এটি ভিডিওতে রাখা হবে';
            }
        }
    });

    function playSnippet(start, end, rowEl, mode = 'before') {
        if (previewRowEl) previewRowEl.classList.remove('playing');
        previewRowEl = rowEl || null;
        if (previewRowEl) previewRowEl.classList.add('playing');

        const rate = els.previewSpeedSelect ? (Number(els.previewSpeedSelect.value) || 1) : 1;
        els.previewPlayer.playbackRate = rate;

        if (mode === 'after') {
            const seekTo = Math.max(0, start - 1.0);
            const stopAt = Math.min(totalDuration || end + 1.1, end + 1.1);
            previewRange = { mode: 'after', cutStart: start, cutEnd: end, stopAt, jumped: false };
            els.previewPlayer.currentTime = seekTo;
            els.previewPlayer.play().catch(() => {});
            return;
        }

        const withContext = !els.previewContextCheck || els.previewContextCheck.checked;
        const seekTo = withContext ? Math.max(0, start - 1.0) : start;
        const stopAt = withContext ? Math.min(totalDuration || end + 1.0, end + 1.0) : Math.min(totalDuration || end, end);
        previewRange = { mode: 'before', cutStart: start, cutEnd: end, stopAt, jumped: false };
        els.previewPlayer.currentTime = seekTo;
        els.previewPlayer.play().catch(() => {});
    }

    // Fast FFmpeg scan
    els.scanBtn.addEventListener('click', async () => {
        if (!sessionId) return;
        els.scanBtn.disabled = true;
        setFileState('⚡ FFmpeg দিয়ে অডিও স্ক্যান হচ্ছে...');
        try {
            const res = await fetch(`/api/smart-cleaner/scan?session=${encodeURIComponent(sessionId)}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    thresholdDb: Number(els.thresholdSlider.value),
                    minSilenceSec: Number(els.minSilenceSlider.value),
                    paddingSec: Number(els.paddingSlider.value),
                    detectFillers: els.detectFillersCheck.checked,
                    maxFillerDurSec: Number(els.maxFillerSlider.value)
                })
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Scan failed');

            totalDuration = data.duration || 0;
            hasVideo = !!data.hasVideo;
            silences = data.silences || [];
            fillers = data.fillers || [];

            if (!hasVideo && els.outputFormat.value === 'same') {
                els.outputFormat.value = 'mp3';
            }

            setFileState(`✓ স্ক্যান সম্পন্ন: ${silences.length}টি গ্যাপ ও ${fillers.length}টি ছোট শব্দ`, 'ready');
            els.exportBtn.disabled = (silences.length + fillers.length + aiFillers.length === 0);
            renderList();
            updateStats();
        } catch (err) {
            setFileState(`⚠ ${err.message}`, 'error');
            alert(err.message);
        } finally {
            els.scanBtn.disabled = false;
        }
    });

    // Optional AI Transcript & Word-Filler Scan
    els.aiScanBtn.addEventListener('click', async () => {
        if (!sessionId) return;
        els.aiScanBtn.disabled = true;
        els.aiProgressBox.hidden = false;
        els.aiStatusText.textContent = 'AI স্ক্যান শুরু হচ্ছে...';
        els.aiPercent.textContent = '5%';
        els.aiMeter.value = 5;

        try {
            const res = await fetch(`/api/smart-cleaner/ai-scan?session=${encodeURIComponent(sessionId)}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    model: els.aiModelSelect.value,
                    language: els.aiLangSelect.value
                })
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'AI scan failed');

            clearInterval(aiPoller);
            aiPoller = setInterval(pollAiStatus, 1000);
        } catch (err) {
            els.aiScanBtn.disabled = false;
            els.aiStatusText.textContent = err.message;
        }
    });

    async function pollAiStatus() {
        if (!sessionId) return;
        try {
            const res = await fetch(`/api/smart-cleaner/ai-status?session=${encodeURIComponent(sessionId)}`);
            const data = await res.json();
            els.aiPercent.textContent = `${data.percent || 0}%`;
            els.aiMeter.value = data.percent || 0;
            if (data.message) els.aiStatusText.textContent = data.message;

            if (data.status === 'done') {
                clearInterval(aiPoller);
                els.aiScanBtn.disabled = false;
                els.aiProgressBox.hidden = true;
                aiFillers = (data.fillerWords || []).map(x => ({ ...x, checked: true }));
                aiTranscript = (data.transcript || []).map(x => ({ ...x, type: 'transcript', checked: false }));
                renderList();
                updateStats();
            } else if (data.status === 'error' || data.status === 'cancelled') {
                clearInterval(aiPoller);
                els.aiScanBtn.disabled = false;
                if (data.status === 'error') {
                    els.aiStatusText.textContent = data.error || 'AI স্ক্যান ব্যর্থ হয়েছে।';
                } else {
                    els.aiProgressBox.hidden = true;
                }
            }
        } catch (_) {}
    }

    els.aiCancelBtn.addEventListener('click', async () => {
        if (!sessionId) return;
        await fetch(`/api/smart-cleaner/ai-cancel?session=${encodeURIComponent(sessionId)}`, { method: 'POST' });
        clearInterval(aiPoller);
        els.aiProgressBox.hidden = true;
        els.aiScanBtn.disabled = false;
    });

    // Tabs
    document.querySelectorAll('.tab').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            activeTab = btn.dataset.tab;
            els.aiPanel.hidden = activeTab !== 'ai';
            els.bulkBar.hidden = activeTab === 'ai';
            if (els.contextBar) els.contextBar.hidden = activeTab === 'ai';
            renderList();
        });
    });

    // Targeted Context AI Scan (writes words before/inside/after each cut)
    if (els.contextScanBtn) {
        els.contextScanBtn.addEventListener('click', async () => {
            if (!sessionId) return;
            const scope = els.contextScopeSelect ? els.contextScopeSelect.value : 'fillers';
            const targetItems = scope === 'fillers'
                ? [...fillers]
                : [...silences, ...fillers].sort((a, b) => a.start - b.start);

            if (!targetItems.length) {
                alert(scope === 'fillers'
                    ? 'কোনো ছোট "ও/আ" শব্দ পাওয়া যায়নি। "সব গ্যাপ ও ছোট শব্দ যাচাই" সিলেক্ট করে দেখতে পারেন।'
                    : 'আগে "দ্রুত স্ক্যান শুরু করুন" বাটনে চাপুন।');
                return;
            }

            els.contextScanBtn.disabled = true;
            els.contextProgressBox.hidden = false;
            els.contextStatusText.textContent = `${targetItems.length}টি অংশের আগে-পরের কথা লেখা শুরু হচ্ছে...`;
            els.contextPercent.textContent = '5%';
            els.contextMeter.value = 5;

            try {
                const res = await fetch(`/api/smart-cleaner/context-scan?session=${encodeURIComponent(sessionId)}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        items: targetItems.map(x => ({ id: x.id, start: x.start, end: x.end, type: x.type })),
                        model: els.aiModelSelect ? els.aiModelSelect.value : 'base',
                        language: els.aiLangSelect ? els.aiLangSelect.value : 'auto'
                    })
                });
                const data = await res.json();
                if (!res.ok) throw new Error(data.error || 'Context scan failed');

                clearInterval(contextPoller);
                contextPoller = setInterval(pollContextStatus, 900);
            } catch (err) {
                els.contextScanBtn.disabled = false;
                els.contextStatusText.textContent = err.message;
            }
        });
    }

    async function pollContextStatus() {
        if (!sessionId) return;
        try {
            const res = await fetch(`/api/smart-cleaner/context-status?session=${encodeURIComponent(sessionId)}`);
            const data = await res.json();
            els.contextPercent.textContent = `${data.percent || 0}%`;
            els.contextMeter.value = data.percent || 0;
            if (data.message) els.contextStatusText.textContent = data.message;

            const ctxMap = data.contexts || {};
            let updated = false;
            [...silences, ...fillers].forEach(item => {
                if (ctxMap[item.id]) {
                    item.context = ctxMap[item.id];
                    updated = true;
                }
            });
            if (updated) renderList();

            if (data.status === 'done') {
                clearInterval(contextPoller);
                els.contextScanBtn.disabled = false;
                els.contextProgressBox.hidden = true;
            } else if (data.status === 'error' || data.status === 'cancelled') {
                clearInterval(contextPoller);
                els.contextScanBtn.disabled = false;
                if (data.status === 'error') {
                    els.contextStatusText.textContent = data.error || 'কনটেক্সট যাচাই ব্যর্থ হয়েছে।';
                } else {
                    els.contextProgressBox.hidden = true;
                }
            }
        } catch (_) {}
    }

    if (els.contextCancelBtn) {
        els.contextCancelBtn.addEventListener('click', async () => {
            if (!sessionId) return;
            await fetch(`/api/smart-cleaner/context-cancel?session=${encodeURIComponent(sessionId)}`, { method: 'POST' });
            clearInterval(contextPoller);
            els.contextProgressBox.hidden = true;
            els.contextScanBtn.disabled = false;
        });
    }

    // Bulk check buttons
    els.selectAllBtn.addEventListener('click', () => {
        silences.forEach(s => { s.checked = true; });
        fillers.forEach(f => { f.checked = true; });
        aiFillers.forEach(a => { a.checked = true; });
        renderList();
        updateStats();
    });

    els.selectSilencesOnlyBtn.addEventListener('click', () => {
        silences.forEach(s => { s.checked = true; });
        fillers.forEach(f => { f.checked = false; });
        aiFillers.forEach(a => { a.checked = false; });
        renderList();
        updateStats();
    });

    els.deselectAllBtn.addEventListener('click', () => {
        silences.forEach(s => { s.checked = false; });
        fillers.forEach(f => { f.checked = false; });
        aiFillers.forEach(a => { a.checked = false; });
        aiTranscript.forEach(t => { t.checked = false; });
        renderList();
        updateStats();
    });

    function getAllCutItems() {
        return [
            ...silences.filter(s => s.checked),
            ...fillers.filter(f => f.checked),
            ...aiFillers.filter(a => a.checked),
            ...aiTranscript.filter(t => t.checked)
        ];
    }

    function mergeIntervalsClient(list) {
        if (!list.length) return [];
        const sorted = list
            .map(x => ({ start: x.start, end: x.end }))
            .filter(x => x.end > x.start + 0.04)
            .sort((a, b) => a.start - b.start);
        if (!sorted.length) return [];
        const merged = [sorted[0]];
        for (let i = 1; i < sorted.length; i++) {
            const cur = sorted[i];
            const prev = merged[merged.length - 1];
            if (cur.start <= prev.end + 0.14) prev.end = Math.max(prev.end, cur.end);
            else merged.push(cur);
        }
        return merged;
    }

    function updateStats() {
        const selected = getAllCutItems();
        const merged = mergeIntervalsClient(selected);
        const removedSec = merged.reduce((sum, seg) => sum + (seg.end - seg.start), 0);
        const finalSec = Math.max(0, totalDuration - removedSec);

        els.statOriginal.textContent = fmtClock(totalDuration);
        els.statRemoved.textContent = fmtClock(removedSec);
        els.statFinal.textContent = fmtClock(finalSec);
        els.statCount.textContent = String(selected.length);

        els.countAll.textContent = String(silences.length + fillers.length + aiFillers.length);
        els.countSilence.textContent = String(silences.length);
        els.countFiller.textContent = String(fillers.length);
        els.countAi.textContent = String(aiFillers.length + aiTranscript.length);

        els.exportBtn.disabled = !sessionId || totalDuration <= 0 || selected.length === 0;
    }

    function renderList() {
        let items = [];
        if (activeTab === 'all') {
            items = [...silences, ...fillers, ...aiFillers].sort((a, b) => a.start - b.start);
        } else if (activeTab === 'silence') {
            items = silences;
        } else if (activeTab === 'filler') {
            items = fillers;
        } else if (activeTab === 'ai') {
            items = [...aiFillers, ...aiTranscript].sort((a, b) => a.start - b.start);
        }

        if (!items.length) {
            const msg = activeTab === 'ai'
                ? 'উপরের "AI স্ক্যান শুরু করুন" বাটনে চাপলে কথার টেক্সট ও ফিলার শব্দগুলো এখানে দেখাবে।'
                : 'কোনো আইটেম পাওয়া যায়নি।';
            els.itemsList.innerHTML = `<div class="empty-state"><i class="fa-solid fa-wave-square"></i><p>${msg}</p></div>`;
            return;
        }

        const frag = document.createDocumentFragment();
        items.forEach(item => {
            const row = document.createElement('div');
            row.className = 'item-row';

            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.checked = !!item.checked;
            cb.title = item.type === 'transcript' ? 'এই লাইনটি ভিডিও থেকে কেটে বাদ দিন' : 'বাদ দেওয়ার জন্য সিলেক্ট করুন';
            cb.addEventListener('change', () => {
                item.checked = cb.checked;
                updateStats();
            });

            const badge = document.createElement('span');
            badge.className = `badge ${item.type}`;
            badge.textContent = item.type === 'silence'
                ? 'গ্যাপ'
                : item.type === 'filler'
                    ? 'ও/আ শব্দ'
                    : item.type === 'ai_filler'
                        ? 'AI শব্দ'
                        : 'কাটুন?';

            const info = document.createElement('div');
            info.className = 'item-info';

            const time = document.createElement('div');
            time.className = 'item-time';
            time.textContent = `${fmtTime(item.start)} → ${fmtTime(item.end)}  (${item.duration.toFixed(2)}s)`;

            const meta = document.createElement('div');
            if (item.type === 'transcript') {
                meta.className = 'item-text';
                meta.textContent = item.text;
            } else {
                meta.className = 'item-meta';
                meta.textContent = item.type === 'filler'
                    ? `${item.label} · আগে ${item.gapBefore}s / পরে ${item.gapAfter}s নীরবতা`
                    : item.label;
            }

            info.append(time, meta);

            if (item.context) {
                const ctxBox = document.createElement('div');
                ctxBox.className = 'ctx-box';
                const beforeStr = item.context.beforeText ? `"${item.context.beforeText}"` : '(নীরবতা/শুরু)';
                const afterStr = item.context.afterText ? `"${item.context.afterText}"` : '(নীরবতা/শেষ)';
                const insideStr = item.context.insideText
                    ? `"${item.context.insideText}"`
                    : (item.type === 'silence' ? 'নীরব গ্যাপ' : 'অস্পষ্ট/শ্বাস বা "ও/আ" শব্দ');

                const l1 = document.createElement('div');
                l1.innerHTML = `<span class="ctx-keep">✓ থাকবে (আগে):</span> ${escapeText(beforeStr)}`;
                const l2 = document.createElement('div');
                l2.innerHTML = `<span class="ctx-cut">✂️ কাটা অংশে:</span> ${escapeText(insideStr)}`;
                const l3 = document.createElement('div');
                l3.innerHTML = `<span class="ctx-keep">✓ থাকবে (পরে):</span> ${escapeText(afterStr)}`;
                ctxBox.append(l1, l2, l3);

                if (item.context.likelySpeech) {
                    const warn = document.createElement('span');
                    warn.className = 'ctx-warn';
                    warn.textContent = '⚠ সতর্কতা: ভেতরে আসল শব্দ থাকতে পারে — না শুনে টিক দেবেন না!';
                    ctxBox.appendChild(warn);
                }
                info.appendChild(ctxBox);
            }

            const actions = document.createElement('div');
            actions.className = 'item-actions';

            const playBtn = document.createElement('button');
            playBtn.type = 'button';
            playBtn.className = 'play-btn';
            playBtn.innerHTML = '<i class="fa-solid fa-play"></i> কাটার আগে';
            playBtn.addEventListener('click', () => playSnippet(item.start, item.end, row, 'before'));

            const afterBtn = document.createElement('button');
            afterBtn.type = 'button';
            afterBtn.className = 'play-btn after-btn';
            afterBtn.title = 'মাঝের অংশটুকু বাদ দিয়ে শুনুন কেমন শোনায়';
            afterBtn.innerHTML = '<i class="fa-solid fa-forward-step"></i> কাটার পর';
            afterBtn.addEventListener('click', () => playSnippet(item.start, item.end, row, 'after'));

            actions.append(playBtn, afterBtn);
            row.append(cb, badge, info, actions);
            frag.appendChild(row);
        });

        els.itemsList.replaceChildren(frag);
    }

    function escapeText(str) {
        return String(str).replace(/[&<>"']/g, s => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[s]));
    }

    // Export
    els.exportBtn.addEventListener('click', async () => {
        if (!sessionId) return;
        const cuts = getAllCutItems().map(x => ({ start: x.start, end: x.end }));
        if (!cuts.length) {
            alert('বাদ দেওয়ার জন্য অন্তত একটি গ্যাপ বা অংশ সিলেক্ট করুন।');
            return;
        }

        els.exportBtn.disabled = true;
        els.exportDoneBox.hidden = true;
        els.exportProgressBox.hidden = false;
        els.exportStatus.textContent = 'এক্সপোর্ট শুরু হচ্ছে...';
        els.exportPercent.textContent = '2%';
        els.exportMeter.value = 2;

        try {
            const res = await fetch(`/api/smart-cleaner/export?session=${encodeURIComponent(sessionId)}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    cuts,
                    noiseReduce: els.optNoiseReduce.checked,
                    voiceClarity: els.optVoiceClarity.checked,
                    normalize: els.optNormalize.checked,
                    outputFormat: els.outputFormat.value
                })
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Export failed');

            clearInterval(exportPoller);
            exportPoller = setInterval(pollExportStatus, 700);
        } catch (err) {
            els.exportBtn.disabled = false;
            els.exportProgressBox.hidden = true;
            alert(err.message);
        }
    });

    async function pollExportStatus() {
        if (!sessionId) return;
        try {
            const res = await fetch(`/api/smart-cleaner/export-status?session=${encodeURIComponent(sessionId)}`);
            const data = await res.json();
            els.exportPercent.textContent = `${data.percent || 0}%`;
            els.exportMeter.value = data.percent || 0;
            if (data.message) els.exportStatus.textContent = data.message;

            if (data.status === 'done') {
                clearInterval(exportPoller);
                els.exportProgressBox.hidden = true;
                els.exportDoneBox.hidden = false;
                els.exportBtn.disabled = false;
                const s = data.stats || {};
                els.exportSummaryText.textContent =
                    `মূল ${fmtClock(s.originalDuration)} থেকে ${s.cutsApplied || 0}টি অংশ কেটে নতুন দৈর্ঘ্য হয়েছে ${fmtClock(s.newDuration)}। ফাইল: ${data.filename}`;
                els.downloadLink.href = data.downloadUrl;
                els.downloadLink.download = data.filename || 'cleaned_tutorial.mp4';
            } else if (data.status === 'error' || data.status === 'cancelled') {
                clearInterval(exportPoller);
                els.exportProgressBox.hidden = true;
                els.exportBtn.disabled = false;
                if (data.status === 'error') alert(data.error || 'এক্সপোর্ট ব্যর্থ হয়েছে।');
            }
        } catch (_) {}
    }

    els.exportCancelBtn.addEventListener('click', async () => {
        if (!sessionId) return;
        await fetch(`/api/smart-cleaner/export-cancel?session=${encodeURIComponent(sessionId)}`, { method: 'POST' });
        clearInterval(exportPoller);
        els.exportProgressBox.hidden = true;
        els.exportBtn.disabled = false;
    });

    window.addEventListener('beforeunload', () => {
        if (sessionId) navigator.sendBeacon(`/api/smart-cleaner/cancel?session=${encodeURIComponent(sessionId)}`);
    });
})();
