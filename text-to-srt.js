(function () {
  'use strict';

  var sourceText = document.getElementById('sourceText');
  var startTime = document.getElementById('startTime');
  var cueDuration = document.getElementById('cueDuration');
  var cueGap = document.getElementById('cueGap');
  var splitMode = document.getElementById('splitMode');
  var timestampHelp = document.getElementById('timestampHelp');
  var srtOutput = document.getElementById('srtOutput');
  var outputStatus = document.getElementById('outputStatus');
  var lineCount = document.getElementById('lineCount');
  var copyBtn = document.getElementById('copyBtn');
  var downloadBtn = document.getElementById('downloadBtn');

  function parseTime(value) {
    var parts = String(value || '').trim().split(':');
    if (parts.length < 2 || parts.length > 3) return null;
    var seconds = parseFloat(parts.pop().replace(',', '.'));
    var minutes = parseFloat(parts.pop());
    var hours = parts.length ? parseFloat(parts.pop()) : 0;
    if (![hours, minutes, seconds].every(Number.isFinite)) return null;
    if (minutes < 0 || minutes >= 60 || seconds < 0 || seconds >= 60 || hours < 0) return null;
    return hours * 3600 + minutes * 60 + seconds;
  }

  function formatTime(seconds) {
    var safe = Math.max(0, seconds);
    var milliseconds = Math.round((safe - Math.floor(safe)) * 1000);
    var whole = Math.floor(safe);
    if (milliseconds === 1000) {
      whole += 1;
      milliseconds = 0;
    }
    var h = Math.floor(whole / 3600);
    var m = Math.floor((whole % 3600) / 60);
    var s = whole % 60;
    return String(h).padStart(2, '0') + ':' +
      String(m).padStart(2, '0') + ':' +
      String(s).padStart(2, '0') + ',' +
      String(milliseconds).padStart(3, '0');
  }

  function getCues() {
    var raw = sourceText.value.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (splitMode.value === 'timestamp') {
      var timestampCues = [];
      raw.split('\n').forEach(function (line) {
        var match = line.match(/^\s*(?:[\(\[])?(\d{1,3}:\d{2}(?::\d{2}(?:[.,]\d{1,3})?)?)(?:[\)\]])?\s*(?:[-–—]\s*)?(.*)$/);
        if (!match) return;
        var time = parseTime(match[1]);
        var text = match[2].trim();
        if (time !== null && text) timestampCues.push({ text: text, start: time });
      });
      return timestampCues;
    }
    if (splitMode.value === 'paragraph') {
      return raw.split(/\n\s*\n/).map(function (item) {
        return item.split('\n').map(function (line) { return line.trim(); }).filter(Boolean).join(' ');
      }).filter(Boolean);
    }
    return raw.split('\n').map(function (line) { return line.trim(); }).filter(Boolean);
  }

  function updateCount() {
    var count = getCues().length;
    lineCount.textContent = count + 'টি cue';
    timestampHelp.hidden = splitMode.value !== 'timestamp';
  }

  function setStatus(message, type) {
    outputStatus.textContent = message;
    outputStatus.className = type || '';
  }

  function generate() {
    var cues = getCues();
    var start = parseTime(startTime.value);
    var duration = Number(cueDuration.value);
    var gap = Number(cueGap.value);

    if (!cues.length) {
      setStatus('টেক্সট দিন', 'error');
      srtOutput.value = '';
      copyBtn.disabled = true;
      downloadBtn.disabled = true;
      return;
    }
    if (start === null) {
      setStatus('শুরু করার সময় সঠিক নয়', 'error');
      startTime.focus();
      return;
    }
    if (!Number.isFinite(duration) || duration <= 0) {
      setStatus('cue duration 0-এর বেশি দিন', 'error');
      cueDuration.focus();
      return;
    }
    if (!Number.isFinite(gap) || gap < 0) {
      setStatus('gap 0 বা তার বেশি দিন', 'error');
      cueGap.focus();
      return;
    }

    var blocks = [];
    var timestampMode = splitMode.value === 'timestamp';
    var cursor = start;
    cues.forEach(function (cue, index) {
      var text = timestampMode ? cue.text : cue;
      var cueStart = timestampMode ? cue.start : cursor;
      var nextStart = timestampMode && cues[index + 1] ? cues[index + 1].start : null;
      var end;

      if (nextStart !== null) {
        end = Math.max(cueStart, nextStart - gap);
      } else {
        end = cueStart + duration;
      }

      blocks.push((index + 1) + '\n' + formatTime(cueStart) + ' --> ' + formatTime(end) + '\n' + text);
      cursor = end + gap;
    });

    srtOutput.value = blocks.join('\n\n') + '\n';
    copyBtn.disabled = false;
    downloadBtn.disabled = false;
    setStatus(cues.length + 'টি cue তৈরি হয়েছে', 'success');
  }

  function copyOutput() {
    if (!srtOutput.value) return;
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(srtOutput.value).then(function () {
        setStatus('SRT কপি হয়েছে', 'success');
      }).catch(function () {
        fallbackCopy();
      });
    } else {
      fallbackCopy();
    }
  }

  function fallbackCopy() {
    srtOutput.focus();
    srtOutput.select();
    try {
      document.execCommand('copy');
      setStatus('SRT কপি হয়েছে', 'success');
    } catch (_) {
      setStatus('কপি করা যায়নি — ম্যানুয়ালি নির্বাচন করুন', 'error');
    }
  }

  function downloadOutput() {
    if (!srtOutput.value) return;
    var blob = new Blob(['\ufeff' + srtOutput.value], { type: 'application/x-subrip;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = 'subtitles_' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.srt';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  document.getElementById('generateBtn').addEventListener('click', generate);
  document.getElementById('sampleBtn').addEventListener('click', function () {
    sourceText.value = 'স্বাগতম! আজ আমরা ভিডিও এডিটিং শিখব।\nপ্রথমে প্রয়োজনীয় ভিডিও ফাইল যোগ করুন।\nতারপর টাইমলাইন থেকে অংশটি বেছে নিন।\nশেষে এক ক্লিকে ভিডিও এক্সপোর্ট করুন।';
    updateCount();
    sourceText.focus();
  });
  document.getElementById('clearBtn').addEventListener('click', function () {
    sourceText.value = '';
    srtOutput.value = '';
    copyBtn.disabled = true;
    downloadBtn.disabled = true;
    setStatus('এখনো SRT তৈরি হয়নি');
    updateCount();
    sourceText.focus();
  });
  sourceText.addEventListener('input', updateCount);
  splitMode.addEventListener('change', updateCount);
  copyBtn.addEventListener('click', copyOutput);
  downloadBtn.addEventListener('click', downloadOutput);

  updateCount();
})();
