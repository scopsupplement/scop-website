/*
 * Scōp — affiliate commission report (shared logic)
 *
 * Reads Stripe and works out, for one calendar month, what each partner's
 * discount code brought in and the commission owed (partner terms, Oct 2026):
 *   - One-off orders that used the code: AFFILIATE_RATE (15%) of the amount paid.
 *   - Subscriptions started with the code:
 *       payments 1 to AFFILIATE_MONTHS (3): 15% of each payment
 *       payment 4 onwards, for as long as they stay: the ongoing rate, set by
 *       how many active subscribers the partner has that month
 *       (AFFILIATE_TIERS, default 1 to 9: 5%, 10 to 24: 7.5%, 25+: 10%)
 *   - Every payment is paid in the month it is made, including a subscriber's
 *     first payment.
 *   - "Active subscribers" = subscriptions on that code with a paid payment in
 *     the month.
 *   - Paused subscribers (v53) stay on the partner's code. A month with no payment
 *     gets a footnote in the report and statement; commission resumes from their
 *     next payment. The code is read from the subscriber's first payment, so a
 *     loyalty coupon added later doesn't move them off the partner.
 * Commission is worked out on what the customer actually paid (after the
 * discount). Refunds are not deducted automatically; check before paying.
 *
 * Environment variables (Netlify > Site configuration > Environment variables)
 *   STRIPE_REPORT_KEY      Stripe restricted key, read only (see setup notes)
 *   AFFILIATE_CODES        e.g.  MJW10=MJW Coaching;TF10=TransFit
 *   In-gym codes: a code that is a partner code plus "GYM" (e.g. TF10GYM for TF10) counts
 *   towards that partner automatically. It marks a subscriber who took their first pouch
 *   from the gym's desk, so the report lists a replacement pouch owed to that gym.
 *   PARTNER_STATEMENTS     optional: "on" (default) emails you a separate statement for each
 *                          partner, ready to forward if you choose; "off" sends none.
 *                          Statements only ever go to REPORT_EMAIL, never to partners.
 *   AFFILIATE_RATE         optional, default 0.15
 *   AFFILIATE_MONTHS       optional, default 3 (months at the starting rate)
 *   AFFILIATE_TIERS        optional, default 1:0.05;10:0.075;25:0.10
 *                          (active subscribers from : ongoing rate)
 *   BREVO_REPORT_API_KEY   Brevo key allowed to send transactional email
 *   REPORT_EMAIL           where the report goes, e.g. grae@scopsupplement.com
 *   REPORT_FROM_EMAIL      a verified Brevo sender, defaults to REPORT_EMAIL
 */

const STRIPE = 'https://api.stripe.com/v1/';

export function config() {
  const env = process.env;
  const codes = {};
  String(env.AFFILIATE_CODES || '').split(/[;,\n]/).forEach(pair => {
    const [code, ...rest] = pair.split('=');
    if (!code || !code.trim()) return;
    const C = code.trim().toUpperCase();
    codes[C] = (rest.join('=') || code).split('|')[0].trim() || C;
  });
  return {
    stripeKey: env.STRIPE_REPORT_KEY,
    codes,
    partnerMode: String(env.PARTNER_STATEMENTS || 'on').toLowerCase(),
    rate: Number(env.AFFILIATE_RATE || 0.15),
    months: Math.max(1, parseInt(env.AFFILIATE_MONTHS || '3', 10)),
    tiers: parseTiers(env.AFFILIATE_TIERS || '1:0.05;10:0.075;25:0.10'),
    brevoKey: env.BREVO_REPORT_API_KEY,
    to: env.REPORT_EMAIL,
    from: env.REPORT_FROM_EMAIL || env.REPORT_EMAIL,
  };
}

