(() => {
    'use strict';

    const $ = id => document.getElementById(id);
    const els = {
        serverNotice: $('serverNotice'),
        openServerBtn: $('openServerBtn'),
        dropzone: $('dropzone'),
        fileInput: $('videoFile'),
        selectedFile: $('selectedFile'),
        fileName: $('fileName'),
        fileSize: $('fileSize'),
        clearFile: $('clearFile'),
        interval: $('intervalSeconds'),
        engine: $('transcriptionEngine'),
        language: $('transcriptionLanguage'),
        analyze: $('analyzeButton'),
        progressPanel: $('progressPanel'),
        progressMessage: $('progressMessage'),
        uploadPercent: $('uploadPercent'),
        progressBar: $('progressBar'),
        progressDetail: $('progressDetail'),
        error: $('errorMessage'),
        results: $('results'),
        resultSummary: $('resultSummary'),
        resultWarning: $('resultWarning'),
        warningText: $('warningText'),
        downloadPackage: $('downloadPackage'),
        transcript: $('transcriptText'),
        downloadTranscript: $('downloadTranscript'),
        downloadSubtitles: $('downloadSubtitles'),
        frameCount: $('frameCount'),
        screenshotGrid: $('screenshotGrid')
    };

    // Google Speech is the reliable default for Bengali tutorial narration.
    // Offline Whisper remains available when keeping audio on this computer is
    // more important than transcription accuracy.
    if (els.engine) els.engine.value = 'google';

    let selectedFile = null;
    let uploadRequest = null;
    let activeSessionId = '';
    let transcriptionText = '';
    let subtitlesText = '';

    if (location.protocol === 'file:') {
        els.serverNotice.hidden = false;
        els.openServerBtn.addEventListener('click', () => {
            location.href = 'http://localhost:4000/video-analysis.html';
        });
    }

    function formatTime(seconds) {
        const time = Math.max(0, Number(seconds) || 0);
        const hours = Math.floor(time / 3600);
        const minutes = Math.floor((time % 3600) / 60);
        const wholeSeconds = Math.floor(time % 60);
        return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(wholeSeconds).padStart(2, '0')}`;
    }

    function formatDuration(seconds) {
        const total = Math.max(0, Math.round(Number(seconds) || 0));
        const hours = Math.floor(total / 3600);
        const minutes = Math.floor((total % 3600) / 60);
        const remainder = total % 60;
        if (hours) return `${hours} ঘণ্টা ${minutes} মিনিট ${remainder} সেকেন্ড`;
        if (minutes) return `${minutes} মিনিট ${remainder} সেকেন্ড`;
        return `${remainder} সেকেন্ড`;
    }

    function formatSize(bytes) {
        const mb = bytes / (1024 * 1024);
        return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
    }

    function setError(message) {
        els.error.textContent = message;
        els.error.hidden = !message;
    }

    function setBusy(busy) {
        els.clearFile.disabled = busy;
        els.interval.disabled = busy;
        els.engine.disabled = busy;
        els.language.disabled = busy;
    }

    function resetResults() {
        els.results.hidden = true;
        els.screenshotGrid.replaceChildren();
        els.transcript.value = '';
        transcriptionText = '';
        subtitlesText = '';
        els.downloadTranscript.disabled = true;
        els.downloadSubtitles.disabled = true;
        els.resultWarning.hidden = true;
        setError('');
    }

    function selectFile(file) {
        if (!file) return;
        const supported = /\.(mp4|m4v|mov|mkv|webm|avi|flv|mpeg|mpg)$/i.test(file.name);
        if (!supported) {
            setError('সমর্থিত ভিডিও ফাইল নির্বাচন করুন: MP4, MOV, MKV, WEBM, AVI, FLV।');
            return;
        }
        if (file.size > 2 * 1024 * 1024 * 1024) {
            setError('ভিডিও ফাইল ২ GB-এর বেশি হতে পারবে না।');
            return;
        }
        selectedFile = file;
        els.fileName.textContent = file.name;
        els.fileSize.textContent = formatSize(file.size);
        els.selectedFile.hidden = false;
        els.dropzone.hidden = true;
        els.analyze.disabled = false;
        resetResults();
    }

    function clearSelectedFile() {
        selectedFile = null;
        activeSessionId = '';
        els.fileInput.value = '';
        els.selectedFile.hidden = true;
        els.dropzone.hidden = false;
        els.analyze.disabled = true;
        els.progressPanel.hidden = true;
        resetResults();
    }

    els.fileInput.addEventListener('change', () => selectFile(els.fileInput.files[0]));
    els.clearFile.addEventListener('click', clearSelectedFile);

    ['dragenter', 'dragover'].forEach(eventName => {
        els.dropzone.addEventListener(eventName, event => {
            event.preventDefault();
            els.dropzone.classList.add('over');
        });
    });
    ['dragleave', 'drop'].forEach(eventName => {
        els.dropzone.addEventListener(eventName, event => {
            event.preventDefault();
            els.dropzone.classList.remove('over');
        });
    });
    els.dropzone.addEventListener('drop', event => {
        const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
        selectFile(file);
    });

    function parseSrt(srt) {
        return String(srt || '').replace(/\r/g, '').split(/\n\s*\n/)
            .map(block => {
                const lines = block.split('\n').map(line => line.trim()).filter(Boolean);
                const timeLine = lines.find(line => line.includes('-->'));
                if (!timeLine) return null;
                const match = /([\d:,.]+)\s*-->\s*([\d:,.]+)/.exec(timeLine);
                if (!match) return null;
                const toSeconds = value => {
                    const parts = value.replace(',', '.').split(':').map(Number);
                    return parts.length === 3
                        ? parts[0] * 3600 + parts[1] * 60 + parts[2]
                        : parts[0] * 60 + parts[1];
                };
                const timeIndex = lines.indexOf(timeLine);
                return {
                    start: toSeconds(match[1]),
                    end: toSeconds(match[2]),
                    text: lines.slice(timeIndex + 1).join(' ')
                };
            })
            .filter(cue => cue && cue.text);
    }

    function downloadText(filename, text, mimeType) {
        const blob = new Blob([text], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    function renderResults(data) {
        const interval = Number(els.interval.value);
        const cues = parseSrt(data.subtitles);
        transcriptionText = data.transcript || '';
        subtitlesText = data.subtitles || '';
        els.transcript.value = transcriptionText;
        els.downloadTranscript.disabled = !transcriptionText;
        els.downloadSubtitles.disabled = !subtitlesText;
        els.resultSummary.textContent =
            `${selectedFile ? selectedFile.name : ''} · ${formatDuration(data.duration)} · প্রতি ${interval} সেকেন্ডে ${data.frames.length}টি screenshot`;
        els.downloadPackage.href = data.downloadUrl;
        els.downloadPackage.download = '';
        els.frameCount.textContent = `${data.frames.length}টি ছবি`;

        if (data.warning) {
            els.warningText.textContent = data.warning;
            els.resultWarning.hidden = false;
        } else {
            els.resultWarning.hidden = true;
        }

        const fragment = document.createDocumentFragment();
        for (const frame of data.frames) {
            const endTime = Math.min(data.duration, frame.timeSec + interval);
            const relatedText = cues
                .filter(cue => cue.start < endTime && cue.end > frame.timeSec)
                .map(cue => cue.text)
                .join('\n');

            const card = document.createElement('article');
            card.className = 'frame-card';
            const imageLink = document.createElement('a');
            imageLink.href = frame.url;
            imageLink.target = '_blank';
            imageLink.rel = 'noopener';
            const image = document.createElement('img');
            image.src = frame.url;
            image.alt = `ভিডিওর ${formatTime(frame.timeSec)} সময়ের screenshot`;
            image.loading = 'lazy';
            imageLink.appendChild(image);

            const body = document.createElement('div');
            body.className = 'frame-body';
            const head = document.createElement('div');
            head.className = 'frame-head';
            const time = document.createElement('span');
            time.className = 'frame-time';
            time.textContent = formatTime(frame.timeSec);
            const download = document.createElement('a');
            download.className = 'frame-download';
            download.href = frame.url;
            download.download = frame.name;
            download.innerHTML = '<i class="fa-solid fa-download"></i> ছবি ডাউনলোড';
            head.append(time, download);

            const caption = document.createElement('p');
            caption.className = 'frame-text';
            if (relatedText) {
                caption.textContent = relatedText;
            } else {
                caption.classList.add('empty-text');
                caption.textContent = transcriptionText
                    ? 'এই সময়সীমায় নির্দিষ্ট বক্তব্যের timestamp নেই।'
                    : 'এই সময়সীমায় কোনো বক্তব্য শনাক্ত হয়নি।';
            }
            body.append(head, caption);
            card.append(imageLink, body);
            fragment.appendChild(card);
        }
        els.screenshotGrid.replaceChildren(fragment);
        els.results.hidden = false;
        els.progressPanel.hidden = true;
        els.analyze.disabled = false;
        setBusy(false);
        els.results.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    async function pollSession(sessionId) {
        let failures = 0;
        while (activeSessionId === sessionId) {
            try {
                const response = await fetch(`/api/video-analysis/${encodeURIComponent(sessionId)}`);
                const data = await response.json();
                if (!response.ok) throw new Error(data.error || 'অগ্রগতি পাওয়া যায়নি।');
                failures = 0;
                if (data.status === 'error') throw new Error(data.error || 'ভিডিও বিশ্লেষণ ব্যর্থ হয়েছে।');
                if (data.status === 'done') {
                    renderResults(data);
                    return;
                }
                els.progressMessage.textContent = data.stage || 'ভিডিও বিশ্লেষণ চলছে…';
                els.progressDetail.textContent = data.duration
                    ? `ভিডিও ${formatDuration(data.duration)}; screenshot ও কথার transcript পাশাপাশি চলছে।`
                    : 'বড় ভিডিওতে বিশ্লেষণ শেষ হতে সময় লাগতে পারে।';
                await new Promise(resolve => setTimeout(resolve, 1800));
            } catch (error) {
                if (activeSessionId !== sessionId) return;
                failures++;
                if (failures >= 3 || error.message !== 'Failed to fetch') {
                    setError(error.message || 'সার্ভারের সাথে যোগাযোগ করা যায়নি।');
                    els.analyze.disabled = false;
                    els.progressPanel.hidden = true;
                    setBusy(false);
                    return;
                }
                await new Promise(resolve => setTimeout(resolve, 1800));
            }
        }
    }

    function startUpload() {
        if (!selectedFile) return;
        const interval = Number(els.interval.value);
        if (!Number.isInteger(interval) || interval < 5 || interval > 3600) {
            setError('Screenshot interval ৫ থেকে ৩৬০০ সেকেন্ডের মধ্যে দিন।');
            return;
        }
        if (els.engine.value === 'google' && els.language.value === 'auto') {
            setError('Google Speech-এর জন্য বাংলা বা English বেছে নিন; auto ভাষা শনাক্ত করতে Offline Whisper ব্যবহার করুন।');
            return;
        }

        resetResults();
        els.analyze.disabled = true;
        setBusy(true);
        els.progressPanel.hidden = false;
        els.progressBar.classList.remove('processing');
        els.progressBar.style.width = '0%';
        els.uploadPercent.textContent = '0%';
        els.progressMessage.textContent = 'ভিডিও আপলোড হচ্ছে…';
        els.progressDetail.textContent = 'আপলোড শেষে screenshot ও বক্তব্য শনাক্তকরণ একসাথে শুরু হবে।';
        setError('');

        const query = new URLSearchParams({
            filename: selectedFile.name,
            intervalSeconds: String(interval),
            engine: els.engine.value,
            language: els.language.value
        });
        uploadRequest = new XMLHttpRequest();
        uploadRequest.open('POST', `/api/video-analysis?${query.toString()}`);
        uploadRequest.setRequestHeader('Content-Type', 'application/octet-stream');
        uploadRequest.upload.addEventListener('progress', event => {
            if (!event.lengthComputable) return;
            const percent = Math.min(100, Math.round(event.loaded / event.total * 100));
            els.progressBar.style.width = `${percent}%`;
            els.uploadPercent.textContent = `${percent}%`;
        });
        uploadRequest.addEventListener('load', () => {
            let data;
            try { data = JSON.parse(uploadRequest.responseText); }
            catch { data = { error: 'সার্ভার থেকে সঠিক উত্তর পাওয়া যায়নি।' }; }
            if (uploadRequest.status !== 202 || !data.sessionId) {
                setError(data.error || 'ভিডিও আপলোড করা যায়নি।');
                els.progressPanel.hidden = true;
                els.analyze.disabled = false;
                setBusy(false);
                return;
            }
            activeSessionId = data.sessionId;
            els.progressBar.classList.add('processing');
            els.progressBar.style.width = '';
            els.uploadPercent.textContent = '';
            els.progressMessage.textContent = 'ভিডিও বিশ্লেষণ চলছে…';
            pollSession(activeSessionId);
        });
        uploadRequest.addEventListener('error', () => {
            setError('ভিডিও আপলোড ব্যর্থ হয়েছে। সার্ভার চালু আছে কিনা দেখুন।');
            els.progressPanel.hidden = true;
            els.analyze.disabled = false;
            setBusy(false);
        });
        uploadRequest.addEventListener('abort', () => {
            els.progressPanel.hidden = true;
            els.analyze.disabled = false;
            setBusy(false);
        });
        uploadRequest.send(selectedFile);
    }

    els.analyze.addEventListener('click', startUpload);
    els.downloadTranscript.addEventListener('click', () => {
        if (!transcriptionText) return;
        const baseName = (selectedFile ? selectedFile.name : 'video').replace(/\.[^/.]+$/, '');
        downloadText(`${baseName}_transcript.txt`, transcriptionText, 'text/plain;charset=utf-8');
    });
    els.downloadSubtitles.addEventListener('click', () => {
        if (!subtitlesText) return;
        const baseName = (selectedFile ? selectedFile.name : 'video').replace(/\.[^/.]+$/, '');
        downloadText(`${baseName}_subtitles.srt`, subtitlesText, 'text/plain;charset=utf-8');
    });
})();
