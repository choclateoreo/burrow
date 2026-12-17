// Reads a public web page for the model and returns it as plain text. Browsers may not read other sites themselves.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import { checkOrigin, reply, fail, tooMany } from './relay.js';

const MAX_BYTES = 2_000_000;
const MAX_TEXT = 12_000;
const TIMEOUT = 15_000;

// Only public addresses: anything else could reach the server's own network.
const blocked = new net.BlockList();
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]]) blocked.addSubnet(ip, bits, 'ipv4');
const publicV6 = new net.BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
for (const [ip, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16]]) blocked.addSubnet(ip, bits, 'ipv6');
export function isPublic(ip) {
  const family = net.isIP(ip);
  if (family === 4) return !blocked.check(ip, 'ipv4');
  return family === 6 && publicV6.check(ip, 'ipv6') && !blocked.check(ip, 'ipv6');
}

class Refused extends Error {}

// Checked while connecting, so a name cannot point somewhere else between the check and the request.
function lookup(host, options, done) {
  dns.lookup(host, { ...options, all: true }, (error, found) => {
    if (error) return done(error);
    if (!found.length || !found.every(a => isPublic(a.address))) return done(new Refused('That address is not public.'));
    return options.all ? done(null, found) : done(null, found[0].address, found[0].family);
  });
}

function get(url, signal) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!['http:', 'https:'].includes(url.protocol) || url.port || url.username || url.password) throw new Refused('Only ordinary web links can be read.');
  if (net.isIP(host) && !isPublic(host)) throw new Refused('That address is not public.');
  return new Promise((resolve, reject) => {
    (url.protocol === 'https:' ? https : http).get(url, { lookup, signal, agent: false,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Burrow link reader)', Accept: 'text/html,text/*,application/json', 'Accept-Encoding': 'identity' } }, resolve).on('error', reject);
  });
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = text => text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w+));/gi, (all, dec, hex, name) => {
  if (name) return ENTITIES[name.toLowerCase()] ?? all;
  const code = dec ? Number(dec) : parseInt(hex, 16);
  return code <= 0x10ffff ? String.fromCodePoint(code) : all;
});

export function toText(html, base) {
  const title = /<title[^>]*>([^<]*)/i.exec(html)?.[1] ?? '';
  const about = /<meta[^>]+(?:name|property)=["'](?:og:)?description["'][^>]+content=["']([^"']*)/i.exec(html)?.[1] ?? '';
  const body = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|svg|noscript|head|template)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<a\b[^>]*?href=["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, (all, href, inner) => {
      const url = URL.canParse(decode(href), base) ? new URL(decode(href), base) : null;
      return url?.protocol.startsWith('http') && inner.replace(/<[^>]*>/g, '').trim() ? `${inner} (${url.href}) ` : inner;
    })
    .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h\d|\/section|\/article)\b[^>]*>/gi, '\n').replace(/<[^>]*>/g, ' ');
  return decode([title, about, body].filter(Boolean).join('\n\n')).replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

async function read(start) {
  const signal = AbortSignal.timeout(TIMEOUT);
  let url = new URL(start);
  for (let hops = 0; hops < 6; hops++) {
    const res = await get(url, signal);
    if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
      res.destroy();
      url = new URL(res.headers.location, url);
      continue;
    }
    const type = res.headers['content-type'] ?? '';
    if (res.statusCode >= 400) { res.destroy(); throw new Refused(`The site answered with error ${res.statusCode}. It may need a login or block automatic readers.`); }
    if (!/^(text\/|application\/(json|xml|xhtml|javascript))/i.test(type)) { res.destroy(); throw new Refused(`That link is not a page with text (${type.slice(0, 60) || 'unknown type'}).`); }
    const parts = [];
    let size = 0;
    for await (const part of res) {
      parts.push(part);
      if ((size += part.length) > MAX_BYTES) break;
    }
    const raw = Buffer.concat(parts).toString('utf8');
    const text = /html/i.test(type) ? toText(raw, url) : raw;
    return { url: url.href, text: text.slice(0, MAX_TEXT) + (text.length > MAX_TEXT ? '\n[cut: the page is longer]' : '') };
  }
  throw new Refused('That link redirects too many times.');
}

export async function link(request) {
  const origin = checkOrigin(request);
  if (origin === null) return fail(403, 'This site may not use this relay.');
  if (tooMany(`link:${request.headers.get('x-real-ip') ?? 'unknown'}`)) return fail(429, 'Too many links. Wait a minute.', origin);
  const { url } = await request.json().catch(() => null) ?? {};
  if (typeof url !== 'string' || url.length > 2000 || !URL.canParse(url)) return fail(400, 'That is not a valid link.', origin);
  try { return reply(200, JSON.stringify(await read(url)), origin); } catch (e) {
    return fail(502, e instanceof Refused ? e.message : 'That page could not be opened.', origin);
  }
}