// "1:0.05;10:0.075;25:0.10" -> [{from:1,rate:0.05}, ...] sorted
export function parseTiers(str) {
  const tiers = String(str).split(/[;,\n]/).map(t => t.split(':').map(Number))
    .filter(([from, rate]) => from >= 0 && rate >= 0 && rate < 1).map(([from, rate]) => ({ from, rate }))
    .sort((a, b) => a.from - b.from);
  return tiers.length ? tiers : [{ from: 1, rate: 0.05 }];
}
export function ongoingRate(tiers, active) {
  let rate = 0;
  for (const t of tiers) if (active >= t.from) rate = t.rate;
  return rate;
}
const pct = r => (Math.round(r * 1000) / 10) + '%';
const money = n => Math.round(n * 100) / 100;

// ── Stripe helpers ─────────────────────────────────────────────────────────
// Shop accessories (v39): never earn partner commission
const ACCESSORY_PRICES = new Set([
  'price_1UaCdcK1mYXWz9EQHDClRdiL', // steel bottle £15
  'price_1UaCX0K1mYXWz9EQwXVxqPGU', // beanie £16
]);

function makeStripe(key, fetchImpl = fetch) {
  async function get(path, params = {}) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (Array.isArray(v)) v.forEach(x => qs.append(k, x)); else if (v !== undefined) qs.append(k, String(v));
    }
    const res = await fetchImpl(STRIPE + path + (qs.toString() ? '?' + qs : ''), {
      headers: { Authorization: 'Bearer ' + key },
    });
    const body = await res.json();
    if (!res.ok) throw new Error(`Stripe ${path}: ${res.status} ${body?.error?.message || ''}`);
    return body;
  }
  async function list(path, params = {}) {
    const out = []; let after;
    for (let page = 0; page < 200; page++) {
      const body = await get(path, { limit: 100, ...params, ...(after ? { starting_after: after } : {}) });
      out.push(...body.data);
      if (!body.has_more || !body.data.length) break;
      after = body.data[body.data.length - 1].id;
    }
    return out;
  }
  return { get, list };
}

// Month window in UTC. month = 'YYYY-MM'. Default: the previous month.
export function monthWindow(month, now = new Date()) {
  let y, m;
  if (month && /^\d{4}-\d{2}$/.test(month)) { [y, m] = month.split('-').map(Number); }
  else { y = now.getUTCFullYear(); m = now.getUTCMonth(); if (m === 0) { y -= 1; m = 12; } }
  const start = Date.UTC(y, m - 1, 1) / 1000;
  const end = Date.UTC(y, m, 1) / 1000;
  const label = new Date(start * 1000).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return { start, end, label, key: `${y}-${String(m).padStart(2, '0')}` };
}

// Promotion code ids found on an invoice (handles old and new Stripe API shapes)
function invoicePromoIds(inv) {
  const ids = [];
  const push = d => { if (d && typeof d === 'object' && d.promotion_code) ids.push(typeof d.promotion_code === 'string' ? d.promotion_code : d.promotion_code.id); };
  (inv.discounts || []).forEach(push);
  push(inv.discount);
  (inv.total_discount_amounts || []).forEach(t => push(typeof t.discount === 'object' ? t.discount : null));
  return ids;
}

