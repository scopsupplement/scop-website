/*
 * Scōp: order page reminder (v47)
 *
 * The order page sends { email, kind } here (kind 'sub' or 'one') when someone who
 * typed their email clicks through to a Stripe payment link. It saves what they were
 * about to buy in Brevo and adds them to the "Basket reminders" list, so the Brevo
 * automation can send one reminder if they don't pay. stripe-webhook takes them off
 * the list as soon as they do.
 *
 * Netlify environment variables: BREVO_API_KEY (already set),
 * BREVO_BASKET_LIST_ID optional, defaults to 8 ("Basket reminders").
 */

const BREVO = 'https://api.brevo.com/v3/';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const KINDS = {
  sub: { BASKET_ITEMS: 'Scōp Daybreak Orange subscription, with a free steel bottle and beanie', BASKET_VALUE: '£39 a month', BASKET_TYPE: 'subscription' },
  one: { BASKET_ITEMS: '1 x Scōp Daybreak Orange pouch', BASKET_VALUE: '£49.00', BASKET_TYPE: 'one-off' },
};

async function brevo(method, path, body) {
  const res = await fetch(BREVO + path, {
    method,
    headers: { 'api-key': process.env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok && res.status !== 404) throw new Error('Brevo ' + res.status + ': ' + (await res.text()).slice(0, 200));
}

export default async (req) => {
  if (req.method !== 'POST') return new Response('Use POST', { status: 405 });
  const site = String(process.env.URL || 'https://www.scopsupplement.uk').replace(/\/$/, '');
  // Only accept calls from the site itself
  let host = '';
  try { host = new URL(req.headers.get('origin') || site).hostname; } catch {}
  if (!/(^|\.)scopsupplement\.uk$|\.netlify\.app$|^localhost$/.test(host)) return new Response('Forbidden', { status: 403 });
  let body;
  try { body = await req.json(); } catch { return new Response('Bad request', { status: 400 }); }
  const email = String(body.email || '').trim().toLowerCase().slice(0, 200);
  const kind = KINDS[body.kind] ? body.kind : null;
  if (!EMAIL_RE.test(email) || !kind) return new Response('Bad request', { status: 400 });
  if (!process.env.BREVO_API_KEY) return new Response('Not set up', { status: 200 });

  const listId = Number(process.env.BREVO_BASKET_LIST_ID || 8);
  try {
    await brevo('POST', 'contacts', {
      email,
      attributes: { ...KINDS[kind], BASKET_LINK: site + '/order.html?plan=' + kind },
      updateEnabled: true,
    });
    await brevo('POST', `contacts/lists/${listId}/contacts/remove`, { emails: [email] }).catch(() => {});
    await brevo('POST', `contacts/lists/${listId}/contacts/add`, { emails: [email] });
    return new Response('Saved', { status: 200 });
  } catch (e) {
    console.warn('[order-reminder] not saved:', e.message);
    return new Response('Not saved', { status: 200 });
  }
};
