/* ==========================================================================
   Scōp: first-order welcome offer pop-up (home page only)
   v46: full-screen split layout. Cream side with one headline and three short
   steps (Yes / No, then email, then the code). Studio shots of the bottle,
   beanie and plan on the other side.
   - Opens 5 seconds after the page loads. Shown once, then quiet for 7 days
     (first-party cookie scop_offer_seen, functional only).
   - The email goes to the existing Netlify "waitlist" form (source=popup), which
     passes it to Brevo for the Weekly Scoop.
   - Accessible dialog: focus moves in, Tab is trapped, Esc / close / No thanks
     all dismiss, focus returns to where it was.
   Preview tip: add ?offer=1 to the URL to force it to show.
   ========================================================================== */
(function () {
  'use strict';

  var DELAY_MS = 5000;
  var COOKIE = 'scop_offer_seen';
  var QUIET_DAYS = 7;
  var CODE = 'FIRSTDIBS15';

  var forced = /[?&]offer=1\b/.test(location.search);
  var memorySeen = false;

  function seen() {
    if (memorySeen) return true;
    try { return new RegExp('(?:^|;\\s*)' + COOKIE + '=').test(document.cookie); }
    catch (e) { return false; }
  }
  function markSeen() {
    memorySeen = true;
    try {
      var secure = location.protocol === 'https:' ? '; Secure' : '';
      document.cookie = COOKIE + '=1; path=/; max-age=' + (QUIET_DAYS * 86400) + '; SameSite=Lax' + secure;
    } catch (e) { /* in-memory only */ }
  }
  function savePromo() {
    try { document.cookie = 'scop_promo=' + CODE + '; path=/; SameSite=Lax' + (location.protocol === 'https:' ? '; Secure' : ''); } catch (e) {}
  }

  if (!forced && seen()) return;

  var lastFocus = null, root = null;

  var STEPS = {
    ask:
      '<p class="offer__q">Want the code?</p>' +
      '<div class="offer__btns">' +
        '<button type="button" class="offer__btn offer__btn--solid" data-offer-yes>Yes please</button>' +
        '<button type="button" class="offer__btn offer__btn--ghost" data-offer-close>No thanks</button>' +
      '</div>',
    email:
      '<form class="offer__form" name="waitlist" method="POST" data-netlify="true" netlify-honeypot="bot-field" novalidate data-offer-form>' +
        '<input type="hidden" name="form-name" value="waitlist">' +
        '<input type="hidden" name="source" value="popup">' +
        '<input type="hidden" name="weekly_email_consent" value="yes">' +
        '<p class="offer__sr" aria-hidden="true"><label>Leave blank <input name="bot-field" tabindex="-1" autocomplete="off"></label></p>' +
        '<label class="offer__sr" for="offer-email">Email address</label>' +
        '<div class="offer__field">' +
          '<input id="offer-email" type="email" name="email" autocomplete="email" inputmode="email" placeholder="Your email" required aria-describedby="offer-status">' +
          '<button type="submit" class="offer__btn offer__btn--solid">Get my code</button>' +
        '</div>' +
      '</form>' +
      '<p class="offer__fine">You’ll also get the Weekly Scoop. Unsubscribe any time.</p>' +
      '<p class="offer__status" id="offer-status" role="status" aria-live="polite"></p>',
    code:
      '<button type="button" class="offer__code" data-offer-copy aria-describedby="offer-status">' +
        '<span class="offer__code-label" data-offer-copy-label>Your code</span>' +
        '<span class="offer__code-text">' + CODE + '</span>' +
      '</button>' +
      '<div class="offer__btns"><a class="offer__btn offer__btn--solid" href="order.html?code=' + CODE + '" data-offer-shop>Shop now</a></div>' +
      '<p class="offer__fine">Applied automatically at checkout.</p>' +
      '<p class="offer__status offer__sr" id="offer-status" role="status" aria-live="polite"></p>'
  };

  function build() {
    root = document.createElement('div');
    root.className = 'offer';
    root.setAttribute('hidden', '');
    root.innerHTML =
      '<div class="offer__backdrop" data-offer-close></div>' +
      '<div class="offer__dialog" tabindex="-1" role="dialog" aria-modal="true" aria-labelledby="offer-title" aria-describedby="offer-desc">' +
        '<div class="offer__content">' +
          '<button type="button" class="offer__close" data-offer-close aria-label="Close offer">' +
            '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M5 5l14 14M19 5L5 19"/></svg>' +
          '</button>' +
          '<p class="offer__mark" aria-hidden="true">sc<span>o</span>p</p>' +
          '<h2 class="offer__title" id="offer-title">15% off your<br>first order</h2>' +
          '<p class="offer__desc" id="offer-desc">Plus a free steel bottle and our 8 week training plan when you subscribe.</p>' +
          '<div class="offer__step" data-offer-step>' + STEPS.ask + '</div>' +
        '</div>' +
        '<div class="offer__visual" aria-hidden="true">' +
          '<img class="offer__img offer__img--tall" src="assets/scop-popup-bottle.webp" alt="" width="900" height="900" decoding="async">' +
          '<img class="offer__img" src="assets/scop-popup-beanie.webp" alt="" width="900" height="900" decoding="async">' +
          '<picture class="offer__pic"><source media="(max-width: 760px)" srcset="assets/scop-popup-plan-m.webp"><img class="offer__img" src="assets/scop-popup-plan.webp" alt="" width="900" height="1100" decoding="async"></picture>' +
        '</div>' +
      '</div>';
    document.body.appendChild(root);

    root.addEventListener('click', function (e) {
      if (e.target.closest('[data-offer-close]')) { e.preventDefault(); close(); return; }
      if (e.target.closest('[data-offer-yes]')) { show('email'); return; }
      if (e.target.closest('[data-offer-copy]')) { copyCode(); return; }
      if (e.target.closest('[data-offer-shop]')) { savePromo(); markSeen(); }
    });
    root.addEventListener('submit', function (e) { if (e.target.matches('[data-offer-form]')) onSignup(e); });
    root.addEventListener('keydown', onKey);
  }

  function show(step) {
    var box = root.querySelector('[data-offer-step]');
    box.innerHTML = STEPS[step];
    box.classList.remove('is-in'); void box.offsetWidth; box.classList.add('is-in');
    var f = step === 'email' ? box.querySelector('#offer-email') : box.querySelector('[data-offer-shop]');
    if (f) f.focus({ preventScroll: true });
  }

  function onSignup(e) {
    e.preventDefault();
    var form = e.target;
    var input = form.querySelector('input[name="email"]');
    var btn = form.querySelector('button[type="submit"]');
    var status = root.querySelector('#offer-status');
    var email = (input.value || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      input.setAttribute('aria-invalid', 'true');
      status.textContent = 'Please enter a valid email address.';
      input.focus();
      return;
    }
    input.removeAttribute('aria-invalid');
    btn.disabled = true; btn.textContent = 'One sec…';
    status.textContent = '';
    fetch('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(new FormData(form)).toString()
    }).then(function (res) {
      if (!res.ok) throw new Error('status ' + res.status);
      try { localStorage.setItem('scop_email', email); } catch (err) {}
      markSeen(); savePromo(); show('code');
    }).catch(function () {
      btn.disabled = false; btn.textContent = 'Get my code';
      status.textContent = 'Sorry, that didn’t go through. Please try again.';
    });
  }

  function copyCode() {
    var label = root.querySelector('[data-offer-copy-label]');
    var status = root.querySelector('#offer-status');
    function done() {
      label.textContent = 'Copied';
      if (status) status.textContent = 'Code ' + CODE + ' copied';
      setTimeout(function () { label.textContent = 'Your code'; }, 2200);
    }
    function fallback() {
      var t = document.createElement('textarea');
      t.value = CODE; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0';
      document.body.appendChild(t); t.select();
      try { document.execCommand('copy'); } catch (e) {}
      t.remove(); done();
    }
    try {
      if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(CODE).then(done, fallback);
      else fallback();
    } catch (e) { fallback(); }
  }

  function focusables() {
    return Array.prototype.slice.call(root.querySelectorAll(
      '.offer__dialog a[href], .offer__dialog button:not([disabled]), .offer__dialog input:not([type="hidden"]):not([tabindex="-1"])'));
  }
  function onKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (e.key !== 'Tab') return;
    var f = focusables(); if (!f.length) return;
    var first = f[0], last = f[f.length - 1];
    if (document.activeElement === root.querySelector('.offer__dialog')) { e.preventDefault(); (e.shiftKey ? last : first).focus(); return; }
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }

  function open() {
    if (!root) build();
    lastFocus = document.activeElement;
    root.removeAttribute('hidden');
    document.documentElement.classList.add('offer-open');
    requestAnimationFrame(function () {
      root.classList.add('is-visible');
      var dlg = root.querySelector('.offer__dialog');
      if (dlg) dlg.focus({ preventScroll: true });
    });
    markSeen();
  }
  function close() {
    if (!root) return;
    root.classList.remove('is-visible');
    document.documentElement.classList.remove('offer-open');
    setTimeout(function () { root.setAttribute('hidden', ''); }, 260);
    if (lastFocus && typeof lastFocus.focus === 'function') lastFocus.focus({ preventScroll: true });
  }

  function start() { setTimeout(open, forced ? 600 : DELAY_MS); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
  window.scopOpenOffer = open;
})();
