// Audio Processing Engine

// Jungle Pitch Shifter Implementation (Copyright 2012, Google Inc.)
function createFadeBuffer(context, activeTime, fadeTime) {
    const length1 = activeTime * context.sampleRate;
    const length2 = (activeTime - 2 * fadeTime) * context.sampleRate;
    const length = length1 + length2;
    const buffer = context.createBuffer(1, length, context.sampleRate);
    const p = buffer.getChannelData(0);
    const fadeLength = fadeTime * context.sampleRate;
    const fadeIndex1 = fadeLength;
    const fadeIndex2 = length1 - fadeLength;
    
    for (let i = 0; i < length1; ++i) {
        let value;
        if (i < fadeIndex1) {
            value = Math.sqrt(i / fadeLength);
        } else if (i >= fadeIndex2) {
            value = Math.sqrt(1 - (i - fadeIndex2) / fadeLength);
        } else {
            value = 1;
        }
        p[i] = value;
    }
    for (let i = length1; i < length; ++i) {
        p[i] = 0;
    }
    return buffer;
}

function createDelayTimeBuffer(context, activeTime, fadeTime, shiftUp) {
    const length1 = activeTime * context.sampleRate;
    const length2 = (activeTime - 2 * fadeTime) * context.sampleRate;
    const length = length1 + length2;
    const buffer = context.createBuffer(1, length, context.sampleRate);
    const p = buffer.getChannelData(0);

    for (let i = 0; i < length1; ++i) {
        if (shiftUp) {
            p[i] = (length1 - i) / length;
        } else {
            p[i] = i / length1;
        }
    }
    for (let i = length1; i < length; ++i) {
        p[i] = 0;
    }
    return buffer;
}

class Jungle {
    constructor(context) {
        this.context = context;
        this.input = context.createGain();
        this.output = context.createGain();
        
        this.delayTimeValue = 0.100;
        this.fadeTimeValue = 0.035;
        this.bufferTimeValue = 0.085;
        
        const mod1 = context.createBufferSource();
        const mod2 = context.createBufferSource();
        const mod3 = context.createBufferSource();
        const mod4 = context.createBufferSource();
        
        this.shiftDownBuffer = createDelayTimeBuffer(context, this.bufferTimeValue, this.fadeTimeValue, false);
        this.shiftUpBuffer = createDelayTimeBuffer(context, this.bufferTimeValue, this.fadeTimeValue, true);
        
        mod1.buffer = this.shiftDownBuffer;
        mod2.buffer = this.shiftDownBuffer;
        mod3.buffer = this.shiftUpBuffer;
        mod4.buffer = this.shiftUpBuffer;
        
        mod1.loop = true;
        mod2.loop = true;
        mod3.loop = true;
        mod4.loop = true;

        const mod1Gain = context.createGain();
        const mod2Gain = context.createGain();
        const mod3Gain = context.createGain();
        mod3Gain.gain.value = 0;
        const mod4Gain = context.createGain();
        mod4Gain.gain.value = 0;

        mod1.connect(mod1Gain);
        mod2.connect(mod2Gain);
        mod3.connect(mod3Gain);
        mod4.connect(mod4Gain);

        const modGain1 = context.createGain();
        const modGain2 = context.createGain();

        const delay1 = context.createDelay();
        const delay2 = context.createDelay();
        
        mod1Gain.connect(modGain1);
        mod2Gain.connect(modGain2);
        mod3Gain.connect(modGain1);
        mod4Gain.connect(modGain2);
        
        modGain1.connect(delay1.delayTime);
        modGain2.connect(delay2.delayTime);

        const fade1 = context.createBufferSource();
        const fade2 = context.createBufferSource();
        const fadeBuffer = createFadeBuffer(context, this.bufferTimeValue, this.fadeTimeValue);
        fade1.buffer = fadeBuffer;
        fade2.buffer = fadeBuffer;
        fade1.loop = true;
        fade2.loop = true;

        const mix1 = context.createGain();
        const mix2 = context.createGain();
        mix1.gain.value = 0;
        mix2.gain.value = 0;

        fade1.connect(mix1.gain);    
        fade2.connect(mix2.gain);
            
        this.input.connect(delay1);
        this.input.connect(delay2);    
        delay1.connect(mix1);
        delay2.connect(mix2);
        mix1.connect(this.output);
        mix2.connect(this.output);
        
        const t = context.currentTime + 0.050;
        const t2 = t + this.bufferTimeValue - this.fadeTimeValue;
        mod1.start(t);
        mod2.start(t2);
        mod3.start(t);
        mod4.start(t2);
        fade1.start(t);
        fade2.start(t2);

        this.mod1 = mod1;
        this.mod2 = mod2;
        this.mod1Gain = mod1Gain;
        this.mod2Gain = mod2Gain;
        this.mod3Gain = mod3Gain;
        this.mod4Gain = mod4Gain;
        this.modGain1 = modGain1;
        this.modGain2 = modGain2;
        this.fade1 = fade1;
        this.fade2 = fade2;
        this.mix1 = mix1;
        this.mix2 = mix2;
        this.delay1 = delay1;
        this.delay2 = delay2;
        
        this.setDelay(this.delayTimeValue);
    }
    
    setDelay(delayTime) {
        this.modGain1.gain.setTargetAtTime(0.5 * delayTime, 0, 0.010);
        this.modGain2.gain.setTargetAtTime(0.5 * delayTime, 0, 0.010);
    }
    
    setPitchOffset(mult) {
        if (mult > 0) { // pitch up
            this.mod1Gain.gain.setValueAtTime(0, this.context.currentTime);
            this.mod2Gain.gain.setValueAtTime(0, this.context.currentTime);
            this.mod3Gain.gain.setValueAtTime(1, this.context.currentTime);
            this.mod4Gain.gain.setValueAtTime(1, this.context.currentTime);
        } else { // pitch down
            this.mod1Gain.gain.setValueAtTime(1, this.context.currentTime);
            this.mod2Gain.gain.setValueAtTime(1, this.context.currentTime);
            this.mod3Gain.gain.setValueAtTime(0, this.context.currentTime);
            this.mod4Gain.gain.setValueAtTime(0, this.context.currentTime);
        }
        this.setDelay(this.delayTimeValue * Math.abs(mult));
    }
}

class VoiceChangerEffect {
    constructor(context) {
        this.context = context;
        this.input = context.createGain();
        this.output = context.createGain();
        
        // Pitch Shifter Node
        this.pitchShifter = new Jungle(context);
        
        // Equalizer/Filter Nodes
        this.highpass = context.createBiquadFilter();
        this.highpass.type = 'highpass';
        this.highpass.frequency.setValueAtTime(80, context.currentTime);
        
        this.peaking = context.createBiquadFilter();
        this.peaking.type = 'peaking';
        this.peaking.frequency.setValueAtTime(2500, context.currentTime);
        this.peaking.Q.setValueAtTime(1.0, context.currentTime);
        this.peaking.gain.setValueAtTime(0, context.currentTime);

        // Second formant band: shifting pitch alone doesn't move a voice's
        // formants (throat/mouth resonance), which is why a pitched-up male
        // voice can still sound male or robotic. This second peaking filter
        // boosts the higher formant region so female presets read as
        // brighter/female instead of just "higher pitched male".
        this.peaking2 = context.createBiquadFilter();
        this.peaking2.type = 'peaking';
        this.peaking2.frequency.setValueAtTime(2800, context.currentTime);
        this.peaking2.Q.setValueAtTime(1.1, context.currentTime);
        this.peaking2.gain.setValueAtTime(0, context.currentTime);

        this.lowpass = context.createBiquadFilter();
        this.lowpass.type = 'lowpass';
        this.lowpass.frequency.setValueAtTime(15000, context.currentTime);

        // "Desmear" filter: the Jungle pitch shifter is a granular/WSOLA
        // shifter, which always leaves a faint metallic/warble artifact at
        // grain-boundary frequencies -- the artifact gets worse the further
        // the pitch is shifted. Gently rolling off the top end AFTER the
        // shifter (not before) hides most of that grain noise without
        // making the voice sound muffled, because human speech
        // intelligibility lives mostly below ~6-7kHz. Each profile below
        // tunes this based on how far it shifts pitch.
        this.desmear = context.createBiquadFilter();
        this.desmear.type = 'lowpass';
        this.desmear.frequency.setValueAtTime(16000, context.currentTime); // effectively off by default
        this.desmear.Q.setValueAtTime(0.7, context.currentTime);

        // Robotic Modulation Oscillator and Gain
        this.robotOsc = context.createOscillator();
        this.robotOsc.type = 'sawtooth';
        this.robotOsc.frequency.setValueAtTime(55, context.currentTime);
        
        this.robotGain = context.createGain();
        this.robotGain.gain.setValueAtTime(0, context.currentTime);
        
        // Ring modulation node
        this.ringModNode = context.createGain();
        this.ringModNode.gain.setValueAtTime(1.0, context.currentTime);
        
        // Connect robot modulator: Osc -> Gain -> ringModNode.gain
        this.robotOsc.connect(this.robotGain);
        this.robotGain.connect(this.ringModNode.gain);
        this.robotOsc.start();

        // Echo delay line
        this.echoDelay = context.createDelay();
        this.echoDelay.delayTime.setValueAtTime(0.18, context.currentTime);
        
        this.echoFeedback = context.createGain();
        this.echoFeedback.gain.setValueAtTime(0.25, context.currentTime);
        
        // Connect echo feedback loop: Delay -> Feedback -> Delay
        this.echoDelay.connect(this.echoFeedback);
        this.echoFeedback.connect(this.echoDelay);
        
        this.echoGain = context.createGain();
        this.echoGain.gain.setValueAtTime(0, context.currentTime);
        
        // Connect Graph:
        // input -> highpass -> peaking -> peaking2 -> lowpass -> pitchShifter -> desmear -> ringModNode -> output
        this.input.connect(this.highpass);
        this.highpass.connect(this.peaking);
        this.peaking.connect(this.peaking2);
        this.peaking2.connect(this.lowpass);
        this.lowpass.connect(this.pitchShifter.input);
        this.pitchShifter.output.connect(this.desmear);
        this.desmear.connect(this.ringModNode);
        this.ringModNode.connect(this.output);
        
        // Connect parallel echo path: peaking -> echoDelay -> echoGain -> output
        this.peaking.connect(this.echoDelay);
        this.echoDelay.connect(this.echoGain);
        this.echoGain.connect(this.output);
        
        this.setProfile('none');
    }
    
    setProfile(profileName) {
        this.profile = profileName;
        const now = this.context.currentTime;
        
        // Reset defaults
        this.pitchShifter.setPitchOffset(0);
        this.highpass.frequency.setValueAtTime(80, now);
        this.lowpass.frequency.setValueAtTime(15000, now);
        this.desmear.frequency.setValueAtTime(16000, now);
        this.peaking.gain.setValueAtTime(0, now);
        this.peaking2.gain.setValueAtTime(0, now);
        this.robotGain.gain.setValueAtTime(0, now);
        this.echoGain.gain.setValueAtTime(0, now);
        
        switch (profileName) {
            case 'female_sweet': // Sweet female voice
                this.pitchShifter.setPitchOffset(0.34); // dialed back further to cut warble
                this.highpass.frequency.setValueAtTime(210, now); // strip more chest/male resonance
                this.peaking.frequency.setValueAtTime(2900, now);
                this.peaking.Q.setValueAtTime(0.9, now); // wider/gentler bump = less "phasey" ringing
                this.peaking.gain.setValueAtTime(4, now);
                this.peaking2.frequency.setValueAtTime(4200, now); // adds airy female "presence"
                this.peaking2.Q.setValueAtTime(0.9, now);
                this.peaking2.gain.setValueAtTime(3.5, now);
                this.desmear.frequency.setValueAtTime(8200, now); // tame grain artifact from the pitch shift
                break;
                
            case 'female_warm': // Warm female voice
                this.pitchShifter.setPitchOffset(0.24); // gentler shift, relies more on EQ for the feminine read
                this.highpass.frequency.setValueAtTime(180, now);
                this.peaking.frequency.setValueAtTime(1400, now);
                this.peaking.Q.setValueAtTime(0.9, now);
                this.peaking.gain.setValueAtTime(3, now);
                this.peaking2.frequency.setValueAtTime(3200, now); // keeps it from sounding muddy/male
                this.peaking2.Q.setValueAtTime(0.9, now);
                this.peaking2.gain.setValueAtTime(2.5, now);
                this.desmear.frequency.setValueAtTime(8800, now);
                break;

            case 'female_bright': // Confident / attractive female voice (new)
                // Smallest pitch shift of the three female presets -- most of the
                // "female" character here comes from formant EQ rather than raw
                // pitch, which is what keeps it sounding natural instead of
                // "chipmunk-y" or robotic at louder/shoutier parts of a voiceover.
                this.pitchShifter.setPitchOffset(0.20);
                this.highpass.frequency.setValueAtTime(190, now);
                this.peaking.frequency.setValueAtTime(2200, now); // clarity/"smile" band
                this.peaking.Q.setValueAtTime(0.85, now);
                this.peaking.gain.setValueAtTime(4.5, now);
                this.peaking2.frequency.setValueAtTime(3600, now); // upper formant lift for a brighter tone
                this.peaking2.Q.setValueAtTime(0.85, now);
                this.peaking2.gain.setValueAtTime(4, now);
                this.lowpass.frequency.setValueAtTime(13000, now); // trims harsh sibilance before the shifter
                this.desmear.frequency.setValueAtTime(9400, now); // least aggressive desmear since shift is smallest
                break;
                
            case 'male_deep': // Deep marketing male voice
                this.pitchShifter.setPitchOffset(-0.25);
                this.highpass.frequency.setValueAtTime(95, now);
                this.peaking.frequency.setValueAtTime(170, now);
                this.peaking.gain.setValueAtTime(5, now);
                break;
                
            case 'male_bold': // Bold presenter male voice
                this.pitchShifter.setPitchOffset(-0.15);
                this.highpass.frequency.setValueAtTime(110, now);
                this.peaking.frequency.setValueAtTime(2600, now);
                this.peaking.gain.setValueAtTime(4, now);
                break;
                
            case 'cartoon': // Chipmunk / Cartoon
                this.pitchShifter.setPitchOffset(0.75);
                this.highpass.frequency.setValueAtTime(220, now);
                break;
                
            case 'monster': // Monster
                this.pitchShifter.setPitchOffset(-0.5);
                this.highpass.frequency.setValueAtTime(65, now);
                this.peaking.frequency.setValueAtTime(110, now);
                this.peaking.gain.setValueAtTime(6, now);
                break;
                
            case 'robot': // Robotic
                this.pitchShifter.setPitchOffset(0);
                this.highpass.frequency.setValueAtTime(120, now);
                this.lowpass.frequency.setValueAtTime(8000, now);
                this.robotGain.gain.setValueAtTime(0.85, now);
                break;
                
            case 'echo_ambient': // Ambient Echo
                this.pitchShifter.setPitchOffset(0);
                this.highpass.frequency.setValueAtTime(120, now);
                this.echoGain.gain.setValueAtTime(0.35, now);
                break;
                
            case 'none':
            default:
                break;
        }
    }
}

// ============================================================
// [VOICE ENGINE] Voice Profiles & WSOLA High-Quality DSP Suite
// (Directly calibrated from voice_tool.html for studio-grade voice morphing)
// ============================================================
const VOICE_PROFILES = {
    male_deep: {
        name: 'Deep Male Voice (গম্ভীর পুরুষ কণ্ঠ)',
        pitch: 0.82, dist: 0, verb: 0.18,
        bands: [
            { type: 'lowpass', freq: 7500 },
            { type: 'lowshelf', freq: 130, gain: 7.0 },
            { type: 'peaking', freq: 2400, gain: 1.5, q: 1.0 }
        ]
    },
    female_sweet: {
        name: 'Sweet Female Voice (মিষ্টি নারী কণ্ঠ)',
        pitch: 1.24, dist: 0, verb: 0.10,
        bands: [
            { type: 'highpass', freq: 180 },
            { type: 'peaking', freq: 300, gain: -8.0, q: 1.2 },
            { type: 'peaking', freq: 1200, gain: 3.0, q: 1.0 },
            { type: 'peaking', freq: 2800, gain: 4.0, q: 1.2 },
            { type: 'highshelf', freq: 6000, gain: 2.5 }
        ]
    },
    female_bright: {
        name: 'Bright Female Voice (চিকন নারী কণ্ঠ)',
        pitch: 1.30, dist: 0, verb: 0.08,
        bands: [
            { type: 'highpass', freq: 200 },
            { type: 'peaking', freq: 280, gain: -9.0, q: 1.4 },
            { type: 'peaking', freq: 1500, gain: 3.5, q: 1.1 },
            { type: 'peaking', freq: 3200, gain: 4.5, q: 1.3 },
            { type: 'highshelf', freq: 7000, gain: 3.0 }
        ]
    },
    female_warm: {
        name: 'Mature Female Voice (ম্যাচিউর নারী কণ্ঠ)',
        pitch: 1.18, dist: 0, verb: 0.14,
        bands: [
            { type: 'highpass', freq: 150 },
            { type: 'peaking', freq: 320, gain: -6.0, q: 1.0 },
            { type: 'peaking', freq: 1100, gain: 2.5, q: 0.9 },
            { type: 'peaking', freq: 2500, gain: 3.0, q: 1.0 },
            { type: 'highshelf', freq: 5500, gain: 1.5 }
        ]
    },
    male_bold: {
        name: 'Bold Male Voice (আকর্ষণীয় পুরুষ কণ্ঠ)',
        pitch: 0.88, dist: 0, verb: 0.12,
        bands: [
            { type: 'highpass', freq: 100 },
            { type: 'lowshelf', freq: 160, gain: 4.0 },
            { type: 'peaking', freq: 2600, gain: 2.5, q: 1.0 }
        ]
    },
    cartoon: {
        name: 'Cartoon Voice (চিপমাঙ্ক/কার্টুন কণ্ঠ)',
        pitch: 1.45, dist: 0, verb: 0,
        bands: [
            { type: 'highpass', freq: 350 }
        ]
    },
    monster: {
        name: 'Monster Voice (দানব কণ্ঠ)',
        pitch: 0.65, dist: 0, verb: 0,
        bands: [
            { type: 'lowpass', freq: 2500 },
            { type: 'lowshelf', freq: 120, gain: 6.0 }
        ]
    },
    robot: {
        name: 'Robotic Voice (রোবটিক কণ্ঠ)',
        pitch: 1.0, dist: 18, verb: 0,
        bands: []
    },
    echo_ambient: {
        name: 'Echo / Ambient Voice (প্রতিধ্বনি কণ্ঠ)',
        pitch: 1.0, dist: 0, verb: 0.35,
        bands: []
    },
    none: {
        name: 'Original Voice (সাধারণ কণ্ঠ)',
        pitch: 1.0, dist: 0, verb: 0,
        bands: []
    }
};

function cubicSample(data, x) {
    const n = data.length;
    const i1 = Math.floor(x);
    const frac = x - i1;
    const i0 = i1 > 0 ? i1 - 1 : 0;
    const i2 = i1 + 1 < n ? i1 + 1 : n - 1;
    const i3 = i1 + 2 < n ? i1 + 2 : n - 1;
    const y0 = data[i0], y1 = data[Math.min(i1, n - 1)], y2 = data[i2], y3 = data[i3];
    const a0 = y3 - y2 - y0 + y1;
    const a1 = y0 - y1 - a0;
    const a2 = y2 - y0;
    const a3 = y1;
    return a0 * frac * frac * frac + a1 * frac * frac + a2 * frac + a3;
}

function timeStretchWSOLA(ctx, buffer, stretchFactor) {
    const sampleRate = buffer.sampleRate;
    const numChannels = buffer.numberOfChannels;
    const inputLength = buffer.length;
    const outputLength = Math.max(1, Math.floor(inputLength * stretchFactor));
    const outBuffer = ctx.createBuffer(numChannels, outputLength, sampleRate);

    const analysisHop = Math.floor(sampleRate * 0.02);
    const synthesisHop = Math.max(1, Math.round(analysisHop * stretchFactor));
    const grainSize = analysisHop * 4;
    const searchRadius = Math.floor(analysisHop * 0.75);
    const paddedLength = inputLength + grainSize;

    for (let ch = 0; ch < numChannels; ch++) {
        const raw = buffer.getChannelData(ch);
        const input = new Float32Array(paddedLength);
        input.set(raw, 0);

        const output = new Float32Array(outputLength);
        const windowSum = new Float32Array(outputLength);

        for (let synthPos = 0; synthPos < outputLength; synthPos += synthesisHop) {
            const idealAnalysisPos = Math.floor(synthPos / stretchFactor);

            let bestOffset = 0;
            if (synthPos > 0) {
                let bestScore = -Infinity;
                const overlapLen = Math.min(grainSize, synthesisHop * 2);
                for (let off = -searchRadius; off <= searchRadius; off++) {
                    const candidateStart = idealAnalysisPos + off;
                    if (candidateStart < 0 || candidateStart + grainSize > paddedLength) continue;
                    let score = 0;
                    for (let k = 0; k < overlapLen; k++) {
                        const outIdx = synthPos + k;
                        if (outIdx >= outputLength) break;
                        score += output[outIdx] * input[candidateStart + k];
                    }
                    if (score > bestScore) { bestScore = score; bestOffset = off; }
                }
            }

            const grainStart = Math.max(0, Math.min(paddedLength - grainSize, idealAnalysisPos + bestOffset));
            for (let i = 0; i < grainSize; i++) {
                const outIdx = synthPos + i;
                if (outIdx >= outputLength) break;
                const srcIdx = grainStart + i;
                const win = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (grainSize - 1));
                output[outIdx] += input[srcIdx] * win;
                windowSum[outIdx] += win;
            }
        }
        for (let i = 0; i < outputLength; i++) {
            output[i] = windowSum[i] > 0.0001 ? output[i] / windowSum[i] : output[i];
        }
        outBuffer.copyToChannel(output, ch);
    }
    return outBuffer;
}

function resampleBuffer(ctx, buffer, rateFactor) {
    const sampleRate = buffer.sampleRate;
    const numChannels = buffer.numberOfChannels;
    const inputLength = buffer.length;
    const outputLength = Math.max(1, Math.floor(inputLength / rateFactor));
    const outBuffer = ctx.createBuffer(numChannels, outputLength, sampleRate);

    for (let ch = 0; ch < numChannels; ch++) {
        const input = buffer.getChannelData(ch);
        const output = new Float32Array(outputLength);
        for (let i = 0; i < outputLength; i++) {
            output[i] = cubicSample(input, i * rateFactor);
        }
        outBuffer.copyToChannel(output, ch);
    }
    return outBuffer;
}

function pitchShiftBuffer(ctx, buffer, pitchFactor) {
    if (Math.abs(pitchFactor - 1.0) < 0.01) return buffer;
    const stretched = timeStretchWSOLA(ctx, buffer, pitchFactor);
    return resampleBuffer(ctx, stretched, pitchFactor);
}

function createImpulseResponse(ctx, duration = 1.1, decay = 3.5) {
    const rate = ctx.sampleRate;
    const length = Math.max(1, Math.floor(rate * duration));
    const impulse = ctx.createBuffer(2, length, rate);
    for (let ch = 0; ch < 2; ch++) {
        const data = impulse.getChannelData(ch);
        for (let i = 0; i < length; i++) {
            data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
        }
    }
    return impulse;
}

function makeDistortionCurve(amount) {
    const k = amount, n = 44100;
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const x = i * 2 / n - 1;
        curve[i] = (3 + k) * x * 20 * (Math.PI / 180) / (Math.PI + k * Math.abs(x));
    }
    return curve;
}

function bufferToWavBlob(abuffer) {
    const numOfChan = abuffer.numberOfChannels;
    const length = abuffer.length * numOfChan * 2 + 44;
    const buffer = new ArrayBuffer(length);
    const view = new DataView(buffer);
    const channels = [];
    let offset = 0, pos = 0;

    function setUint16(data) { view.setUint16(pos, data, true); pos += 2; }
    function setUint32(data) { view.setUint32(pos, data, true); pos += 4; }

    setUint32(0x46464952); setUint32(length - 8); setUint32(0x45564157);
    setUint32(0x20746d66); setUint32(16); setUint16(1);
    setUint16(numOfChan); setUint32(abuffer.sampleRate);
    setUint32(abuffer.sampleRate * 2 * numOfChan); setUint16(numOfChan * 2); setUint16(16);
    setUint32(0x61746164); setUint32(length - pos - 4);

    for (let i = 0; i < abuffer.numberOfChannels; i++) channels.push(abuffer.getChannelData(i));

    while (pos < length) {
        for (let i = 0; i < numOfChan; i++) {
            let sample = Math.max(-1, Math.min(1, channels[i][offset]));
            sample = sample < 0 ? sample * 0x8000 : sample * 0x7FFF;
            view.setInt16(pos, sample, true); pos += 2;
        }
        offset++;
    }
    return new Blob([buffer], { type: 'audio/wav' });
}

