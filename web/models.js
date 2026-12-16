// The model picker: lists what is available, remembers the choice, loads on demand.
import { el } from './render.js';
import { listModels, createLLM } from './providers.js';
import { abortable } from './workspace.js';
import { getSettings, load, save } from './dialogs.js';

const $ = id => document.getElementById(id);
const GROUPS = { cloud: 'Cloud, nothing to download', ollama: 'Ollama on this computer', api: 'Your API key', browser: 'In this browser' };
const keyOf = m => `${m.provider}:${m.id}`;
const gigabytes = n => `${(n / 1e9).toFixed(1)} GB`;

export function modelPicker(setStatus) {
  let models = [], llm = null, llmKey = '';
  const selected = () => models.find(m => keyOf(m) === $('model').value);

  function changed() {
    const model = selected();
    $('load').hidden = !model || model.provider !== 'browser' || llmKey === keyOf(model);
  }

  async function refresh() {
    const gpu = !!await navigator.gpu?.requestAdapter().catch(() => null);
    $('no-gpu').hidden = gpu;
    const found = await listModels(getSettings());
    models = found.filter(m => (gpu || m.provider !== 'browser') && !/embed/i.test(m.id));
    llm = null; llmKey = ''; // the address or key may have changed
    $('model').replaceChildren(...Object.entries(GROUPS).map(([provider, label]) => {
      const group = models.filter(m => m.provider === provider);
      return group.length ? el('optgroup', { label }, ...group.map(m =>
        el('option', { value: keyOf(m) }, m.label + (m.size ? `, ${gigabytes(m.size)}` : '')))) : null;
    }).filter(Boolean));
    if (!models.length) $('model').append(el('option', { value: '' }, 'No model available'));
    const saved = load('model', '');
    // A local model is private and unlimited, so it wins over the shared cloud. 1.5B is the smallest usable browser coder.
    const best = models.find(m => keyOf(m) === saved) ?? models.find(m => m.provider === 'ollama' && /cod/i.test(m.id))
      ?? ['ollama', 'cloud', 'api'].map(p => models.find(m => m.provider === p)).find(Boolean)
      ?? models.find(m => m.id.includes('1.5B')) ?? models[0];
    if (best) $('model').value = keyOf(best);
    changed();
    if (found.errors.cloud) setStatus(found.errors.cloud);
    return found.errors;
  }

  // Stopping only stops the wait: a browser model keeps loading, and the next call picks that load up.
  async function ensure(signal) {
    const model = selected();
    if (!model) throw new Error('There is no model to use yet. Open Settings to add an API key or connect Ollama.');
    if (llmKey !== keyOf(model)) {
      setStatus(`Loading ${model.label}`);
      const ready = await abortable(createLLM(model, getSettings(), setStatus, signal), signal);
      llm = ready;
      llmKey = keyOf(model);
      changed();
      return ready; // another load may replace llm before the caller continues
    }
    return llm;
  }

  $('model').onchange = () => { save('model', $('model').value); changed(); };
  $('load').onclick = async () => {
    $('load').disabled = true;
    try { await ensure(); setStatus('Model ready'); } catch (e) { setStatus(e.message); } finally { $('load').disabled = false; }
  };
  return { refresh, ensure };
}