export async function buildReport({ month, now, fetchImpl } = {}) {
  const cfg = config();
  if (!cfg.stripeKey) throw new Error('STRIPE_REPORT_KEY is not set');
  const stripe = makeStripe(cfg.stripeKey, fetchImpl);
  const win = monthWindow(month, now);

  const promoCache = new Map();
  const referralCodes = new Set(); // customer referral codes (v34), shown but never paid commission
  async function promoCode(id) {
    if (!id) return null;
    if (!promoCache.has(id)) {
      try {
        const pc = await stripe.get('promotion_codes/' + id);
        const c = String(pc.code || '').toUpperCase();
        if (pc.metadata && pc.metadata.type === 'referral') referralCodes.add(c);
        promoCache.set(id, c);
      }
      catch (_) { promoCache.set(id, null); }
    }
    return promoCache.get(id);
  }

  // TF10GYM -> { code: 'TF10', inGym: true } when TF10 is a partner code
  function norm(code) {
    if (code && code.endsWith('GYM')) {
      const base = code.slice(0, -3);
      if (cfg.codes[base]) return { code: base, inGym: true, raw: code };
    }
    return { code, inGym: false, raw: code };
  }

  const rows = [];

  // 1. One-off orders: completed Checkout Sessions in payment mode
  const sessions = await stripe.list('checkout/sessions', {
    'created[gte]': win.start, 'created[lt]': win.end, status: 'complete',
    'expand[]': ['data.total_details.breakdown'],
  });
  for (const s of sessions) {
    if (s.mode !== 'payment' || s.payment_status !== 'paid') continue;
    const discounts = s.total_details?.breakdown?.discounts || [];
    for (const d of discounts) {
      const pc = d.discount?.promotion_code;
      const found = await promoCode(typeof pc === 'string' ? pc : pc?.id);
      if (!found) continue;
      const { code, raw } = norm(found);
      // v39: basket orders can include the bottle or beanie at full price; commission
      // is on the pouch only (after its discount), never on accessories or delivery
      let amount = (s.amount_total || 0) / 100;
      if (s.metadata?.source === 'basket') {
        const lines = await stripe.list('checkout/sessions/' + s.id + '/line_items');
        amount = lines.filter(l => !ACCESSORY_PRICES.has(l.price?.id))
          .reduce((t, l) => t + (l.amount_total || 0), 0) / 100;
      }
      rows.push({
        date: new Date(s.created * 1000), code, usedCode: raw, type: 'One-off order',
        customer: s.customer_details?.email || '', amount,
        isNewUse: true, commissionable: true,
      });
      break;
    }
  }

  // 2. Subscription payments in the month
  const invoices = await stripe.list('invoices', {
    'created[gte]': win.start, 'created[lt]': win.end, status: 'paid',
    'expand[]': ['data.discounts'],
  });
  const subCache = new Map();
  async function subscriptionInfo(subId) {
    if (subCache.has(subId)) return subCache.get(subId);
    const all = (await stripe.list('invoices', { subscription: subId, status: 'paid', 'expand[]': ['data.discounts'] }))
      .filter(i => (i.amount_paid || 0) > 0)
      .sort((a, b) => a.created - b.created);
    let code = null;
    if (all.length) for (const id of invoicePromoIds(all[0])) { code = await promoCode(id); if (code) break; }
    const nn = norm(code);
    const info = { code: nn.code, usedCode: nn.raw, inGym: nn.inGym, order: all.map(i => i.id), amounts: all.map(i => i.amount_paid / 100) };
    subCache.set(subId, info);
    return info;
  }
  const subPayments = [];
  for (const inv of invoices) {
    const subId = typeof inv.subscription === 'string' ? inv.subscription : inv.subscription?.id
      || inv.parent?.subscription_details?.subscription;
    if (!subId || !(inv.amount_paid > 0)) continue;
    const info = await subscriptionInfo(subId);
    if (!info.code) continue;
    const n = info.order.indexOf(inv.id) + 1; // 1 = first payment
    if (n < 1) continue;
    subPayments.push({ inv, subId, info, n });
  }

  // v53: subscribers on a partner code who are paused (pause_collection) and paid
  // nothing this month. They stay on the partner's code, so the report footnotes
  // them and commission resumes automatically when they next pay.
  const notes = [];
  const paidSubs = new Set(subPayments.map(p => p.subId));
  let subs = [];
  try { subs = await stripe.list('subscriptions', { status: 'all', 'expand[]': ['data.customer'] }); }
  catch (e) { notes.push({ warning: 'Paused subscribers could not be checked: give the Stripe report key read access to Subscriptions and Customers. ' + e.message }); }
  for (const sub of subs) {
    const paused = sub.pause_collection || sub.status === 'paused';
    if (!paused || paidSubs.has(sub.id) || sub.status === 'canceled') continue;
    const info = await subscriptionInfo(sub.id);
    if (!info.code || !info.order.length) continue;
    const resumes = sub.pause_collection?.resumes_at ? new Date(sub.pause_collection.resumes_at * 1000) : null;
    const cust = typeof sub.customer === 'object' ? sub.customer : null;
    notes.push({ code: info.code, customer: cust?.email || '', name: cust?.name || '', resumes, paymentsSoFar: info.order.length });
  }

  // Active subscribers per code this month (unique subscriptions with a paid payment)
  const activeSets = {};
  for (const p of subPayments) (activeSets[p.info.code] ||= new Set()).add(p.subId);
  const active = Object.fromEntries(Object.entries(activeSets).map(([c, set]) => [c, set.size]));

  for (const { inv, info, n } of subPayments) {
    const code = info.code;
    const base = { date: new Date(inv.created * 1000), code, usedCode: info.usedCode, customer: inv.customer_email || '', isNewUse: n === 1 };
    const amount = inv.amount_paid / 100;
    if (n <= cfg.months) {
      // In-gym signups also earn the gym a replacement pouch on payment 1
      const gym = n === 1 && info.inGym;
      rows.push({ ...base, type: `Subscription payment ${n}${gym ? ' (in gym, first pouch collected)' : ''}`,
        amount, rate: cfg.rate, commissionable: true, replacement: gym });
    } else {
      const r = ongoingRate(cfg.tiers, active[code] || 0);
      rows.push({ ...base, type: `Subscription payment ${n} (ongoing)`, amount, rate: r, commissionable: r > 0 });
    }
  }
  // One-off orders use the starting rate
  for (const r of rows) if (r.rate === undefined) r.rate = cfg.rate;

  rows.sort((a, b) => a.date - b.date);

  // Summary per code
  const summary = {};
  const blank = (code) => ({ code, name: cfg.codes[code] || (referralCodes.has(code) ? 'Customer referral' : ''), affiliate: !!cfg.codes[code], newUses: 0, payments: 0, value: 0, commission: 0, held: 0, replacements: 0, active: active[code] || 0, ongoingRate: ongoingRate(cfg.tiers, active[code] || 0) });
  for (const r of rows) {
    const s = summary[r.code] ||= blank(r.code);
    if (r.isNewUse) s.newUses += 1;
    if (r.held) s.held += 1;
    if (r.replacement) s.replacements += 1;
    if (r.commissionable) { s.payments += 1; s.value = money(s.value + r.amount); }
    r.commission = s.affiliate && r.commissionable ? money(r.amount * r.rate) : 0;
    s.commission = money(s.commission + r.commission);
  }
  for (const code of Object.keys(cfg.codes)) summary[code] ||= blank(code);

  return { cfg, win, rows, notes, summary: Object.values(summary).sort((a, b) => (b.affiliate - a.affiliate) || a.code.localeCompare(b.code)) };
}