async function processVoiceChangerAudioBuffer(audioCtx, inBuffer, profileName) {
    if (!inBuffer) return inBuffer;
    const profile = VOICE_PROFILES[profileName] || VOICE_PROFILES.none;
    if (profileName === 'none' || !profile) return inBuffer;

    const shiftedBuffer = pitchShiftBuffer(audioCtx, inBuffer, profile.pitch || 1.0);

    const offlineCtx = new OfflineAudioContext(
        shiftedBuffer.numberOfChannels,
        shiftedBuffer.length,
        shiftedBuffer.sampleRate
    );

    const src = offlineCtx.createBufferSource();
    src.buffer = shiftedBuffer;
    src.playbackRate.value = 1.0;

    let node = src;

    if (profile.dist > 0) {
        const ws = offlineCtx.createWaveShaper();
        ws.curve = makeDistortionCurve(profile.dist);
        ws.oversample = '4x';
        node.connect(ws);
        node = ws;
    }

    (profile.bands || []).forEach(b => {
        const f = offlineCtx.createBiquadFilter();
        f.type = b.type;
        f.frequency.value = b.freq;
        if (b.gain !== undefined) f.gain.value = b.gain;
        if (b.q !== undefined) f.Q.value = b.q;
        node.connect(f);
        node = f;
    });

    if (profile.verb > 0) {
        const convolver = offlineCtx.createConvolver();
        convolver.buffer = createImpulseResponse(offlineCtx, 1.1, 3.5);
        const wet = offlineCtx.createGain();
        wet.gain.value = profile.verb;
        const dry = offlineCtx.createGain();
        dry.gain.value = 1.0;
        const merged = offlineCtx.createGain();
        node.connect(dry); dry.connect(merged);
        node.connect(convolver); convolver.connect(wet); wet.connect(merged);
        node = merged;
    }

    const comp = offlineCtx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.knee.value = 24;
    comp.ratio.value = 4;
    comp.attack.value = 0.005;
    comp.release.value = 0.15;
    node.connect(comp);

    const gain = offlineCtx.createGain();
    gain.gain.value = 1.15;
    comp.connect(gain);
    gain.connect(offlineCtx.destination);

    src.start(0);
    return await offlineCtx.startRendering();
}
window.VOICE_PROFILES = VOICE_PROFILES;
window.processVoiceChangerAudioBuffer = processVoiceChangerAudioBuffer;
window.bufferToWavBlob = bufferToWavBlob;

