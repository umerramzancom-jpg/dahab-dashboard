// The tracking script served at /andaza.js. Plain ES5 so it runs on any store theme. It contains no secrets: the site key only says which store
// the events belong to, and the server accepts events only from that store's own website.
// Privacy: it does nothing until consent exists (unless the owner chose "not required"), honours Do Not Track and Global Privacy Control, uses one
// first-party cookie, and never reads form fields, e-mail addresses or names.
export const TRACKER_SOURCE = String.raw`(function () {
  'use strict';
  var tag = document.currentScript;
  if (!tag || window.Andaza) return;
  var KEY = tag.getAttribute('data-key') || '';
  var REQUIRED = tag.getAttribute('data-consent') !== 'not-required';
  var ENDPOINT; try { ENDPOINT = new URL(tag.src).origin + '/api/track'; } catch (e) { return; }
  if (!/^pk_[A-Za-z0-9]{24,48}$/.test(KEY)) return;
  var privacyOff = navigator.doNotTrack === '1' || window.doNotTrack === '1' || navigator.globalPrivacyControl === true;
  var started = false, queue = [], timer = null, recent = {}, placing = false, sentCheckout = false, sentAbandon = false;

  function store(kind) { try { return window[kind]; } catch (e) { return null; } }
  function rand(n) {
    var a = new Uint8Array(n), s = '';
    try { (window.crypto || window.msCrypto).getRandomValues(a); } catch (e) { for (var i = 0; i < n; i++) a[i] = Math.floor(Math.random() * 256); }
    for (var j = 0; j < n; j++) s += (a[j] % 36).toString(36);
    return s;
  }
  function cookie(name) { var m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)')); return m ? decodeURIComponent(m[1]) : ''; }
  function setCookie(name, v, days) {
    document.cookie = name + '=' + encodeURIComponent(v) + '; Max-Age=' + (days * 86400) + '; Path=/; SameSite=Lax' + (location.protocol === 'https:' ? '; Secure' : '');
  }
  function consented() {
    if (privacyOff) return false;
    var ls = store('localStorage');
    try { if (ls && ls.getItem('andaza_consent') === 'denied') return false; } catch (e) {}
    if (!REQUIRED) return true;
    try { if (ls && ls.getItem('andaza_consent') === 'granted') return true; } catch (e) {}
    if (typeof window.wp_has_consent === 'function') { try { return !!window.wp_has_consent('statistics'); } catch (e) {} }
    return false;
  }
  function visitor() {
    var v = cookie('andaza_vid');
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(v)) { v = rand(24); setCookie('andaza_vid', v, 365); }
    return v;
  }
  function session() {
    var ss = store('sessionStorage'), now = Date.now(), id = '', last = 0;
    try { id = ss.getItem('andaza_sid') || ''; last = Number(ss.getItem('andaza_sts') || 0); } catch (e) {}
    if (!id || now - last > 30 * 60 * 1000) {
      id = rand(20);
      try { ss.setItem('andaza_sid', id); ss.setItem('andaza_landing', location.origin + location.pathname); ss.setItem('andaza_ref', document.referrer || ''); ss.removeItem('andaza_utm'); } catch (e) {}
    }
    try { ss.setItem('andaza_sts', String(now)); } catch (e) {}
    return id;
  }
  function params() {
    var out = {}, q = new URLSearchParams(location.search), names = ['utm_source', 'utm_medium', 'utm_campaign', 'fbclid'], ss = store('sessionStorage'), saved = {};
    try { saved = JSON.parse(ss.getItem('andaza_utm') || '{}'); } catch (e) {}
    for (var i = 0; i < names.length; i++) { var v = q.get(names[i]); if (v) { out[names[i]] = v; saved[names[i]] = v; } else if (saved[names[i]]) out[names[i]] = saved[names[i]]; }
    try { ss.setItem('andaza_utm', JSON.stringify(saved)); } catch (e) {}
    return out;
  }
  function money(t) { if (!t) return undefined; var n = parseFloat(String(t).replace(/[^0-9.,]/g, '').replace(/,/g, '')); return isFinite(n) ? n : undefined; }
  function text(sel, root) { var el = (root || document).querySelector(sel); return el ? (el.textContent || '').trim() : ''; }

  function flush() {
    timer = null;
    if (!queue.length) return;
    var body = JSON.stringify({ key: KEY, events: queue.splice(0, 20) });
    try { if (navigator.sendBeacon && navigator.sendBeacon(ENDPOINT, new Blob([body], { type: 'text/plain' }))) { if (queue.length) flush(); return; } } catch (e) {}
    try { fetch(ENDPOINT, { method: 'POST', body: body, headers: { 'content-type': 'text/plain' }, keepalive: true, credentials: 'omit', mode: 'cors' }).catch(function () {}); } catch (e) {}
    if (queue.length) flush();
  }
  function track(type, extra, dedupeKey) {
    if (!started || !consented()) return;
    var now = Date.now();
    if (dedupeKey) { if (recent[dedupeKey] && now - recent[dedupeKey] < 2500) return; recent[dedupeKey] = now; }
    var ss = store('sessionStorage'), p = params(), e = {
      event_id: (extra && extra.event_id) || rand(24), type: type, visitor_id: visitor(), session_id: session(), ts: new Date(now).toISOString(),
      url: location.origin + location.pathname, landing: '', referrer: '', fbp: cookie('_fbp') || undefined, fbc: cookie('_fbc') || undefined,
      utm_source: p.utm_source, utm_medium: p.utm_medium, utm_campaign: p.utm_campaign, fbclid: p.fbclid
    };
    try { e.landing = ss.getItem('andaza_landing') || e.url; e.referrer = ss.getItem('andaza_ref') || ''; } catch (err) {}
    for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) e[k] = extra[k];
    queue.push(e);
    if (type === 'checkout_abandoned' || type === 'order_placed') flush(); else if (!timer) timer = setTimeout(flush, 800);
  }

  function productOnPage() {
    var form = document.querySelector('form.cart'), id = '';
    var btn = form && form.querySelector('[name="add-to-cart"]'); if (btn) id = btn.value || '';
    if (!id) { var m = document.body.className.match(/postid-(\d+)/); id = m ? m[1] : ''; }
    return { product_id: id || undefined, product_name: text('.product_title') || undefined, price: money(text('.summary .price ins .amount, .summary .price .amount')) };
  }
  function cartValue() { return money(text('.order-total .amount')); }
  function onceCheckout() {
    if (sentCheckout) return; sentCheckout = true;
    var ss = store('sessionStorage'), k = 'andaza_co_' + session();
    try { if (ss.getItem(k)) return; ss.setItem(k, '1'); } catch (e) {}
    track('checkout_started', { cart_value: cartValue() });
  }
  function begin() {
    if (started) return;
    started = true;
    var cls = document.body.className, q = new URLSearchParams(location.search);
    var m = location.pathname.match(/order-received\/(\d+)/) || (q.get('order-received') ? [0, q.get('order-received')] : null);
    if (/woocommerce-order-received/.test(cls) || m) {
      var oid = m ? m[1] : '', key = q.get('key') || '';
      if (oid) track('order_placed', { order_id: oid, order_key: key, event_id: ('ord_' + oid + '_' + visitor()).slice(0, 80) });
      return;
    }
    track('page_view');
    if (/single-product/.test(cls)) { var p = productOnPage(); track('product_view', p, 'pv' + p.product_id); }
    if (/woocommerce-checkout/.test(cls)) { setTimeout(onceCheckout, 1200); }
    var $ = window.jQuery;
    if ($) {
      $(document.body).on('added_to_cart', function (e, f, h, btn) {
        var d = btn && btn.data ? btn.data() : {};
        track('add_to_cart', { product_id: d.product_id ? String(d.product_id) : undefined, qty: d.quantity || 1 }, 'a' + d.product_id);
      });
      $(document.body).on('removed_from_cart', function (e, f, h, btn) {
        var d = btn && btn.data ? btn.data() : {};
        track('remove_from_cart', { product_id: d.product_id ? String(d.product_id) : undefined }, 'r' + d.product_id);
      });
      $(document.body).on('checkout_place_order', function () { placing = true; });
    }
    document.addEventListener('submit', function (ev) {
      var f = ev.target;
      if (f && f.matches && f.matches('form.cart')) { var p2 = productOnPage(), q2 = f.querySelector('input.qty'); track('add_to_cart', { product_id: p2.product_id, product_name: p2.product_name, price: p2.price, qty: q2 ? q2.value : 1 }, 'a' + p2.product_id); }
      if (f && f.matches && f.matches('form.checkout')) placing = true;
    }, true);
    document.addEventListener('click', function (ev) {
      var a = ev.target && ev.target.closest ? ev.target.closest('a.remove[data-product_id]') : null;
      if (a) track('remove_from_cart', { product_id: String(a.getAttribute('data-product_id')) }, 'r' + a.getAttribute('data-product_id'));
    }, true);
    function leaving() {
      if (/woocommerce-checkout/.test(document.body.className) && sentCheckout && !placing && !sentAbandon) {
        sentAbandon = true; track('checkout_abandoned', { cart_value: cartValue(), event_id: 'abn_' + session() });
      }
    }
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') { leaving(); flush(); } });
    window.addEventListener('pagehide', function () { leaving(); flush(); });
  }
  function start() { if (consented()) begin(); }

  window.Andaza = {
    consent: function (granted) {
      var ls = store('localStorage');
      try { if (granted) ls.setItem('andaza_consent', 'granted'); else { ls.setItem('andaza_consent', 'denied'); setCookie('andaza_vid', '', 0); queue = []; } } catch (e) {}
      if (granted) start();
    },
    optOut: function () { window.Andaza.consent(false); }
  };
  document.addEventListener('wp_listen_for_consent_change', start);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
`;