// ── Output ─────────────────────────────────────────────────────────────────
const gbp = n => '£' + (Math.round(n * 100) / 100).toFixed(2);
const day = d => d ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : 'a date not yet set';
const noteText = (n, cfg) => n.warning ? n.warning : `${n.name || n.customer || 'A subscriber'}${n.name && n.customer ? ` (${n.customer})` : ''} on ${n.code}${cfg.codes[n.code] ? ` (${cfg.codes[n.code]})` : ''} paused their subscription, so there was no payment or commission this month. They restart on ${day(n.resumes)} and stay on this code, so commission picks up from their next payment (payment ${n.paymentsSoFar + 1}).`;
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const csvCell = v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };

export function toCsv(report) {
  const { cfg, win, rows, summary } = report;
  const lines = [
    [`Scōp partner commission report`, win.label],
    [],
    ['Partner', 'Code', 'New customers', 'Active subscribers', 'Ongoing rate this month', 'Replacement pouches owed', 'Commissionable payments', 'Total value (£)', 'To pay (£)'],
    ...summary.filter(s => s.affiliate).map(s => [s.name, s.code, s.newUses, s.active, pct(s.ongoingRate), s.replacements, s.payments, s.value.toFixed(2), s.commission.toFixed(2)]),
    [],
    ['Date', 'Code', 'Partner', 'Type', 'Customer email', 'Amount paid (£)', 'Rate', 'Commission (£)'],
    ...rows.map(r => [r.date.toISOString().slice(0, 10), r.usedCode || r.code, cfg.codes[r.code] || 'Not a partner', r.type, r.customer, r.amount.toFixed(2), r.commissionable ? pct(r.rate) : '', (r.commission || 0).toFixed(2)]),
    ...((report.notes || []).length ? [[], ['Notes'], ...report.notes.map(n => [noteText(n, cfg)])] : []),
  ];
  return lines.map(l => l.map(csvCell).join(',')).join('\n') + '\n';
}

