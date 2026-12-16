// The password never leaves the browser. It gives two separate values: a key that encrypts the
// settings, and a proof the server checks.
import { CLOUD_URL } from './config.js';

const bytes = new TextEncoder();
const hex = b => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');

async function derive(name, password) {
  const material = await crypto.subtle.importKey('raw', bytes.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: bytes.encode(`burrow:${name}`), iterations: 600_000 }, material, 512));
  const key = await crypto.subtle.importKey('raw', bits.slice(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt']);
  return { key, proof: hex(bits.slice(32)) };
}

async function call(body) {
  const res = await fetch(`${CLOUD_URL}/sync`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .catch(() => { throw new Error('Cannot reach the account service.'); });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error?.message || `Account error ${res.status}`);
  return out;
}

function check(name, password) {
  if (!/^[a-z0-9_-]{3,32}$/.test(name)) throw new Error('Name: 3 to 32 small letters, numbers, - or _.');
  if (password.length < 10) throw new Error('Use a password of at least 10 characters.');
}

export async function saveAccount(name, password, settings) {
  check(name, password);
  const { key, proof } = await derive(name, password);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes.encode(JSON.stringify(settings))));
  await call({ action: 'save', name, proof, data: btoa(String.fromCharCode(...iv, ...sealed)) });
}

export async function loadAccount(name, password) {
  check(name, password);
  const { key, proof } = await derive(name, password);
  const { data } = await call({ action: 'load', name, proof });
  const raw = Uint8Array.from(atob(data), c => c.charCodeAt(0));
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12) }, key, raw.slice(12));
  return JSON.parse(new TextDecoder().decode(plain));
}
