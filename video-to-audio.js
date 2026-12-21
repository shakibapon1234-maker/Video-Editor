(function () {
  'use strict';

  var fileInput = document.getElementById('videoFile');
  var dropzone = document.getElementById('dropzone');
  var selectedFile = document.getElementById('selectedFile');
  var fileName = document.getElementById('fileName');
  var clearFile = document.getElementById('clearFile');
  var settings = document.getElementById('settings');
  var format = document.getElementById('format');
  var convertBtn = document.getElementById('convertBtn');
  var progress = document.getElementById('progress');
  var status = document.getElementById('status');
  var percent = document.getElementById('percent');
  var barFill = document.getElementById('barFill');
  var success = document.getElementById('success');
  var successText = document.getElementById('successText');
  var download = document.getElementById('download');
  var currentFile = null;
  var downloadUrl = null;
  var lamePromise = null;

  function setProgress(value, message) {
    percent.textContent = value + '%';
    barFill.style.width = value + '%';
    status.textContent = message;
  }

  function selectFile(file) {
    if (!file || !file.type.match(/^video\//)) {
      alert('দয়া করে একটি ভিডিও ফাইল নির্বাচন করুন।');
      return;
    }
    currentFile = file;
    fileName.textContent = file.name;
    selectedFile.hidden = false;
    settings.hidden = false;
    progress.hidden = true;
    success.hidden = true;
    if (downloadUrl) URL.revokeObjectURL(downloadUrl);
    downloadUrl = null;
  }

  function loadLame() {
    if (window.lamejs) return Promise.resolve(true);
    if (lamePromise) return lamePromise;
    lamePromise = new Promise(function (resolve) {
      var script = document.createElement('script');
      script.src = 'https://cdnjs.cloudflare.com/ajax/libs/lamejs/1.2.1/lame.min.js';
      script.onload = function () { resolve(!!window.lamejs); };
      script.onerror = function () { resolve(false); };
      document.head.appendChild(script);
    });
    return lamePromise;
  }

  function floatTo16(floatArray) {
    var out = new Int16Array(floatArray.length);
    for (var i = 0; i < floatArray.length; i++) {
      var value = Math.max(-1, Math.min(1, floatArray[i]));
      out[i] = value < 0 ? value * 0x8000 : value * 0x7fff;
    }
    return out;
  }

  function wavBlob(buffer) {
    var channels = buffer.numberOfChannels;
    var sampleRate = buffer.sampleRate;
    var frameCount = buffer.length;
    var blockAlign = channels * 2;
    var dataSize = frameCount * blockAlign;
    var array = new ArrayBuffer(44 + dataSize);
    var view = new DataView(array);

    function write(offset, text) {
      for (var i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
    }

    write(0, 'RIFF');
    view.setUint32(4, 36 + dataSize, true);
    write(8, 'WAVE');
    write(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * blockAlign, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, 16, true);
    write(36, 'data');
    view.setUint32(40, dataSize, true);

    var channelData = [];
    for (var ch = 0; ch < channels; ch++) channelData.push(buffer.getChannelData(ch));
    var offset = 44;
    for (var frame = 0; frame < frameCount; frame++) {
      for (var channel = 0; channel < channels; channel++) {
        var value = Math.max(-1, Math.min(1, channelData[channel][frame]));
        view.setInt16(offset, value < 0 ? value * 0x8000 : value * 0x7fff, true);
        offset += 2;
      }
    }
    return new Blob([view], { type: 'audio/wav' });
  }

  async function mp3Blob(buffer) {
    var channels = Math.min(2, buffer.numberOfChannels);
    var encoder = new window.lamejs.Mp3Encoder(channels, buffer.sampleRate, 128);
    var left = floatTo16(buffer.getChannelData(0));
    var right = channels > 1 ? floatTo16(buffer.getChannelData(1)) : null;
    var chunks = [];
    var blockSize = 1152;
    var total = Math.ceil(left.length / blockSize) || 1;

    for (var i = 0, block = 0; i < left.length; i += blockSize, block++) {
      var leftChunk = left.subarray(i, i + blockSize);
      var encoded = right
        ? encoder.encodeBuffer(leftChunk, right.subarray(i, i + blockSize))
        : encoder.encodeBuffer(leftChunk);
      if (encoded.length) chunks.push(new Int8Array(encoded));
      if (block % 200 === 0) {
        setProgress(50 + Math.round(block / total * 45), 'MP3 এনকোড হচ্ছে…');
        await new Promise(function (resolve) { setTimeout(resolve, 0); });
      }
    }
    var finalChunk = encoder.flush();
    if (finalChunk.length) chunks.push(new Int8Array(finalChunk));
    return new Blob(chunks, { type: 'audio/mpeg' });
  }

  async function convert() {
    if (!currentFile) return;
    convertBtn.disabled = true;
    format.disabled = true;
    progress.hidden = false;
    success.hidden = true;
    setProgress(5, 'ভিডিও ফাইল পড়া হচ্ছে…');

    var context = null;
    try {
      var arrayBuffer = await currentFile.arrayBuffer();
      setProgress(20, 'অডিও ডিকোড হচ্ছে…');
      var AudioContextClass = window.AudioContext || window.webkitAudioContext;
      context = new AudioContextClass();
      var audioBuffer = await context.decodeAudioData(arrayBuffer);

      var outputBlob;
      var extension;
      if (format.value === 'mp3') {
        setProgress(45, 'MP3 encoder লোড হচ্ছে…');
        var ready = await loadLame();
        if (!ready) throw new Error('MP3_UNAVAILABLE');
        outputBlob = await mp3Blob(audioBuffer);
        extension = 'mp3';
      } else {
        setProgress(70, 'WAV ফাইল তৈরি হচ্ছে…');
        outputBlob = wavBlob(audioBuffer);
        extension = 'wav';
      }

      setProgress(100, 'সম্পন্ন!');
      if (downloadUrl) URL.revokeObjectURL(downloadUrl);
      downloadUrl = URL.createObjectURL(outputBlob);
      var baseName = currentFile.name.replace(/\.[^/.]+$/, '') || currentFile.name;
      download.href = downloadUrl;
      download.download = baseName + '.' + extension;
      successText.textContent = baseName + '.' + extension + ' প্রস্তুত।';
      setTimeout(function () {
        progress.hidden = true;
        success.hidden = false;
      }, 250);
    } catch (error) {
      progress.hidden = true;
      if (error && error.message === 'MP3_UNAVAILABLE') {
        alert('MP3 encoder লোড করা যায়নি। WAV বেছে আবার চেষ্টা করুন।');
        format.value = 'wav';
      } else {
        alert('ভিডিওর অডিও ডিকোড করা যায়নি। ভিডিওতে অডিও ট্র্যাক আছে কিনা বা ফরম্যাটটি ব্রাউজারে সাপোর্ট করে কিনা চেক করুন।');
      }
    } finally {
      convertBtn.disabled = false;
      format.disabled = false;
      if (context) {
        try { context.close(); } catch (_) {}
      }
    }
  }

  dropzone.addEventListener('click', function () { fileInput.click(); });
  fileInput.addEventListener('change', function () {
    selectFile(fileInput.files && fileInput.files[0]);
    fileInput.value = '';
  });
  dropzone.addEventListener('dragover', function (event) {
    event.preventDefault();
    dropzone.classList.add('drag-over');
  });
  dropzone.addEventListener('dragleave', function () { dropzone.classList.remove('drag-over'); });
  dropzone.addEventListener('drop', function (event) {
    event.preventDefault();
    dropzone.classList.remove('drag-over');
    selectFile(event.dataTransfer.files && event.dataTransfer.files[0]);
  });
  clearFile.addEventListener('click', function () {
    currentFile = null;
    selectedFile.hidden = true;
    settings.hidden = true;
    success.hidden = true;
  });
  convertBtn.addEventListener('click', convert);
})();