export function toHtml(report) {
  const { cfg, win, rows, summary } = report;
  const aff = summary.filter(s => s.affiliate);
  const other = summary.filter(s => !s.affiliate);
  const total = aff.reduce((t, s) => t + s.commission, 0);
  const th = 'style="text-align:left;padding:8px 10px;border-bottom:2px solid #c17f3e;font-size:13px;color:#1a2540;"';
  const td = 'style="padding:8px 10px;border-bottom:1px solid #e6ddd2;font-size:14px;color:#2b2b2b;"';
  const tdr = 'style="padding:8px 10px;border-bottom:1px solid #e6ddd2;font-size:14px;color:#2b2b2b;text-align:right;"';
  return `<div style="font-family:Helvetica,Arial,sans-serif;max-width:680px;margin:0 auto;">
<h2 style="font-family:Georgia,serif;font-weight:normal;color:#1a2540;margin:0 0 4px;">Partner commission: ${esc(win.label)}</h2>
<p style="color:#6b6b6b;margin:0 0 18px;font-size:14px;">${pct(cfg.rate)} on one-off orders and on subscription payments 1 to ${cfg.months}, then the ongoing rate (${cfg.tiers.map(t => `${t.from}+ active: ${pct(t.rate)}`).join(', ')}). Total to pay: <strong style="color:#1a2540;">${gbp(total)}</strong></p>
<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;">
<tr><th ${th}>Partner</th><th ${th}>Code</th><th ${th}>New</th><th ${th}>Active subs</th><th ${th}>Ongoing rate</th><th ${th}>Pouches to replace</th><th ${th}>To pay</th></tr>
${aff.map(s => `<tr><td ${td}>${esc(s.name)}</td><td ${td}>${esc(s.code)}</td><td ${tdr}>${s.newUses}</td><td ${tdr}>${s.active}</td><td ${tdr}>${pct(s.ongoingRate)}</td><td ${tdr}>${s.replacements ? `<strong style="color:#c17f3e;">${s.replacements}</strong>` : 0}</td><td ${tdr}><strong>${gbp(s.commission)}</strong></td></tr>`).join('\n') || `<tr><td ${td} colspan="7">No partner codes set up</td></tr>`}
</table>
${other.length ? `<p style="font-size:13px;color:#6b6b6b;margin:18px 0 0;">Other codes used this month (no commission): ${other.map(s => `${esc(s.code)} × ${s.newUses}`).join(', ')}</p>` : ''}
<h3 style="font-family:Georgia,serif;font-weight:normal;color:#1a2540;margin:26px 0 8px;">Every payment</h3>
<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;">
<tr><th ${th}>Date</th><th ${th}>Code</th><th ${th}>Type</th><th ${th}>Paid</th><th ${th}>Rate</th><th ${th}>Commission</th></tr>
${rows.map(r => `<tr><td ${td}>${r.date.toISOString().slice(0, 10)}</td><td ${td}>${esc(r.usedCode || r.code)}</td><td ${td}>${esc(r.type)}</td><td ${tdr}>${gbp(r.amount)}</td><td ${tdr}>${r.commissionable ? pct(r.rate) : '–'}</td><td ${tdr}>${gbp(r.commission || 0)}</td></tr>`).join('\n') || `<tr><td ${td} colspan="6">No orders used a discount code this month</td></tr>`}
</table>
${(report.notes || []).length ? `<h3 style="font-family:Georgia,serif;font-weight:normal;color:#1a2540;margin:26px 0 8px;">Notes</h3>${report.notes.map(n => `<p style="font-size:14px;margin:0 0 10px;padding:10px 12px;border-left:3px solid #c17f3e;background:#f6f1ea;">${esc(noteText(n, cfg))}</p>`).join('')}` : ''}
<p style="font-size:12px;color:#6b6b6b;margin-top:18px;">Refunds aren't deducted automatically, so check for any before paying. The full list, including customer emails, is in the attached spreadsheet.</p>
</div>`;
}

