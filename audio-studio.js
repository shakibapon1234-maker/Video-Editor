(() => {
  const $ = id => document.getElementById(id);
  const els = ['file','dropzone','editor','player','fileName','duration','change','start','end','startOut','endOut','volume','volumeOut','rangeMute','rangeMuteBox','render','progress','status','percent','meter','download','output','videoOption'].reduce((o,id)=>(o[id]=$(id),o),{});
  let file, duration = 0, sessionId, objectUrl, poller;
  const fmt = n => { n = Math.max(0, Number(n) || 0); return `${Math.floor(n / 60)}:${String(Math.floor(n % 60)).padStart(2,'0')}`; };
  const setDuration = () => { els.duration.textContent = fmt(duration); ['start','end','muteFrom','muteTo','pauseAt'].forEach(id => { $(id).max = duration; }); els.end.value = duration; updateTrim(); };
  const updateTrim = () => { if (+els.start.value >= +els.end.value) els.end.value = Math.min(duration, +els.start.value + .01); els.startOut.textContent=fmt(els.start.value); els.endOut.textContent=fmt(els.end.value); };
  const upload = async () => {
    const init = await fetch('/api/audio-studio/init',{method:'POST'}).then(r=>r.json()); sessionId=init.sessionId;
    const response=await fetch(`/api/audio-studio/upload?session=${encodeURIComponent(sessionId)}&filename=${encodeURIComponent(file.name)}`,{method:'POST',body:file});
    if(!response.ok) throw new Error((await response.json()).error || 'Upload failed');
  };
  async function selectFile(next) {
    if (!next) return; file=next; els.fileName.textContent=file.name; els.editor.hidden=false; els.download.hidden=true;
    if(objectUrl) URL.revokeObjectURL(objectUrl); objectUrl=URL.createObjectURL(file); els.player.src=objectUrl;
    els.videoOption.hidden=!file.type.startsWith('video/'); if(!file.type.startsWith('video/')&&els.output.value==='video') els.output.value='mp3';
    els.status.textContent='ফাইল প্রস্তুত হচ্ছে…';
    try { await upload(); } catch(err) { alert(`ফাইল আপলোড করা যায়নি: ${err.message}`); }
  }
  els.dropzone.addEventListener('click',()=>els.file.click()); els.change.addEventListener('click',()=>els.file.click()); els.file.addEventListener('change',e=>selectFile(e.target.files[0]));
  ['dragenter','dragover'].forEach(t=>els.dropzone.addEventListener(t,e=>{e.preventDefault();els.dropzone.classList.add('over')})); ['dragleave','drop'].forEach(t=>els.dropzone.addEventListener(t,e=>{e.preventDefault();els.dropzone.classList.remove('over')})); els.dropzone.addEventListener('drop',e=>selectFile(e.dataTransfer.files[0]));
  els.player.addEventListener('loadedmetadata',()=>{duration=els.player.duration;setDuration()}); els.start.addEventListener('input',updateTrim);els.end.addEventListener('input',updateTrim);els.volume.addEventListener('input',()=>els.volumeOut.textContent=`${els.volume.value}%`); els.rangeMute.addEventListener('change',()=>els.rangeMuteBox.hidden=!els.rangeMute.checked);
  const payload = () => ({ durationSec:duration,trimStart:+els.start.value,trimEnd:+els.end.value,fadeIn:+$('fadeIn').value,fadeOut:+$('fadeOut').value,pauseAt:+$('pauseAt').value,pauseFor:+$('pauseFor').value,mute:$('mute').checked,volume:+els.volume.value/100,speed:+$('speed').value,rangeMute:els.rangeMute.checked,muteFrom:+$('muteFrom').value,muteTo:+$('muteTo').value,noiseReduce:$('noiseReduce').checked,noiseAmount:+$('noiseAmount').value,noiseFloor:+$('noiseFloor').value,voiceGate:$('voiceGate').checked,gateDb:+$('gateDb').value,eq:$('eq').value,normalize:$('normalize').checked,mono:$('mono').checked,output:els.output.value });
  async function watch(){ const data=await fetch(`/api/audio-studio/status?session=${encodeURIComponent(sessionId)}`).then(r=>r.json()); els.percent.textContent=`${data.percent||0}%`;els.meter.value=data.percent||0;if(data.status==='done'){clearInterval(poller);els.status.textContent='সম্পন্ন হয়েছে';els.render.disabled=false;els.download.href=data.downloadUrl;els.download.download=data.filename;els.download.hidden=false}else if(data.status==='error'){clearInterval(poller);els.render.disabled=false;els.status.textContent=data.error||'সমস্যা হয়েছে';alert(els.status.textContent)} }
  els.render.addEventListener('click',async()=>{if(!file||!sessionId)return;els.render.disabled=true;els.download.hidden=true;els.progress.hidden=false;els.status.textContent='FFmpeg দিয়ে প্রসেসিং হচ্ছে…';els.meter.value=0;try{const r=await fetch(`/api/audio-studio/render?session=${encodeURIComponent(sessionId)}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload())});if(!r.ok)throw new Error((await r.json()).error);clearInterval(poller);poller=setInterval(watch,700);watch()}catch(err){els.render.disabled=false;els.status.textContent=err.message;alert(err.message)}});
  window.addEventListener('beforeunload',()=>{if(sessionId)navigator.sendBeacon(`/api/audio-studio/cancel?session=${encodeURIComponent(sessionId)}`)});
})();
