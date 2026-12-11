/*
 * Scōp: QR code and link tracking (v54)
 *
 * Counts visits to the order page that arrive with utm tags (for example the QR code on the
 * TransFit screen video), and counts paid orders that started from one of those visits.
 *
 *   - Scans: the order page sends one small ping per tagged visit (reloads and back button
 *     visits are ignored). Stored as a daily total per tag. No cookies, nothing stored on the
 *     visitor's device, no IP addresses or personal data kept.
 *   - Orders: the order page adds client_reference_id "scan-<source>-<medium>-<campaign>" to the
 *     Stripe checkout link. stripe-webhook passes paid sessions with that reference here.
 *     One record per Stripe session, so Stripe retries are never counted twice.
 *
 * Storage: Netlify Blobs, store "qr-scans" (keys day/YYYY-MM-DD and order/<session id>).
 */
import { getStore, connectLambda } from '@netlify/blobs';

const PART = /^[a-z0-9_]{1,40}$/;
const REF = /^scan-([a-z0-9_]{1,40})-([a-z0-9_]{1,40})-([a-z0-9_]{0,40})$/;

export function londonDay(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

export function cleanTag(src, med, camp) {
  src = String(src || '').toLowerCase().trim();
  med = String(med || '').toLowerCase().trim();
  camp = String(camp || '').toLowerCase().trim();
  if (!PART.test(src) || !PART.test(med)) return null;
  return { src, med, camp: PART.test(camp) ? camp : '' };
}

export const tagKey = (t) => `${t.src}|${t.med}|${t.camp}`;
export const refFor = (t) => `scan-${t.src}-${t.med}-${t.camp}`;
export function parseRef(ref) {
  const m = REF.exec(String(ref || ''));
  return m ? { src: m[1], med: m[2], camp: m[3] } : null;
}

function store(event) {
  if (event) connectLambda(event);           // stripe-webhook is a Lambda style function
  return getStore({ name: 'qr-scans', consistency: 'strong' });
}

export async function recordScan(t) {
  const s = store();
  const key = 'day/' + londonDay();
  const doc = (await s.get(key, { type: 'json' })) || {};
  doc[tagKey(t)] = (doc[tagKey(t)] || 0) + 1;
  await s.setJSON(key, doc);
  return doc[tagKey(t)];
}

export async function recordOrder(session, event) {
  const t = parseRef(session && session.client_reference_id);
  if (!t) return 'not a tracked order';
  const s = store(event);
  const created = session.created ? new Date(session.created * 1000) : new Date();
  await s.setJSON('order/' + session.id, {
    ...t,
    day: londonDay(created),
    mode: session.mode || '',
    amount: session.amount_total || 0,
    currency: session.currency || 'gbp',
  });
  return `order counted for ${t.src} / ${t.camp || t.med}`;
}

async function listAll(s, prefix) {
  const out = [];
  let cursor;
  do {
    const page = await s.list({ prefix, cursor });
    out.push(...page.blobs);
    cursor = page.cursor;
  } while (cursor);
  return out;
}

export async function stats() {
  const s = store();
  const tags = {};
  const daily = [];
  const ensure = (k) => (tags[k] ||= { key: k, scans: 0, last7: 0, orders: 0, subs: 0, value: 0 });
  const today = londonDay();
  const weekAgo = londonDay(new Date(Date.now() - 6 * 86400000));

  for (const b of await listAll(s, 'day/')) {
    const day = b.key.slice(4);
    const doc = (await s.get(b.key, { type: 'json' })) || {};
    for (const [k, n] of Object.entries(doc)) {
      const t = ensure(k);
      t.scans += n;
      if (day >= weekAgo && day <= today) t.last7 += n;
      daily.push({ day, key: k, scans: n });
    }
  }
  const orders = [];
  for (const b of await listAll(s, 'order/')) {
    const o = await s.get(b.key, { type: 'json' });
    if (!o) continue;
    const t = ensure(tagKey(o));
    t.orders += 1;
    if (o.mode === 'subscription') t.subs += 1;
    t.value += o.amount || 0;
    orders.push({ ...o, key: tagKey(o), session: b.key.slice(6) });
  }
  daily.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : a.key.localeCompare(b.key)));
  orders.sort((a, b) => (a.day < b.day ? 1 : -1));
  const list = Object.values(tags).sort((a, b) => b.scans - a.scans);
  return { generated: new Date().toISOString(), tags: list, daily, orders };
}
