// A short two-note chime, made with WebAudio so there is no sound file to load.
let audio = null;

// Browsers only allow sound after the user has done something, so call this from a click or key press.
export function unlockSound() {
  const Context = window.AudioContext ?? window.webkitAudioContext;
  if (!Context) return;
  audio ??= new Context();
  if (audio.state === 'suspended') audio.resume().catch(() => {});
}

export function ping(ok = true) {
  if (!audio || audio.state !== 'running') return;
  const notes = ok ? [880, 1318.5] : [392, 293.7]; // rising when it worked, falling when it failed
  notes.forEach((frequency, i) => {
    const at = audio.currentTime + i * 0.12;
    const tone = audio.createOscillator(), volume = audio.createGain();
    tone.type = 'sine';
    tone.frequency.value = frequency;
    volume.gain.setValueAtTime(0.0001, at);
    volume.gain.exponentialRampToValueAtTime(0.14, at + 0.02);
    volume.gain.exponentialRampToValueAtTime(0.0001, at + 0.45);
    tone.connect(volume).connect(audio.destination);
    tone.start(at);
    tone.stop(at + 0.5);
  });
}
