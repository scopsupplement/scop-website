/*
 * Scōp: QR code and link tracking (v54)
 *
 *   POST  (from the order page)  counts one tagged visit
 *   GET   https://scopsupplement.uk/.netlify/functions/qr-scan?key=YOUR_REPORT_SECRET
 *         shows scans and orders by tag (add &format=json for the raw numbers)
 *
 * Uses the same REPORT_SECRET as the affiliate report. Without the right key the
 * stats page does nothing.
 */
import { cleanTag, recordScan, stats } from '../lib/qr-scans.mjs';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const gbp = (p) => '£' + (p / 100).toFixed(2).replace(/\.00$/, '');
const label = (k) => {
  const [src, med, camp] = k.split('|');
  return `<b>${esc(src)}</b> · ${esc(med)}${camp ? ' · ' + esc(camp) : ''}`;
};
const fmtDay = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

function page(data) {
  const rows = data.tags.map((t) => `<tr><td>${label(t.key)}</td><td class="r">${t.scans}</td><td class="r">${t.last7}</td>
    <td class="r">${t.orders}</td><td class="r">${t.subs}</td><td class="r">${gbp(t.value)}</td>
    <td class="r">${t.scans ? Math.round((100 * t.orders) / t.scans) + '%' : '-'}</td></tr>`).join('');
  const days = data.daily.slice(0, 120).map((d) => `<tr><td>${fmtDay(d.day)}</td><td>${label(d.key)}</td><td class="r">${d.scans}</td></tr>`).join('');
  const orders = data.orders.slice(0, 50).map((o) => `<tr><td>${fmtDay(o.day)}</td><td>${label(o.key)}</td>
    <td>${o.mode === 'subscription' ? 'Subscription' : 'One off'}</td><td class="r">${gbp(o.amount)}</td></tr>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Scōp QR tracking</title>
<style>body{font-family:Inter,Arial,sans-serif;background:#f6f1ea;color:#1a2540;margin:0;padding:24px}
.w{max-width:900px;margin:0 auto}h1{font-family:Lora,Georgia,serif;font-weight:500;margin:0 0 4px}
h2{font-size:16px;margin:28px 0 8px}p{color:#5a6276;margin:0 0 12px;font-size:14px}
table{width:100%;border-collapse:collapse;background:#fff;font-size:14px}th{background:#1a2540;color:#f6f1ea;text-align:left;padding:8px 10px;font-weight:600}
td{padding:8px 10px;border-bottom:1px solid #eee5d8}.r{text-align:right}</style></head><body><div class="w">
<h1>QR code and link tracking</h1>
<p>Scans are visits to the order page from a tagged QR code or link (reloads not counted). Orders are paid Stripe checkouts that started from one of those visits.</p>
<h2>By tag</h2>
<table><tr><th>Source · medium · campaign</th><th class="r">Scans</th><th class="r">Last 7 days</th><th class="r">Orders</th><th class="r">Subscriptions</th><th class="r">Order value</th><th class="r">Scans to orders</th></tr>
${rows || '<tr><td colspan="7">No scans yet.</td></tr>'}</table>
<h2>By day</h2>
<table><tr><th>Day</th><th>Tag</th><th class="r">Scans</th></tr>${days || '<tr><td colspan="3">No scans yet.</td></tr>'}</table>
<h2>Orders</h2>
<table><tr><th>Day</th><th>Tag</th><th>Type</th><th class="r">Value</th></tr>${orders || '<tr><td colspan="4">No orders yet.</td></tr>'}</table>
<p style="margin-top:16px">Updated ${esc(new Date(data.generated).toLocaleString('en-GB', { timeZone: 'Europe/London' }))}</p>
</div></body></html>`;
}

export default async (req) => {
  if (req.method === 'POST') {
    const origin = req.headers.get('origin') || '';
    const own = !origin || /scopsupplement\.uk$/.test(new URL(origin).hostname) || /netlify\.app$/.test(new URL(origin).hostname);
    let body = {};
    try { body = await req.json(); } catch (e) {}
    const t = own ? cleanTag(body.src, body.med, body.camp) : null;
    if (t) {
      try { await recordScan(t); } catch (e) { console.error('Scan not counted:', e.message); }
    }
    return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
  }

  const url = new URL(req.url);
  const secret = process.env.REPORT_SECRET;
  if (!secret || url.searchParams.get('key') !== secret) {
    return new Response('Not found', { status: 404 });
  }
  try {
    const data = await stats();
    if (url.searchParams.get('format') === 'json') {
      return new Response(JSON.stringify(data, null, 2), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
    }
    return new Response(page(data), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
  } catch (e) {
    return new Response('Tracking store not available yet: ' + e.message, { status: 500 });
  }
};