export async function sendReport(report, fetchImpl = fetch) {
  const { cfg, win } = report;
  if (!cfg.brevoKey || !cfg.to) throw new Error('BREVO_REPORT_API_KEY or REPORT_EMAIL is not set');
  const csv = toCsv(report);
  const res = await fetchImpl('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': cfg.brevoKey, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      sender: { name: 'Scōp reports', email: cfg.from },
      to: [{ email: cfg.to }],
      subject: `Scōp partner commission: ${win.label}`,
      htmlContent: toHtml(report),
      attachment: [{ name: `scop-affiliate-report-${win.key}.csv`, content: Buffer.from('﻿' + csv, 'utf8').toString('base64') }],
    }),
  });
  if (!res.ok) throw new Error(`Brevo ${res.status}: ${await res.text()}`);
  return true;
}

// ── Partner statements: one per partner, only their code, no customer details ──
export function partnerStatement(report, code) {
  const { cfg, win } = report;
  const C = String(code).toUpperCase();
  const s = report.summary.find(x => x.code === C);
  if (!s || !s.affiliate) return null;
  const ids = new Map();
  const rows = report.rows.filter(r => r.code === C).map(r => {
    if (!ids.has(r.customer || r.date.toISOString())) ids.set(r.customer || r.date.toISOString(), ids.size + 1);
    return { ...r, who: 'Customer ' + ids.get(r.customer || r.date.toISOString()) };
  });
  const notes = (report.notes || []).filter(n => !n.warning && n.code === C);
  return { cfg, win, code: C, name: s.name, s, rows, notes };
}

export function partnerHasActivity(st) {
  return !!st && (st.rows.length > 0 || st.s.commission > 0 || st.s.replacements > 0 || (st.notes || []).length > 0);
}

const partnerNote = n => `One subscriber on your code has paused this month, so there's no payment from them this time. They're due to restart on ${day(n.resumes)} and stay on your code, so your commission picks up again from their next payment.`;
export function partnerCsv(st) {
  const { win, s, rows, name, code } = st;
  const lines = [
    [`Scōp partner statement`, name, code, win.label], [],
    ['New customers', 'Active subscribers', 'Ongoing rate', 'Replacement pouches owed', 'To pay (£)'],
    [s.newUses, s.active, pct(s.ongoingRate), s.replacements, s.commission.toFixed(2)], [],
    ['Date', 'Customer', 'Type', 'Amount paid (£)', 'Rate', 'Commission (£)'],
    ...rows.map(r => [r.date.toISOString().slice(0, 10), r.who, r.type, r.amount.toFixed(2), r.commissionable ? pct(r.rate) : '', (r.commission || 0).toFixed(2)]),
    ...((st.notes || []).length ? [[], ['Notes'], ...st.notes.map(n => [partnerNote(n)])] : []),
  ];
  return lines.map(l => l.map(csvCell).join(',')).join('\n') + '\n';
}

