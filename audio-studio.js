(() => {
  const $ = id => document.getElementById(id);
  const els = ['file','dropzone','editor','player','fileName','duration','fileState','change','start','end','startOut','endOut','setStart','setEnd','previewTrim','resetTrim','volume','volumeOut','rangeMute','rangeMuteBox','render','progress','status','percent','meter','download','output','videoOption','removeVideoAudioLabel','removeVideoAudio','serverNotice','openStudioServer','musicPick','musicFile','musicInfo','musicName','removeMusic','musicControls','musicVolume','musicVolumeOut','musicStart','musicFadeIn','musicFadeOut','musicLoop','musicDuck'].reduce((o,id)=>(o[id]=$(id),o),{});
  let file, musicFiles = [], duration = 0, sessionId, objectUrl, poller, previewTrimEnd = null;
  const fmt = n => { n = Math.max(0, Number(n) || 0); return `${Math.floor(n / 60)}:${String(Math.floor(n % 60)).padStart(2,'0')}`; };
  const setFileState = (message, kind = '') => { els.fileState.textContent = message; els.fileState.className = `file-state ${kind}`.trim(); };
  const setDuration = () => { els.duration.textContent = fmt(duration); ['start','end','muteFrom','muteTo','pauseAt'].forEach(id => { $(id).max = duration; }); els.end.value = duration; updateTrim(); };
  const updateTrim = () => { if (+els.start.value >= +els.end.value) els.end.value = Math.min(duration, +els.start.value + .01); els.startOut.textContent=fmt(els.start.value); els.endOut.textContent=fmt(els.end.value); };
  const upload = async () => {
    if (location.protocol === 'file:') throw new Error('এই পেজটি file:// থেকে খোলা হয়েছে। প্রসেস ও export-এর জন্য Video Editor চালু করে http://localhost:4000/audio-studio.html খুলুন।');
    const init = await fetch('/api/audio-studio/init',{method:'POST'}).then(r=>r.json()); sessionId=init.sessionId;
    const response=await fetch(`/api/audio-studio/upload?session=${encodeURIComponent(sessionId)}&filename=${encodeURIComponent(file.name)}`,{method:'POST',body:file});
    if(!response.ok) throw new Error((await response.json()).error || 'Upload failed');
  };
  const uploadMusic = async () => {
    if (!musicFiles.length || !sessionId) return;
    for (let i=0;i<musicFiles.length;i++) { const f=musicFiles[i]; const response = await fetch(`/api/audio-studio/upload-music?session=${encodeURIComponent(sessionId)}&index=${i}&filename=${encodeURIComponent(f.name)}`, { method:'POST', body:f }); if(!response.ok) throw new Error((await response.json()).error || 'Music upload failed'); }
  };
  async function selectFile(next) {
    if (!next) return; file=next; sessionId=null; els.fileName.textContent=file.name; els.editor.hidden=false; els.dropzone.hidden=true; els.download.hidden=true; els.render.disabled=true;
    if(objectUrl) URL.revokeObjectURL(objectUrl); objectUrl=URL.createObjectURL(file); els.player.src=objectUrl;
    const isVideo=file.type.startsWith('video/'); els.videoOption.hidden=!isVideo; els.removeVideoAudioLabel.hidden=!isVideo; if(!isVideo&&els.output.value==='video') els.output.value='mp3';
    els.status.textContent='ফাইল প্রস্তুত হচ্ছে…'; setFileState('প্রসেসিংয়ের জন্য আপলোড হচ্ছে…');
    try { await upload(); if(musicFiles.length) await uploadMusic(); setFileState('✓ ফাইল লোড হয়েছে — এখন সব পরিবর্তন একসাথে করুন', 'ready'); els.render.disabled=false; }
    catch(err) { setFileState('⚠ শুধু preview প্রস্তুত — export engine সংযুক্ত হয়নি', 'error'); els.status.textContent=err.message; }
  }
  els.dropzone.addEventListener('click',()=>els.file.click()); els.change.addEventListener('click',()=>{els.dropzone.hidden=false;els.file.click()}); els.file.addEventListener('change',e=>selectFile(e.target.files[0]));
  ['dragenter','dragover'].forEach(t=>els.dropzone.addEventListener(t,e=>{e.preventDefault();els.dropzone.classList.add('over')})); ['dragleave','drop'].forEach(t=>els.dropzone.addEventListener(t,e=>{e.preventDefault();els.dropzone.classList.remove('over')})); els.dropzone.addEventListener('drop',e=>selectFile(e.dataTransfer.files[0]));
  els.player.addEventListener('loadedmetadata',()=>{duration=els.player.duration;setDuration()});
  els.player.addEventListener('timeupdate',()=>{ if(previewTrimEnd !== null && els.player.currentTime >= previewTrimEnd){ els.player.pause(); previewTrimEnd=null; } });
  els.start.addEventListener('input',updateTrim);els.end.addEventListener('input',updateTrim);els.volume.addEventListener('input',()=>els.volumeOut.textContent=`${els.volume.value}%`); els.rangeMute.addEventListener('change',()=>els.rangeMuteBox.hidden=!els.rangeMute.checked);
  els.setStart.addEventListener('click',()=>{ els.start.value=Math.min(Math.max(0,els.player.currentTime),Math.max(0,duration-.01)); updateTrim(); });
  els.setEnd.addEventListener('click',()=>{ els.end.value=Math.max(.01,Math.min(duration,els.player.currentTime)); updateTrim(); });
  els.resetTrim.addEventListener('click',()=>{ els.start.value=0;els.end.value=duration;updateTrim(); });
  els.previewTrim.addEventListener('click',()=>{ updateTrim(); previewTrimEnd=+els.end.value; els.player.currentTime=+els.start.value; els.player.play().catch(()=>{}); });
  els.musicPick.addEventListener('click',()=>els.musicFile.click());
  els.musicFile.addEventListener('change',async e=>{if(!e.target.files.length)return;musicFiles=[...musicFiles,...Array.from(e.target.files)].slice(0,8);els.musicName.textContent=`${musicFiles.length}টি অডিও ট্র্যাক যোগ হয়েছে`;els.musicInfo.hidden=false;els.musicControls.hidden=false;try{await uploadMusic();setFileState('✓ মূল অডিও ও background track প্রস্তুত','ready')}catch(err){setFileState(`⚠ মিউজিক upload হয়নি: ${err.message}`,'error')}});
  els.removeMusic.addEventListener('click',()=>{musicFiles=[];els.musicFile.value='';els.musicInfo.hidden=true;els.musicControls.hidden=true;});
  els.musicVolume.addEventListener('input',()=>els.musicVolumeOut.textContent=`${els.musicVolume.value}%`);
  const payload = () => ({ durationSec:duration,trimStart:+els.start.value,trimEnd:+els.end.value,fadeIn:+$('fadeIn').value,fadeOut:+$('fadeOut').value,pauseAt:+$('pauseAt').value,pauseFor:+$('pauseFor').value,mute:$('mute').checked,volume:+els.volume.value/100,speed:+$('speed').value,rangeMute:els.rangeMute.checked,muteFrom:+$('muteFrom').value,muteTo:+$('muteTo').value,noiseReduce:$('noiseReduce').checked,noiseAmount:+$('noiseAmount').value,noiseFloor:+$('noiseFloor').value,voiceGate:$('voiceGate').checked,gateDb:+$('gateDb').value,eq:$('eq').value,normalize:$('normalize').checked,mono:$('mono').checked,hasMusic:musicFiles.length>0,musicCount:musicFiles.length,musicVolume:+els.musicVolume.value/100,musicStart:+els.musicStart.value,musicFadeIn:+els.musicFadeIn.value,musicFadeOut:+els.musicFadeOut.value,musicLoop:els.musicLoop.checked,musicDuck:els.musicDuck.checked,removeVideoAudio:els.removeVideoAudio.checked,output:els.output.value });
  async function watch(){ const data=await fetch(`/api/audio-studio/status?session=${encodeURIComponent(sessionId)}`).then(r=>r.json()); els.percent.textContent=`${data.percent||0}%`;els.meter.value=data.percent||0;if(data.status==='done'){clearInterval(poller);els.status.textContent='সম্পন্ন হয়েছে';els.render.disabled=false;els.download.href=data.downloadUrl;els.download.download=data.filename;els.download.hidden=false}else if(data.status==='error'){clearInterval(poller);els.render.disabled=false;els.status.textContent=data.error||'সমস্যা হয়েছে';alert(els.status.textContent)} }
  els.render.addEventListener('click',async()=>{if(!file||!sessionId){setFileState('⚠ Export-এর আগে file processing engine-এ load হতে হবে', 'error');return;}els.render.disabled=true;els.download.hidden=true;els.progress.hidden=false;els.status.textContent='FFmpeg দিয়ে প্রসেসিং হচ্ছে…';els.meter.value=0;try{const r=await fetch(`/api/audio-studio/render?session=${encodeURIComponent(sessionId)}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload())});if(!r.ok)throw new Error((await r.json()).error);clearInterval(poller);poller=setInterval(watch,700);watch()}catch(err){els.render.disabled=false;els.status.textContent=err.message;setFileState(`⚠ ${err.message}`, 'error')}});
  if (location.protocol === 'file:') { els.serverNotice.hidden=false; els.openStudioServer.addEventListener('click',()=>{ location.href='http://localhost:4000/audio-studio.html'; }); }
  window.addEventListener('beforeunload',()=>{if(sessionId)navigator.sendBeacon(`/api/audio-studio/cancel?session=${encodeURIComponent(sessionId)}`)});
})();
