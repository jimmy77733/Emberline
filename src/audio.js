// Emberline's sound, synthesised with WebAudio: no audio files, nothing to
// load. A low night pad under soft footsteps, glassy shard chimes, a key's
// bright tick, the barred door's iron groan, moth wings stealing oil, and a
// small arpeggio when a gate is reached. Sound starts on the first input,
// as browsers require, and M mutes it.
export function createAudio() {
  let context = null;
  let master = null;
  let muted = false;
  let padNodes = null;

  function ensure() {
    if (context) {
      if (context.state === 'suspended') context.resume();
      return true;
    }
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) return false;
    context = new AudioCtor();
    master = context.createGain();
    master.gain.value = muted ? 0 : 0.5;
    master.connect(context.destination);
    startPad();
    return true;
  }

  function startPad() {
    const gain = context.createGain();
    gain.gain.value = 0.045;
    const filter = context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 520;
    const voices = [110, 164.81, 220.5].map((frequency) => {
      const osc = context.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = frequency;
      osc.connect(filter);
      osc.start();
      return osc;
    });
    const lfo = context.createOscillator();
    lfo.frequency.value = 0.07;
    const lfoGain = context.createGain();
    lfoGain.gain.value = 140;
    lfo.connect(lfoGain);
    lfoGain.connect(filter.frequency);
    lfo.start();
    filter.connect(gain);
    gain.connect(master);
    padNodes = { gain, voices, lfo };
  }

  function tone(frequency, seconds, { type = 'sine', volume = 0.16, slideTo = null, delay = 0 } = {}) {
    if (!ensure()) return;
    const start = context.currentTime + delay;
    const osc = context.createOscillator();
    const gain = context.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(frequency, start);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, start + seconds);
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(volume, start + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + seconds);
    osc.connect(gain);
    gain.connect(master);
    osc.start(start);
    osc.stop(start + seconds + 0.05);
  }

  function noise(seconds, { volume = 0.1, frequency = 900, delay = 0 } = {}) {
    if (!ensure()) return;
    const start = context.currentTime + delay;
    const length = Math.max(1, Math.floor(context.sampleRate * seconds));
    const buffer = context.createBuffer(1, length, context.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) data[i] = (Math.random() * 2 - 1) * (1 - i / length);
    const source = context.createBufferSource();
    source.buffer = buffer;
    const filter = context.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = frequency;
    const gain = context.createGain();
    gain.gain.value = volume;
    source.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    source.start(start);
  }

  const sounds = {
    step: () => noise(0.07, { volume: 0.035, frequency: 340 + Math.random() * 120 }),
    shard: () => {
      tone(1318.5, 0.28, { volume: 0.12 });
      tone(1975.5, 0.34, { volume: 0.07, delay: 0.05 });
    },
    key: () => {
      tone(1568, 0.16, { type: 'triangle', volume: 0.14 });
      tone(2093, 0.3, { type: 'triangle', volume: 0.12, delay: 0.09 });
    },
    'door-open': () => {
      tone(98, 0.7, { type: 'sawtooth', volume: 0.05, slideTo: 65 });
      noise(0.55, { volume: 0.06, frequency: 240 });
      tone(523.25, 0.4, { volume: 0.09, delay: 0.35 });
    },
    'moth-steal': () => {
      noise(0.3, { volume: 0.12, frequency: 2400 });
      tone(740, 0.32, { volume: 0.09, slideTo: 392 });
    },
    pulse: () => tone(392, 0.5, { volume: 0.1, slideTo: 1174.7 }),
    gate: () => [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone(f, 0.55, { volume: 0.13, delay: i * 0.11 })),
    victory: () => [523.25, 659.25, 783.99, 1046.5, 1318.5, 1568].forEach((f, i) => tone(f, 0.8, { volume: 0.13, delay: i * 0.14 })),
    dark: () => tone(220, 1.4, { volume: 0.12, slideTo: 55 }),
    click: () => tone(880, 0.08, { type: 'triangle', volume: 0.07 }),
    chalk: () => noise(0.09, { volume: 0.05, frequency: 1800 }),
  };

  return {
    unlock: ensure,
    play(name) {
      if (sounds[name]) sounds[name]();
    },
    toggleMute() {
      muted = !muted;
      if (master) master.gain.value = muted ? 0 : 0.5;
      return muted;
    },
    get muted() {
      return muted;
    },
    get padStarted() {
      return padNodes !== null;
    },
  };
}