export function partnerHtml(st) {
  const { cfg, win, s, rows, name, code } = st;
  const th = 'style="text-align:left;padding:8px 10px;border-bottom:2px solid #c17f3e;font-size:13px;color:#1a2540;"';
  const td = 'style="padding:8px 10px;border-bottom:1px solid #e6ddd2;font-size:14px;color:#2b2b2b;"';
  const tdr = 'style="padding:8px 10px;border-bottom:1px solid #e6ddd2;font-size:14px;color:#2b2b2b;text-align:right;"';
  const box = (label, val) => `<td style="padding:12px 14px;background:#f6f1ea;border-radius:6px;"><div style="font-size:12px;color:#6b6b6b;">${label}</div><div style="font-family:Georgia,serif;font-size:22px;color:#1a2540;margin-top:2px;">${val}</div></td>`;
  return `<div style="font-family:Helvetica,Arial,sans-serif;max-width:640px;margin:0 auto;color:#2b2b2b;">
<p style="font-size:12px;letter-spacing:2px;color:#c17f3e;margin:0 0 6px;">SCŌP PARTNER STATEMENT</p>
<h2 style="font-family:Georgia,serif;font-weight:normal;color:#1a2540;margin:0 0 4px;">${esc(name)}: ${esc(win.label)}</h2>
<p style="color:#6b6b6b;margin:0 0 18px;font-size:14px;">Your code: <strong>${esc(code)}</strong></p>
<table cellpadding="0" cellspacing="6" style="width:100%;border-collapse:separate;"><tr>
${box('Commission this month', `<strong>${gbp(s.commission)}</strong>`)}${box('Active subscribers', s.active)}${box('Your ongoing rate', pct(s.ongoingRate))}</tr></table>
<p style="font-size:14px;margin:16px 0 0;">New customers this month: <strong>${s.newUses}</strong></p>
${s.replacements ? `<p style="font-size:15px;margin:12px 0 0;padding:12px 14px;border-left:3px solid #c17f3e;background:#f6f1ea;">Replacement pouches owed: <strong>${s.replacements}</strong> (members who subscribed at the desk and took a pouch). Add these to their next order.</p>` : ''}
<h3 style="font-family:Georgia,serif;font-weight:normal;color:#1a2540;margin:24px 0 8px;">Payments with your code</h3>
<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;">
<tr><th ${th}>Date</th><th ${th}>Customer</th><th ${th}>Type</th><th ${th}>Paid</th><th ${th}>You earn</th></tr>
${rows.map(r => `<tr><td ${td}>${r.date.toISOString().slice(0, 10)}</td><td ${td}>${esc(r.who)}</td><td ${td}>${esc(r.type)}</td><td ${tdr}>${gbp(r.amount)}</td><td ${tdr}>${gbp(r.commission || 0)}</td></tr>`).join('\n') || `<tr><td ${td} colspan="5">No payments used your code this month</td></tr>`}
</table>
${(st.notes || []).map(n => `<p style="font-size:14px;margin:14px 0 0;padding:10px 12px;border-left:3px solid #c17f3e;background:#f6f1ea;">Note: ${esc(partnerNote(n))}</p>`).join('')}
<p style="font-size:13px;color:#6b6b6b;margin-top:18px;line-height:1.5;">How it works: ${pct(cfg.rate)} of one-off orders and of each subscriber's first ${cfg.months} payments, then ${cfg.tiers.map(t => `${pct(t.rate)} with ${t.from}+ active subscribers`).join(', ')}, for as long as they stay. Customers are numbered rather than named to protect their privacy.</p>
<p style="font-size:14px;margin-top:14px;">Questions? Just reply to this email.<br>Grae, Scōp · scopsupplement.uk</p>
</div>`;
}

async function brevoSend(cfg, msg, fetchImpl) {
  const res = await fetchImpl('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': cfg.brevoKey, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(msg),
  });
  if (!res.ok) throw new Error(`Brevo ${res.status}: ${await res.text()}`);
}

// Emails each partner's statement. Returns a list of what happened, for the logs.
export async function sendPartnerStatements(report, fetchImpl = fetch) {
  const { cfg, win } = report;
  if (cfg.partnerMode === 'off') return [];
  if (!cfg.brevoKey || !cfg.to) throw new Error('BREVO_REPORT_API_KEY or REPORT_EMAIL is not set');
  const done = [];
  for (const code of Object.keys(cfg.codes)) {
    const st = partnerStatement(report, code);
    if (!partnerHasActivity(st)) { done.push(`${code}: no activity, nothing sent`); continue; }
    const msg = {
      sender: { name: 'Scōp reports', email: cfg.from },
      to: [{ email: cfg.to }],          // always you, never the partner
      subject: `${st.name} statement: ${win.label}`,
      htmlContent: partnerHtml(st),
      attachment: [{ name: `scop-statement-${code.toLowerCase()}-${win.key}.csv`, content: Buffer.from('\ufeff' + partnerCsv(st), 'utf8').toString('base64') }],
    };
    await brevoSend(cfg, msg, fetchImpl);
    done.push(`${code}: statement sent to you (${gbp(st.s.commission)})`);
  }
  return done;
}