document.addEventListener('DOMContentLoaded', () => {
    const state = window.VideoEditor;

    // Remove any previously added built-in library tracks (lib_*) since the
    // Free Music Library feature has been removed.
    if (state && Array.isArray(state.bgMusicTracks)) {
        state.bgMusicTracks = state.bgMusicTracks.filter(t => !String(t.id || '').startsWith('lib_'));
    }


    // UI selectors
    const noiseCancelToggle = document.getElementById('noise-cancel-toggle');
    const noiseLevelContainer = document.getElementById('noise-level-container');
    const noiseGateSlider = document.getElementById('noise-gate-threshold');
    const noiseGateVal = document.getElementById('noise-gate-val');
    const aiDenoiseToggle = document.getElementById('ai-denoise-toggle');
    const aiDenoiseStatus = document.getElementById('ai-denoise-status');
    
    const micStatus = document.getElementById('mic-status');
    const recordVoiceBtn = document.getElementById('record-voice-btn');
    const stopRecordBtn = document.getElementById('stop-record-btn');
    
    const voiceoverPreviewBox = document.getElementById('voiceover-preview-box');
    const voiceoverAudioPreview = document.getElementById('voiceover-audio-preview');
    const deleteVoiceBtn = document.getElementById('delete-voice-btn');
    
    const voiceoverVolumeContainer = document.getElementById('voiceover-volume-container');
    const voiceoverVolumeSlider = document.getElementById('voiceover-volume-slider');
    const voiceoverVolumeVal = document.getElementById('voiceover-volume-val');
    const voiceChangerSelect = document.getElementById('voice-changer-select');
    const voiceChangerApplyVideoToggle = document.getElementById('voice-changer-apply-video-toggle');

    // Background Music UI selectors (multi-track timeline, v2.3)
    const bgMusicDropzone = document.getElementById('bgmusic-dropzone');
    const bgMusicInput = document.getElementById('bgmusic-input');
    const bgMusicFilename = document.getElementById('bgmusic-filename');
    const bgMusicTrackListEl = document.getElementById('bgmusic-track-list');
    const bgMusicTrackDetail = document.getElementById('bgmusic-track-detail');
    const bgMusicTrackDetailName = document.getElementById('bgmusic-track-detail-name');
    const bgMusicTrackStartInput = document.getElementById('bgmusic-track-start');
    const bgMusicTrackEndInput = document.getElementById('bgmusic-track-end');
    const bgMusicTrackLoopModeSelect = document.getElementById('bgmusic-track-loopmode');
    const bgMusicTrackVolumeSlider = document.getElementById('bgmusic-track-volume');
    const bgMusicTrackVolumeVal = document.getElementById('bgmusic-track-volume-val');
    const removeBgMusicTrackBtn = document.getElementById('remove-bgmusic-track-btn');
    const bgMusicDuckingToggle = document.getElementById('bgmusic-ducking-toggle');
    const bgMusicMuteOriginalToggle = document.getElementById('bgmusic-mute-original-toggle');

    // One <audio> element per track, created on demand and never inserted into the
    // DOM (played/volume-controlled entirely by JS below — see Bug 7 in
    // PROJECT_PLAN.txt for why we stopped using a single native <audio controls>).
    const bgMusicTrackAudioEls = new Map(); // trackId -> HTMLAudioElement

    // Free Music Library Preview variables
    let previewAudio = null;
    let previewingTrackId = null;

    function getBgMusicTrackAudioEl(track) {
        let el = bgMusicTrackAudioEls.get(track.id);
        if (!el) {
            el = new Audio();
            el.src = track.url;
            el.preload = 'auto';
            bgMusicTrackAudioEls.set(track.id, el);
        }
        return el;
    }

    function removeBgMusicTrackAudioEl(trackId) {
        const el = bgMusicTrackAudioEls.get(trackId);
        if (el) {
            el.pause();
            el.src = '';
            bgMusicTrackAudioEls.delete(trackId);
        }
    }

    function getTotalTimelineDuration() {
        if (state.clips && state.clips.length) {
            return state.clips.reduce((sum, c) => sum + Math.max(0, c.end - c.start), 0);
        }
        return (state.video && isFinite(state.video.duration)) ? state.video.duration : Infinity;
    }

    // Returns whichever track "owns" this point on the timeline (startSec <= elapsed < endSec),
    // or null if no track covers it. endSec === null means "runs to the end of the video".
    function getActiveBgMusicTrack(elapsed) {
        return state.bgMusicTracks.find(t => {
            const end = (t.endSec == null) ? Infinity : t.endSec;
            return elapsed >= t.startSec && elapsed < end;
        }) || null;
    }

    // Use one normalized volume value for preview, ducking, and offline export.
    // Old/restored projects can contain strings or missing values, so never let
    // a malformed value silently become full volume in the render.
    function getBgMusicTrackVolume(track) {
        const value = Number(track && track.volume);
        return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0.4;
    }

    function renderBgMusicTrackList() {
        if (!bgMusicTrackListEl) return;
        bgMusicTrackListEl.innerHTML = '';
        state.bgMusicTracks.forEach((t) => {
            const row = document.createElement('div');
            row.className = 'bgmusic-track-item' + (t.id === state.selectedBgMusicTrackId ? ' active' : '');

            const label = document.createElement('span');
            const preview = t.name.length > 22 ? t.name.slice(0, 22) + '…' : t.name;
            label.innerText = `🎵 ${preview}`;

            const timeLabel = document.createElement('span');
            timeLabel.className = 'track-time';
            const endText = (t.endSec == null) ? 'শেষ পর্যন্ত' : t.endSec.toFixed(1) + 's';
            timeLabel.innerText = `${t.startSec.toFixed(1)}s–${endText} · ${t.loopMode === 'loop' ? 'Loop' : 'Once'}`;

            row.appendChild(label);
            row.appendChild(timeLabel);
            row.addEventListener('click', () => {
                state.selectedBgMusicTrackId = t.id;
                renderBgMusicTrackList();
                showBgMusicTrackDetail(t.id);
            });
            bgMusicTrackListEl.appendChild(row);
        });
    }
    window.renderBgMusicTrackListGlobal = renderBgMusicTrackList;

    function showBgMusicTrackDetail(id) {
        const t = state.bgMusicTracks.find(x => x.id === id);
        if (!t) {
            if (bgMusicTrackDetail) bgMusicTrackDetail.style.display = 'none';
            return;
        }
        if (bgMusicTrackDetail) bgMusicTrackDetail.style.display = 'block';
        if (bgMusicTrackDetailName) bgMusicTrackDetailName.innerText = `🎵 ${t.name}`;
        if (bgMusicTrackStartInput) bgMusicTrackStartInput.value = t.startSec;
        if (bgMusicTrackEndInput) bgMusicTrackEndInput.value = (t.endSec == null) ? '' : t.endSec;
        if (bgMusicTrackLoopModeSelect) bgMusicTrackLoopModeSelect.value = t.loopMode;
        const pct = Math.round(getBgMusicTrackVolume(t) * 100);
        if (bgMusicTrackVolumeSlider) bgMusicTrackVolumeSlider.value = pct;
        if (bgMusicTrackVolumeVal) bgMusicTrackVolumeVal.innerText = pct + '%';
    }

    function addBgMusicTrack(file, nameOverride, libraryId) {
        const track = {
            id: 'bgm_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
            blob: file,
            url: URL.createObjectURL(file),
            name: nameOverride || file.name,
            libraryId: libraryId || null, // non-null = built-in Free Music Library track
            duration: null, // filled in once metadata loads, used for loop-modulo math
            volume: 0.4,
            startSec: 0,
            endSec: null, // null = plays until the end of the video
            loopMode: 'loop'
        };
        // Default a new track's start time to right where the previous track's window
        // ends, so adding several tracks back-to-back naturally lines them up on the
        // timeline (e.g. Track 1: 0s–300s, Track 2 defaults to starting at 300s).
        if (state.bgMusicTracks.length > 0) {
            const last = state.bgMusicTracks[state.bgMusicTracks.length - 1];
            if (last.endSec != null) track.startSec = last.endSec;
        }
        state.bgMusicTracks.push(track);
        state.selectedBgMusicTrackId = track.id;

        const probe = new Audio();
        probe.src = track.url;
        probe.addEventListener('loadedmetadata', () => {
            track.duration = probe.duration;
        });

        renderBgMusicTrackList();
        showBgMusicTrackDetail(track.id);
        if (bgMusicFilename) bgMusicFilename.innerText = `${state.bgMusicTracks.length} track(s) added — click "Add Music Track" for more`;
    }

    // ============================================================
    // [9-10] Free Music Library
    // ------------------------------------------------------------
    // Royalty-free ambient loops generated entirely in the browser
    // via the Web Audio API (no external files / server dependency,
    // no extra bundle size). Each definition is rendered into a WAV
    // blob on demand and then added through the normal
    // addBgMusicTrack() path, so preview + export both "just work".
    // ============================================================

    // Sequence = array of [semitoneOffsetFromRoot, beatsToHold].
    // We synthesize a gentle sine/triangle pad with a soft attack/release
    // envelope per note so it sounds musical rather than a raw beep.
    const MUSIC_LIBRARY = [
        {
            id: 'lib_calm',
            name: 'Calm Ambient',
            emoji: '🌿',
            rootHz: 220.00, // A3
            wave: 'sine',
            bpm: 70,
            sequence: [[0, 4], [4, 4], [7, 4], [5, 4], [0, 4], [9, 4], [7, 4], [4, 4]],
            padGain: 0.18
        },
        {
            id: 'lib_uplift',
            name: 'Uplifting',
            emoji: '☀️',
            rootHz: 261.63, // C4
            wave: 'triangle',
            bpm: 96,
            sequence: [[0, 2], [4, 2], [7, 2], [12, 2], [7, 2], [4, 2], [0, 4], [5, 4]],
            padGain: 0.16
        },
        {
            id: 'lib_corporate',
            name: 'Corporate',
            emoji: '💼',
            rootHz: 196.00, // G3
            wave: 'sine',
            bpm: 84,
            sequence: [[0, 4], [7, 4], [12, 4], [7, 4], [0, 4], [5, 4], [9, 4], [7, 4]],
            padGain: 0.17
        },
        {
            id: 'lib_lofi',
            name: 'Lo-Fi Chill',
            emoji: '🎧',
            rootHz: 174.61, // F3
            wave: 'triangle',
            bpm: 62,
            sequence: [[0, 4], [3, 4], [7, 4], [10, 4], [0, 4], [8, 4], [7, 4], [3, 4]],
            padGain: 0.15
        }
    ];

    function midiOffsetToHz(rootHz, semi) {
        return rootHz * Math.pow(2, semi / 12);
    }

    // Render one library definition into a WAV Blob using OfflineAudioContext.
    async function renderLibraryTrackToWavBlob(def) {
        const sampleRate = 44100;
        // Always render a self-contained loop of a few bars; the multi-track
        // engine loops it across the chosen Start–End window at preview/export.
        const beatSec = 60 / def.bpm;
        const totalBeats = def.sequence.reduce((s, n) => s + n[1], 0);
        const duration = Math.max(1, totalBeats * beatSec);
        const frames = Math.ceil(duration * sampleRate);

        const offline = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(2, frames, sampleRate);

        const master = offline.createGain();
        master.gain.value = 1.0;
        master.connect(offline.destination);

        let cursor = 0;
        for (const [semi, beats] of def.sequence) {
            const hz = midiOffsetToHz(def.rootHz, semi);
            const noteLen = beats * beatSec;

            const osc = offline.createOscillator();
            osc.type = def.wave;
            osc.frequency.value = hz;

            const pad = offline.createGain();
            const attack = Math.min(0.08, noteLen * 0.2);
            const release = Math.min(0.25, noteLen * 0.4);
            pad.gain.setValueAtTime(0.0001, cursor);
            pad.gain.exponentialRampToValueAtTime(def.padGain, cursor + attack);
            pad.gain.setValueAtTime(def.padGain, cursor + Math.max(attack, noteLen - release));
            pad.gain.exponentialRampToValueAtTime(0.0001, cursor + noteLen);

            // A soft sub-octave adds warmth without extra files.
            const sub = offline.createOscillator();
            sub.type = 'sine';
            sub.frequency.value = hz / 2;
            const subPad = offline.createGain();
            subPad.gain.setValueAtTime(0.0001, cursor);
            subPad.gain.exponentialRampToValueAtTime(def.padGain * 0.4, cursor + attack);
            subPad.gain.setValueAtTime(def.padGain * 0.4, cursor + Math.max(attack, noteLen - release));
            subPad.gain.exponentialRampToValueAtTime(0.0001, cursor + noteLen);

            osc.connect(pad);
            sub.connect(subPad);
            pad.connect(master);
            subPad.connect(master);

            osc.start(cursor);
            osc.stop(cursor + noteLen);
            sub.start(cursor);
            sub.stop(cursor + noteLen);

            cursor += noteLen;
        }

        const rendered = await offline.startRendering();
        return audioBufferToWavBlob(rendered);
    }

    // Standard 44-byte-header PCM WAV writer (mirrors exporter.js helper,
    // kept local so this module stays self-contained).
    function audioBufferToWavBlob(audioBuffer) {
        const numChannels = audioBuffer.numberOfChannels;
        const sampleRate = audioBuffer.sampleRate;
        const bitDepth = 16;
        const bytesPerSample = bitDepth / 8;
        const blockAlign = numChannels * bytesPerSample;
        const numFrames = audioBuffer.length;
        const dataSize = numFrames * blockAlign;
        const buffer = new ArrayBuffer(44 + dataSize);
        const view = new DataView(buffer);

        const writeString = (offset, str) => {
            for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
        };

        writeString(0, 'RIFF');
        view.setUint32(4, 36 + dataSize, true);
        writeString(8, 'WAVE');
        writeString(12, 'fmt ');
        view.setUint32(16, 16, true);
        view.setUint16(20, 1, true);
        view.setUint16(22, numChannels, true);
        view.setUint32(24, sampleRate, true);
        view.setUint32(28, sampleRate * blockAlign, true);
        view.setUint16(32, blockAlign, true);
        view.setUint16(34, bitDepth, true);
        writeString(36, 'data');
        view.setUint32(40, dataSize, true);

        const channelData = [];
        for (let ch = 0; ch < numChannels; ch++) channelData.push(audioBuffer.getChannelData(ch));

        let offset = 44;
        for (let i = 0; i < numFrames; i++) {
            for (let ch = 0; ch < numChannels; ch++) {
                let sample = Math.max(-1, Math.min(1, channelData[ch][i]));
                sample = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
                view.setInt16(offset, sample, true);
                offset += 2;
            }
        }
        return new Blob([view], { type: 'audio/wav' });
    }

    async function addLibraryTrack(def) {
        try {
            const blob = await renderLibraryTrackToWavBlob(def);
            addBgMusicTrack(blob, `🎵 ${def.name} (Library)`, def.id);
        } catch (err) {
            console.error('Free Music Library render failed:', err);
            if (bgMusicFilename) bgMusicFilename.innerText = '⚠️ লাইব্রেরি ট্র্যাক লোড করা যায়নি';
        }
    }

    // Find a built-in library definition by its id (used to re-render a
    // library track after a project is loaded/saved, since the synth blob
    // is not persisted).
    function getLibraryDefById(id) {
        return MUSIC_LIBRARY.find(d => d.id === id) || null;
    }
    window.getLibraryDefById = getLibraryDefById;
    window.renderLibraryTrackToWavBlob = renderLibraryTrackToWavBlob;

    function playLibraryPreview(def, playIconEl) {
        if (previewingTrackId === def.id) {
            stopLibraryPreview();
            return;
        }

        stopLibraryPreview();

        playIconEl.className = 'fa-solid fa-circle-notch fa-spin music-library-play-icon';
        playIconEl.style.color = '#38bdf8'; // blue loading spinner

        renderLibraryTrackToWavBlob(def).then(blob => {
            if (previewingTrackId !== null) {
                // Another preview started in the meantime
                return;
            }
            const url = URL.createObjectURL(blob);
            previewAudio = new Audio(url);
            previewAudio.loop = true;
            previewAudio.volume = 0.5;
            previewAudio.play().then(() => {
                previewingTrackId = def.id;
                playIconEl.className = 'fa-solid fa-circle-stop music-library-play-icon';
                playIconEl.style.color = '#ef4444'; // red stop icon
            }).catch(err => {
                console.error('Error playing preview:', err);
                playIconEl.className = 'fa-solid fa-circle-play music-library-play-icon';
                playIconEl.style.color = 'var(--primary, #38bdf8)';
            });

            previewAudio.onended = () => {
                stopLibraryPreview();
            };
        }).catch(err => {
            console.error('Failed to render preview:', err);
            playIconEl.className = 'fa-solid fa-circle-play music-library-play-icon';
            playIconEl.style.color = 'var(--primary, #38bdf8)';
        });
    }

    function stopLibraryPreview() {
        if (previewAudio) {
            previewAudio.pause();
            previewAudio = null;
        }
        previewingTrackId = null;
        const playIcons = document.querySelectorAll('.music-library-play-icon');
        playIcons.forEach(icon => {
            icon.className = 'fa-solid fa-circle-play music-library-play-icon';
            icon.style.color = 'var(--primary, #38bdf8)';
        });
    }

    function renderMusicLibrary() {
        const grid = document.getElementById('music-library-grid');
        if (!grid) return;
        grid.innerHTML = '';
        MUSIC_LIBRARY.forEach((def) => {
            const container = document.createElement('div');
            container.style.display = 'flex';
            container.style.alignItems = 'center';
            container.style.background = 'rgba(255,255,255,0.03)';
            container.style.border = '1.5px solid rgba(255,255,255,0.08)';
            container.style.borderRadius = '6px';
            container.style.padding = '6px 10px';
            container.style.justifyContent = 'space-between';
            container.style.gap = '8px';

            // Left side: Play button & Name
            const leftDiv = document.createElement('div');
            leftDiv.style.display = 'flex';
            leftDiv.style.alignItems = 'center';
            leftDiv.style.gap = '8px';
            leftDiv.style.flex = '1';

            const playBtn = document.createElement('button');
            playBtn.type = 'button';
            playBtn.style.background = 'transparent';
            playBtn.style.border = 'none';
            playBtn.style.cursor = 'pointer';
            playBtn.style.padding = '0';
            playBtn.style.display = 'flex';
            playBtn.style.alignItems = 'center';
            playBtn.style.justifyContent = 'center';
            playBtn.title = 'মিউজিকটি শুনুন (Preview)';
            
            const playIcon = document.createElement('i');
            playIcon.className = 'fa-solid fa-circle-play music-library-play-icon';
            playIcon.style.fontSize = '18px';
            playIcon.style.color = 'var(--primary, #38bdf8)';
            playIcon.style.transition = 'transform 0.1s ease';
            playBtn.appendChild(playIcon);

            playBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                playLibraryPreview(def, playIcon);
            });
            // Hover effect
            playBtn.addEventListener('mouseenter', () => playIcon.style.transform = 'scale(1.15)');
            playBtn.addEventListener('mouseleave', () => playIcon.style.transform = 'scale(1)');

            const nameSpan = document.createElement('span');
            nameSpan.innerText = `${def.emoji} ${def.name}`;
            nameSpan.style.fontSize = '13px';
            nameSpan.style.fontWeight = '500';
            nameSpan.style.color = 'var(--text-primary, #f1f5f9)';

            leftDiv.appendChild(playBtn);
            leftDiv.appendChild(nameSpan);

            // Right side: Add button
            const addBtn = document.createElement('button');
            addBtn.type = 'button';
            addBtn.className = 'btn btn-primary btn-sm';
            addBtn.style.padding = '4px 10px';
            addBtn.style.fontSize = '12px';
            addBtn.style.borderRadius = '4px';
            addBtn.innerText = 'Add';
            addBtn.title = 'লাইব্রেরি থেকে এই মিউজিক প্রজেক্টে যোগ করুন';
            addBtn.addEventListener('click', () => {
                stopLibraryPreview();
                addLibraryTrack(def);
            });

            container.appendChild(leftDiv);
            container.appendChild(addBtn);
            grid.appendChild(container);
        });
    }
    window.renderMusicLibraryGlobal = renderMusicLibrary;

    function removeBgMusicTrack(id) {
        const idx = state.bgMusicTracks.findIndex(t => t.id === id);
        if (idx === -1) return;
        const t = state.bgMusicTracks[idx];
        removeBgMusicTrackAudioEl(id);
        if (t.url) URL.revokeObjectURL(t.url);
        state.bgMusicTracks.splice(idx, 1);
        if (state.selectedBgMusicTrackId === id) state.selectedBgMusicTrackId = null;
        renderBgMusicTrackList();
        showBgMusicTrackDetail(null);
        if (bgMusicFilename) {
            bgMusicFilename.innerText = state.bgMusicTracks.length
                ? `${state.bgMusicTracks.length} track(s) added — click "Add Music Track" for more`
                : '+ Add Music Track';
        }
    }

    // Continuously runs (independent of the drawFrame/animation-frame loop in
    // editor.js) and decides, frame by frame, which single music track "owns" the
    // playhead right now — pausing every other track and playing/seeking the
    // active one to the right offset. This is what makes multi-track timelines
    // (e.g. Track A for the first 5 minutes, Track B after that) actually switch
    // over at the right moment during live preview.
    let lastActiveBgMusicTrackId = null;

    // Track whether videoGainNode has been reduced by bgMusic (to restore cleanly)
    let _bgMusicVideoGainActive = false;

    function bgMusicSyncTick() {
        const isPlaying = state.video && !state.video.paused && !state.video.ended;
        if (!isPlaying) {
            state.bgMusicTracks.forEach(t => {
                const el = bgMusicTrackAudioEls.get(t.id);
                if (el && !el.paused) el.pause();
            });
            lastActiveBgMusicTrackId = null;

            // Restore video gain when playback stops
            if (_bgMusicVideoGainActive && window.videoGainNode && audioCtx) {
                window.videoGainNode.gain.linearRampToValueAtTime(
                    state.videoVolume !== undefined ? state.videoVolume : 1.0,
                    audioCtx.currentTime + 0.1
                );
                _bgMusicVideoGainActive = false;
            }

            // Throttle to ~4 fps when idle so this loop doesn't compete with
            // the main 60-fps drawFrame/updateLoop during video playback.
            setTimeout(() => requestAnimationFrame(bgMusicSyncTick), 250);
            return;
        }

        const clock = (typeof getEditorTimelineClock === 'function') ? getEditorTimelineClock() : null;
        const elapsed = clock ? clock.current : ((state.video.currentTime || 0) - (state.startTime || 0));
        const active = getActiveBgMusicTrack(elapsed);

        state.bgMusicTracks.forEach(t => {
            if (!active || t.id !== active.id) {
                const el = bgMusicTrackAudioEls.get(t.id);
                if (el && !el.paused) el.pause();
            }
        });

        // --- Control original video audio volume when bgMusic is active ---
        if (window.videoGainNode && audioCtx && !speakerMutedState) {
            const shouldMuteOriginal = (state.bgMusicMuteOriginal !== undefined)
                ? !!state.bgMusicMuteOriginal
                : (bgMusicMuteOriginalToggle ? bgMusicMuteOriginalToggle.checked : false);
            const fullVol = (state.videoVolume !== undefined) ? state.videoVolume : 1.0;

            if (active && shouldMuteOriginal) {
                // bgMusic is active AND user turned ON the option to mute original audio
                if (!_bgMusicVideoGainActive) {
                    window.videoGainNode.gain.linearRampToValueAtTime(0, audioCtx.currentTime + 0.05);
                    _bgMusicVideoGainActive = true;
                }
            } else {
                // No bgMusic OR user kept original audio enabled (toggle is OFF)
                if (_bgMusicVideoGainActive) {
                    window.videoGainNode.gain.linearRampToValueAtTime(fullVol, audioCtx.currentTime + 0.05);
                    _bgMusicVideoGainActive = false;
                }
            }
        }
        // -----------------------------------------------------------------

        if (active) {
            const el = getBgMusicTrackAudioEl(active);
            const speakerVol = (typeof speakerMutedState !== 'undefined' && speakerMutedState)
                ? 0
                : (typeof currentSpeakerVolume !== 'undefined' ? currentSpeakerVolume : 1);
            const baseVol = getBgMusicTrackVolume(active);
            el.volume = Math.max(0, Math.min(1, baseVol * speakerVol));
            el.muted = !!(typeof speakerMutedState !== 'undefined' && speakerMutedState);
            const localElapsed = elapsed - active.startSec;
            const dur = el.duration || active.duration || 0;

            if (active.loopMode === 'once') {
                el.loop = false;
                if (dur > 0 && localElapsed >= dur) {
                    // Already played through once inside this window — stay silent
                    // for the rest of it, exactly like the "Play Once" label promises.
                    if (!el.paused) el.pause();
                } else if (!speakerMutedState && (el.paused || active.id !== lastActiveBgMusicTrackId)) {
                    el.currentTime = Math.max(0, localElapsed);
                    el.play().catch(() => {});
                }
            } else {
                el.loop = true;
                if (dur > 0) {
                    const target = ((localElapsed % dur) + dur) % dur;
                    if (active.id !== lastActiveBgMusicTrackId || Math.abs((el.currentTime || 0) - target) > 0.75) {
                        el.currentTime = target;
                    }
                }
                if (!speakerMutedState && el.paused) el.play().catch(() => {});
            }
        }

        lastActiveBgMusicTrackId = active ? active.id : null;
        requestAnimationFrame(bgMusicSyncTick);
    }
    requestAnimationFrame(bgMusicSyncTick);

    // Web Audio Variables
    // Web Audio Variables
    let audioCtx = null;
    let videoSourceNode = null;
    
    // DSP Nodes
    let videoGainNode = null;
    let videoVoiceChanger = null; // Voice Changer applied to the ORIGINAL video's own audio (separate from voiceoverVoiceChanger below)
    let highpassNode = null;
    let lowpassNode = null;
    let noiseGateGainNode = null;
    let noiseGateAnalyser = null;
    // Hysteresis state prevents the gate from rapidly fluttering open/closed
    // when a voice sits close to the selected threshold.
    let noiseGateIsOpen = true;
    let aiDenoiseNode = null;
    let aiDenoiseWorkletLoaded = false;
    let aiDenoiseLoadPromise = null;
    let compressorNode = null;
    let makeupGainNode = null; // Auto-compensates volume lost to the noise-cancel compressor
    let speakerMuteGain = null; // Isolated speaker on/off switch that never touches the export tap
    
    // Voiceover Web Audio nodes
    let voiceoverMediaSource = null;
    let voiceoverVoiceChanger = null;
    let voiceoverVolumeGain = null;
    
    // Voiceover Audio elements
    let micStream = null;
    let mediaRecorder = null;
    let recordedChunks = [];
    let isRecording = false;
    
    // Voiceover play source during normal preview playback
    let voiceoverAudioNode = null; 

    // --- Dynamic Auto-Ducking Engine ---
    // Instead of a flat "always duck while X" switch, this continuously measures
    // real speech energy (video dialogue, recorded voiceover playback, and live mic
    // input while recording) and smoothly lowers/raises the background music to match —
    // ducks the instant someone talks, eases back up the instant they go quiet.
    let videoDialogueAnalyser = null;
    let voiceoverPreviewAnalyser = null;
    let micAnalyser = null;
    let exportVoiceoverAnalyser = null; // set per-export inside getMixedAudioDestinationStream
    let exportBgMusicGains = [];         // [{gain, track}] set per-export inside getMixedAudioDestinationStream
    let duckAmount = 0; // 0 = full bg music volume, 1 = fully ducked
    const DUCK_RMS_THRESHOLD = 0.018;
    const DUCK_ATTACK = 0.35;  // how fast it ducks down when talking starts
    const DUCK_RELEASE = 0.05; // how fast it eases back up when talking stops
    const DUCK_DEPTH = 0.25;   // ducked level = bgMusicVolume * DUCK_DEPTH

    function isDuckingActive() {
        return duckAmount > 0.05;
    }

    function measureRms(analyser) {
        if (!analyser) return 0;
        const buffer = new Float32Array(analyser.fftSize);
        analyser.getFloatTimeDomainData(buffer);
        let sum = 0;
        for (let i = 0; i < buffer.length; i++) sum += buffer[i] * buffer[i];
        return Math.sqrt(sum / buffer.length);
    }

    function duckingTick() {
        if (!state.bgMusicDuckingEnabled || state.bgMusicTracks.length === 0) {
            // No active ducking — poll at 4 fps to stay responsive to changes
            // without hogging the main thread at 60 fps.
            setTimeout(() => requestAnimationFrame(duckingTick), 250);
            return;
        }

        const rms = Math.max(
            measureRms(videoDialogueAnalyser),
            measureRms(voiceoverPreviewAnalyser),
            measureRms(micAnalyser),
            measureRms(exportVoiceoverAnalyser)
        );
        const talking = rms > DUCK_RMS_THRESHOLD;

        duckAmount += talking ? (1 - duckAmount) * DUCK_ATTACK : (0 - duckAmount) * DUCK_RELEASE;
        if (duckAmount < 0.001) duckAmount = 0;

        // Live preview: apply to whichever track element(s) are currently audible.
        // (Each track keeps its own volume, so ducking scales each one proportionally
        // to its own level rather than one shared value.)
        state.bgMusicTracks.forEach(t => {
            const el = bgMusicTrackAudioEls.get(t.id);
            if (el && !el.paused) {
                const fullLevel = getBgMusicTrackVolume(t);
                const duckedLevel = fullLevel * DUCK_DEPTH;
                el.volume = Math.min(1.0, fullLevel - (fullLevel - duckedLevel) * duckAmount);
            }
        });

        // Export mix: one Web Audio gain node per track, all ridden by the same duck amount.
        if (exportBgMusicGains.length && audioCtx) {
            exportBgMusicGains.forEach(({ gain, track }) => {
                const fullLevel = getBgMusicTrackVolume(track);
                const duckedLevel = fullLevel * DUCK_DEPTH;
                const targetVolume = fullLevel - (fullLevel - duckedLevel) * duckAmount;
                gain.gain.setValueAtTime(targetVolume, audioCtx.currentTime);
            });
        }

        requestAnimationFrame(duckingTick);
    }
    requestAnimationFrame(duckingTick);
    
    // Expose Node references to window
    window.videoGainNode = null;

    function setAIDenoiseStatus(message, isError) {
        if (!aiDenoiseStatus) return;
        aiDenoiseStatus.textContent = message;
        aiDenoiseStatus.style.color = isError ? '#fca5a5' : '';
    }

    // The AI node sits between the speech filter and the existing gate. Keeping
    // the gate after RNNoise removes any residual room noise in pauses, while the
    // neural model handles noise overlapping the spoken frequency range.
    function routeAIDenoise(enabled) {
        if (!lowpassNode || !noiseGateGainNode || !noiseGateAnalyser) return;
        try { lowpassNode.disconnect(); } catch (e) {}
        try { if (aiDenoiseNode) aiDenoiseNode.disconnect(); } catch (e) {}

        if (enabled && aiDenoiseNode) {
            lowpassNode.connect(aiDenoiseNode);
            aiDenoiseNode.connect(noiseGateGainNode);
            aiDenoiseNode.connect(noiseGateAnalyser);
        } else {
            lowpassNode.connect(noiseGateGainNode);
            lowpassNode.connect(noiseGateAnalyser);
        }
    }

    async function setAIDenoiseEnabled(enabled) {
        if (!enabled) {
            state.isAiDenoiseActive = false;
            routeAIDenoise(false);
            if (aiDenoiseToggle) aiDenoiseToggle.checked = false;
            setAIDenoiseStatus('AI denoise বন্ধ। সাধারণ noise filter এখনো ব্যবহার করতে পারবেন।');
            return;
        }

        if (!audioCtx || !audioCtx.audioWorklet || !window.WebAssembly) {
            state.isAiDenoiseActive = false;
            if (aiDenoiseToggle) aiDenoiseToggle.checked = false;
            setAIDenoiseStatus('এই browser-এ AI denoise-এর জন্য প্রয়োজনীয় AudioWorklet/WebAssembly নেই।', true);
            return;
        }
        if (audioCtx.sampleRate !== 48000) {
            state.isAiDenoiseActive = false;
            if (aiDenoiseToggle) aiDenoiseToggle.checked = false;
            setAIDenoiseStatus('AI denoise বর্তমানে 48 kHz audio device-এ কাজ করে। সাধারণ noise filter চালু আছে।', true);
            return;
        }

        try {
            if (!aiDenoiseNode) {
                setAIDenoiseStatus('Local AI model প্রস্তুত হচ্ছে…');
                if (!aiDenoiseWorkletLoaded) {
                    aiDenoiseLoadPromise = aiDenoiseLoadPromise || audioCtx.audioWorklet.addModule('vendor/rnnoise/ai-denoise-worklet.js');
                    await aiDenoiseLoadPromise;
                    aiDenoiseWorkletLoaded = true;
                }
                // The user may have turned the option off while its local model
                // was loading; do not reconnect it after that explicit choice.
                if (!aiDenoiseToggle || !aiDenoiseToggle.checked) return;
                aiDenoiseNode = new AudioWorkletNode(audioCtx, 'ai-denoise-processor', {
                    channelCount: 2,
                    channelCountMode: 'explicit',
                    outputChannelCount: [2]
                });
                aiDenoiseNode.port.onmessage = (event) => {
                    if (event.data && event.data.type === 'error') {
                        console.error('AI denoise worklet error:', event.data.message);
                        state.isAiDenoiseActive = false;
                        routeAIDenoise(false);
                        if (aiDenoiseToggle) aiDenoiseToggle.checked = false;
                        setAIDenoiseStatus('AI denoise চালু করা যায়নি; সাধারণ filter ব্যবহার হচ্ছে।', true);
                    }
                };
            }
            routeAIDenoise(true);
            state.isAiDenoiseActive = true;
            if (aiDenoiseToggle) aiDenoiseToggle.checked = true;
            setAIDenoiseStatus('AI denoise চালু — audio আপনার browser-এর মধ্যেই process হচ্ছে।');
        } catch (error) {
            console.error('AI denoise setup failed:', error);
            state.isAiDenoiseActive = false;
            routeAIDenoise(false);
            if (aiDenoiseToggle) aiDenoiseToggle.checked = false;
            setAIDenoiseStatus((error && error.message) || 'AI denoise চালু করা যায়নি; সাধারণ filter ব্যবহার হচ্ছে।', true);
        }
    }
    
    // --- 1. Initialize Audio Context & DSP Chain ---
    window.initializeAudioSource = function() {
        if (audioCtx) return; // Already initialized
        
        try {
            const AudioContext = window.AudioContext || window.webkitAudioContext;
            audioCtx = new AudioContext();
            
            // Create MediaElementSource from the video tag
            videoSourceNode = audioCtx.createMediaElementSource(state.video);
            
            // Create Gain Node for video volume
            videoGainNode = audioCtx.createGain();
            videoGainNode.gain.setValueAtTime(state.videoVolume, audioCtx.currentTime);
            window.videoGainNode = videoGainNode;
            window._audioCtx = audioCtx; // expose for multitrack.js gain control

            // Voice Changer for the original video's own audio. Reuses the exact
            // same VoiceChangerEffect class as the voiceover, but is a SEPARATE
            // instance/profile so the video's own voice and the recorded voiceover
            // can (in theory) be changed independently. Defaults to 'none' (bypass)
            // and is only driven away from 'none' when the user checks the
            // "Also apply to original video audio" toggle.
            videoVoiceChanger = new VoiceChangerEffect(audioCtx);
            // Sync with whatever the user had already selected/toggled before the
            // video (and therefore this audio graph) finished loading.
            videoVoiceChanger.setProfile(state.applyVoiceChangerToVideo ? (state.voiceoverProfile || 'none') : 'none');
            window.videoVoiceChanger = videoVoiceChanger;

            // Create Biquad Filters for Noise Cancellation
            highpassNode = audioCtx.createBiquadFilter();
            highpassNode.type = 'highpass';
            // Default bypass: 10Hz (doesn't filter speech)
            highpassNode.frequency.setValueAtTime(10, 0);
            
            lowpassNode = audioCtx.createBiquadFilter();
            lowpassNode.type = 'lowpass';
            // Default bypass: 22000Hz (doesn't filter speech)
            lowpassNode.frequency.setValueAtTime(22000, 0);
            
            // Compressor acts as a gentle voice leveler and peak limiter. The
            // gate below is responsible for reducing silence; using a very high
            // compressor ratio here would otherwise make noise more noticeable.
            compressorNode = audioCtx.createDynamicsCompressor();
            compressorNode.threshold.setValueAtTime(-20, 0);
            compressorNode.knee.setValueAtTime(18, 0);
            compressorNode.ratio.setValueAtTime(3, 0);
            compressorNode.attack.setValueAtTime(0.008, 0);
            compressorNode.release.setValueAtTime(0.18, 0);
            
            // Makeup gain: automatically restores the loudness the compressor
            // takes away when Noise Cancellation is on. Without this, a low
            // gate threshold + high ratio crushes the entire voice signal
            // down near-silence with no way to bring the level back up.
            makeupGainNode = audioCtx.createGain();
            makeupGainNode.gain.setValueAtTime(1, 0);

            // Noise gate nodes
            noiseGateGainNode = audioCtx.createGain();
            noiseGateGainNode.gain.setValueAtTime(1, 0);
            window.noiseGateGainNode = noiseGateGainNode;

            noiseGateAnalyser = audioCtx.createAnalyser();
            noiseGateAnalyser.fftSize = 256;

            // Speaker-only mute switch. This sits AFTER makeupGainNode so it only
            // affects what comes out of the computer speakers during export/preview
            // muting. The export tap in getMixedAudioDestinationStream connects
            // directly off makeupGainNode (bypassing this node entirely), so muting
            // the speaker can never silence the recorded/exported audio again.
            speakerMuteGain = audioCtx.createGain();
            speakerMuteGain.gain.setValueAtTime(speakerMutedState ? 0 : currentSpeakerVolume, 0);
            window.speakerMuteGain = speakerMuteGain;

            // Link DSP chain: Source -> Volume -> VideoVoiceChanger -> Highpass -> Lowpass -> NoiseGate -> Compressor -> MakeupGain -> SpeakerMute -> Destination
            videoSourceNode.connect(videoGainNode);
            videoGainNode.connect(videoVoiceChanger.input);
            videoVoiceChanger.output.connect(highpassNode);
            highpassNode.connect(lowpassNode);
            lowpassNode.connect(noiseGateGainNode);
            lowpassNode.connect(noiseGateAnalyser); // Measure audio level before gating it
            noiseGateGainNode.connect(compressorNode);
            compressorNode.connect(makeupGainNode);
            makeupGainNode.connect(speakerMuteGain);
            speakerMuteGain.connect(audioCtx.destination);

            // Analyser tap for the auto-ducking engine (video's own dialogue).
            // Pure fan-out — does not touch the speaker/export routing above.
            videoDialogueAnalyser = audioCtx.createAnalyser();
            videoDialogueAnalyser.fftSize = 512;
            makeupGainNode.connect(videoDialogueAnalyser);

            // Continuously read how much the compressor is reducing the signal
            // (compressorNode.reduction, always <= 0 dB) and add that loudness
            // back via makeupGainNode. This is what keeps Noise Cancellation
            // from silencing the audio: the filters/gate still cut hiss and
            // low-level noise, but real speech gets its volume restored.
            (function pumpMakeupGain() {
                if (audioCtx) {
                    // 1. Process Noise Gate envelope follower
                    if (state.isNoiseCancelActive && noiseGateAnalyser && noiseGateGainNode) {
                        const array = new Float32Array(noiseGateAnalyser.fftSize);
                        noiseGateAnalyser.getFloatTimeDomainData(array);
                        
                        let sum = 0;
                        for (let i = 0; i < array.length; i++) {
                            sum += array[i] * array[i];
                        }
                        const rms = Math.sqrt(sum / array.length);
                        const db = rms > 0 ? 20 * Math.log10(rms) : -99;
                        
                        // Use a 5 dB hysteresis window: it only opens once speech is
                        // clearly above the threshold, but stays open until the level
                        // has genuinely fallen below it. This removes gate chatter and
                        // protects quiet syllables at the end of words.
                        const closeAt = state.noiseGateThreshold;
                        const openAt = closeAt + 5;
                        if (noiseGateIsOpen && db < closeAt) noiseGateIsOpen = false;
                        else if (!noiseGateIsOpen && db > openAt) noiseGateIsOpen = true;

                        // Fully silence during pauses (0.0 volume), preserving voice cleanly with smooth exponential ramp
                        const targetGateGain = noiseGateIsOpen ? 1.0 : 0.0;
                        const timeConstant = noiseGateIsOpen ? 0.012 : 0.12;
                        noiseGateGainNode.gain.setTargetAtTime(targetGateGain, audioCtx.currentTime, timeConstant);
                    } else if (noiseGateGainNode) {
                        noiseGateIsOpen = true;
                        noiseGateGainNode.gain.setTargetAtTime(1.0, audioCtx.currentTime, 0.05);
                    }

                    // 2. Process Compressor Auto Makeup Gain
                    if (compressorNode && makeupGainNode) {
                        if (state.isNoiseCancelActive) {
                            const reductionDb = compressorNode.reduction || 0; // negative dB
                            // Cap compensation at +4dB so we don't blast
                            // residual background noise back up to full volume.
                            const compensationDb = Math.min(4, -reductionDb);
                            const targetGain = Math.pow(10, compensationDb / 20);
                            makeupGainNode.gain.setTargetAtTime(targetGain, audioCtx.currentTime, 0.08);
                        } else {
                            makeupGainNode.gain.setTargetAtTime(1, audioCtx.currentTime, 0.08);
                        }
                    }
                }
                requestAnimationFrame(pumpMakeupGain);
            })();
            
            // Route recorded voiceover preview element through AudioContext
            const voiceoverAudioPreviewEl = document.getElementById('voiceover-audio-preview');
            if (voiceoverAudioPreviewEl) {
                voiceoverMediaSource = audioCtx.createMediaElementSource(voiceoverAudioPreviewEl);
                voiceoverVoiceChanger = new VoiceChangerEffect(audioCtx);
                voiceoverVolumeGain = audioCtx.createGain();
                
                voiceoverVolumeGain.gain.setValueAtTime(state.voiceoverVolume, 0);
                voiceoverVoiceChanger.setProfile(state.voiceoverProfile || 'none');
                
                // Connect preview stream: voiceoverAudioPreviewEl -> voiceoverMediaSource -> VoiceChanger -> VolumeGain -> DSP Chain (for Noise Cancellation)
                voiceoverMediaSource.connect(voiceoverVoiceChanger.input);
                voiceoverVoiceChanger.output.connect(voiceoverVolumeGain);
                voiceoverVolumeGain.connect(highpassNode);

                // Analyser tap for the auto-ducking engine (recorded voiceover during preview)
                voiceoverPreviewAnalyser = audioCtx.createAnalyser();
                voiceoverPreviewAnalyser.fftSize = 512;
                voiceoverVolumeGain.connect(voiceoverPreviewAnalyser);
                
                // Expose to window for external adjustments
                window.voiceoverVoiceChanger = voiceoverVoiceChanger;
                window.voiceoverVolumeGain = voiceoverVolumeGain;
                
                // Ensure audio context resumes when voiceover preview starts playing
                voiceoverAudioPreviewEl.addEventListener('play', () => {
                    if (audioCtx && audioCtx.state === 'suspended') {
                        audioCtx.resume();
                    }
                });
            }
            
            // Try requesting Mic access early for step 3 prep
            requestMicrophoneAccess();

            // A restored project may have its enhancement settings ready before
            // the media element creates this audio graph. Apply them now that the
            // graph exists instead of silently dropping the AI preference.
            applyNoiseCancelSettings();
            if (state.isAiDenoiseActive) setAIDenoiseEnabled(true);
        } catch (e) {
            console.error("Failed to initialize Web Audio API", e);
        }
    };

    let currentSpeakerVolume = 1.0;
    let speakerMutedState = false;
    window.currentSpeakerVolume = currentSpeakerVolume;
    window.speakerMutedState = speakerMutedState;

    window.setSpeakerMuted = function(muted) {
        speakerMutedState = !!muted;
        window.speakerMutedState = speakerMutedState;

        if (state.video) {
            try {
                state.video.muted = speakerMutedState;
            } catch (e) {}
        }

        if (speakerMuteGain && audioCtx) {
            if (audioCtx.state === 'suspended') {
                audioCtx.resume().catch(function () {});
            }
            try {
                speakerMuteGain.gain.cancelScheduledValues(audioCtx.currentTime);
                speakerMuteGain.gain.setValueAtTime(speakerMutedState ? 0 : currentSpeakerVolume, audioCtx.currentTime);
            } catch (e) {
                try { speakerMuteGain.gain.value = speakerMutedState ? 0 : currentSpeakerVolume; } catch (err) {}
            }
        }

        const bgMusicPreview = document.getElementById('bgmusic-audio-preview');
        if (bgMusicPreview) {
            bgMusicPreview.muted = speakerMutedState;
        }

        return true;
    };
    
    window.setSpeakerVolume = function(vol) {
        vol = Math.max(0, Math.min(1, typeof vol === 'number' ? vol : parseFloat(vol) || 0));
        currentSpeakerVolume = vol;
        window.currentSpeakerVolume = currentSpeakerVolume;

        if (state.video) {
            try {
                state.video.volume = vol;
                if (vol > 0 && state.video.muted && !speakerMutedState) {
                    state.video.muted = false;
                }
            } catch (e) {}
        }

        if (speakerMuteGain && audioCtx) {
            if (audioCtx.state === 'suspended') {
                audioCtx.resume().catch(function () {});
            }
            if (!speakerMutedState) {
                try {
                    speakerMuteGain.gain.cancelScheduledValues(audioCtx.currentTime);
                    speakerMuteGain.gain.setValueAtTime(vol, audioCtx.currentTime);
                } catch (e) {
                    try { speakerMuteGain.gain.value = vol; } catch (err) {}
                }
            }
        }

        const bgMusicPreview = document.getElementById('bgmusic-audio-preview');
        if (bgMusicPreview) {
            const bgVol = (state.bgMusicVolume !== undefined ? state.bgMusicVolume : 0.8);
            bgMusicPreview.volume = Math.max(0, Math.min(1, bgVol * vol));
        }

        return true;
    };
    
    // Resume audio context when playing
    state.video.addEventListener('play', () => {
        if (audioCtx && audioCtx.state === 'suspended') {
            audioCtx.resume();
        }
    });
    
    // --- 2. DSP Settings Changes (Noise Cancel) ---
    function applyNoiseCancelSettings() {
        if (noiseLevelContainer) {
            noiseLevelContainer.style.display = state.isNoiseCancelActive ? 'block' : 'none';
        }
        if (!audioCtx || !highpassNode || !lowpassNode || !compressorNode) return;
        
        if (state.isNoiseCancelActive) {
            // Speech-focused bandpass: removes low fan/handling rumble while keeping
            // upper vocal clarity (and full 48kHz band when AI Denoise is active).
            highpassNode.frequency.setValueAtTime(100, audioCtx.currentTime);
            lowpassNode.frequency.setValueAtTime(state.isAiDenoiseActive ? 22000 : 14000, audioCtx.currentTime);
            
            // Gentle leveling so noise floor is not aggressively pumped up.
            compressorNode.threshold.setValueAtTime(-16, audioCtx.currentTime);
            compressorNode.ratio.setValueAtTime(2.2, audioCtx.currentTime);
            noiseGateIsOpen = true;
        } else {
            // Bypass filters
            highpassNode.frequency.setValueAtTime(10, audioCtx.currentTime);
            lowpassNode.frequency.setValueAtTime(22000, audioCtx.currentTime);
            
            // Reset compressor to mild settings
            compressorNode.threshold.setValueAtTime(-20, audioCtx.currentTime);
            compressorNode.ratio.setValueAtTime(3, audioCtx.currentTime);
            noiseGateIsOpen = true;
            if (state.isAiDenoiseActive) setAIDenoiseEnabled(false);
        }
    }

    noiseCancelToggle.addEventListener('change', (e) => {
        state.isNoiseCancelActive = e.target.checked;
        if (noiseLevelContainer) {
            noiseLevelContainer.style.display = e.target.checked ? 'block' : 'none';
        }
        if (e.target.checked && !audioCtx && typeof window.initializeAudioSource === 'function') {
            try { window.initializeAudioSource(); } catch (_) {}
        }
        applyNoiseCancelSettings();
    });
    
    noiseGateSlider.addEventListener('input', (e) => {
        state.noiseGateThreshold = parseInt(e.target.value);
        noiseGateVal.innerText = state.noiseGateThreshold + ' dB';
    });

    if (noiseLevelContainer && noiseCancelToggle) {
        noiseLevelContainer.style.display = (state.isNoiseCancelActive || noiseCancelToggle.checked) ? 'block' : 'none';
    }

    if (aiDenoiseToggle) {
        aiDenoiseToggle.addEventListener('change', async (e) => {
            if (e.target.checked && !state.isNoiseCancelActive) {
                state.isNoiseCancelActive = true;
                if (noiseCancelToggle) noiseCancelToggle.checked = true;
                applyNoiseCancelSettings();
            }
            await setAIDenoiseEnabled(e.target.checked);
        });
    }
    
    // --- 3. Microphone Access Check ---
    async function requestMicrophoneAccess() {
        try {
            // Explicitly request the browser's own native noise-reduction DSP
            // (separate from our own highpass/lowpass/gate chain below). Chrome/
            // Edge/Firefox all implement real adaptive noise suppression + echo
            // cancellation + auto-gain at the OS/browser level for getUserMedia,
            // which does a much better job on noise that overlaps the speech
            // frequency range than a static filter ever can. Falls back to plain
            // { audio: true } if a browser rejects these as invalid constraints.
            const micConstraints = {
                audio: {
                    echoCancellation: true,
                    noiseSuppression: true,
                    autoGainControl: true,
                    channelCount: 1
                }
            };
            try {
                micStream = await navigator.mediaDevices.getUserMedia(micConstraints);
            } catch (constraintErr) {
                console.warn('Advanced mic constraints rejected, falling back to basic audio:true', constraintErr);
                micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
            }

            // Analyser tap for the auto-ducking engine (live mic input while recording).
            // Connected for analysis only — never routed to any destination, so it can't cause feedback.
            if (audioCtx) {
                try {
                    const micSourceNode = audioCtx.createMediaStreamSource(micStream);
                    micAnalyser = audioCtx.createAnalyser();
                    micAnalyser.fftSize = 512;
                    micSourceNode.connect(micAnalyser);
                } catch (e) {
                    console.warn('Could not attach mic analyser for auto-ducking', e);
                }
            }
            
            // Update UI
            micStatus.classList.add('active');
            micStatus.innerHTML = '<i class="fa-solid fa-microphone"></i> <span>Microphone Connected</span>';
            recordVoiceBtn.disabled = false;
        } catch (err) {
            console.warn("Microphone access denied or unavailable", err);
            micStatus.classList.remove('active');
            micStatus.innerHTML = '<i class="fa-solid fa-microphone-slash"></i> <span>Microphone blocked or not found</span>';
            recordVoiceBtn.disabled = true;
        }
    }
    
    // --- 4. Voiceover Recording Loop ---
    recordVoiceBtn.addEventListener('click', () => {
        if (!micStream) return;
        
        recordedChunks = [];
        mediaRecorder = new MediaRecorder(micStream);
        
        mediaRecorder.ondataavailable = (e) => {
            if (e.data.size > 0) {
                recordedChunks.push(e.data);
            }
        };
        
        mediaRecorder.onstop = async () => {
            const rawBlob = new Blob(recordedChunks, { type: mediaRecorder.mimeType || 'audio/webm' });
            state.voiceoverRawBlob = rawBlob;
            await applyVoiceChangerToRecordedVoiceover(state.voiceoverProfile || 'none');
            state.voiceoverRecorded = true;
            
            // Show preview player
            voiceoverPreviewBox.style.display = 'block';
            voiceoverVolumeContainer.style.display = 'block';
            
            // Stop UI animation
            micStatus.classList.remove('recording');
            micStatus.classList.add('active');
            micStatus.innerHTML = '<i class="fa-solid fa-microphone"></i> <span>Microphone Connected</span>';
            
            recordVoiceBtn.style.display = 'inline-flex';
            stopRecordBtn.style.display = 'none';
        };
        
        // Start playing the video from the start trim position
        state.video.currentTime = state.startTime;
        state.video.play();
        state.isPlaying = true;
        document.getElementById('play-pause-btn').innerHTML = '<i class="fa-solid fa-pause"></i>';
        
        // Start recording
        mediaRecorder.start();
        isRecording = true;
        window.isRecordingVoiceover = true;
        
        // Update UI
        micStatus.classList.add('recording');
        micStatus.innerHTML = '<i class="fa-solid fa-record-vinyl"></i> <span>Recording Voiceover...</span>';
        recordVoiceBtn.style.display = 'none';
        stopRecordBtn.style.display = 'inline-flex';
    });
    
    stopRecordBtn.addEventListener('click', () => {
        if (!isRecording) return;
        
        mediaRecorder.stop();
        state.video.pause();
        state.isPlaying = false;
        document.getElementById('play-pause-btn').innerHTML = '<i class="fa-solid fa-play"></i>';
        
        isRecording = false;
        window.isRecordingVoiceover = false;
    });
    
    deleteVoiceBtn.addEventListener('click', () => {
        state.voiceoverRawBlob = null;
        state.voiceoverBlob = null;
        state.voiceoverUrl = null;
        state.voiceoverRecorded = false;
        voiceoverAudioPreview.src = '';
        voiceoverPreviewBox.style.display = 'none';
        voiceoverVolumeContainer.style.display = 'none';
    });

    // ============================================================
    // [9-9] Text-to-Speech Voiceover (Experimental)
    // ------------------------------------------------------------
    // Uses the browser SpeechSynthesis API to speak user text, then
    // captures the spoken audio into a blob that flows through the
    // existing voiceover pipeline (state.voiceoverBlob / preview /
    // export). TTS audio is captured from the AudioContext output
    // destination via MediaRecorder — supported in Chromium-based
    // browsers; quality of bn-BD voices varies by platform.
    // ============================================================
    const ttsText = document.getElementById('tts-text');
    const ttsLang = document.getElementById('tts-lang');
    const ttsVoice = document.getElementById('tts-voice');
    const ttsRate = document.getElementById('tts-rate');
    const ttsPitch = document.getElementById('tts-pitch');
    const ttsRateVal = document.getElementById('tts-rate-val');
    const ttsPitchVal = document.getElementById('tts-pitch-val');
    const ttsPlayBtn = document.getElementById('tts-play-btn');
    const ttsStopBtn = document.getElementById('tts-stop-btn');
    const ttsDownloadBtn = document.getElementById('tts-download-btn');
    const ttsRecordBtn = document.getElementById('tts-record-btn');
    const ttsStatus = document.getElementById('tts-status');

    if (ttsRate) {
        const updateRateLabel = () => {
            if (ttsRateVal) ttsRateVal.textContent = Number(ttsRate.value || 1).toFixed(1);
        };
        ttsRate.addEventListener('input', updateRateLabel);
        updateRateLabel();
    }
    if (ttsPitch) {
        const updatePitchLabel = () => {
            if (ttsPitchVal) ttsPitchVal.textContent = Number(ttsPitch.value || 1).toFixed(1);
        };
        ttsPitch.addEventListener('input', updatePitchLabel);
        updatePitchLabel();
    }

    let ttsVoicesLoaded = false;
    let ttsUtterance = null;

    function populateTtsVoices() {
        if (!('speechSynthesis' in window)) return;
        const voices = window.speechSynthesis.getVoices();
        if (ttsVoice) {
            const current = ttsVoice.value;
            ttsVoice.innerHTML = '<option value="">Default</option>';
            voices.forEach((v, i) => {
                const opt = document.createElement('option');
                opt.value = String(i);
                opt.innerText = `${v.name} (${v.lang})`;
                ttsVoice.appendChild(opt);
            });
            if (current) ttsVoice.value = current;
        }
        ttsVoicesLoaded = true;
    }

    if ('speechSynthesis' in window) {
        populateTtsVoices();
        window.speechSynthesis.onvoiceschanged = populateTtsVoices;
    } else if (ttsStatus) {
        ttsStatus.style.display = 'block';
        ttsStatus.innerText = '⚠️ এই ব্রাউজারে Text-to-Speech সাপোর্ট করে না।';
    }

    function buildTtsUtterance() {
        const text = (ttsText && ttsText.value || '').trim();
        if (!text) return null;
        const u = new SpeechSynthesisUtterance(text);
        u.lang = (ttsLang && ttsLang.value) || 'bn-BD';
        if (ttsVoicesLoaded && ttsVoice && ttsVoice.value) {
            const voices = window.speechSynthesis.getVoices();
            const v = voices[parseInt(ttsVoice.value, 10)];
            if (v) u.voice = v;
        }
        return u;
    }

    function showTtsStatus(msg) {
        if (!ttsStatus) return;
        ttsStatus.style.display = msg ? 'block' : 'none';
        ttsStatus.innerText = msg || '';
    }

    let ttsAudioPreviewEl = null;
    let lastTtsCache = { key: '', blob: null };

    async function fetchTtsAudioBlob(ttsInputText) {
        const selectedLang = (ttsLang && ttsLang.value) || 'edge-studio:bn-BD-PradeepNeural';
        const rateVal = parseFloat((ttsRate && ttsRate.value) || '1') || 1;
        const pitchVal = parseFloat((ttsPitch && ttsPitch.value) || '1') || 1;
        const cacheKey = `${selectedLang}|${rateVal}|${pitchVal}|${ttsInputText}`;
        if (lastTtsCache.blob && lastTtsCache.key === cacheKey) {
            return lastTtsCache.blob;
        }

        const isStudio = selectedLang.startsWith('edge-studio:');
        const isEdgeNeural = isStudio || selectedLang.startsWith('edge:');
        const voiceName = isStudio ? selectedLang.slice(12) : selectedLang.slice(5);
        const payload = isEdgeNeural
            ? {
                provider: 'edge-neural',
                voice: voiceName,
                studio: isStudio,
                rate: rateVal,
                pitch: pitchVal,
                text: ttsInputText
            }
            : {
                provider: 'free-google',
                voice: selectedLang,
                text: ttsInputText
            };

        const response = await fetch('/api/tts-proxy', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        if (!response.ok) {
            const errJson = await response.json().catch(() => null);
            throw new Error((errJson && errJson.error) || ('TTS proxy response error: ' + response.status));
        }
        const blob = await response.blob();
        lastTtsCache = { key: cacheKey, blob };
        return blob;
    }

    if (ttsDownloadBtn) {
        ttsDownloadBtn.addEventListener('click', async () => {
            const text = (ttsText && ttsText.value || '').trim();
            if (!text) { showTtsStatus('দয়া করে ডাউনলোডের জন্য কিছু টেক্সট লিখুন।'); return; }
            const origHtml = ttsDownloadBtn.innerHTML;
            ttsDownloadBtn.disabled = true;
            ttsDownloadBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> তৈরি হচ্ছে...';
            showTtsStatus('📥 MP3 অডিও তৈরি হচ্ছে...');
            try {
                const blob = await fetchTtsAudioBlob(text);
                if (!blob || blob.size === 0) throw new Error('অডিও ফাইল খালি');
                const dlUrl = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = dlUrl;
                a.download = `voiceover_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.mp3`;
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(() => URL.revokeObjectURL(dlUrl), 4000);
                showTtsStatus('✅ MP3 ডাউনলোড সম্পন্ন হয়েছে!');
            } catch (err) {
                showTtsStatus('⚠️ ডাউনলোড করা যায়নি: ' + (err && err.message ? err.message : 'অজানা ত্রুটি'));
            } finally {
                ttsDownloadBtn.disabled = false;
                ttsDownloadBtn.innerHTML = origHtml;
            }
        });
    }

    if (ttsPlayBtn) {
        ttsPlayBtn.addEventListener('click', async () => {
            const text = (ttsText && ttsText.value || '').trim();
            if (!text) { showTtsStatus('দয়া করে ভয়েসওভারের জন্য কিছু টেক্সট লিখুন।'); return; }

            const lang = (ttsLang && ttsLang.value) || 'bn-BD';
            if (ttsPlayBtn) ttsPlayBtn.style.display = 'none';
            if (ttsStopBtn) ttsStopBtn.style.display = 'inline-flex';
            showTtsStatus('🔊 বাংলা ভয়েস লোড হচ্ছে...');

            try {
                if (ttsAudioPreviewEl) {
                    ttsAudioPreviewEl.pause();
                    ttsAudioPreviewEl = null;
                }

                // Use the server TTS proxy (Edge Neural AI or Google Translate TTS)
                const blob = await fetchTtsAudioBlob(text);
                let playUrl = URL.createObjectURL(blob);

                // If a voice changer profile is selected, process it through the WSOLA DSP engine
                if (state.voiceoverProfile && state.voiceoverProfile !== 'none') {
                    try {
                        const actx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
                        const abuf = await blob.arrayBuffer();
                        const decBuf = await actx.decodeAudioData(abuf);
                        const processedBuf = await processVoiceChangerAudioBuffer(actx, decBuf, state.voiceoverProfile);
                        const wavBlob = bufferToWavBlob(processedBuf);
                        playUrl = URL.createObjectURL(wavBlob);
                    } catch (dspErr) {
                        console.warn('DSP preview error, playing original TTS:', dspErr);
                    }
                }

                ttsAudioPreviewEl = new Audio(playUrl);
                showTtsStatus('🔊 বাজানো হচ্ছে...');

                ttsAudioPreviewEl.onended = () => {
                    if (ttsPlayBtn) ttsPlayBtn.style.display = 'inline-flex';
                    if (ttsStopBtn) ttsStopBtn.style.display = 'none';
                    showTtsStatus('');
                };

                ttsAudioPreviewEl.onerror = () => {
                    if (ttsPlayBtn) ttsPlayBtn.style.display = 'inline-flex';
                    if (ttsStopBtn) ttsStopBtn.style.display = 'none';
                    showTtsStatus('⚠️ টেক্সট বাজানো যায়নি।');
                };

                await ttsAudioPreviewEl.play();
            } catch (err) {
                console.warn('TTS proxy failed:', err);
                const selectedLang = (ttsLang && ttsLang.value) || '';
                if (!selectedLang.startsWith('edge:') && !selectedLang.startsWith('bn') && 'speechSynthesis' in window) {
                    const u = buildTtsUtterance();
                    window.speechSynthesis.cancel();
                    u.onend = () => {
                        if (ttsPlayBtn) ttsPlayBtn.style.display = 'inline-flex';
                        if (ttsStopBtn) ttsStopBtn.style.display = 'none';
                        showTtsStatus('');
                    };
                    u.onerror = () => {
                        if (ttsPlayBtn) ttsPlayBtn.style.display = 'inline-flex';
                        if (ttsStopBtn) ttsStopBtn.style.display = 'none';
                        showTtsStatus('⚠️ টেক্সট বাজানো যায়নি।');
                    };
                    ttsUtterance = u;
                    window.speechSynthesis.speak(u);
                } else {
                    if (ttsPlayBtn) ttsPlayBtn.style.display = 'inline-flex';
                    if (ttsStopBtn) ttsStopBtn.style.display = 'none';
                    showTtsStatus('⚠️ ভয়েস তৈরি করা যায়নি: ' + (err && err.message ? err.message : 'অজানা ত্রুটি'));
                }
            }
        });
    }

    if (ttsStopBtn) {
        ttsStopBtn.addEventListener('click', () => {
            if (ttsAudioPreviewEl) {
                ttsAudioPreviewEl.pause();
                ttsAudioPreviewEl = null;
            }
            if ('speechSynthesis' in window) window.speechSynthesis.cancel();
            if (ttsPlayBtn) ttsPlayBtn.style.display = 'inline-flex';
            if (ttsStopBtn) ttsStopBtn.style.display = 'none';
            showTtsStatus('');
        });
    }

    // Apply voice changer DSP to stored voiceover raw audio and refresh player
    async function applyVoiceChangerToRecordedVoiceover(profileName) {
        if (!state.voiceoverRawBlob) return;
        const profile = profileName || state.voiceoverProfile || 'none';
        if (profile === 'none') {
            state.voiceoverBlob = state.voiceoverRawBlob;
            state.voiceoverUrl = URL.createObjectURL(state.voiceoverRawBlob);
            if (voiceoverAudioPreview) voiceoverAudioPreview.src = state.voiceoverUrl;
            return;
        }
        try {
            const actx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
            const abuf = await state.voiceoverRawBlob.arrayBuffer();
            const decBuf = await actx.decodeAudioData(abuf);
            const processedBuf = await processVoiceChangerAudioBuffer(actx, decBuf, profile);
            const wavBlob = bufferToWavBlob(processedBuf);
            state.voiceoverBlob = wavBlob;
            state.voiceoverUrl = URL.createObjectURL(wavBlob);
            if (voiceoverAudioPreview) voiceoverAudioPreview.src = state.voiceoverUrl;
        } catch (e) {
            console.error('Voice changer buffer processing error:', e);
            state.voiceoverBlob = state.voiceoverRawBlob;
            state.voiceoverUrl = URL.createObjectURL(state.voiceoverRawBlob);
            if (voiceoverAudioPreview) voiceoverAudioPreview.src = state.voiceoverUrl;
        }
    }
    window.applyVoiceChangerToRecordedVoiceover = applyVoiceChangerToRecordedVoiceover;

    if (ttsRecordBtn) {
        ttsRecordBtn.addEventListener('click', async () => {
            const text = (ttsText && ttsText.value || '').trim();
            if (!text) {
                showTtsStatus('দয়া করে ভয়েসওভারের জন্য কিছু টেক্সট লিখুন।');
                return;
            }

            if (ttsRecordBtn) ttsRecordBtn.disabled = true;
            showTtsStatus('🎙️ ভয়েসওভার তৈরি হচ্ছে...');

            try {
                const selectedLang = (ttsLang && ttsLang.value) || 'edge-studio:bn-BD-PradeepNeural';
                const isStudio = selectedLang.startsWith('edge-studio:');
                const isEdgeNeural = isStudio || selectedLang.startsWith('edge:');
                const voiceName = isStudio ? selectedLang.slice(12) : selectedLang.slice(5);
                const response = await fetch('/api/tts-proxy', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify(
                        isEdgeNeural
                            ? {
                                provider: 'edge-neural',
                                voice: voiceName,
                                studio: isStudio,
                                rate: parseFloat((ttsRate && ttsRate.value) || '1') || 1,
                                pitch: parseFloat((ttsPitch && ttsPitch.value) || '1') || 1,
                                text: text
                            }
                            : {
                                provider: 'free-google',
                                voice: selectedLang,
                                text: text
                            }
                    )
                });

                if (!response.ok) {
                    const errData = await response.json().catch(() => ({}));
                    throw new Error(errData.error || `HTTP error! status: ${response.status}`);
                }

                const blob = await response.blob();
                if (!blob || blob.size === 0) {
                    throw new Error('অডিও ফাইল খালি (Empty audio returned)');
                }

                // Store raw blob & apply voice changer
                state.voiceoverRawBlob = blob;
                await applyVoiceChangerToRecordedVoiceover(state.voiceoverProfile || 'none');
                state.voiceoverRecorded = true;

                if (voiceoverPreviewBox) voiceoverPreviewBox.style.display = 'block';
                if (voiceoverVolumeContainer) voiceoverVolumeContainer.style.display = 'block';
                
                showTtsStatus('✅ ভয়েসওভার তৈরি হয়েছে! এক্সপোর্ট করার আগে প্রিভিউ শুনুন।');
            } catch (err) {
                console.error('TTS voiceover generation failed:', err);
                showTtsStatus('⚠️ ভয়েসওভার তৈরি করতে সমস্যা হয়েছে: ' + (err && err.message ? err.message : err));
            } finally {
                if (ttsRecordBtn) ttsRecordBtn.disabled = false;
            }
        });
    }
    
    // Voiceover volume controls
    voiceoverVolumeSlider.addEventListener('input', (e) => {
        state.voiceoverVolume = parseInt(e.target.value) / 100;
        voiceoverVolumeVal.innerText = e.target.value + '%';
        
        // Update preview player element volume
        voiceoverAudioPreview.volume = Math.min(1.0, state.voiceoverVolume);
        
        // Also update the Web Audio Gain Node to stay in sync
        if (window.voiceoverVolumeGain && audioCtx) {
            window.voiceoverVolumeGain.gain.setValueAtTime(state.voiceoverVolume, audioCtx.currentTime);
        }
    });

    // Voice Changer Select Controls
    if (voiceChangerSelect) {
        voiceChangerSelect.value = state.voiceoverProfile || 'none';
        voiceChangerSelect.addEventListener('change', async (e) => {
            state.voiceoverProfile = e.target.value;
            if (window.voiceoverVoiceChanger) {
                window.voiceoverVoiceChanger.setProfile(state.voiceoverProfile);
            }
            if (state.voiceoverRawBlob) {
                await applyVoiceChangerToRecordedVoiceover(state.voiceoverProfile);
            }
            // Keep the original video's own voice changer in sync, but only if
            // the user has opted into applying it there too.
            if (window.videoVoiceChanger && state.applyVoiceChangerToVideo) {
                window.videoVoiceChanger.setProfile(state.voiceoverProfile);
            }
        });
    }

    // "Also apply to original video audio" toggle
    if (voiceChangerApplyVideoToggle) {
        voiceChangerApplyVideoToggle.checked = !!state.applyVoiceChangerToVideo;
        voiceChangerApplyVideoToggle.addEventListener('change', (e) => {
            state.applyVoiceChangerToVideo = e.target.checked;
            if (window.videoVoiceChanger) {
                // When ON, mirror whatever profile is currently selected.
                // When OFF, force back to 'none' so the video's own audio is untouched.
                window.videoVoiceChanger.setProfile(state.applyVoiceChangerToVideo ? (state.voiceoverProfile || 'none') : 'none');
            }
        });
    }

    // ============================================================
    // [10-1] TTS External API (OpenAI / ElevenLabs) Implementation
    // ============================================================
    const extTtsProvider = document.getElementById('ext-tts-provider');
    const extTtsKey = document.getElementById('ext-tts-key');
    const extTtsVoice = document.getElementById('ext-tts-voice');
    const extTtsText = document.getElementById('ext-tts-text');
    const extTtsGenerateBtn = document.getElementById('ext-tts-generate-btn');
    const extTtsSaveKeyBtn = document.getElementById('ext-tts-save-key-btn');
    const extTtsStatus = document.getElementById('ext-tts-status');

    // Load saved API key from localStorage
    if (extTtsKey) {
        const savedKey = localStorage.getItem('ext_tts_api_key');
        if (savedKey) {
            extTtsKey.value = savedKey;
        }
    }

    if (extTtsSaveKeyBtn) {
        extTtsSaveKeyBtn.addEventListener('click', () => {
            const key = extTtsKey.value.trim();
            localStorage.setItem('ext_tts_api_key', key);
            alert('API Key সফলভাবে সেভ করা হয়েছে!');
        });
    }

    if (extTtsGenerateBtn) {
        extTtsGenerateBtn.addEventListener('click', async () => {
            const provider = extTtsProvider.value;
            const apiKey = extTtsKey.value.trim();
            const voice = extTtsVoice.value.trim();
            const text = extTtsText.value.trim();

            if (!text) {
                alert('অনুগ্রহ করে টেক্সট লিখুন।');
                return;
            }
            if (!apiKey) {
                alert('অনুগ্রহ করে API Key প্রদান করুন।');
                return;
            }

            extTtsStatus.style.display = 'block';
            extTtsStatus.innerText = '⏳ ক্লাউড থেকে ভয়েস জেনারেট হচ্ছে...';
            extTtsGenerateBtn.disabled = true;

            try {
                const response = await fetch('/api/tts-proxy', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ provider, apiKey, voice, text })
                });

                if (!response.ok) {
                    const errData = await response.json();
                    throw new Error(errData.error || `HTTP error! status: ${response.status}`);
                }

                const blob = await response.blob();
                state.voiceoverBlob = blob;
                state.voiceoverUrl = URL.createObjectURL(blob);
                state.voiceoverRecorded = true;

                if (voiceoverAudioPreview) voiceoverAudioPreview.src = state.voiceoverUrl;
                if (voiceoverPreviewBox) voiceoverPreviewBox.style.display = 'block';
                if (voiceoverVolumeContainer) voiceoverVolumeContainer.style.display = 'block';

                extTtsStatus.innerText = '✅ ভয়েসওভার সফলভাবে তৈরি হয়েছে এবং ভিডিওতে যুক্ত করা হয়েছে!';
            } catch (err) {
                console.error(err);
                extTtsStatus.innerText = '⚠️ ভুল হয়েছে: ' + err.message;
            } finally {
                extTtsGenerateBtn.disabled = false;
            }
        });
    }

    // --- 4B. Background Music: multi-track timeline (v2.3) ---
    bgMusicDropzone.addEventListener('click', () => bgMusicInput.click());

    bgMusicInput.addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (file) addBgMusicTrack(file);
        bgMusicInput.value = '';
    });

    // Allow drag & drop onto the dropzone too, consistent with video/logo dropzones
    bgMusicDropzone.addEventListener('dragover', (e) => {
        e.preventDefault();
        bgMusicDropzone.classList.add('drag-over');
    });
    bgMusicDropzone.addEventListener('dragleave', () => {
        bgMusicDropzone.classList.remove('drag-over');
    });
    bgMusicDropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        bgMusicDropzone.classList.remove('drag-over');
        const file = e.dataTransfer.files[0];
        if (file && file.type.startsWith('audio/')) {
            addBgMusicTrack(file);
        }
    });

    if (bgMusicTrackStartInput) {
        bgMusicTrackStartInput.addEventListener('input', (e) => {
            const t = state.bgMusicTracks.find(x => x.id === state.selectedBgMusicTrackId);
            if (t) {
                t.startSec = Math.max(0, parseFloat(e.target.value) || 0);
                renderBgMusicTrackList();
            }
        });
    }

    if (bgMusicTrackEndInput) {
        bgMusicTrackEndInput.addEventListener('input', (e) => {
            const t = state.bgMusicTracks.find(x => x.id === state.selectedBgMusicTrackId);
            if (t) {
                const v = e.target.value.trim();
                t.endSec = (v === '') ? null : Math.max(t.startSec + 0.1, parseFloat(v) || (t.startSec + 1));
                renderBgMusicTrackList();
            }
        });
    }

    if (bgMusicTrackLoopModeSelect) {
        bgMusicTrackLoopModeSelect.addEventListener('change', (e) => {
            const t = state.bgMusicTracks.find(x => x.id === state.selectedBgMusicTrackId);
            if (t) {
                t.loopMode = e.target.value;
                renderBgMusicTrackList();
            }
        });
    }

    if (bgMusicTrackVolumeSlider) {
        bgMusicTrackVolumeSlider.addEventListener('input', (e) => {
            const t = state.bgMusicTracks.find(x => x.id === state.selectedBgMusicTrackId);
            if (t) {
                const pct = Math.max(0, Math.min(100, Number(e.target.value) || 0));
                t.volume = pct / 100;
                bgMusicTrackVolumeVal.innerText = pct + '%';
                const el = bgMusicTrackAudioEls.get(t.id);
                if (el) el.volume = getBgMusicTrackVolume(t);
                if (window.triggerAutoSave) window.triggerAutoSave();
            }
        });
    }

    if (removeBgMusicTrackBtn) {
        removeBgMusicTrackBtn.addEventListener('click', () => {
            if (state.selectedBgMusicTrackId) removeBgMusicTrack(state.selectedBgMusicTrackId);
        });
    }

    if (bgMusicDuckingToggle) {
        bgMusicDuckingToggle.addEventListener('change', (e) => {
            state.bgMusicDuckingEnabled = e.target.checked;
            if (window.triggerAutoSave) window.triggerAutoSave();
        });
    }

    if (bgMusicMuteOriginalToggle) {
        bgMusicMuteOriginalToggle.checked = !!state.bgMusicMuteOriginal;
        bgMusicMuteOriginalToggle.addEventListener('change', (e) => {
            state.bgMusicMuteOriginal = e.target.checked;
            if (window.videoGainNode && audioCtx && !speakerMutedState) {
                const fullVol = (state.videoVolume !== undefined) ? state.videoVolume : 1.0;
                if (!state.bgMusicMuteOriginal) {
                    window.videoGainNode.gain.linearRampToValueAtTime(fullVol, audioCtx.currentTime + 0.05);
                    _bgMusicVideoGainActive = false;
                }
            }
            if (window.triggerAutoSave) window.triggerAutoSave();
        });
    }



    // --- 5. Sync Voiceover during preview playback ---
    // (Background music playback/looping/switching-between-tracks is handled entirely
    // by the always-on bgMusicSyncTick() loop above — it doesn't need onPlaybackStart/
    // onPlaybackStop hooks because it already checks state.video.paused every frame.)
    window.onPlaybackStart = function() {
        if (state.voiceoverRecorded && state.voiceoverUrl) {
            // Seek and play voiceover preview synced to current playback time relative to trim start
            const currentVideoOffset = state.video.currentTime - state.startTime;
            
            if (currentVideoOffset >= 0) {
                voiceoverAudioPreview.currentTime = currentVideoOffset;
                voiceoverAudioPreview.volume = Math.min(1.0, state.voiceoverVolume);
                
                // Play audio element
                voiceoverAudioPreview.play().catch(err => {
                    console.log("Auto-play blocked for voiceover", err);
                });
            }
        }
    };
    
    window.onPlaybackStop = function() {
        if (state.voiceoverRecorded) {
            voiceoverAudioPreview.pause();
        }
    };
    
    // Track video seeking and align voiceover
    state.video.addEventListener('seeking', () => {
        if (state.voiceoverRecorded) {
            const currentVideoOffset = state.video.currentTime - state.startTime;
            if (currentVideoOffset >= 0 && currentVideoOffset < voiceoverAudioPreview.duration) {
                voiceoverAudioPreview.currentTime = currentVideoOffset;
            } else {
                voiceoverAudioPreview.currentTime = 0;
            }
        }
        // Background music re-syncs itself on the very next bgMusicSyncTick frame
        // (it re-checks elapsed time continuously), so no seek handling needed here.
    });
    
    // --- 6. Export Mixing Node function ---
    // This exposes a mixed AudioNode stream of BOTH the video sound & voiceover & bg music for recorder output
    window.getMixedAudioDestinationStream = function() {
        if (!audioCtx) return null;
        
        // Resume context if suspended (browser autoplay policy)
        if (audioCtx.state === 'suspended') {
            audioCtx.resume();
        }
        
        // Create destination node for MediaRecorder to capture
        const dest = audioCtx.createMediaStreamDestination();
        
        // Add a parallel tap off makeupGainNode straight into the export
        // destination. This does NOT touch makeupGainNode's existing
        // connection to speakerMuteGain/speakers — Web Audio nodes can fan
        // out to multiple destinations at once — so muting the speaker
        // during export can never affect what gets recorded here.
        makeupGainNode.connect(dest);
        
        // Pre-create gain node for voiceover mixing
        let voiceoverSource = null;
        let voiceoverGain = null;
        
        if (state.voiceoverRecorded && state.voiceoverBlob) {
            voiceoverGain = audioCtx.createGain();
            voiceoverGain.gain.setValueAtTime(Math.min(1.0, state.voiceoverVolume), audioCtx.currentTime);
            voiceoverGain.connect(highpassNode); // Connect voiceover gain to DSP Chain so it receives noise cancellation

            // Analyser tap for the auto-ducking engine — lets export dynamically
            // duck the bg music exactly when the voiceover is actually speaking.
            exportVoiceoverAnalyser = audioCtx.createAnalyser();
            exportVoiceoverAnalyser.fftSize = 512;
            voiceoverGain.connect(exportVoiceoverAnalyser);
        }

        // Pre-create one gain node per background music track (v2.3 multi-track timeline)
        const bgMusicSources = []; // AudioBufferSourceNode[]
        const bgMusicGainNodes = []; // {gain, track}[]

        state.bgMusicTracks.forEach(track => {
            const gain = audioCtx.createGain();
            gain.gain.setValueAtTime(getBgMusicTrackVolume(track), audioCtx.currentTime);
            gain.connect(dest);
            bgMusicGainNodes.push({ gain, track });
        });
        // Hand these off to the duckingTick loop so it dynamically rides each track's
        // gain up/down in real time as the export renders, instead of a flat duck.
        exportBgMusicGains = bgMusicGainNodes;
        
        return {
            stream: dest.stream,
            // Restore speaker connection after export finishes
            cleanup: function() {
                try { makeupGainNode.disconnect(dest); } catch(e) {}
                
                if (voiceoverSource) {
                    try { voiceoverSource.stop(); } catch(e) {}
                    try { voiceoverSource.disconnect(); } catch(e) {}
                }
                if (voiceoverGain) {
                    try { voiceoverGain.disconnect(); } catch(e) {}
                }
                bgMusicSources.forEach(src => {
                    try { src.stop(); } catch(e) {}
                    try { src.disconnect(); } catch(e) {}
                });
                bgMusicGainNodes.forEach(({ gain }) => {
                    try { gain.disconnect(); } catch(e) {}
                });
                exportVoiceoverAnalyser = null;
                exportBgMusicGains = [];
            },
            // Called immediately AFTER video.play() resolves to keep audio in sync
            startVoiceover: async function() {
                if (state.voiceoverRecorded && state.voiceoverBlob && voiceoverGain) {
                    try {
                        const arrayBuffer = await state.voiceoverBlob.arrayBuffer();
                        const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
                        
                        voiceoverSource = audioCtx.createBufferSource();
                        voiceoverSource.buffer = audioBuffer;
                        
                        if (state.voiceoverProfile && state.voiceoverProfile !== 'none') {
                            const exportVoiceChanger = new VoiceChangerEffect(audioCtx);
                            exportVoiceChanger.setProfile(state.voiceoverProfile);
                            voiceoverSource.connect(exportVoiceChanger.input);
                            exportVoiceChanger.output.connect(voiceoverGain);
                        } else {
                            voiceoverSource.connect(voiceoverGain);
                        }
                        
                        // Start immediately, synchronized with video playback
                        voiceoverSource.start(audioCtx.currentTime);
                    } catch(e) {
                        console.error('Voiceover export mix error:', e);
                    }
                }
            },
            // Called immediately AFTER video.play() resolves to keep music in sync.
            // Schedules every track to start/stop at its own startSec/endSec on the
            // timeline (relative to right now = the moment the export starts playing),
            // looping within its window if loopMode is 'loop', or playing through once
            // and then staying silent for the rest of the window if 'once'.
            startBgMusic: async function() {
                const totalDuration = getTotalTimelineDuration();
                for (const { gain, track } of bgMusicGainNodes) {
                    if (!track.blob) continue;
                    try {
                        const arrayBuffer = await track.blob.arrayBuffer();
                        const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);

                        const source = audioCtx.createBufferSource();
                        source.buffer = audioBuffer;
                        source.loop = (track.loopMode === 'loop');
                        source.connect(gain);

                        const windowStart = track.startSec;
                        const windowEnd = (track.endSec == null || !isFinite(track.endSec))
                            ? (isFinite(totalDuration) ? totalDuration : windowStart + audioBuffer.duration)
                            : track.endSec;

                        const now = audioCtx.currentTime;
                        source.start(now + Math.max(0, windowStart));
                        // Cuts the track off exactly at the end of its window, whether it's
                        // looping (would otherwise run forever) or playing once (harmless
                        // no-op if it already finished naturally before this point).
                        try { source.stop(now + Math.max(windowStart + 0.05, windowEnd)); } catch(e) {}

                        bgMusicSources.push(source);
                    } catch(e) {
                        console.error('Background music export mix error for track "' + track.name + '":', e);
                    }
                }
            }
        };
    };

    // --- 7. B-roll Entry/Exit Sound Effects (Phase 5D+) ---
    // Synthesized entirely via Web Audio (no external sound files needed) so a
    // "whoosh" / "pop" / "click" can play exactly when a B-roll item enters or
    // exits. Routed through makeupGainNode — the same bus both the live speakers
    // AND the export recording tap (getMixedAudioDestinationStream) read from —
    // so the sound is audible in preview AND correctly baked into the exported
    // video's audio track, without any extra export-time wiring.
    // Shared B-roll SFX synthesizer. Works with either the live AudioContext
    // (real-time preview) or an OfflineAudioContext (export render) — the only
    // difference is which ctx/destination node/timestamp gets passed in. This
    // keeps the preview and the exported file sounding identical instead of
    // maintaining two copies of the same synthesis code.
    function synthBrollSfx(ctx, destNode, type, when) {
        if (!type || type === 'none' || type === 'custom') return;

        const now = when;
        const sfxGain = ctx.createGain();
        sfxGain.gain.setValueAtTime(0.0001, now);
        sfxGain.connect(destNode);

        function makeNoiseBuffer(durSec) {
            const bufferSize = Math.max(1, Math.floor(ctx.sampleRate * durSec));
            const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
            const data = buffer.getChannelData(0);
            for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1;
            return buffer;
        }

        if (type === 'whoosh') {
            const dur = 0.32;
            const noise = ctx.createBufferSource();
            noise.buffer = makeNoiseBuffer(dur);
            const bandpass = ctx.createBiquadFilter();
            bandpass.type = 'bandpass';
            bandpass.Q.setValueAtTime(1.1, now);
            bandpass.frequency.setValueAtTime(350, now);
            bandpass.frequency.exponentialRampToValueAtTime(2200, now + dur * 0.55);
            bandpass.frequency.exponentialRampToValueAtTime(280, now + dur);
            noise.connect(bandpass);
            bandpass.connect(sfxGain);
            sfxGain.gain.linearRampToValueAtTime(0.45, now + dur * 0.15);
            sfxGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
            noise.start(now);
            noise.stop(now + dur);
        } else if (type === 'pop') {
            const dur = 0.16;
            const osc = ctx.createOscillator();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(760, now);
            osc.frequency.exponentialRampToValueAtTime(180, now + dur);
            osc.connect(sfxGain);
            sfxGain.gain.linearRampToValueAtTime(0.55, now + 0.012);
            sfxGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
            osc.start(now);
            osc.stop(now + dur);
        } else if (type === 'click') {
            const dur = 0.06;
            const noise = ctx.createBufferSource();
            noise.buffer = makeNoiseBuffer(dur);
            const hp = ctx.createBiquadFilter();
            hp.type = 'highpass';
            hp.frequency.setValueAtTime(1600, now);
            noise.connect(hp);
            hp.connect(sfxGain);
            sfxGain.gain.linearRampToValueAtTime(0.45, now + 0.004);
            sfxGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
            noise.start(now);
            noise.stop(now + dur);
        } else if (type === 'thud') {
            // Soft low-pitched impact — pairs well with Bounce In/Drop entrances.
            const dur = 0.22;
            const osc = ctx.createOscillator();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(150, now);
            osc.frequency.exponentialRampToValueAtTime(45, now + dur);
            const noise = ctx.createBufferSource();
            noise.buffer = makeNoiseBuffer(0.04);
            const lp = ctx.createBiquadFilter();
            lp.type = 'lowpass';
            lp.frequency.setValueAtTime(500, now);
            noise.connect(lp);
            lp.connect(sfxGain);
            osc.connect(sfxGain);
            sfxGain.gain.linearRampToValueAtTime(0.5, now + 0.01);
            sfxGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
            osc.start(now);
            osc.stop(now + dur);
            noise.start(now);
            noise.stop(now + 0.04);
        } else if (type === 'chime') {
            // Bright two-note sparkle — pairs well with Blur Focus / Spin entrances.
            const dur = 0.5;
            [880, 1320].forEach((freq, i) => {
                const osc = ctx.createOscillator();
                osc.type = 'sine';
                osc.frequency.setValueAtTime(freq, now + i * 0.06);
                const noteGain = ctx.createGain();
                noteGain.gain.setValueAtTime(0.0001, now + i * 0.06);
                noteGain.gain.linearRampToValueAtTime(0.28, now + i * 0.06 + 0.02);
                noteGain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.06 + dur);
                osc.connect(noteGain);
                noteGain.connect(sfxGain);
                osc.start(now + i * 0.06);
                osc.stop(now + i * 0.06 + dur);
            });
            sfxGain.gain.setValueAtTime(1, now);
        } else if (type === 'swipe') {
            // Fast filtered-noise sweep, brighter/quicker than "whoosh" -- good
            // for text/B-roll that slides in from the side rather than pops in.
            const dur = 0.22;
            const noise = ctx.createBufferSource();
            noise.buffer = makeNoiseBuffer(dur);
            const bandpass = ctx.createBiquadFilter();
            bandpass.type = 'bandpass';
            bandpass.Q.setValueAtTime(0.9, now);
            bandpass.frequency.setValueAtTime(1200, now);
            bandpass.frequency.exponentialRampToValueAtTime(4500, now + dur * 0.7);
            noise.connect(bandpass);
            bandpass.connect(sfxGain);
            sfxGain.gain.linearRampToValueAtTime(0.35, now + dur * 0.1);
            sfxGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
            noise.start(now);
            noise.stop(now + dur);
        } else if (type === 'camera') {
            // Two-part shutter click: a sharp high click followed a beat later
            // by a softer low "mirror slap" thud, like a DSLR shutter.
            const clickDur = 0.045;
            const clickNoise = ctx.createBufferSource();
            clickNoise.buffer = makeNoiseBuffer(clickDur);
            const clickHp = ctx.createBiquadFilter();
            clickHp.type = 'highpass';
            clickHp.frequency.setValueAtTime(3000, now);
            clickNoise.connect(clickHp);
            clickHp.connect(sfxGain);

            const slapDelay = 0.045;
            const slapDur = 0.05;
            const slapNoise = ctx.createBufferSource();
            slapNoise.buffer = makeNoiseBuffer(slapDur);
            const slapLp = ctx.createBiquadFilter();
            slapLp.type = 'lowpass';
            slapLp.frequency.setValueAtTime(900, now);
            const slapGain = ctx.createGain();
            slapGain.gain.setValueAtTime(0.0001, now + slapDelay);
            slapGain.gain.linearRampToValueAtTime(0.4, now + slapDelay + 0.006);
            slapGain.gain.exponentialRampToValueAtTime(0.0001, now + slapDelay + slapDur);
            slapNoise.connect(slapLp);
            slapLp.connect(slapGain);
            slapGain.connect(destNode);

            sfxGain.gain.linearRampToValueAtTime(0.5, now + 0.004);
            sfxGain.gain.exponentialRampToValueAtTime(0.0001, now + clickDur);
            clickNoise.start(now);
            clickNoise.stop(now + clickDur);
            slapNoise.start(now + slapDelay);
            slapNoise.stop(now + slapDelay + slapDur);
        } else if (type === 'rise') {
            // Rising pitch riser -- good as an "entrance" cue that builds
            // anticipation right before a B-roll/stat appears on screen.
            const dur = 0.55;
            const osc = ctx.createOscillator();
            osc.type = 'sawtooth';
            osc.frequency.setValueAtTime(140, now);
            osc.frequency.exponentialRampToValueAtTime(1100, now + dur);
            const lp = ctx.createBiquadFilter();
            lp.type = 'lowpass';
            lp.frequency.setValueAtTime(600, now);
            lp.frequency.exponentialRampToValueAtTime(6000, now + dur);
            osc.connect(lp);
            lp.connect(sfxGain);
            sfxGain.gain.setValueAtTime(0.0001, now);
            sfxGain.gain.exponentialRampToValueAtTime(0.32, now + dur * 0.85);
            sfxGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
            osc.start(now);
            osc.stop(now + dur);
        } else if (type === 'bass_drop') {
            // Deep falling sub-bass hit -- pairs well with a bold/impactful
            // B-roll exit or a "reveal" moment.
            const dur = 0.5;
            const osc = ctx.createOscillator();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(180, now);
            osc.frequency.exponentialRampToValueAtTime(35, now + dur * 0.8);
            osc.connect(sfxGain);
            sfxGain.gain.setValueAtTime(0.0001, now);
            sfxGain.gain.linearRampToValueAtTime(0.6, now + 0.02);
            sfxGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
            osc.start(now);
            osc.stop(now + dur);
        } else if (type === 'notification') {
            // Clean two-note "ding" like a phone notification -- more
            // minimal/neutral than the sparkly "chime" preset.
            const dur = 0.3;
            [1046, 1568].forEach((freq, i) => {
                const osc = ctx.createOscillator();
                osc.type = 'sine';
                osc.frequency.setValueAtTime(freq, now + i * 0.09);
                const noteGain = ctx.createGain();
                noteGain.gain.setValueAtTime(0.0001, now + i * 0.09);
                noteGain.gain.linearRampToValueAtTime(0.32, now + i * 0.09 + 0.015);
                noteGain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.09 + dur);
                osc.connect(noteGain);
                noteGain.connect(sfxGain);
                osc.start(now + i * 0.09);
                osc.stop(now + i * 0.09 + dur);
            });
            sfxGain.gain.setValueAtTime(1, now);
        } else if (type === 'yes_ding') {
            // "Yes!" mood — bright ascending major-third+fifth triad, cheerful
            // and affirmative. A synthesized stand-in since we can't generate
            // a real spoken "yes" voice clip.
            const dur = 0.42;
            [660, 830, 990].forEach((freq, i) => {
                const osc = ctx.createOscillator();
                osc.type = 'triangle';
                osc.frequency.setValueAtTime(freq, now + i * 0.05);
                const noteGain = ctx.createGain();
                noteGain.gain.setValueAtTime(0.0001, now + i * 0.05);
                noteGain.gain.linearRampToValueAtTime(0.3, now + i * 0.05 + 0.02);
                noteGain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.05 + dur);
                osc.connect(noteGain);
                noteGain.connect(sfxGain);
                osc.start(now + i * 0.05);
                osc.stop(now + i * 0.05 + dur);
            });
            sfxGain.gain.setValueAtTime(1, now);
        } else if (type === 'no_buzz') {
            // "No!" mood — low, slightly dissonant descending buzzer, like a
            // game-show "wrong answer" cue. Synthesized, not a spoken voice.
            const dur = 0.38;
            [220, 185].forEach((freq, i) => {
                const osc = ctx.createOscillator();
                osc.type = 'square';
                osc.frequency.setValueAtTime(freq, now + i * 0.14);
                const lp = ctx.createBiquadFilter();
                lp.type = 'lowpass';
                lp.frequency.setValueAtTime(900, now);
                const noteGain = ctx.createGain();
                noteGain.gain.setValueAtTime(0.0001, now + i * 0.14);
                noteGain.gain.linearRampToValueAtTime(0.26, now + i * 0.14 + 0.015);
                noteGain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.14 + dur);
                osc.connect(lp);
                lp.connect(noteGain);
                noteGain.connect(sfxGain);
                osc.start(now + i * 0.14);
                osc.stop(now + i * 0.14 + dur);
            });
            sfxGain.gain.setValueAtTime(1, now);
        } else if (type === 'wow_swoop') {
            // "Wow!" mood — a wide, wobbly rising swoop (pitch + vibrato),
            // like an exaggerated cartoon surprise whistle.
            const dur = 0.6;
            const osc = ctx.createOscillator();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(300, now);
            osc.frequency.exponentialRampToValueAtTime(1400, now + dur * 0.7);
            osc.frequency.exponentialRampToValueAtTime(950, now + dur);
            const vibrato = ctx.createOscillator();
            vibrato.type = 'sine';
            vibrato.frequency.setValueAtTime(9, now);
            const vibratoGain = ctx.createGain();
            vibratoGain.gain.setValueAtTime(40, now);
            vibrato.connect(vibratoGain);
            vibratoGain.connect(osc.frequency);
            osc.connect(sfxGain);
            sfxGain.gain.setValueAtTime(0.0001, now);
            sfxGain.gain.linearRampToValueAtTime(0.4, now + dur * 0.2);
            sfxGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
            osc.start(now);
            osc.stop(now + dur);
            vibrato.start(now);
            vibrato.stop(now + dur);
        }

        // Clean up nodes shortly after the sound finishes to avoid leaking them.
        // Only meaningful for the live real-time AudioContext — an
        // OfflineAudioContext render is a synchronous batch job, and a
        // wall-clock setTimeout could fire mid-render and sever a node before
        // it's actually been rendered into the output, causing missing SFX.
        if (ctx === audioCtx) {
            setTimeout(() => { try { sfxGain.disconnect(); } catch (e) {} }, 700);
        }
    }

    window.playBrollSfx = function(type) {
        if (!type || type === 'none' || type === 'custom') return;
        if (!audioCtx || !makeupGainNode) return; // audio not initialized yet (no video loaded)
        if (audioCtx.state === 'suspended') audioCtx.resume();
        synthBrollSfx(audioCtx, makeupGainNode, type, audioCtx.currentTime);
    };

    // Decodes a user-uploaded custom B-roll sound (e.g. a downloaded "yes" /
    // "no" / "wow" voice clip) into an AudioBuffer we can play instantly for
    // preview and re-use again during offline export.
    window.decodeBrollCustomSound = async function(file) {
        if (!file) return null;
        try {
            const decodeCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
            const arrayBuffer = await file.arrayBuffer();
            const buffer = await decodeCtx.decodeAudioData(arrayBuffer.slice(0));
            return buffer;
        } catch (err) {
            console.error('Failed to decode custom B-roll sound:', err);
            return null;
        }
    };

    // Plays a decoded custom B-roll sound once, live, through the same output
    // bus as the synthesized SFX presets.
    window.playBrollCustomSound = function(buffer) {
        if (!buffer || !audioCtx || !makeupGainNode) return;
        if (audioCtx.state === 'suspended') audioCtx.resume();
        const src = audioCtx.createBufferSource();
        src.buffer = buffer;
        const g = audioCtx.createGain();
        g.gain.setValueAtTime(0.9, audioCtx.currentTime);
        src.connect(g);
        g.connect(makeupGainNode);
        src.start(audioCtx.currentTime);
    };

    // --- 7. Auto Subtitle (Phase 5A) ---
    const generateSubtitleBtn = document.getElementById('generate-subtitle-btn');
    const subtitleEngineSelect = document.getElementById('subtitle-engine-select');
    const subtitleAiKeyRow = document.getElementById('subtitle-ai-key-row');
    const subtitleAiKeyLabel = document.getElementById('subtitle-ai-key-label');
    const subtitleAiKeyInput = document.getElementById('subtitle-ai-key-input');
    const subtitleAiKeyHint = document.getElementById('subtitle-ai-key-hint');
    const voiceDubBtn = document.getElementById('voice-dub-btn');
    const voiceDubHint = document.getElementById('voice-dub-hint');
    const subtitleEnabledToggle = document.getElementById('subtitle-enabled-toggle');
    const subtitleListEl = document.getElementById('subtitle-list');
    const subtitleBrowserWarning = document.getElementById('subtitle-browser-warning');

    const SpeechRecognitionImpl = window.SpeechRecognition || window.webkitSpeechRecognition;
    let speechRecognizer = null;
    let subtitleSegmentStartTime = 0;
    let latestInterimText = ''; // running not-yet-final transcript, flushed if a session ends before finalizing
    let subtitleStopTimeout = null;
    let isVoiceDubMode = false;  // when true, video plays muted and user speaks into mic
    let dubSegmentStartVideoTime = 0; // video.currentTime when current speech segment began

    if (subtitleEnabledToggle) {
        subtitleEnabledToggle.addEventListener('change', (e) => {
            state.subtitlesEnabled = e.target.checked;
            if (window.drawEditorFrame) window.drawEditorFrame();
        });
    }

    if (subtitleEngineSelect) {
        const savedEngine = localStorage.getItem('subtitle_engine_mode');
        if (savedEngine && ['google', 'whisper', 'groq', 'gemini'].includes(savedEngine)) {
            subtitleEngineSelect.value = savedEngine;
        }
        const syncSubtitleEngineUi = () => {
            const eng = subtitleEngineSelect.value;
            localStorage.setItem('subtitle_engine_mode', eng);
            if (!subtitleAiKeyRow) return;
            if (eng === 'groq' || eng === 'gemini') {
                subtitleAiKeyRow.style.display = 'block';
                if (subtitleAiKeyLabel) {
                    subtitleAiKeyLabel.textContent = eng === 'groq'
                        ? 'Groq API Key (ফ্রি — console.groq.com)'
                        : 'Gemini API Key (ফ্রি — aistudio.google.com)';
                }
                if (subtitleAiKeyHint) {
                    subtitleAiKeyHint.textContent = eng === 'groq'
                        ? 'Groq Whisper Large-v3 বাংলা ও ইংরেজি মিশ্রিত কথায় নিখুঁত বানান এবং দাঁড়ি-কমাসহ সাবটাইটেল দেয়।'
                        : 'Gemini 2.5 Flash সরাসরি অডিও শুনে বাংলা একাডেমি বানান ও দাঁড়ি-কমাসহ সাবটাইটেল তৈরি করে।';
                }
                if (subtitleAiKeyInput) {
                    subtitleAiKeyInput.value = localStorage.getItem(`subtitle_ai_api_key_${eng}`) || '';
                }
            } else {
                subtitleAiKeyRow.style.display = 'none';
            }
        };
        subtitleEngineSelect.addEventListener('change', syncSubtitleEngineUi);
        if (subtitleAiKeyInput) {
            subtitleAiKeyInput.addEventListener('input', () => {
                const eng = subtitleEngineSelect.value;
                if (eng === 'groq' || eng === 'gemini') {
                    localStorage.setItem(`subtitle_ai_api_key_${eng}`, subtitleAiKeyInput.value.trim());
                }
            });
        }
        syncSubtitleEngineUi();
    }

    if (generateSubtitleBtn) {
        generateSubtitleBtn.addEventListener('click', generateSubtitlesFromVideo);
    }

    function parseAutoSubtitleSrt(srt) {
        const toSeconds = value => {
            const parts = String(value).replace(',', '.').split(':').map(Number);
            return parts[0] * 3600 + parts[1] * 60 + parts[2];
        };
        return String(srt || '').trim().split(/\r?\n\s*\r?\n/).map(block => {
            const lines = block.trim().split(/\r?\n/);
            const timeLine = lines.find(line => line.includes('-->'));
            if (!timeLine) return null;
            const match = /([\d:,.]+)\s*-->\s*([\d:,.]+)/.exec(timeLine);
            if (!match) return null;
            return { startSec: toSeconds(match[1]), endSec: toSeconds(match[2]), text: lines.slice(lines.indexOf(timeLine) + 1).join(' ').trim() };
        }).filter(cue => cue && cue.text);
    }

    async function generateSubtitlesFromVideo() {
        const clipIndex = (state.clips || []).findIndex(item =>
            item && item.file && item.type !== 'image' && !/intro|outro/i.test(item.name || '')
        );
        const clip = clipIndex >= 0 ? state.clips[clipIndex] : null;
        if (!clip) {
            alert('আগে একটি মূল ভিডিও ক্লিপ যোগ করুন।');
            return;
        }
        const selectedEngine = subtitleEngineSelect ? subtitleEngineSelect.value : 'google';
        const aiApiKey = subtitleAiKeyInput ? subtitleAiKeyInput.value.trim() : '';
        if ((selectedEngine === 'groq' || selectedEngine === 'gemini') && !aiApiKey) {
            alert(`${selectedEngine === 'groq' ? 'Groq' : 'Gemini'} ইঞ্জিন ব্যবহার করতে একটি ফ্রি API Key দিন অথবা অন্য ইঞ্জিন নির্বাচন করুন।`);
            return;
        }
        const originalLabel = generateSubtitleBtn.innerHTML;
        generateSubtitleBtn.disabled = true;
        generateSubtitleBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> অডিও থেকে সাবটাইটেল তৈরি হচ্ছে…';
        const startedAt = Date.now();
        const elapsedTimer = setInterval(() => {
            const elapsedSeconds = Math.floor((Date.now() - startedAt) / 1000);
            const minutes = Math.floor(elapsedSeconds / 60);
            const seconds = String(elapsedSeconds % 60).padStart(2, '0');
            generateSubtitleBtn.innerHTML =
                `<i class="fa-solid fa-spinner fa-spin"></i> সাবটাইটেল তৈরি হচ্ছে… ${minutes}:${seconds}`;
        }, 1000);
        const abortController = new AbortController();
        const browserTimeout = setTimeout(() => abortController.abort(), 20 * 60 * 1000);
        try {
            const clipSourceStart = Math.max(0, Number(clip.start) || 0);
            const clipSourceEnd = Math.max(
                clipSourceStart,
                Number(clip.end) || Number(clip.duration) || clipSourceStart
            );
            const subtitleApiUrl =
                `/api/auto-subtitle?filename=${encodeURIComponent(clip.name || 'video.mp4')}` +
                `&language=bn&engine=${encodeURIComponent(selectedEngine)}` +
                `&trimStart=${clipSourceStart.toFixed(3)}&trimEnd=${clipSourceEnd.toFixed(3)}`;
            const headers = { 'Content-Type': 'application/octet-stream' };
            if (aiApiKey && (selectedEngine === 'groq' || selectedEngine === 'gemini')) {
                headers['x-ai-api-key'] = aiApiKey;
            }
            const response = await fetch(subtitleApiUrl, {
                method: 'POST',
                headers,
                body: clip.file,
                signal: abortController.signal
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || 'সাবটাইটেল তৈরি করা যায়নি।');
            const cues = parseAutoSubtitleSrt(data.subtitles);
            if (!cues.length) throw new Error('কোনো timestamp-সহ বক্তব্য পাওয়া যায়নি।');
            const timelineOffsetBeforeClip = (typeof window.phase9GetTimelineOffsetBeforeClip === 'function')
                ? window.phase9GetTimelineOffsetBeforeClip(clipIndex)
                : (state.clips || []).slice(0, clipIndex).reduce((sum, prior) =>
                    sum + (window.getClipOutputDuration
                        ? window.getClipOutputDuration(prior)
                        : Math.max(0, ((prior.end || 0) - (prior.start || 0)) / Math.max(0.25, Number(prior.speed) || 1))),
                0);
            const hasIntroClipBeforeMain = (state.clips || []).slice(0, clipIndex).some(prior =>
                /intro/i.test(prior.name || '')
            );
            const introTemplateOffset = state.introEnabled && !hasIntroClipBeforeMain
                ? Math.max(0.3, parseFloat(state.introDuration) || 3)
                : 0;
            const timelineBase = timelineOffsetBeforeClip + introTemplateOffset;

            state.subtitles = cues.reduce((mapped, cue, index) => {
                const sourceStart = clipSourceStart + cue.startSec;
                const sourceEnd = clipSourceStart + cue.endSec;
                if (sourceEnd <= clipSourceStart + 0.05 || sourceStart >= clipSourceEnd) return mapped;

                const clippedSourceStart = Math.max(clipSourceStart, sourceStart);
                const clippedSourceEnd = Math.min(clipSourceEnd, sourceEnd);
                if (clippedSourceEnd <= clippedSourceStart + 0.05) return mapped;

                const mappedStart = timelineBase + (window.getClipOutputElapsedForSourceTime
                    ? window.getClipOutputElapsedForSourceTime(clip, clippedSourceStart)
                    : Math.max(0, clippedSourceStart - clipSourceStart) / Math.max(0.25, Number(clip.speed) || 1));
                const mappedEnd = timelineBase + (window.getClipOutputElapsedForSourceTime
                    ? window.getClipOutputElapsedForSourceTime(clip, clippedSourceEnd)
                    : Math.max(0, clippedSourceEnd - clipSourceStart) / Math.max(0.25, Number(clip.speed) || 1));

                mapped.push({
                    id: Date.now() + index + Math.random(),
                    text: cue.text,
                    startSec: mappedStart,
                    endSec: Math.max(mappedStart + 0.35, mappedEnd)
                });
                return mapped;
            }, []);
            if (!state.subtitles.length) {
                throw new Error('ভিডিওর মূল অংশে কোনো বক্তব্য পাওয়া যায়নি; ইন্ট্রো/আউট্রো বাদ দিয়ে আবার চেষ্টা করুন।');
            }
            state.subtitlesEnabled = true;
            if (subtitleEnabledToggle) subtitleEnabledToggle.checked = true;
            renderSubtitleList();
            if (window.drawEditorFrame) window.drawEditorFrame();
            if (window.recordEditorHistory) window.recordEditorHistory('Auto subtitles generated from video audio');
            if (window.triggerAutoSave) window.triggerAutoSave();
            alert(`${state.subtitles.length}টি বাংলা সাবটাইটেল তৈরি হয়েছে।`);
        } catch (error) {
            console.error('Auto subtitle error:', error);
            const message = error && error.name === 'AbortError'
                ? 'সাবটাইটেল কাজ ২০ মিনিটে থেমেছে। ভিডিও ছোট অংশে ভাগ করে আবার চেষ্টা করুন।'
                : error.message;
            alert(`অটো সাবটাইটেল তৈরি করা যায়নি: ${message}`);
        } finally {
            clearInterval(elapsedTimer);
            clearTimeout(browserTimeout);
            generateSubtitleBtn.disabled = false;
            generateSubtitleBtn.innerHTML = originalLabel;
        }
    }

    // ── Voice Dub Mode ──────────────────────────────────────────────────────
    // Plays the video silently while the user speaks into the microphone.
    // Speech recognition fires onstart/onresult exactly as normal, but the
    // timing reference is video.currentTime (the video position) so that the
    // generated subtitle segment windows are perfectly aligned with the video
    // without any echo-cancellation or network-delay artefacts.
    if (voiceDubBtn) {
        if (!SpeechRecognitionImpl) {
            voiceDubBtn.disabled = true;
        } else {
            voiceDubBtn.addEventListener('click', () => {
                if (state.isSubtitleRecognitionActive) {
                    // Stop dub mode
                    isVoiceDubMode = false;
                    if (subtitleStopTimeout) { clearTimeout(subtitleStopTimeout); subtitleStopTimeout = null; }
                    stopSubtitleRecognition();
                    // Restore video volume
                    if (state.video) state.video.muted = false;
                    if (voiceDubHint) voiceDubHint.style.display = 'none';
                    voiceDubBtn.innerHTML = '<i class="fa-solid fa-microphone-lines"></i> Voice Dub Mode (নিজে বলুন — ভিডিও চুপ থাকবে)';
                } else {
                    if (!state.duration) {
                        alert('আগে একটি ভিডিও ক্লিপ আপলোড করুন।');
                        return;
                    }
                    isVoiceDubMode = true;
                    // Mute the video so only the user's mic voice is captured
                    if (state.video) state.video.muted = true;
                    if (voiceDubHint) voiceDubHint.style.display = 'block';
                    voiceDubBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Connecting... (সংযোগ করা হচ্ছে...)';
                    startSubtitleRecognition(true /* dubMode */);
                }
            });
        }
    }

    let subtitleConnectTimeout = null; // fires if onstart never arrives -- prevents a permanent "Connecting..." state
    let subtitleRestartFailCount = 0;  // consecutive failed auto-restarts after onend, before we give up and tell the user
    let dubSessionStartMs = null;      // wall-clock time the current recognition SESSION began (persists across internal onend/restart cycles)
    let dubVideoAutoPlayed = false;    // only auto-play the clip once per session; never re-trigger play() on internal restarts

    // Elapsed real time (seconds) since the current Listen&Generate / Dub session
    // started -- NOT the video's playhead. Using video.currentTime here used to mean:
    // (a) speech had to fit inside the clip's own length, and (b) if the clip ended
    // and something called .play() again, the browser replays from 0, silently
    // resetting every timestamp after that point (the "only first part synced" bug).
    // A wall-clock timer has neither problem: it only ever counts up, regardless of
    // whether the video is playing, paused, ended, or not even present.
    function getSubtitleElapsedSeconds() {
        return dubSessionStartMs ? (Date.now() - dubSessionStartMs) / 1000 : 0;
    }

    function startSubtitleRecognition(dubMode = false) {
        if (!state.duration) {
            alert('সাবটাইটেল তৈরি করার আগে অনুগ্রহ করে একটি ভিডিও ক্লিপ আপলোড/লোড করুন।');
            return;
        }

        if (subtitleStopTimeout) {
            clearTimeout(subtitleStopTimeout);
            subtitleStopTimeout = null;
        }

        speechRecognizer = new SpeechRecognitionImpl();
        speechRecognizer.continuous = true;
        speechRecognizer.interimResults = true;
        speechRecognizer.lang = 'bn-BD'; // Bangla recognition; falls back gracefully if unsupported

        dubSessionStartMs = Date.now();
        dubVideoAutoPlayed = false;
        subtitleSegmentStartTime = 0;
        latestInterimText = '';

        // Safety net: if the recognition service never calls onstart (this happens
        // silently on a flaky/blocked connection to the browser's speech service --
        // neither onerror nor onend fires either), the buttons were getting stuck on
        // "Connecting..." forever with no feedback. Give it a few seconds, then bail
        // out visibly instead of hanging.
        if (subtitleConnectTimeout) clearTimeout(subtitleConnectTimeout);
        subtitleConnectTimeout = setTimeout(() => {
            subtitleConnectTimeout = null;
            if (!state.isSubtitleRecognitionActive) return; // onstart already succeeded and cleared this, or user cancelled
            console.warn('Speech recognition did not start within 7s -- giving up.');
            try { speechRecognizer.abort ? speechRecognizer.abort() : speechRecognizer.stop(); } catch (e) {}
            state.isSubtitleRecognitionActive = false;
            isVoiceDubMode = false;
            if (state.video) state.video.muted = false;
            if (voiceDubHint) voiceDubHint.style.display = 'none';
            if (generateSubtitleBtn) generateSubtitleBtn.innerHTML = '<i class="fa-solid fa-closed-captioning"></i> Listen & Generate (ভিডিও থেকে শোনা শুরু করুন)';
            if (voiceDubBtn) voiceDubBtn.innerHTML = '<i class="fa-solid fa-microphone-lines"></i> Voice Dub Mode (নিজে বলুন — ভিডিও চুপ থাকবে)';
            alert('Speech recognition সার্ভিসের সাথে সংযোগ করা যায়নি (৭ সেকেন্ডেও শুরু হয়নি)। ইন্টারনেট কানেকশন চেক করুন, অথবা Chrome ব্রাউজার ব্যবহার করছেন কিনা নিশ্চিত করুন, তারপর আবার চেষ্টা করুন।');
        }, 7000);

        speechRecognizer.onstart = () => {
            if (subtitleConnectTimeout) { clearTimeout(subtitleConnectTimeout); subtitleConnectTimeout = null; }
            subtitleRestartFailCount = 0;
            // Auto-play the clip ONCE, purely as a visual reference for the user to
            // watch while they speak -- it no longer drives any timing. We never
            // re-trigger play() on later internal restarts, so a clip that reaches
            // its end just stays ended (no silent replay-from-0, no forced stop --
            // the user can keep talking as long as they want after the clip finishes).
            if (dubMode && !dubVideoAutoPlayed) {
                dubVideoAutoPlayed = true;
                setTimeout(() => {
                    if (state.isSubtitleRecognitionActive && state.video.paused && !state.video.ended) {
                        state.video.play();
                    }
                }, 300); // 300ms buffer to prime recording stream before playing video
            }
            // Only touch the button belonging to the mode that's actually running --
            // previously generateSubtitleBtn was updated unconditionally below in the
            // try{} block even during dub mode, so it stayed stuck on "Connecting..."
            // forever while voiceDubBtn correctly flipped to "Stop Dub Mode".
            if (dubMode && voiceDubBtn) {
                voiceDubBtn.innerHTML = '<i class="fa-solid fa-stop"></i> Stop Dub Mode (থামান)';
            } else if (!dubMode && generateSubtitleBtn) {
                generateSubtitleBtn.innerHTML = '<i class="fa-solid fa-stop"></i> Stop Listening (থামান)';
            }
        };

        speechRecognizer.onresult = (event) => {
            for (let i = event.resultIndex; i < event.results.length; i++) {
                const result = event.results[i];
                const transcriptText = (result[0] && result[0].transcript || '').trim();
                if (!transcriptText) continue;

                if (result.isFinal) {
                    commitSubtitleSegment(transcriptText);
                    latestInterimText = '';
                } else {
                    latestInterimText = transcriptText;
                }
            }
        };

        speechRecognizer.onerror = (event) => {
            console.warn('Speech recognition error:', event.error);
            if (event.error === 'no-speech') return; // keep listening through silence
            if (event.error === 'network' || event.error === 'aborted') return;

            if (subtitleConnectTimeout) { clearTimeout(subtitleConnectTimeout); subtitleConnectTimeout = null; }
            flushInterimAsSegment();
            stopSubtitleRecognition();
            
            let errorMsg = 'Speech recognition বন্ধ হয়ে গেছে (' + event.error + ')।';
            if (event.error === 'not-allowed') {
                errorMsg = 'মাইক্রোফোন পারমিশন ব্লক করা আছে! দয়া করে ব্রাউজারের অ্যাড্রেস বারের বাম পাশে লক (Lock) আইকনে ক্লিক করে Microphone permission Allow করুন।';
            } else if (event.error === 'service-not-allowed') {
                errorMsg = 'ভয়েস রিকগনিশন সার্ভিস ব্যবহারের অনুমতি দেওয়া হচ্ছে না। অনুগ্রহ করে গুগল ক্রোম ব্রাউজার ব্যবহার করুন।';
            } else if (event.error === 'language-not-supported') {
                errorMsg = 'বাংলা ভাষা (bn-BD) আপনার ব্রাউজারে সাপোর্ট করছে না।';
            }
            alert(errorMsg);
        };

        speechRecognizer.onend = () => {
            flushInterimAsSegment();
            // Chrome's continuous mode still ends the session periodically (network
            // hiccups, ~60s internal limits, etc.) and expects the caller to restart
            // it. The old code did `try { speechRecognizer.start(); } catch(e) {}` --
            // if that restart threw for any reason other than "already started" the
            // error was silently swallowed, state.isSubtitleRecognitionActive stayed
            // true, and the UI kept showing "Stop Listening/Stop Dub Mode" while no
            // more speech was ever transcribed. That's the "sometimes writes text,
            // then just stops" symptom. Now we retry once on a short delay (restarting
            // immediately after onend often fails with InvalidStateError), and if that
            // also fails we stop cleanly and tell the user instead of hanging silently.
            if (state.isSubtitleRecognitionActive && !state.video.paused) {
                try {
                    speechRecognizer.start();
                } catch (e) {
                    setTimeout(() => {
                        if (!state.isSubtitleRecognitionActive) return;
                        try {
                            speechRecognizer.start();
                        } catch (e2) {
                            subtitleRestartFailCount++;
                            console.error('Speech recognition restart failed:', e2);
                            stopSubtitleRecognition();
                            alert('Speech recognition মাঝপথে বন্ধ হয়ে গেছে এবং আবার চালু করা যায়নি। অনুগ্রহ করে আবার "Listen & Generate" বা "Voice Dub Mode"-এ ক্লিক করুন।');
                        }
                    }, 250);
                }
            }
        };

        try {
            speechRecognizer.start();
            state.isSubtitleRecognitionActive = true;
            if (!dubMode && generateSubtitleBtn) {
                generateSubtitleBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Connecting (সংযোগ করা হচ্ছে...)';
            }
        } catch (e) {
            console.error('Could not start speech recognition:', e);
            if (subtitleConnectTimeout) { clearTimeout(subtitleConnectTimeout); subtitleConnectTimeout = null; }
            alert('Speech recognition শুরু করা যায়নি। মাইক্রোফোন পারমিশন দিয়েছেন কিনা চেক করুন।');
            if (!dubMode && generateSubtitleBtn) {
                generateSubtitleBtn.innerHTML = '<i class="fa-solid fa-closed-captioning"></i> Listen & Generate (ভিডিও থেকে শোনা শুরু করুন)';
            }
            if (dubMode && voiceDubBtn) {
                voiceDubBtn.innerHTML = '<i class="fa-solid fa-microphone-lines"></i> Voice Dub Mode (নিজে বলুন — ভিডিও চুপ থাকবে)';
                isVoiceDubMode = false;
                if (state.video) state.video.muted = false;
                if (voiceDubHint) voiceDubHint.style.display = 'none';
            }
        }
    }

    // Pushes a finished piece of transcript into state.subtitles with a
    // timestamp window, and advances the segment start marker for the next line.
    function commitSubtitleSegment(transcriptText) {
        const endTime = getSubtitleElapsedSeconds();
        const startTime = Math.max(subtitleSegmentStartTime, endTime - 4); // cap a single line to ~4s if recognition was slow

        state.subtitles.push({
            id: Date.now() + Math.random(),
            text: transcriptText,
            startSec: startTime,
            endSec: Math.max(startTime + 0.5, endTime)
        });

        subtitleSegmentStartTime = endTime;
        renderSubtitleList();
    }

    // Commits whatever interim (not-yet-"final") text is still pending, so a
    // session cutting off mid-sentence doesn't just discard it.
    function flushInterimAsSegment() {
        const text = (latestInterimText || '').trim();
        latestInterimText = '';
        if (text) {
            commitSubtitleSegment(text);
        }
    }

    function stopSubtitleRecognition() {
        if (subtitleStopTimeout) {
            clearTimeout(subtitleStopTimeout);
            subtitleStopTimeout = null;
        }
        if (subtitleConnectTimeout) {
            clearTimeout(subtitleConnectTimeout);
            subtitleConnectTimeout = null;
        }
        state.isSubtitleRecognitionActive = false;
        flushInterimAsSegment();
        if (speechRecognizer) {
            try { speechRecognizer.stop(); } catch (e) {}
        }
        // Reset both buttons
        if (generateSubtitleBtn) {
            generateSubtitleBtn.innerHTML = '<i class="fa-solid fa-closed-captioning"></i> Listen & Generate (ভিডিও থেকে শোনা শুরু করুন)';
        }
        if (isVoiceDubMode) {
            isVoiceDubMode = false;
            if (state.video) state.video.muted = false;
            if (voiceDubHint) voiceDubHint.style.display = 'none';
            if (voiceDubBtn) voiceDubBtn.innerHTML = '<i class="fa-solid fa-microphone-lines"></i> Voice Dub Mode (নিজে বলুন — ভিডিও চুপ থাকবে)';
        }
    }

    function renderSubtitleList() {
        if (!subtitleListEl) return;
        subtitleListEl.innerHTML = '';
        state.subtitles.forEach((sub) => {
            const row = document.createElement('div');
            row.style.display = 'flex';
            row.style.alignItems = 'center';
            row.style.justifyContent = 'space-between';
            row.style.gap = '8px';
            row.style.padding = '8px 12px';
            row.style.borderRadius = '6px';
            row.style.marginBottom = '6px';
            row.style.background = 'rgba(255,255,255,0.04)';

            const label = document.createElement('button');
            label.type = 'button';
            label.textContent = sub.text || '';
            label.title = 'ক্লিক করে সাবটাইটেল এডিট করুন';
            label.style.fontSize = '13px';
            label.style.flex = '1';
            label.style.minWidth = '0';
            label.style.textAlign = 'left';
            label.style.border = 'none';
            label.style.borderRadius = '5px';
            label.style.padding = '7px';
            label.style.color = '#fff';
            label.style.background = 'rgba(15,23,42,0.55)';
            label.style.cursor = 'text';
            label.addEventListener('click', () => openSubtitleEditor(sub));

            const timeLabel = document.createElement('span');
            timeLabel.innerText = `${sub.startSec.toFixed(1)}s`;
            timeLabel.style.fontSize = '11px';
            timeLabel.style.opacity = '0.6';

            const editBtn = document.createElement('button');
            editBtn.innerHTML = '<i class="fa-solid fa-pencil"></i>';
            editBtn.title = 'সাবটাইটেল লেখা এডিট করুন';
            editBtn.setAttribute('aria-label', 'সাবটাইটেল লেখা এডিট করুন');
            editBtn.style.background = 'transparent';
            editBtn.style.border = 'none';
            editBtn.style.cursor = 'pointer';
            editBtn.style.color = '#60a5fa';
            editBtn.addEventListener('click', () => {
                row.style.outline = '1px solid rgba(96,165,250,0.75)';
                openSubtitleEditor(sub);
            });

            // Marker-style highlight toggle — fills every line of this cue with a
            // solid color band (see lineHighlight handling in editor.js drawFrame).
            const highlightBtn = document.createElement('button');
            highlightBtn.innerHTML = '<i class="fa-solid fa-highlighter"></i>';
            highlightBtn.title = 'এই লাইনটা সলিড কালারে হাইলাইট করুন';
            highlightBtn.style.background = 'transparent';
            highlightBtn.style.border = 'none';
            highlightBtn.style.cursor = 'pointer';
            highlightBtn.style.color = sub.lineHighlight ? (state.subtitleStyle.lineHighlightColor || '#ffe600') : 'rgba(255,255,255,0.4)';
            highlightBtn.addEventListener('click', () => {
                sub.lineHighlight = !sub.lineHighlight;
                renderSubtitleList();
                if (window.drawEditorFrame) window.drawEditorFrame();
            });

            const removeBtn = document.createElement('button');
            removeBtn.innerHTML = '<i class="fa-solid fa-xmark"></i>';
            removeBtn.style.background = 'transparent';
            removeBtn.style.border = 'none';
            removeBtn.style.color = '#f87171';
            removeBtn.style.cursor = 'pointer';
            removeBtn.addEventListener('click', () => {
                state.subtitles = state.subtitles.filter(s => s.id !== sub.id);
                renderSubtitleList();
                if (window.drawEditorFrame) window.drawEditorFrame();
            });

            row.appendChild(label);
            row.appendChild(timeLabel);
            row.appendChild(editBtn);
            row.appendChild(highlightBtn);
            row.appendChild(removeBtn);
            subtitleListEl.appendChild(row);
        });
    }
    // Exposed so independent modules (e.g. subtitle-import.js) can refresh
    // the subtitle list UI after pushing new items into state.subtitles
    // without needing to duplicate this rendering logic.
    window.renderSubtitleList = renderSubtitleList;

    // --- Subtitle Styling + Silence-Aware Snap (Phase 5A enhancements) ---
    const banglaPresetBtn = document.getElementById('subtitle-bangla-preset-btn');
    const subtitleSnapBtn = document.getElementById('subtitle-snap-btn');
    const subtitleSnapStatus = document.getElementById('subtitle-snap-status');
    const subtitleFontsizeSlider = document.getElementById('subtitle-fontsize-slider');
    const subtitleHighlightToggle = document.getElementById('subtitle-highlight-toggle');
    const subtitleHighlightColor = document.getElementById('subtitle-highlight-color');
    const subtitleLineHighlightColor = document.getElementById('subtitle-line-highlight-color');
    const subtitlePositionSelect = document.getElementById('subtitle-position-select');
    const subtitleBgpillToggle = document.getElementById('subtitle-bgpill-toggle');

    const subtitleEditModal = document.getElementById('subtitle-edit-modal');
    const subtitleEditText = document.getElementById('subtitle-edit-text');
    const subtitleEditStart = document.getElementById('subtitle-edit-start');
    const subtitleEditEnd = document.getElementById('subtitle-edit-end');
    const subtitleEditClose = document.getElementById('subtitle-edit-modal-close');
    const subtitleEditCancel = document.getElementById('subtitle-edit-cancel');
    const subtitleEditSave = document.getElementById('subtitle-edit-save');
    const subtitleEditComma = document.getElementById('subtitle-edit-comma');
    const subtitleEditDari = document.getElementById('subtitle-edit-dari');
    let editingSubtitleId = null;

    function closeSubtitleEditor() {
        if (subtitleEditModal) subtitleEditModal.style.setProperty('display', 'none', 'important');
        editingSubtitleId = null;
    }

    function openSubtitleEditor(sub) {
        if (!sub || !subtitleEditModal || !subtitleEditText) return;
        editingSubtitleId = sub.id;
        subtitleEditText.value = sub.text || '';
        if (subtitleEditStart) subtitleEditStart.value = (Number(sub.startSec) || 0).toFixed(1);
        if (subtitleEditEnd) subtitleEditEnd.value = (Number(sub.endSec) || 0).toFixed(1);
        subtitleEditModal.style.setProperty('display', 'flex', 'important');
        subtitleEditModal.style.setProperty('align-items', 'center', 'important');
        subtitleEditModal.style.setProperty('justify-content', 'center', 'important');
        setTimeout(() => {
            subtitleEditText.focus();
            subtitleEditText.select();
        }, 30);
    }

    function insertSubtitlePunctuation(mark) {
        if (!subtitleEditText) return;
        const start = subtitleEditText.selectionStart;
        const end = subtitleEditText.selectionEnd;
        subtitleEditText.setRangeText(mark, start, end, 'end');
        subtitleEditText.focus();
    }

    if (subtitleEditClose) subtitleEditClose.addEventListener('click', closeSubtitleEditor);
    if (subtitleEditCancel) subtitleEditCancel.addEventListener('click', closeSubtitleEditor);
    if (subtitleEditModal) subtitleEditModal.addEventListener('click', event => {
        if (event.target === subtitleEditModal) closeSubtitleEditor();
    });
    if (subtitleEditComma) subtitleEditComma.addEventListener('click', () => insertSubtitlePunctuation(','));
    if (subtitleEditDari) subtitleEditDari.addEventListener('click', () => insertSubtitlePunctuation('।'));
    if (subtitleEditSave) subtitleEditSave.addEventListener('click', () => {
        const sub = (state.subtitles || []).find(item => item.id === editingSubtitleId);
        if (!sub) { closeSubtitleEditor(); return; }
        sub.text = (subtitleEditText.value || '').trim();
        if (!sub.text) {
            alert('সাবটাইটেল টেক্সট খালি রাখা যাবে না।');
            subtitleEditText.focus();
            return;
        }
        const start = Math.max(0, parseFloat(subtitleEditStart ? subtitleEditStart.value : sub.startSec) || 0);
        const end = Math.max(start + 0.1, parseFloat(subtitleEditEnd ? subtitleEditEnd.value : sub.endSec) || start + 0.1);
        sub.startSec = start;
        sub.endSec = end;
        closeSubtitleEditor();
        renderSubtitleList();
        if (window.drawEditorFrame) window.drawEditorFrame();
        if (window.triggerAutoSave) window.triggerAutoSave();
        if (window.recordEditorHistory) window.recordEditorHistory('Subtitle text and timing edited');
    });

    // Returns the active (non-image) video clip whose audio we can decode, so the
    // same clip the subtitles were generated from is the one we snap against.
    function getActiveSubtitleClip() {
        const clip = state.clips.find(c => c.id === state.activeClipId);
        if (!clip || clip.type === 'image' || !clip.file) return null;
        return clip;
    }

    // Finds the speech region closest to time `t` (by distance to the segment),
    // but only if it is within `tol` seconds — so we never yank a caption onto a
    // completely different spoken phrase that happens to be nearby.
    function nearestSpeechBoundary(speechRegions, t, tol) {
        let best = null, bestDist = Infinity;
        for (const seg of speechRegions) {
            let d;
            if (t >= seg.start && t <= seg.end) d = 0;
            else if (t < seg.start) d = seg.start - t;
            else d = t - seg.end;
            if (d < bestDist && d <= tol) { bestDist = d; best = seg; }
        }
        return best;
    }

    // One-Click "Bangla Caption Style" Preset — Facebook/Reels-friendly Bengali
    // captions: big bold outlined lowercase-free text, pill background, bottom
    // anchored, with word-by-word TikTok-style highlight animation.
    if (banglaPresetBtn) {
        banglaPresetBtn.addEventListener('click', () => {
            state.subtitleStyle = {
                fontFamily: '"Hind Siliguri", "Plus Jakarta Sans", sans-serif',
                fontSizePct: 0.06,
                fontWeight: 800,
                color: '#ffffff',
                outlineColor: '#000000',
                outlineWidth: 6,
                bgPillEnabled: true,
                bgPillColor: 'rgba(0, 0, 0, 0.55)',
                bgPillRadius: 9999,
                position: 'bottom',
                positionPct: 0.08,
                highlightEnabled: true,
                highlightColor: '#ffe600',
                lineHighlightColor: '#ffe600'
            };
            syncSubtitleStyleUI();
            if (window.drawEditorFrame) window.drawEditorFrame();
        });
    }

    // Auto Silence-Aware Subtitle Timing Sync — reuses the 7A silence-detection
    // engine to find real speech moments, then snaps each caption's start/end to
    // the nearest spoken onset/offset so timings line up with actual speech.
    if (subtitleSnapBtn) {
        subtitleSnapBtn.addEventListener('click', async () => {
            if (!state.subtitles || state.subtitles.length === 0) {
                alert('আগে "Listen & Generate" দিয়ে সাবটাইটেল তৈরি করুন।');
                return;
            }
            const clip = getActiveSubtitleClip();
            if (!clip || !window.computeSpeechRegions) {
                alert('সাবটাইটেল সিঙ্ক করতে ভিডিও ক্লিপটি লোড করুন।');
                return;
            }

            if (subtitleSnapStatus) {
                subtitleSnapStatus.style.display = 'block';
                subtitleSnapStatus.style.color = 'var(--text-secondary)';
                subtitleSnapStatus.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin"></i> অডিও বিশ্লেষণ করা হচ্ছে...';
            }
            subtitleSnapBtn.disabled = true;

            try {
                const { speechRegions } = await window.computeSpeechRegions(clip, -40, 0.15);

                const maxLook = 2.0;   // seconds to search for the nearest speech boundary
                const padding = 0.05;  // tiny pad so the first/last sound isn't clipped
                const newSubtitles = [];

                state.subtitles.forEach(s => {
                    // Find all speech regions overlapping s.startSec to s.endSec
                    // (we allow a margin of 0.5s)
                    const overlappingRegions = speechRegions.filter(reg => {
                        return reg.end > s.startSec - 0.5 && reg.start < s.endSec + 0.5;
                    });

                    if (overlappingRegions.length <= 1) {
                        // Keep as single segment, snap to nearest boundary
                        const onsetSeg = nearestSpeechBoundary(speechRegions, s.startSec, maxLook);
                        if (onsetSeg) s.startSec = Math.max(0, onsetSeg.start - padding);

                        const offsetSeg = nearestSpeechBoundary(speechRegions, s.endSec, maxLook);
                        if (offsetSeg) s.endSec = offsetSeg.end + padding;

                        if (s.endSec <= s.startSec) s.endSec = s.startSec + 0.4;
                        newSubtitles.push(s);
                    } else {
                        // Split subtitle segment into multiple parts based on the overlapping regions
                        const words = s.text.split(/\s+/).filter(Boolean);
                        if (words.length === 0) {
                            newSubtitles.push(s);
                            return;
                        }

                        // Distribute words across the overlapping regions
                        const numRegions = overlappingRegions.length;
                        const wordCounts = Array(numRegions).fill(0);

                        if (words.length <= numRegions) {
                            for (let i = 0; i < words.length; i++) {
                                wordCounts[i] = 1;
                            }
                        } else {
                            // Give each region at least 1 word
                            for (let i = 0; i < numRegions; i++) {
                                wordCounts[i] = 1;
                            }
                            let remaining = words.length - numRegions;
                            const durations = overlappingRegions.map(r => Math.max(0.01, r.end - r.start));
                            const totalDuration = durations.reduce((a, b) => a + b, 0);

                            let distributed = 0;
                            for (let i = 0; i < numRegions - 1; i++) {
                                const share = Math.round((durations[i] / totalDuration) * remaining);
                                wordCounts[i] += share;
                                distributed += share;
                            }
                            wordCounts[numRegions - 1] += (remaining - distributed);
                        }

                        // Create subtitle segments
                        let wordIdx = 0;
                        overlappingRegions.forEach((reg, idx) => {
                            const count = wordCounts[idx];
                            if (count > 0) {
                                const subWords = words.slice(wordIdx, wordIdx + count);
                                wordIdx += count;

                                newSubtitles.push({
                                    id: s.id + '_' + idx + '_' + Math.random(),
                                    text: subWords.join(' '),
                                    startSec: Math.max(0, reg.start - padding),
                                    endSec: reg.end + padding,
                                    lineHighlight: s.lineHighlight // carry over highlight settings
                                });
                            }
                        });
                    }
                });

                state.subtitles = newSubtitles;

                renderSubtitleList();
                if (window.drawEditorFrame) window.drawEditorFrame();

                if (subtitleSnapStatus) {
                    subtitleSnapStatus.style.color = 'var(--success)';
                    subtitleSnapStatus.innerHTML = '<i class="fa-solid fa-circle-check"></i> সাবটাইটেল স্পিচ মুহূর্তের সাথে সিঙ্ক করা হয়েছে।';
                }
            } catch (err) {
                console.error('Subtitle snap failed:', err);
                if (subtitleSnapStatus) {
                    subtitleSnapStatus.style.color = 'var(--danger)';
                    subtitleSnapStatus.innerHTML = '<i class="fa-solid fa-circle-exclamation"></i> সিঙ্ক ব্যর্থ — ফাইলে অডিও ট্র্যাক থাকতে হবে।';
                }
            } finally {
                subtitleSnapBtn.disabled = false;
            }
        });
    }

    // Reflect current state.subtitleStyle into the style controls.
    function syncSubtitleStyleUI() {
        const st = state.subtitleStyle || {};
        if (subtitleFontsizeSlider) subtitleFontsizeSlider.value = (st.fontSizePct != null ? st.fontSizePct * 100 : 4.5);
        if (subtitleHighlightToggle) subtitleHighlightToggle.checked = !!st.highlightEnabled;
        if (subtitleHighlightColor) subtitleHighlightColor.value = st.highlightColor || '#ffe600';
        if (subtitleLineHighlightColor) subtitleLineHighlightColor.value = st.lineHighlightColor || '#ffe600';
        if (subtitlePositionSelect) subtitlePositionSelect.value = st.position || 'bottom';
        if (subtitleBgpillToggle) subtitleBgpillToggle.checked = (st.bgPillEnabled !== false);
    }

    if (subtitleFontsizeSlider) {
        subtitleFontsizeSlider.addEventListener('input', (e) => {
            state.subtitleStyle.fontSizePct = parseFloat(e.target.value) / 100;
            if (window.drawEditorFrame) window.drawEditorFrame();
        });
    }
    if (subtitleHighlightToggle) {
        // Keep the setting and the visible switch together.  In particular,
        // older restored projects can have a stale subtitleStyle object while
        // the switch has already been updated by the UI.
        const applyWordHighlightSetting = (e) => {
            state.subtitleStyle = state.subtitleStyle || {};
            state.subtitleStyle.highlightEnabled = !!e.target.checked;
            if (window.drawEditorFrame) window.drawEditorFrame();
            if (window.triggerAutoSave) window.triggerAutoSave();
        };
        subtitleHighlightToggle.addEventListener('change', applyWordHighlightSetting);
        // `input` fires immediately for pointer and touch switch changes.
        subtitleHighlightToggle.addEventListener('input', applyWordHighlightSetting);
    }
    if (subtitleLineHighlightColor) {
        subtitleLineHighlightColor.addEventListener('input', (e) => {
            state.subtitleStyle.lineHighlightColor = e.target.value;
            renderSubtitleList();
            if (window.drawEditorFrame) window.drawEditorFrame();
            if (window.triggerAutoSave) window.triggerAutoSave();
        });
    }
    if (subtitleHighlightColor) {
        subtitleHighlightColor.addEventListener('input', (e) => {
            state.subtitleStyle = state.subtitleStyle || {};
            state.subtitleStyle.highlightColor = e.target.value;
            if (window.drawEditorFrame) window.drawEditorFrame();
            if (window.triggerAutoSave) window.triggerAutoSave();
        });
    }
    if (subtitlePositionSelect) {
        subtitlePositionSelect.addEventListener('change', (e) => {
            state.subtitleStyle.position = e.target.value;
            if (window.drawEditorFrame) window.drawEditorFrame();
        });
    }
    if (subtitleBgpillToggle) {
        subtitleBgpillToggle.addEventListener('change', (e) => {
            state.subtitleStyle.bgPillEnabled = e.target.checked;
            if (window.drawEditorFrame) window.drawEditorFrame();
        });
    }
    syncSubtitleStyleUI();

    window.syncAudioUIFromStateGlobal = function() {
        if (noiseCancelToggle) {
            noiseCancelToggle.checked = state.isNoiseCancelActive;
        }
        if (noiseLevelContainer) {
            noiseLevelContainer.style.display = state.isNoiseCancelActive ? 'block' : 'none';
        }
        if (noiseGateSlider) {
            noiseGateSlider.value = state.noiseGateThreshold;
        }
        if (noiseGateVal) {
            noiseGateVal.innerText = state.noiseGateThreshold + ' dB';
        }
        if (aiDenoiseToggle) {
            aiDenoiseToggle.checked = !!state.isAiDenoiseActive;
        }
        applyNoiseCancelSettings();
        if (state.isAiDenoiseActive && audioCtx) {
            setAIDenoiseEnabled(true);
        }
        if (voiceoverVolumeSlider) {
            voiceoverVolumeSlider.value = state.voiceoverVolume * 100;
        }
        if (voiceoverVolumeVal) {
            voiceoverVolumeVal.innerText = Math.round(state.voiceoverVolume * 100) + '%';
        }
        if (voiceChangerSelect) {
            voiceChangerSelect.value = state.voiceoverProfile || 'none';
        }
        if (bgMusicDuckingToggle) {
            bgMusicDuckingToggle.checked = state.bgMusicDuckingEnabled;
        }
        // Keep the original-audio switch synchronized after project restore.
        // Otherwise a saved mute can be active while the visible switch looks off.
        if (bgMusicMuteOriginalToggle) {
            bgMusicMuteOriginalToggle.checked = !!state.bgMusicMuteOriginal;
        }
        if (state.voiceoverRecorded) {
            if (voiceoverPreviewBox) voiceoverPreviewBox.style.display = 'block';
            if (voiceoverVolumeContainer) voiceoverVolumeContainer.style.display = 'block';
            if (voiceoverAudioPreview && state.voiceoverUrl) {
                voiceoverAudioPreview.src = state.voiceoverUrl;
            }
        } else {
            if (voiceoverPreviewBox) voiceoverPreviewBox.style.display = 'none';
            if (voiceoverVolumeContainer) voiceoverVolumeContainer.style.display = 'none';
            if (voiceoverAudioPreview) voiceoverAudioPreview.src = '';
        }
        if (window.renderBgMusicTrackListGlobal) {
            window.renderBgMusicTrackListGlobal();
        }
        renderSubtitleList();
        syncSubtitleStyleUI();
    };
    // Offline audio rendering engine using OfflineAudioContext
    window.renderAudioOffline = async function(totalDuration, options) {
        const { extraTracksOnly = false } = options || {};
        if (!state.clips || state.clips.length === 0) {
            return null;
        }

        const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
        const sampleRate = 48000;
        const offlineCtx = new OfflineCtx(2, sampleRate * totalDuration, sampleRate);

        // DSP nodes on the Speech path (video clips & voiceover)
        const hp = offlineCtx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.setValueAtTime(state.isNoiseCancelActive ? Math.max(10, state.highpassFreq || 90) : 10, 0);

        const lp = offlineCtx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(
            state.isNoiseCancelActive
                ? (state.isAiDenoiseActive ? 22000 : Math.min(22000, state.lowpassFreq || 14000))
                : 22000,
            0
        );

        // Mild compressor used ONLY when Noise Cancellation is explicitly enabled;
        // when disabled, keep speech uncompressed so room noise is never lifted.
        const comp = offlineCtx.createDynamicsCompressor();
        comp.threshold.setValueAtTime(-16, 0);
        comp.knee.setValueAtTime(20, 0);
        comp.ratio.setValueAtTime(2.2, 0);
        comp.attack.setValueAtTime(0.008, 0);
        comp.release.setValueAtTime(0.18, 0);

        const makeup = offlineCtx.createGain();
        makeup.gain.setValueAtTime(state.isNoiseCancelActive ? 1.05 : 1.0, 0);

        const speechGate = offlineCtx.createGain();
        speechGate.gain.setValueAtTime(1.0, 0);

        // AI Denoise (RNNoise AudioWorklet)
        let offlineAiDenoiseNode = null;
        if (state.isAiDenoiseActive && offlineCtx.audioWorklet && window.WebAssembly) {
            try {
                await offlineCtx.audioWorklet.addModule('vendor/rnnoise/ai-denoise-worklet.js');
                offlineAiDenoiseNode = new AudioWorkletNode(offlineCtx, 'ai-denoise-processor', {
                    channelCount: 2,
                    channelCountMode: 'explicit',
                    outputChannelCount: [2]
                });
            } catch (err) {
                console.error('Offline AI denoise setup failed; exporting with standard filter only:', err);
                offlineAiDenoiseNode = null;
            }
        }

        // Route: hp -> lp -> [aiDenoise if enabled] -> speechGate -> [comp if noiseCancel] -> makeup -> offlineCtx.destination
        hp.connect(lp);
        if (offlineAiDenoiseNode) {
            lp.connect(offlineAiDenoiseNode);
            offlineAiDenoiseNode.connect(speechGate);
        } else {
            lp.connect(speechGate);
        }
        if (state.isNoiseCancelActive) {
            speechGate.connect(comp);
            comp.connect(makeup);
        } else {
            speechGate.connect(makeup);
        }
        makeup.connect(offlineCtx.destination);

        // --- 1. Video Clips Audio ---
        const introDur = state.introEnabled ? Math.max(0.3, parseFloat(state.introDuration) || 3) : 0;
        let timelineTime = introDur;
        const decodedVideoBuffers = [];
        const renderedClipSegments = [];

        function sliceAndStretchSegment(ctx, buffer, srcStart, srcEnd, speed, applyEdgeFade) {
            const sr = buffer.sampleRate;
            const startIdx = Math.max(0, Math.min(buffer.length, Math.floor(srcStart * sr)));
            const endIdx = Math.max(startIdx + 1, Math.min(buffer.length, Math.floor(srcEnd * sr)));
            const segLen = endIdx - startIdx;
            if (segLen <= 0) return null;
            const segBuf = ctx.createBuffer(buffer.numberOfChannels, segLen, sr);
            for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
                const src = buffer.getChannelData(ch);
                segBuf.copyToChannel(src.subarray(startIdx, endIdx), ch);
            }
            const spd = Math.max(0.5, Math.min(4, Number(speed) || 1));
            const outBuf = Math.abs(spd - 1.0) > 0.01 ? timeStretchWSOLA(ctx, segBuf, 1 / spd) : segBuf;
            if (applyEdgeFade) {
                const fadeSamples = Math.min(Math.floor(sr * 0.005), Math.floor(outBuf.length / 4));
                if (fadeSamples > 1) {
                    for (let ch = 0; ch < outBuf.numberOfChannels; ch++) {
                        const d = outBuf.getChannelData(ch);
                        for (let i = 0; i < fadeSamples; i++) {
                            const g = i / fadeSamples;
                            d[i] *= g;
                            d[outBuf.length - 1 - i] *= g;
                        }
                    }
                }
            }
            return outBuf;
        }

        // Pre-decode all video clips (skipped in fast direct render where FFmpeg natively handles video clips)
        if (!extraTracksOnly) {
            for (let i = 0; i < state.clips.length; i++) {
                const clip = state.clips[i];
                const clipTrimDuration = Math.max(0, clip.end - clip.start);
                if (clipTrimDuration <= 0) continue;

                const clipSpeed = Math.max(0.5, Math.min(4, Number(clip.speed) || 1));
                const clipOutputDuration = window.getClipOutputDuration ? window.getClipOutputDuration(clip) : (clipTrimDuration / clipSpeed);

                let clipMediaBlob = clip.file || clip.blob;
                if (!clipMediaBlob && clip.url && clip.type !== 'image') {
                    try {
                        clipMediaBlob = await fetch(clip.url).then(r => r.blob()).catch(() => null);
                    } catch (_) {}
                }
                if (clip.type !== 'image' && clipMediaBlob) {
                    if (clipMediaBlob.size > 1.5 * 1024 * 1024 * 1024) {
                        console.warn(`Video file ${clip.name || ''} is larger than 1.5GB (${(clipMediaBlob.size/1024/1024).toFixed(1)}MB), server FFmpeg will handle native audio directly.`);
                    } else {
                        try {
                            const arrayBuffer = await clipMediaBlob.arrayBuffer();
                            const decodeCtx = new (window.AudioContext || window.webkitAudioContext)();
                            const audioBuffer = await decodeCtx.decodeAudioData(arrayBuffer);
                            await decodeCtx.close();

                            decodedVideoBuffers.push({
                                buffer: audioBuffer,
                                clip,
                                timelineStart: timelineTime,
                                clipTrimDuration,
                                clipSpeed
                            });
                        } catch (err) {
                            console.error(`Error decoding audio for clip ${clip.name}:`, err);
                        }
                    }
                }
                timelineTime += clipOutputDuration;
            }

            // Add Video clips to offlineCtx using pitch-preserving WSOLA time-stretching per speed segment
            decodedVideoBuffers.forEach(({ buffer, clip, timelineStart, clipTrimDuration, clipSpeed }) => {
                const clipGain = offlineCtx.createGain();
                // Per-clip volume x master video volume. clip.volume defaults to
                // 1.0 for clips created before this feature was added.
                const perClipVol = (clip.volume !== undefined ? clip.volume : 1.0);
                clipGain.gain.setValueAtTime(state.videoVolume * perClipVol, 0);

                // Apply multitrack audio & video track ducking during export (matches live preview)
                const duckIntervals = (typeof window.getMultitrackAudioDuckingIntervals === 'function')
                    ? window.getMultitrackAudioDuckingIntervals()
                    : [];
                
                duckIntervals.forEach(di => {
                    const cStart = introDur + di.start;
                    const cEnd = introDur + di.end;
                    const ratio = di.ratio;
                    if (cEnd > cStart) {
                        clipGain.gain.setValueAtTime(state.videoVolume * perClipVol, Math.max(0, cStart - 0.005));
                        clipGain.gain.setValueAtTime(state.videoVolume * perClipVol * ratio, Math.max(0, cStart));
                        clipGain.gain.setValueAtTime(state.videoVolume * perClipVol * ratio, Math.max(0, cEnd - 0.005));
                        clipGain.gain.setValueAtTime(state.videoVolume * perClipVol, Math.max(0, cEnd));
                    }
                });

                // Apply background music mute original video audio if enabled
                if (state.bgMusicMuteOriginal && state.bgMusicTracks && state.bgMusicTracks.length > 0) {
                    state.bgMusicTracks.forEach(t => {
                        const cStart = introDur + (t.startSec || 0);
                        const cEnd = (t.endSec == null || !isFinite(t.endSec)) ? totalDuration : introDur + t.endSec;
                        if (cStart >= 0 && cEnd > cStart) {
                            clipGain.gain.setValueAtTime(0, Math.max(0, cStart));
                            clipGain.gain.setValueAtTime(state.videoVolume * perClipVol, Math.max(0, cEnd));
                        }
                    });
                }

                // Connect voice changer if enabled on original video
                let targetInputNode = clipGain;
                if (state.applyVoiceChangerToVideo && state.voiceoverProfile && state.voiceoverProfile !== 'none') {
                    const changer = new VoiceChangerEffect(offlineCtx);
                    changer.setProfile(state.voiceoverProfile);
                    changer.output.connect(clipGain);
                    targetInputNode = changer.input;
                }

                clipGain.connect(hp);

                const segs = window.getClipSpeedSegments
                    ? window.getClipSpeedSegments(clip)
                    : [{ srcStart: clip.start || 0, srcEnd: (clip.start || 0) + clipTrimDuration, speed: clipSpeed }];
                const hasMultiSegs = segs.length > 1;
                let segWallClockOffset = 0;

                segs.forEach((seg) => {
                    const segSrcDur = Math.max(0, seg.srcEnd - seg.srcStart);
                    if (segSrcDur <= 0.005) return;
                    const segSpd = Math.max(0.5, Math.min(4, Number(seg.speed) || 1));
                    const stretchedBuf = sliceAndStretchSegment(offlineCtx, buffer, seg.srcStart, seg.srcEnd, segSpd, hasMultiSegs);
                    if (!stretchedBuf) return;

                    const segSource = offlineCtx.createBufferSource();
                    segSource.buffer = stretchedBuf;
                    segSource.playbackRate.setValueAtTime(1.0, 0);
                    segSource.connect(targetInputNode);

                    const segStartAt = timelineStart + segWallClockOffset;
                    segSource.start(segStartAt);
                    renderedClipSegments.push({ buffer: stretchedBuf, startAt: segStartAt, duration: stretchedBuf.duration });
                    segWallClockOffset += segSrcDur / segSpd;
                });
            });
        }

        // --- 2. Voiceover ---
        let voiceoverBuffer = null;
        if (state.voiceoverRecorded && state.voiceoverBlob) {
            try {
                const arrayBuffer = await state.voiceoverBlob.arrayBuffer();
                const decodeCtx = new (window.AudioContext || window.webkitAudioContext)();
                voiceoverBuffer = await decodeCtx.decodeAudioData(arrayBuffer);
                await decodeCtx.close();

                const source = offlineCtx.createBufferSource();
                source.buffer = voiceoverBuffer;

                const voGain = offlineCtx.createGain();
                voGain.gain.setValueAtTime(Math.min(1.0, state.voiceoverVolume), 0);

                if (state.voiceoverProfile && state.voiceoverProfile !== 'none') {
                    const changer = new VoiceChangerEffect(offlineCtx);
                    changer.setProfile(state.voiceoverProfile);
                    source.connect(changer.input);
                    changer.output.connect(voGain);
                } else {
                    source.connect(voGain);
                }

                voGain.connect(hp);
                source.start(introDur);
            } catch (err) {
                console.error('Error decoding voiceover audio:', err);
            }
        }

        // --- 2B. B-roll Sound Effects ---
        // Mirrors the entry/exit trigger timing used during live preview
        // (editor.js) so the exported file's audio matches what was heard
        // while editing. Connects into the same post-compressor bus ("makeup")
        // as the live preview's makeupGainNode, for a consistent volume level.
        if (state.brollOverlays && state.brollOverlays.length > 0) {
            for (const item of state.brollOverlays) {
                if (!item.soundEffect || item.soundEffect === 'none') continue;
                const isAllClips = !item.clipId || item.clipId === 'all';
                const slot = (typeof getClipSlot === 'function') ? getClipSlot(item.clipId) : { start: 0 };
                const timelineStart = isAllClips ? (item.startSec || 0) : ((slot.start || 0) + (item.startSec || 0));
                const timelineEnd = isAllClips ? (item.endSec || timelineStart) : ((slot.start || 0) + (item.endSec || timelineStart));
                const startSec = Math.max(0, Math.min(totalDuration, timelineStart));
                if (item.soundEffect === 'custom') {
                    // A real uploaded audio clip (e.g. a downloaded "yes"/"wow" voice
                    // sound) plays ONCE at entry only — unlike the short synthesized
                    // presets, replaying it again at exit would usually overlap and
                    // sound muddy since these clips tend to be longer.
                    let buffer = item.customSoundBuffer || null;
                    if (!buffer && item.customSoundFile) {
                        try {
                            const decodeCtx = new (window.AudioContext || window.webkitAudioContext)();
                            const arrayBuffer = await item.customSoundFile.arrayBuffer();
                            buffer = await decodeCtx.decodeAudioData(arrayBuffer.slice(0));
                            await decodeCtx.close();
                        } catch (err) {
                            console.error('Failed to decode custom B-roll sound for export:', err);
                        }
                    }
                    if (buffer) {
                        const src = offlineCtx.createBufferSource();
                        src.buffer = buffer;
                        const g = offlineCtx.createGain();
                        g.gain.setValueAtTime(0.9, 0);
                        src.connect(g);
                        g.connect(makeup);
                        src.start(introDur + startSec);
                    }
                } else {
                    const animDur = item.animationSpeedSec || 0.4;
                    synthBrollSfx(offlineCtx, makeup, item.soundEffect, introDur + startSec);
                    const repeatSec = parseFloat(item.autoRepeatSec) || 0;
                    const endSec = Math.max(0, Math.min(totalDuration, timelineEnd));
                    if (repeatSec > 0) {
                        for (let t = startSec + repeatSec; t < endSec - animDur; t += repeatSec) {
                            synthBrollSfx(offlineCtx, makeup, item.soundEffect, introDur + t);
                        }
                    }
                    const exitSec = Math.max(0, Math.min(totalDuration, endSec - animDur));
                    if (exitSec - startSec > 0.05) {
                        synthBrollSfx(offlineCtx, makeup, item.soundEffect, introDur + exitSec);
                    }
                }
            }
        }

        // --- 3. Noise Gate & Compressor Auto Makeup (Envelope Analysis) ---
        if (state.isNoiseCancelActive) {
            const interval = 0.05; // 50ms
            const threshold = Math.pow(10, state.noiseGateThreshold / 20);
            const openAt = threshold * 1.78; // +5dB hysteresis
            
            let gateOpen = true;
            for (let t = 0; t < totalDuration; t += interval) {
                let maxRms = 0;
                
                // Check voiceover
                if (voiceoverBuffer) {
                    const sampleOffset = Math.floor(t * voiceoverBuffer.sampleRate);
                    if (sampleOffset < voiceoverBuffer.length) {
                        const len = Math.min(voiceoverBuffer.length - sampleOffset, Math.floor(interval * voiceoverBuffer.sampleRate));
                        const data = voiceoverBuffer.getChannelData(0);
                        let sum = 0;
                        for (let j = 0; j < len; j++) sum += data[sampleOffset + j] * data[sampleOffset + j];
                        const rms = Math.sqrt(sum / Math.max(1, len));
                        if (rms > maxRms) maxRms = rms;
                    }
                }
                
                // Check time-stretched video clip segments (accurate for any speed/range)
                renderedClipSegments.forEach(({ buffer, startAt, duration }) => {
                    if (t >= startAt && t < startAt + duration) {
                        const rel = t - startAt;
                        const sampleOffset = Math.floor(rel * buffer.sampleRate);
                        if (sampleOffset < buffer.length) {
                            const len = Math.min(buffer.length - sampleOffset, Math.floor(interval * buffer.sampleRate));
                            const data = buffer.getChannelData(0);
                            let sum = 0;
                            for (let j = 0; j < len; j++) sum += data[sampleOffset + j] * data[sampleOffset + j];
                            const rms = Math.sqrt(sum / Math.max(1, len));
                            if (rms > maxRms) maxRms = rms;
                        }
                    }
                });
                
                if (gateOpen && maxRms < threshold) gateOpen = false;
                else if (!gateOpen && maxRms > openAt) gateOpen = true;
                
                const targetGate = gateOpen ? 1.0 : 0.0;
                if (typeof speechGate.gain.setTargetAtTime === 'function') {
                    speechGate.gain.setTargetAtTime(targetGate, t, gateOpen ? 0.012 : 0.08);
                } else {
                    speechGate.gain.setValueAtTime(targetGate, t);
                }
            }
            // Keep makeup moderate so residual noise is not boosted & peaks never clip
            makeup.gain.setValueAtTime(1.05, 0);
        }

        // --- 4. Background Music Tracks ---
        const bgMusicGains = [];
        for (let i = 0; i < state.bgMusicTracks.length; i++) {
            const track = state.bgMusicTracks[i];
            if (track.blob) {
                try {
                    const arrayBuffer = await track.blob.arrayBuffer();
                    const decodeCtx = new (window.AudioContext || window.webkitAudioContext)();
                    const musicBuffer = await decodeCtx.decodeAudioData(arrayBuffer);
                    await decodeCtx.close();

                    const source = offlineCtx.createBufferSource();
                    source.buffer = musicBuffer;
                    source.loop = (track.loopMode === 'loop');

                    const trackGain = offlineCtx.createGain();
                    trackGain.gain.setValueAtTime(getBgMusicTrackVolume(track), 0);

                    source.connect(trackGain);
                    trackGain.connect(offlineCtx.destination);

                    const windowStart = track.startSec || 0;
                    const windowEnd = (track.endSec == null || !isFinite(track.endSec))
                        ? totalDuration
                        : track.endSec;

                    source.start(Math.max(0, windowStart));
                    try { source.stop(Math.max(windowStart + 0.05, windowEnd)); } catch(e) {}

                    bgMusicGains.push({
                        gainNode: trackGain,
                        track,
                        windowStart,
                        windowEnd
                    });
                } catch (err) {
                    console.error('Error decoding background music:', err);
                }
            }
        }

        // --- 4B. Multi-Track Timeline — Extra Video/Audio Track Audio ---
        // Phase 11 STEP 3 (see PHASE11_ADVANCED_EDITING_PLAN.txt, multitrack.js).
        // Extra video/image/audio tracks (state.extraTracks, from multitrack.js)
        // already composite visually into export via
        // window.compositeExtraTracksForExport (exporter.js) for video/image
        // tracks. This block is the audio half: an extra track's clip audio
        // (video and audio type tracks — image tracks have no sound) is
        // decoded, trimmed to [sourceStart, sourceEnd), and scheduled at
        // `introDur + clip.timelineOffset` on the shared offline timeline —
        // the same "seconds since the start of the main clips timeline" frame
        // of reference multitrack.js's computeGlobalTime()/exporter.js's
        // exportTickerTime already use, so audio lines up with what was heard
        // in the live preview. Muted tracks are skipped entirely. Routed
        // straight to offlineCtx.destination (like background music above),
        // not through the speech DSP chain (hp/lp/compressor) — these are
        // arbitrary user-added layers, not necessarily voice.
        if (state.extraTracks && state.extraTracks.length > 0) {
            for (let ti = 0; ti < state.extraTracks.length; ti++) {
                const track = state.extraTracks[ti];
                if (track.type === 'image' || track.muted) continue;
                for (let ci = 0; ci < (track.clips || []).length; ci++) {
                    const eclip = track.clips[ci];
                    if (!eclip) continue;
                    let clipMediaBlob = eclip.file || eclip.blob;
                    if (!clipMediaBlob && eclip.url) {
                        try {
                            clipMediaBlob = await fetch(eclip.url).then(r => r.blob()).catch(() => null);
                        } catch (_) {}
                    }
                    if (!clipMediaBlob) continue;
                    const trimDuration = Math.max(0, (eclip.sourceEnd || 0) - (eclip.sourceStart || 0));
                    if (trimDuration <= 0) continue;
                    try {
                        const arrayBuffer = await (typeof clipMediaBlob.arrayBuffer === 'function' ? clipMediaBlob.arrayBuffer() : new Response(clipMediaBlob).arrayBuffer());
                        const decodeCtx = new (window.AudioContext || window.webkitAudioContext)();
                        const clipBuffer = await decodeCtx.decodeAudioData(arrayBuffer);
                        await decodeCtx.close();

                        const source = offlineCtx.createBufferSource();
                        source.buffer = clipBuffer;

                        const trackGain = offlineCtx.createGain();
                        const clipVol = (typeof eclip.volume === 'number') ? eclip.volume : 1;
                        const trkVol = (typeof track.volume === 'number') ? track.volume : 1;
                        trackGain.gain.setValueAtTime(Math.max(0, Math.min(1, trkVol * clipVol)), 0);

                        source.connect(trackGain);
                        trackGain.connect(offlineCtx.destination);

                        const startAt = introDur + (eclip.timelineOffset || 0);
                        const safeTrimDuration = Math.min(trimDuration, Math.max(0, clipBuffer.duration - (eclip.sourceStart || 0)));
                        if (safeTrimDuration > 0.01 && startAt < totalDuration) {
                            source.start(Math.max(0, startAt), Math.max(0, eclip.sourceStart || 0), safeTrimDuration);
                        }
                    } catch (err) {
                        console.error(`Error decoding extra track audio for "${eclip.name}":`, err);
                    }
                }
            }
        }

        // --- 5. Ducking Automation on Background Music ---
        if (state.bgMusicDuckingEnabled && bgMusicGains.length > 0) {
            const interval = 0.05; // 50ms chunks
            const threshold = 0.018; // DUCK_RMS_THRESHOLD
            
            for (let t = 0; t < totalDuration; t += interval) {
                let speechActive = false;
                
                if (voiceoverBuffer) {
                    const sampleOffset = Math.floor(t * voiceoverBuffer.sampleRate);
                    if (sampleOffset < voiceoverBuffer.length) {
                        const len = Math.min(voiceoverBuffer.length - sampleOffset, Math.floor(interval * voiceoverBuffer.sampleRate));
                        const data = voiceoverBuffer.getChannelData(0);
                        let sum = 0;
                        for (let j = 0; j < len; j++) sum += data[sampleOffset + j] * data[sampleOffset + j];
                        const rms = Math.sqrt(sum / Math.max(1, len));
                        if (rms > threshold) speechActive = true;
                    }
                }
                
                renderedClipSegments.forEach(({ buffer, startAt, duration }) => {
                    if (t >= startAt && t < startAt + duration) {
                        const rel = t - startAt;
                        const sampleOffset = Math.floor(rel * buffer.sampleRate);
                        if (sampleOffset < buffer.length) {
                            const len = Math.min(buffer.length - sampleOffset, Math.floor(interval * buffer.sampleRate));
                            const data = buffer.getChannelData(0);
                            let sum = 0;
                            for (let j = 0; j < len; j++) sum += data[sampleOffset + j] * data[sampleOffset + j];
                            const rms = Math.sqrt(sum / Math.max(1, len));
                            if (rms > threshold) speechActive = true;
                        }
                    }
                });

                bgMusicGains.forEach(({ gainNode, track, windowStart, windowEnd }) => {
                    if (t < windowStart || t >= windowEnd) return;
                    const fullLevel = getBgMusicTrackVolume(track);
                    const targetLevel = speechActive ? fullLevel * 0.25 : fullLevel;
                    // Smooth 50ms automation so the mix cannot pump/click.
                    gainNode.gain.setTargetAtTime(targetLevel, t, speechActive ? 0.06 : 0.22);
                });
            }
        }

        // --- 6. Render Offline Audio ---
        const hasAudioContent = decodedVideoBuffers.length > 0 ||
            !!voiceoverBuffer ||
            (state.bgMusicTracks && state.bgMusicTracks.length > 0) ||
            (state.extraTracks && state.extraTracks.some(t => t.type !== 'image' && !t.muted && (t.clips || []).length > 0));

        if (!hasAudioContent) {
            console.log('No audio tracks or buffers present to render offline.');
            return null;
        }

        console.log('Rendering audio offline...');
        const renderedBuffer = await offlineCtx.startRendering();
        console.log('Audio rendering complete.');
        return renderedBuffer;
    };

    // Stop listening automatically once the trimmed playback range ends or video is
    // genuinely paused by the user. NOTE: this 'pause' event also fires internally
    // every time playback crosses a clip boundary (switchActiveClip pauses the
    // <video> element to swap its src) -- state.isClipTransitionInProgress tells us
    // that case apart so a multi-clip project doesn't kill subtitle generation at
    // every single clip cut.
    state.video.addEventListener('pause', () => {
        if (state.isSubtitleRecognitionActive && !state.isClipTransitionInProgress) {
            if (subtitleStopTimeout) clearTimeout(subtitleStopTimeout);
            subtitleStopTimeout = setTimeout(() => {
                if (state.video.paused && state.isSubtitleRecognitionActive) {
                    stopSubtitleRecognition();
                }
                subtitleStopTimeout = null;
            }, 1500); // 1.5s delay to capture trailing words
        }
    });

    state.video.addEventListener('play', () => {
        if (subtitleStopTimeout) {
            clearTimeout(subtitleStopTimeout);
            subtitleStopTimeout = null;
        }
        stopLibraryPreview();
    });

    // NOTE: recognition timing no longer depends on the video at all (see
    // getSubtitleElapsedSeconds) -- the clip can end, stay paused, or never even
    // be playing, and a Listen & Generate / Dub session keeps running until the
    // user stops it. So there's intentionally no 'ended' or 'seeking' handler
    // here tied to subtitle timing anymore -- the clip is purely a visual
    // reference now, not a timing source.

    // ============================================================
    // [VT] Studio Voice Tool — Full Event Wiring
    // (WSOLA pitch shift + OfflineAudioContext EQ/reverb pipeline)
    // ============================================================
    (function initVoiceTool() {
        // --- Element References ---
        const vtTabs       = document.querySelectorAll('.vt-tab');
        const vtPanelVc    = document.getElementById('vt-panel-vc');
        const vtPanelTts   = document.getElementById('vt-panel-tts');
        const vtPresets    = document.querySelectorAll('#vt-presets .vt-preset');
        const vtPitchSlider = document.getElementById('vt-pitch-slider');
        const vtPitchVal   = document.getElementById('vt-pitch-val');
        const vtProcessBtn = document.getElementById('vt-process-btn');
        const vtAudioFile  = document.getElementById('vt-audio-file');
        const vtStatus     = document.getElementById('vt-status');
        const vtDownloadBtn = document.getElementById('vt-download-btn');

        // Shared Voice Tool audio buffer (from mic, file upload, or TTS)
        let vtAudioBuffer = null;

        // Current preset profile built from the active pill's data-* attributes
        let vtCurrentPreset = {
            pitch: 0.82,
            dist: 0,
            verb: 0.18,
            bands: [
                { type: 'lowpass', freq: 7500 },
                { type: 'lowshelf', freq: 130, gain: 7.0 },
                { type: 'peaking', freq: 2400, gain: 1.5, q: 1.0 }
            ]
        };

        function vtSetStatus(msg, color) {
            if (!vtStatus) return;
            vtStatus.style.display = msg ? 'block' : 'none';
            vtStatus.innerText = msg || '';
            vtStatus.style.color = color || '';
        }

        function vtEnableProcess(buffer) {
            vtAudioBuffer = buffer;
            if (vtProcessBtn) vtProcessBtn.disabled = false;
        }

        // --- 1. Tab Switching ---
        vtTabs.forEach(tab => {
            tab.addEventListener('click', () => {
                vtTabs.forEach(t => t.classList.remove('active'));
                tab.classList.add('active');
                const target = tab.dataset.vttab;
                if (vtPanelVc) vtPanelVc.classList.toggle('active', target === 'vc');
                if (vtPanelTts) vtPanelTts.classList.toggle('active', target === 'tts');
            });
        });

        // --- 2. Preset Pill Click ---
        vtPresets.forEach(pill => {
            pill.addEventListener('click', () => {
                vtPresets.forEach(p => p.classList.remove('active'));
                pill.classList.add('active');

                const pitch = parseFloat(pill.dataset.pitch) || 1.0;
                const dist  = parseFloat(pill.dataset.dist)  || 0;
                const verb  = parseFloat(pill.dataset.verb)  || 0;
                let bands = [];
                try { bands = JSON.parse(pill.dataset.bands || '[]'); } catch(e) {}

                vtCurrentPreset = { pitch, dist, verb, bands };

                if (vtPitchSlider) vtPitchSlider.value = pitch;
                if (vtPitchVal)    vtPitchVal.textContent = pitch.toFixed(2);
            });
        });

        // --- 3. Pitch Slider (Custom mode) ---
        if (vtPitchSlider) {
            vtPitchSlider.addEventListener('input', () => {
                const val = parseFloat(vtPitchSlider.value);
                if (vtPitchVal) vtPitchVal.textContent = val.toFixed(2);
                // Update just the pitch in the current preset
                vtCurrentPreset.pitch = val;
            });
        }

        // --- 4. Audio File Upload ---
        if (vtAudioFile) {
            vtAudioFile.addEventListener('change', async () => {
                const file = vtAudioFile.files[0];
                if (!file) return;
                vtSetStatus('⏳ ফাইল লোড হচ্ছে...', '#a5b4fc');
                try {
                    const actx = new (window.AudioContext || window.webkitAudioContext)();
                    const arrayBuf = await file.arrayBuffer();
                    const decoded = await actx.decodeAudioData(arrayBuf);
                    vtEnableProcess(decoded);
                    vtSetStatus(`✔ "${file.name}" রেডি — এফেক্ট প্রয়োগ করুন`, '#34d399');
                } catch (err) {
                    console.error('VT file decode error:', err);
                    vtSetStatus('⚠️ ফাইল পড়তে সমস্যা হয়েছে।', '#f87171');
                }
                vtAudioFile.value = '';
            });
        }

        // --- 5. Apply Effect Button ---
        if (vtProcessBtn) {
            vtProcessBtn.addEventListener('click', async () => {
                if (!vtAudioBuffer) {
                    vtSetStatus('⚠️ প্রথমে অডিও রেকর্ড বা আপলোড করুন।', '#f87171');
                    return;
                }

                vtProcessBtn.disabled = true;
                vtSetStatus('⚙️ এফেক্ট প্রসেস হচ্ছে... অনুগ্রহ করে অপেক্ষা করুন।', '#fbbf24');

                try {
                    const actx = new (window.AudioContext || window.webkitAudioContext)();
                    const preset = vtCurrentPreset;

                    // Step 1 — WSOLA pitch shift
                    const shiftedBuffer = pitchShiftBuffer(actx, vtAudioBuffer, preset.pitch || 1.0);

                    // Step 2 — OfflineAudioContext processing chain
                    const offlineCtx = new OfflineAudioContext(
                        shiftedBuffer.numberOfChannels,
                        shiftedBuffer.length,
                        shiftedBuffer.sampleRate
                    );

                    const src = offlineCtx.createBufferSource();
                    src.buffer = shiftedBuffer;
                    src.playbackRate.value = 1.0;

                    let node = src;

                    // Distortion (robot effect)
                    if (preset.dist > 0) {
                        const ws = offlineCtx.createWaveShaper();
                        ws.curve = makeDistortionCurve(preset.dist);
                        ws.oversample = '4x';
                        node.connect(ws);
                        node = ws;
                    }

                    // EQ bands from preset
                    (preset.bands || []).forEach(b => {
                        const f = offlineCtx.createBiquadFilter();
                        f.type = b.type;
                        f.frequency.value = b.freq;
                        if (b.gain !== undefined) f.gain.value = b.gain;
                        if (b.q !== undefined) f.Q.value = b.q;
                        node.connect(f);
                        node = f;
                    });

                    // Convolution reverb (wet/dry mix)
                    if (preset.verb > 0) {
                        const convolver = offlineCtx.createConvolver();
                        convolver.buffer = createImpulseResponse(offlineCtx, 1.1, 3.5);
                        const wet = offlineCtx.createGain();
                        wet.gain.value = preset.verb;
                        const dry = offlineCtx.createGain();
                        dry.gain.value = 1.0;
                        const merged = offlineCtx.createGain();
                        node.connect(dry); dry.connect(merged);
                        node.connect(convolver); convolver.connect(wet); wet.connect(merged);
                        node = merged;
                    }

                    // Dynamics compressor (-18 dB, ratio 4)
                    const comp = offlineCtx.createDynamicsCompressor();
                    comp.threshold.value = -18;
                    comp.knee.value = 24;
                    comp.ratio.value = 4;
                    comp.attack.value = 0.005;
                    comp.release.value = 0.15;
                    node.connect(comp);

                    // Makeup gain
                    const gain = offlineCtx.createGain();
                    gain.gain.value = 1.15;
                    comp.connect(gain);
                    gain.connect(offlineCtx.destination);

                    src.start(0);
                    const rendered = await offlineCtx.startRendering();

                    // Step 3 — Convert to WAV and store in state
                    const wavBlob = bufferToWavBlob(rendered);
                    state.voiceoverBlob = wavBlob;
                    state.voiceoverUrl  = URL.createObjectURL(wavBlob);
                    state.voiceoverRawBlob  = wavBlob; // also update raw so delete works
                    state.voiceoverRecorded = true;

                    // Update the shared voiceover player
                    if (voiceoverAudioPreview) voiceoverAudioPreview.src = state.voiceoverUrl;
                    if (voiceoverPreviewBox)    voiceoverPreviewBox.style.display    = 'block';
                    if (voiceoverVolumeContainer) voiceoverVolumeContainer.style.display = 'block';

                    // Update download link
                    if (vtDownloadBtn) {
                        vtDownloadBtn.href = state.voiceoverUrl;
                        vtDownloadBtn.download = 'voice_changed.wav';
                    }

                    vtSetStatus('✅ রেডি! প্লে করে শুনুন এবং ভিডিওতে ব্যবহার করুন।', '#34d399');
                } catch (err) {
                    console.error('VT process error:', err);
                    vtSetStatus('⚠️ প্রসেস করতে সমস্যা হয়েছে: ' + (err && err.message ? err.message : err), '#f87171');
                } finally {
                    vtProcessBtn.disabled = false;
                }
            });
        }

        // --- 6. Mic Recording → feed vtAudioBuffer ---
        // Extend the existing mediaRecorder.onstop to also decode into vtAudioBuffer
        // We patch this by hooking into the deleteVoiceBtn and the recording stop flow.
        // The rawBlob stored in state.voiceoverRawBlob is reused after onstop fires.
        const origStopRecordBtn = document.getElementById('stop-record-btn');
        if (origStopRecordBtn) {
            // After the original onstop fires, decode the raw blob for VT
            origStopRecordBtn.addEventListener('click', () => {
                // Wait a tick for mediaRecorder.onstop to complete and set state.voiceoverRawBlob
                setTimeout(async () => {
                    if (state.voiceoverRawBlob) {
                        try {
                            const actx = new (window.AudioContext || window.webkitAudioContext)();
                            const arrayBuf = await state.voiceoverRawBlob.arrayBuffer();
                            const decoded = await actx.decodeAudioData(arrayBuf);
                            vtEnableProcess(decoded);
                            vtSetStatus('🎙️ রেকর্ডিং রেডি — এখন এফেক্ট প্রয়োগ করুন', '#34d399');
                        } catch (e) {
                            console.warn('VT mic decode error:', e);
                        }
                    }
                }, 500);
            });
        }

        // --- 7. TTS → Voice Tool pipeline ---
        // When tts-record-btn fires and stores state.voiceoverRawBlob,
        // also decode into vtAudioBuffer so the user can immediately apply VT effects
        const origTtsRecordBtn = document.getElementById('tts-record-btn');
        if (origTtsRecordBtn) {
            origTtsRecordBtn.addEventListener('click', () => {
                // Poll until state.voiceoverRawBlob is populated by the TTS handler
                let attempts = 0;
                const pollInterval = setInterval(async () => {
                    attempts++;
                    if (state.voiceoverRawBlob || attempts > 40) {
                        clearInterval(pollInterval);
                        if (state.voiceoverRawBlob) {
                            try {
                                const actx = new (window.AudioContext || window.webkitAudioContext)();
                                const arrayBuf = await state.voiceoverRawBlob.arrayBuffer();
                                const decoded = await actx.decodeAudioData(arrayBuf);
                                vtEnableProcess(decoded);
                                // Switch to VC tab
                                vtTabs.forEach(t => t.classList.remove('active'));
                                const vcTab = document.querySelector('.vt-tab[data-vttab="vc"]');
                                if (vcTab) vcTab.classList.add('active');
                                if (vtPanelVc)  vtPanelVc.classList.add('active');
                                if (vtPanelTts) vtPanelTts.classList.remove('active');
                                vtSetStatus('🎙️ TTS অডিও রেডি — এখন এফেক্ট প্রয়োগ করুন', '#34d399');
                            } catch (e) {
                                console.warn('VT TTS decode error:', e);
                            }
                        }
                    }
                }, 250);
            });
        }

        // Expose vtEnableProcess globally so other modules can feed the VT buffer
        window.vtEnableProcess = vtEnableProcess;
    })();
    // ============================================================

});

