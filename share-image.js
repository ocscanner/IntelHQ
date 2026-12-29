/* OC Scanner IntelHQ — the Share image dialog.
 *
 * One dialog for every page that makes a wxcard.js image: preview, Share (phone share sheet), Save,
 * Copy caption, Make a new one. Nothing here posts anything by itself.
 *
 *   ShareImage.quick({ title, tip, make })        make() → { blob, caption, filename, alt, radarOk, warn }
 *   ShareImage.open({ key, title, tip, card, remake })   for a page that keeps its own images (the Briefing)
 *   ShareImage.refresh(key)                       redraw the dialog if it's showing that image
 *
 * The weather radar and Storm Index run in frames inside hq.html. There the dialog opens on the main
 * page, so it gets the whole screen instead of being boxed into the frame.
 */
(function () {
  'use strict';
  const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const TIP = 'Check the details before posting.';
  let cur = null, lastFocus = null, el = null;

  function dialog() {
    if (el) return el;
    const m = el = document.createElement('div');
    m.id = 'wxc-modal'; m.className = 'wxc-modal'; m.hidden = true;
    m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); m.setAttribute('aria-labelledby', 'wxc-title');
    m.innerHTML = `<div class="wxc-box">
      <div class="wxc-top"><h3 id="wxc-title">Share image</h3><button type="button" class="wxc-x" data-wxc="close" aria-label="Close">×</button></div>
      <div class="wxc-img" aria-live="polite"></div>
      <label class="wxc-lbl" for="wxc-caption">Caption <small>(edit before posting)</small></label>
      <textarea id="wxc-caption" rows="4" maxlength="400"></textarea>
      <div class="wxc-count"></div>
      <div class="wxc-btns">
        <button type="button" class="wxc-btn primary" data-wxc="share">Share image</button>
        <button type="button" class="wxc-btn" data-wxc="save">Save image</button>
        <button type="button" class="wxc-btn" data-wxc="copy">Copy caption</button>
        <button type="button" class="wxc-btn" data-wxc="remake">Make a new one</button>
      </div>
      <p class="wxc-tip">On iPhone: <strong>Copy caption</strong>, then <strong>Share image</strong> → X, and paste the caption. <span></span></p>
    </div>`;
    document.body.appendChild(m);
    m.addEventListener('click', onClick);
    m.querySelector('#wxc-caption').addEventListener('input', (e) => {
      const c = cur && cur.card(); if (c) { c.caption = e.target.value; c.captionEdited = true; }
      count();
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !m.hidden) close(); });
    return m;
  }
  function count() {
    const n = el.querySelector('#wxc-caption').value.length, c = el.querySelector('.wxc-count');
    c.textContent = n + ' / 280'; c.classList.toggle('over', n > 280);
  }
  function open(o) {
    const m = dialog();
    if (cur && cur.closed) cur.closed();
    cur = o;
    if (m.hidden) lastFocus = document.activeElement;
    m.hidden = false;
    m.querySelector('#wxc-title').textContent = o.title || 'Share image';
    m.querySelector('.wxc-tip span').textContent = o.tip || TIP;
    const ta = m.querySelector('#wxc-caption'); if (document.activeElement === ta) ta.blur();
    refresh(o.key);
    m.querySelector('[data-wxc="close"]').focus();
  }
  function close() {
    if (!el) return;
    el.hidden = true;
    const was = cur; cur = null;
    if (was && was.closed) was.closed();
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  const fileOf = (c) => new File([c.blob], c.filename, { type: 'image/png' });
  function refresh(key) {
    if (!cur || cur.key !== key) return;
    const m = el, c = cur.card() || {};
    const notes = [
      c.radarOk === false ? '<p class="wxc-warn">Some of the radar didn\'t load for this image. Make a new one in a minute.</p>' : '',
      c.warn ? `<p class="wxc-warn">${esc(c.warn)}</p>` : '',
      c.keptCaption ? '<p class="wxc-warn">Your edited caption was kept. Check that its times match the new image.</p>' : '',
      c.url && c.error ? `<p class="wxc-warn">A new image couldn't be made (${esc(c.error)}). This is the earlier one.</p>` : '',
      c.state === 'making' ? '<p class="wxc-note">Making a fresh one…</p>' : ''].join('');
    m.querySelector('.wxc-img').innerHTML = c.url ? `<img src="${esc(c.url)}" alt="${esc(c.alt || '')}">${notes}`
      : `<p class="wxc-note">${c.state === 'failed' ? 'The image couldn\'t be made (' + esc(c.error || 'error') + '). Try Make a new one.' : 'Making the image…'}</p>`;
    const ta = m.querySelector('#wxc-caption');
    if (document.activeElement !== ta) ta.value = c.caption || '';
    count();
    const ready = !!c.blob;
    m.querySelectorAll('[data-wxc="share"],[data-wxc="save"]').forEach((b) => { b.disabled = !ready; });
    m.querySelector('[data-wxc="remake"]').disabled = c.state === 'making';
    const canShare = ready && navigator.canShare && navigator.canShare({ files: [fileOf(c)] });
    m.querySelector('[data-wxc="share"]').hidden = ready && !canShare;
  }
  async function onClick(e) {
    if (e.target === el) { close(); return; }
    const b = e.target.closest('[data-wxc]');
    if (!b || !cur) return;
    const c = cur.card() || {}, act = b.dataset.wxc;
    const flash = (t) => { if (!b.dataset.label) b.dataset.label = b.textContent; b.textContent = t; clearTimeout(b._t); b._t = setTimeout(() => { b.textContent = b.dataset.label; }, 1600); };
    if (act === 'close') close();
    else if (act === 'copy') { try { await navigator.clipboard.writeText(el.querySelector('#wxc-caption').value); flash('Copied ✓'); } catch (err) { flash('Copy failed'); } }
    else if (act === 'save' && c.blob) {
      const link = document.createElement('a'); link.href = c.url; link.download = c.filename; document.body.appendChild(link); link.click(); link.remove(); flash('Saved ✓');
    } else if (act === 'share' && c.blob) {
      try { await navigator.share({ files: [fileOf(c)] }); } catch (err) { if (err && err.name !== 'AbortError') flash('Share failed'); }
    } else if (act === 'remake') cur.remake();
  }

  // Makes one image on the spot and shows it. The image is dropped when the dialog closes.
  let serial = 0;
  function quick(o) {
    const key = 'quick:' + (++serial);
    let card = { state: 'making' }, gone = false;
    const run = async () => {
      card.state = 'making'; refresh(key);
      try {
        const out = await o.make();
        if (!out || !out.blob) throw new Error('no image');
        if (gone) return;
        if (card.url) URL.revokeObjectURL(card.url);
        card = Object.assign({ state: 'ready', url: URL.createObjectURL(out.blob) }, out,
          card.captionEdited ? { caption: card.caption, captionEdited: true, keptCaption: true } : {});
      } catch (e) { card.state = card.url ? 'ready' : 'failed'; card.error = e.message; }
      refresh(key);
    };
    open({ key, title: o.title, tip: o.tip, card: () => card, remake: run, closed: () => { gone = true; if (card.url) URL.revokeObjectURL(card.url); } });
    run();
  }

  const own = { open, close, refresh, quick };
  // In a frame on the same site, use the main page's dialog.
  function best() { try { const t = window.top; if (t !== window && t.location.origin === location.origin && t.ShareImage) return t.ShareImage; } catch (e) { /* another site's page */ } return own; }
  window.ShareImage = { open, close, refresh, quick: (o) => { const b = best(); (b === own ? quick : b.quick)(o); } };
})();
