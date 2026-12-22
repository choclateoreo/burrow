// The model picker: lists what is available, remembers the choice, loads on demand.
import { el } from './render.js';
import { listModels, createLLM, nextBest, backupsFor } from './providers.js';
import { abortable } from './workspace.js';
import { getSettings, load, save } from './dialogs.js';

const $ = id => document.getElementById(id);
const GROUPS = { cloud: 'Cloud, nothing to download', ollama: 'Ollama on this computer', api: 'Your API keys', browser: 'In this browser' };
const keyOf = m => `${m.provider}:${m.service && m.service !== 'OpenRouter' ? `${m.service}:` : ''}${m.id}`;
const gigabytes = n => `${(n / 1e9).toFixed(1)} GB`;

export function modelPicker(setStatus) {
  let models = [], loadedKey = '', listed = Promise.resolve();
  const selected = () => models.find(m => keyOf(m) === $('model').value);

  function changed() {
    const model = selected();
    $('load').hidden = !model || model.provider !== 'browser' || loadedKey === keyOf(model);
  }

  function refresh() {
    const done = fill();
    listed = done.catch(() => {});
    return done;
  }

  async function fill() {
    const gpu = !!await navigator.gpu?.requestAdapter().catch(() => null);
    $('no-gpu').hidden = gpu;
    // On the public website, looking for Ollama makes the browser ask every visitor for local network access,
    // so it waits until someone has saved Settings.
    const hosted = location.protocol === 'https:' && !load('settings', null);
    const found = await listModels(getSettings(), { ollama: !hosted });
    models = found.filter(m => (gpu || m.provider !== 'browser') && !/embed/i.test(m.id));
    loadedKey = ''; // the address or key may have changed
    $('model').replaceChildren(...Object.entries(GROUPS).map(([provider, label]) => {
      const group = models.filter(m => m.provider === provider);
      return group.length ? el('optgroup', { label }, ...group.map(m =>
        el('option', { value: keyOf(m), ...(m.vision ? { 'data-vision': '' } : {}) }, m.label + (m.size ? `, ${gigabytes(m.size)}` : '')))) : null;
    }).filter(Boolean));
    if (!models.length) $('model').append(el('option', { value: '' }, 'No model available'));
    const saved = load('model', '');
    // A local model is private and unlimited, so it wins over the shared cloud. 1.5B is the smallest usable browser coder.
    const best = models.find(m => keyOf(m) === saved) ?? models.find(m => m.provider === 'ollama' && /cod/i.test(m.id))
      ?? ['ollama', 'cloud', 'api'].map(p => models.find(m => m.provider === p)).find(Boolean)
      ?? models.find(m => m.id.includes('1.5B')) ?? models[0];
    if (best) $('model').value = keyOf(best);
    changed();
    if (found.errors.key ?? found.errors.cloud) setStatus(found.errors.key ?? found.errors.cloud);
    return found.errors;
  }

  // Each chat keeps its own model, so the caller says which. Stopping only stops the wait:
  // a browser model keeps loading, and the next call picks that load up.
  async function ensure(key, signal, report = setStatus) {
    await abortable(listed, signal); // a message sent while the list is loading waits for it
    const model = models.find(m => keyOf(m) === key) ?? selected();
    if (!model) throw new Error('There is no model to use yet. Open Settings to add an API key or connect Ollama.');
    if (model.provider === 'browser' && loadedKey !== keyOf(model)) report(`Loading ${model.label}`);
    const llm = await abortable(createLLM({ ...model, others: nextBest(models, model), visionIds: models.filter(m => m.vision).map(m => m.id), backups: backupsFor(models, model), settings: getSettings() }, getSettings(), report, signal), signal);
    if (model.provider === 'browser') { loadedKey = keyOf(model); changed(); }
    return llm;
  }

  // Shows a chat's model in the list, if it is still available.
  function choose(key) {
    if (models.some(m => keyOf(m) === key)) $('model').value = key;
    changed();
  }

  $('model').addEventListener('change', () => { save('model', $('model').value); changed(); });
  $('load').onclick = async () => {
    $('load').disabled = true;
    try { await ensure($('model').value); setStatus('Model ready'); } catch (e) { setStatus(e.message); } finally { $('load').disabled = false; }
  };
  return { refresh, ensure, choose, sees: () => !!selected()?.vision };
}
