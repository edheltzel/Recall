type Cue = 'card' | 'pause' | 'resume';

function renderCue(context: BaseAudioContext, cue: Cue) {
  const duration = cue === 'card' ? 0.4 : 0.1;
  const buffer = context.createBuffer(1, Math.ceil(context.sampleRate * duration), context.sampleRate);
  const noise = buffer.getChannelData(0);
  for (let i = 0; i < noise.length; i++) noise[i] = Math.random() * 2 - 1;
  const source = new AudioBufferSourceNode(context, { buffer });
  const output = context.createGain();
  const now = context.currentTime;

  function brush(offset: number, [from, to]: [number, number], q: number, peak: number, attack: number, length: number) {
    const start = now + offset;
    const filter = new BiquadFilterNode(context, { type: 'bandpass', Q: q });
    filter.frequency.setValueAtTime(from, start);
    filter.frequency.exponentialRampToValueAtTime(to, start + length);
    const level = new GainNode(context, { gain: 0 });
    level.gain.setValueAtTime(0, start);
    level.gain.linearRampToValueAtTime(peak, start + attack);
    level.gain.exponentialRampToValueAtTime(0.0001, start + length);
    source.connect(filter).connect(level).connect(output);
  }

  if (cue === 'card') {
    brush(0, [1850, 540], 1.4, 0.24, 0.009, 0.115);
    brush(0.07, [720, 3150], 0.85, 0.18, 0.084, 0.26);
    brush(0.135, [2850, 1200], 1.7, 0.14, 0.025, 0.15);
    brush(0.27, [420, 260], 3, 0.62, 0.002, 0.12);
    brush(0.274, [1450, 940], 2, 0.21, 0.001, 0.05);
  } else {
    const pitch = cue === 'pause' ? 390 : 620;
    brush(0, [pitch, pitch * 0.8], 3, 0.65, 0.002, 0.09);
    brush(0.012, [pitch * 4, pitch * 2], 1.8, 0.26, 0.001, 0.045);
  }

  output.connect(context.destination);
  source.onended = () => {
    source.disconnect();
    output.disconnect();
  };
  source.start(now);
  return output;
}

export function cardSounds(button: HTMLButtonElement) {
  let context: AudioContext | undefined;
  let playing: GainNode | undefined;
  let request = 0;

  function silence() {
    request++;
    if (playing) playing.gain.setTargetAtTime(0, playing.context.currentTime, 0.004);
    playing = undefined;
  }

  function mute() {
    silence();
    button.setAttribute('aria-pressed', 'false');
    void context?.close();
    context = undefined;
  }

  async function play(cue: Cue) {
    if (button.getAttribute('aria-pressed') !== 'true' || document.hidden) return;
    silence();
    const id = request;
    try {
      context ??= new AudioContext({ latencyHint: 'interactive' });
      if (context.state !== 'running') await context.resume();
      if (id === request) playing = renderCue(context, cue);
    } catch {
      if (id === request) mute();
    }
  }

  button.hidden = !window.AudioContext;
  button.addEventListener('click', () => {
    if (button.getAttribute('aria-pressed') === 'true') return mute();
    button.setAttribute('aria-pressed', 'true');
    void play('resume');
  });
  document.addEventListener('visibilitychange', silence);
  window.addEventListener('pagehide', mute);
  return play;
}
