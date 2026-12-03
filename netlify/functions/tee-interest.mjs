/*
 * Scōp: T-shirt interest (v51)
 *
 * tee.html sends { email, size } here when someone taps a size in the T-shirt email.
 * Saves the size on the Brevo contact (TEE_SIZE, created on first use) and adds them to
 * the "T-shirt interest" list, so pre-order emails can go to exactly these people.
 *
 * Netlify environment variables: BREVO_API_KEY (already set),
 * BREVO_TEE_LIST_ID optional, defaults to 9 ("T-shirt interest").
 */

const BREVO = 'https://api.brevo.com/v3/';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SIZES = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL'];

async function brevo(method, path, body) {
  const res = await fetch(BREVO + path, {
    method,
    headers: { 'api-key': process.env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(4000),
  });
  return res;
}

export default async (req) => {
  if (req.method !== 'POST') return new Response('Use POST', { status: 405 });
  const site = String(process.env.URL || 'https://scopsupplement.uk').replace(/\/$/, '');
  let host = '';
  try { host = new URL(req.headers.get('origin') || site).hostname; } catch {}
  if (!/(^|\.)scopsupplement\.uk$|\.netlify\.app$|^localhost$/.test(host)) return new Response('Forbidden', { status: 403 });
  let body;
  try { body = await req.json(); } catch { return new Response('Bad request', { status: 400 }); }
  const email = String(body.email || '').trim().toLowerCase().slice(0, 200);
  const size = String(body.size || '').trim().toUpperCase();
  if (!EMAIL_RE.test(email) || !SIZES.includes(size)) return new Response('Bad request', { status: 400 });
  if (!process.env.BREVO_API_KEY) return new Response('Not set up', { status: 200 });

  const listId = Number(process.env.BREVO_TEE_LIST_ID || 9);
  try {
    // Make sure the TEE_SIZE attribute exists (400 if it already does, which is fine)
    await brevo('POST', 'contacts/attributes/normal/TEE_SIZE', { type: 'text' }).catch(() => {});
    const r = await brevo('POST', 'contacts', { email, attributes: { TEE_SIZE: size }, listIds: [listId], updateEnabled: true });
    if (!r.ok) throw new Error('Brevo ' + r.status + ': ' + (await r.text()).slice(0, 200));
    return new Response('Saved', { status: 200 });
  } catch (e) {
    console.warn('[tee-interest] not saved:', e.message);
    return new Response('Not saved', { status: 200 });
  }
};
