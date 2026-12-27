// WhatsApp text share, full-song image capture, image gallery and solfa
// downloads. Loaded before app.js; shares globals with app.js.
// ─── WHATSAPP SHARE (text) & FULL-SONG IMAGE SHARE ───
function toggleWaMenu(e) {
  if (e) e.stopPropagation();
  const m = document.getElementById('waMenu'), f = document.getElementById('waFab');
  if (!m || !f) return;
  const open = !m.classList.contains('open');
  if (open) renderReaderMenu(); // fresh favourite state / solfa availability
  m.classList.toggle('open', open);
  f.classList.toggle('active', open);
  f.setAttribute('aria-expanded', open ? 'true' : 'false');
  // ponytail: warm the capture engine while the menu is open — first "Share as
  // image" otherwise pays script load + parse on top of the render.
  if (open) loadHtml2canvas().catch(() => {});
}
function closeWaMenu() {
  const m = document.getElementById('waMenu'); if (m) m.classList.remove('open');
  const f = document.getElementById('waFab');
  if (f) { f.classList.remove('active'); f.setAttribute('aria-expanded', 'false'); }
}
document.addEventListener('click', e => {
  // The FAB toggles the menu itself; a blanket close here would race that
  // handler and make the close button reopen the menu.
  if (!e.target || !e.target.closest || !e.target.closest('#waFabWrap')) closeWaMenu();
});

function shareWhatsAppText() {
  closeWaMenu();
  const song = currentList[currentSongIdx];
  if (!song) return;
  const text = songToText(song.id);
  const url = 'https://wa.me/?text=' + encodeURIComponent(text);
  const native = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  if (native) {
    // ponytail: open the installed WhatsApp app via its URL scheme; fall back to wa.me in the system browser.
    const launcher = window.Capacitor.Plugins && window.Capacitor.Plugins.AppLauncher;
    if (launcher) {
      const wa = 'whatsapp://send?text=' + encodeURIComponent(text);
      launcher.canOpenUrl({ url: wa }).then(r => {
        if (r && r.value) launcher.openUrl({ url: wa });
        else window.open(url, '_system');
      }).catch(() => window.open(url, '_system'));
      return;
    }
  }
  window.open(url, '_blank');
}

// capture a full-height screenshot of the current song, even when it scrolls.
let _h2cLoaded = null;
function loadHtml2canvas() {
  if (window.html2canvas) return Promise.resolve();
  if (_h2cLoaded) return _h2cLoaded;
  _h2cLoaded = new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'assets/vendor/html2canvas.min.js';
    s.async = true;
    s.onload = () => res();
    s.onerror = () => { _h2cLoaded = null; rej(new Error('Could not load the screenshot engine')); };
    document.head.appendChild(s);
  });
  return _h2cLoaded;
}
async function captureFullSong() {
  await loadHtml2canvas();
  const src = document.getElementById('songDetail');
  if (!src) return null;
  // ponytail: render a pristine clone off-screen at the song's real width, stripped of
  // interactive chrome (action row, verse jump, back link) so the image is just the lyric.
  // Share card follows the app's current theme — light in light mode, dark in dark mode.
  const isLight = document.documentElement.getAttribute('data-theme') === 'light';
  const bg = isLight ? '#F2F5FB' : '#090A10';
  const textColor = isLight ? '#0B1020' : '#EEF2FA';
  const clone = src.cloneNode(true);
  clone.querySelectorAll('.song-actions-row, .verse-jump, .song-detail-back').forEach(el => el.remove());
  // Build a fully self-contained wrapper with inline styles that override
  // every ancestor background/shadow/overlay — the image is only the lyrics.
  const wrap = document.createElement('div');
  wrap.setAttribute('data-theme', isLight ? 'light' : 'dark');
  // ponytail: no negative z-index (root-stacking quirk) and overflow hidden (stray
  // scrollbar stripe on the right edge of shared images).
  wrap.style.cssText = 'position:absolute;left:-10000px;top:0;width:' + src.offsetWidth + 'px;overflow:hidden;pointer-events:none;background:' + bg + ';color:' + textColor + ';';
  clone.style.cssText = 'background:' + bg + ';color:' + textColor + ';box-shadow:none;border:none;opacity:1;transform:none;';
  // ponytail: paint verses OPAQUE with the card bg. Transparent verse layers let
  // underlying composited layers bleed through html2canvas in some engines — the
  // "translucent black/white overlay" users saw on shared lyrics images
  // (pixel-proven: opaque verse bg == zero drifted pixels).
  clone.querySelectorAll('.verse').forEach(v => { v.style.cssText = 'background:' + bg + ';transform:none;'; });
  clone.querySelectorAll('.verse p').forEach(p => { p.style.color = textColor; });
  // ponytail: freeze entrance animations (.verse/.header use fade-in). Sharing right
  // after opening a song used to snapshot verses mid-fade — text rendered
  // semi-transparent, reading as a hazy overlay over the lyrics.
  document.body.classList.add('capture-still');
  clone.querySelectorAll('.verse-type').forEach(vt => { /* keep verse-type badge colors */ });
  clone.querySelectorAll('.song-detail-header').forEach(h => { h.style.borderBottomColor = isLight ? '#D4DEEE' : '#1F2939'; });
  wrap.appendChild(clone);
  document.body.appendChild(wrap);
  // Hide body pseudo-element overlays (grid/radials) via permanent CSS rule
  document.body.classList.add('capture-mode');
  // Hide chrome during capture. ponytail: nav must be visibility:hidden, NOT
  // display:none — it's position:sticky IN FLOW, so removing it yanks the whole
  // page up by its height for the duration of the capture (the "page jumps" bug).
  document.body.classList.add('capture-hide-chrome');
  try {
    const canvas = await html2canvas(clone, {
      scale: 2, useCORS: true, logging: false,
      backgroundColor: bg,
      // ponytail: pin the render window to the card — html2canvas otherwise uses
      // viewport/scroll metrics, which bleeds a scrollbar stripe into the right
      // edge of the shared image on some engines.
      scrollX: 0, scrollY: 0, windowWidth: src.offsetWidth, windowHeight: src.scrollHeight + 64,
      // ponytail: WebView html2canvas composites fixed body::before/::after (grid + radial
      // accents) ON TOP of the captured subtree, and a live class toggle isn't reliably
      // honored there. Apply the hide rules in the render clone with CSSOM so they also
      // work under a style-src CSP that rejects inline <style> elements.
      onclone: (clonedDoc) => {
        clonedDoc.body.classList.add('capture-mode', 'capture-still', 'capture-hide-chrome');
        const Ctor = clonedDoc.defaultView && clonedDoc.defaultView.CSSStyleSheet;
        if (Ctor) {
          const sheet = new Ctor();
          sheet.replaceSync('body::before,body::after{display:none!important;background:none!important;}' +
            '.modal-overlay{display:none!important;}' +
            'nav,#tabBar{visibility:hidden!important;}#waFabWrap{display:none!important;}' +
            '#songDetail *{animation:none!important;transition:none!important;opacity:1!important;}');
          clonedDoc.adoptedStyleSheets = clonedDoc.adoptedStyleSheets.concat(sheet);
        }
      }
    });
    // ponytail: flatten to opaque RGB so no transparent pixels survive into the
    // shared PNG — on some devices/WhatsApp transparent pixels composite against
    // a black background, creating a visible dark overlay.
    const flatCanvas = document.createElement('canvas');
    flatCanvas.width = canvas.width;
    flatCanvas.height = canvas.height;
    const fctx = flatCanvas.getContext('2d');
    fctx.fillStyle = bg;
    fctx.fillRect(0, 0, flatCanvas.width, flatCanvas.height);
    fctx.drawImage(canvas, 0, 0);
    return await new Promise(res => flatCanvas.toBlob(res, 'image/png'));
  } finally {
    document.body.classList.remove('capture-mode', 'capture-still', 'capture-hide-chrome');
    wrap.remove();
  }
}
function blobToBase64(blob) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
}
async function shareImageBlob(blob, song) {
  const native = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  if (native) {
    // ponytail: write the PNG to the app cache and hand the file:// URI to the native share sheet.
    const fs = window.Capacitor.Plugins && window.Capacitor.Plugins.Filesystem;
    const share = window.Capacitor.Plugins && window.Capacitor.Plugins.Share;
    if (fs && share) {
      const name = 'song-' + Date.now() + '.png';
      try {
        await fs.writeFile({ path: name, data: await blobToBase64(blob), directory: 'CACHE', recursive: true });
        const uri = await fs.getUri({ path: name, directory: 'CACHE' });
        await share.share({ title: song.title || 'Song', files: [uri.uri], dialogTitle: 'Share song image' });
      } finally {
        try { await fs.deleteFile({ path: name, directory: 'CACHE' }); } catch (e) {}
      }
      return;
    }
  }
  const file = new File([blob], 'song.png', { type: 'image/png' });
  if (navigator.share) {
    try { await navigator.share({ files: [file], title: song.title || 'Song' }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
  }
  // fallback: let the user download the image and share it from their gallery.
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'song-' + (song.number || song.id) + '.png';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
let _pendingImageBlob = null;
let _pendingImageSong = null;
function closeImagePreview() { closeModal('imagePreviewModal'); _pendingImageBlob = null; _pendingImageSong = null; }
async function confirmImageShare() {
  closeModal('imagePreviewModal');
  const blob = _pendingImageBlob, song = _pendingImageSong;
  _pendingImageBlob = null; _pendingImageSong = null;
  if (!blob || !song) return;
  // Auto-save to gallery before sharing
  saveSongImage(blob, song).catch(() => {});
  await shareImageBlob(blob, song);
}
// ─── IMAGE GALLERY (IndexedDB) ───
const _imgDBName = 'labu-image-gallery';
const IMAGE_GALLERY_LIMIT = 20;
function openImgDB() {
  return new Promise((res, rej) => {
    const req = indexedDB.open(_imgDBName, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('images', { keyPath: 'id', autoIncrement: true });
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}
async function saveSongImage(blob, song) {
  try {
    const b64 = await blobToBase64(blob);
    const db = await openImgDB();
    const tx = db.transaction('images', 'readwrite');
    tx.objectStore('images').add({ title: song.title || 'Song', number: song.number || '', base64: b64, ts: Date.now() });
    await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = rej; });
    db.close();
    await pruneGallery();
  } catch (e) { /* gallery save is best-effort */ }
}
async function getSavedImages() {
  const db = await openImgDB();
  const tx = db.transaction('images', 'readonly');
  const items = await new Promise((res, rej) => {
    const req = tx.objectStore('images').getAll();
    req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error);
  });
  db.close();
  return items.reverse(); // newest first
}
async function deleteSavedImage(id) {
  const db = await openImgDB();
  const tx = db.transaction('images', 'readwrite');
  tx.objectStore('images').delete(id);
  await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = rej; });
  db.close();
}
async function pruneGallery() {
  const all = await getSavedImages();
  for (const old of all.slice(IMAGE_GALLERY_LIMIT)) {
    try { await deleteSavedImage(old.id); } catch (e) {}
  }
}
async function openGallery() {
  const all = await getSavedImages();
  const items = all.slice(0, IMAGE_GALLERY_LIMIT);
  for (const old of all.slice(IMAGE_GALLERY_LIMIT)) { try { await deleteSavedImage(old.id); } catch (e) {} }
  const container = document.getElementById('galleryGrid');
  if (!items.length) {
    container.innerHTML = '<div class="gallery-empty">No saved images yet.<br>Share a song as an image and it will appear here.</div>';
  } else {
    container.innerHTML = items.map(it => {
      const date = new Date(it.ts).toLocaleDateString();
      return '<div class="gallery-item" data-id="' + it.id + '">'
        + '<img src="data:image/png;base64,' + it.base64 + '" loading="lazy" />'
        + '<div class="gallery-meta"><span class="gallery-title">' + esc(it.title || 'Song') + (it.number ? ' #' + esc(it.number) : '') + '</span><span class="gallery-date">' + date + '</span></div>'
        + '<div class="gallery-actions">'
        + '<button data-action="shareGalleryImage" data-id="' + it.id + '" title="Share"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg></button>'
        + '<button data-action="removeGalleryImage" data-id="' + it.id + '" class="gallery-del" title="Delete"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="16" height="16"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg></button>'
        + '</div></div>';
    }).join('');
  }
  openModal('galleryModal');
}
async function shareGalleryImage(id) {
  const db = await openImgDB();
  const tx = db.transaction('images', 'readonly');
  const item = await new Promise((res, rej) => {
    const req = tx.objectStore('images').get(id);
    req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error);
  });
  db.close();
  if (!item) return;
  const blob = await (await fetch('data:image/png;base64,' + item.base64)).blob();
  const file = new File([blob], 'song-' + (item.number || item.id) + '.png', { type: 'image/png' });
  const native = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  if (native) {
    const fs = window.Capacitor.Plugins && window.Capacitor.Plugins.Filesystem;
    const share = window.Capacitor.Plugins && window.Capacitor.Plugins.Share;
    if (fs && share) {
      const name = 'gallery-' + Date.now() + '.png';
      try {
        await fs.writeFile({ path: name, data: item.base64, directory: 'CACHE', recursive: true });
        const uri = await fs.getUri({ path: name, directory: 'CACHE' });
        await share.share({ title: item.title, files: [uri.uri], dialogTitle: 'Share song image' });
      } finally { try { await fs.deleteFile({ path: name, directory: 'CACHE' }); } catch (e) {} }
      return;
    }
  }
  if (navigator.share) { try { await navigator.share({ files: [file], title: item.title }); return; } catch (e) { if (e?.name === 'AbortError') return; } }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'song-' + (item.number || id) + '.png'; document.body.appendChild(a); a.click(); a.remove();
}
async function removeGalleryImage(id) {
  await deleteSavedImage(id);
  const el = document.querySelector('.gallery-item[data-id="' + id + '"]');
  if (el) el.remove();
  if (!document.querySelectorAll('.gallery-item').length) {
    document.getElementById('galleryGrid').innerHTML = '<div class="gallery-empty">No saved images yet.</div>';
  }
}
// ponytail: shared preview step for every shareable image (lyrics card, solfa sheet).
async function openImagePreview(blob, song, title) {
  _pendingImageBlob = blob;
  _pendingImageSong = song;
  const url = URL.createObjectURL(blob);
  document.getElementById('imgPreviewTitle').textContent = title || song.title || 'Share Image';
  const img = document.getElementById('imgPreviewPic');
  img.src = url;
  img.onload = () => URL.revokeObjectURL(url);
  // ponytail: the canvas work blocks the main thread for seconds — without this
  // yield the browser's first paint already lands past the modal transition, so
  // the dialog "suddenly" appears instead of sliding up. Two rAFs = one painted
  // pre-open frame, then the animation runs.
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  openModal('imagePreviewModal');
}
async function shareSongImage() {
  closeWaMenu();
  const song = currentList[currentSongIdx];
  if (!song) return;
  try {
    const blob = await captureFullSong();
    if (!blob) {  return; }
    await openImagePreview(blob, song, song.title || 'Share Image');
  } catch (e) {
  }
}
// ponytail: decode the stored AVIF sheet into a PNG blob so it can go through the
// native/web share sheet (AVIF is not shareable everywhere).
async function solfaToPng(url) {
  const img = await new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error('Could not decode the solfa sheet'));
    i.src = url;
  });
  const c = document.createElement('canvas');
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0);
  return await new Promise(res => c.toBlob(res, 'image/png'));
}
// Capacitor's WebView ignores <a download> for blob URLs, so the native shell
// exposes a MediaStore bridge that writes the file into public Downloads.
function nativeSolfaBridge() {
  const b = window.KhristianDownload;
  return b && typeof b.save === 'function' ? b : null;
}
async function saveSolfaBlob(blob, name) {
  const bridge = nativeSolfaBridge();
  if (!bridge) { downloadBlob(blob, name); return; }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  bridge.save(name, btoa(bin), blob.type || 'image/avif');
}
// Ask R2 for the 480 DPI sheet; null on offline, Save-Data, 404 or a timeout so
// the caller can always fall back to the bundled 240 DPI file.
async function fetchSolfaHdBlob(src) {
  const url = solfaHdUrl(src);
  if (!url || !solfaHdAllowed()) return null;
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), 12000) : null;
  try {
    const res = await fetch(url, { mode: 'cors', signal: ctl ? ctl.signal : undefined });
    if (!res.ok) { if (res.status === 404) _solfaHd.missing[src] = true; return null; }
    return await res.blob();
  } catch (e) { return null; }
  finally { if (timer) clearTimeout(timer); }
}
async function downloadSolfa() {
  const song = currentList[currentSongIdx];
  const sheet = currentSolfaSheet(song);
  if (!sheet) {  return; }
  const name = sheet.src.split('/').pop();
  const hd = await fetchSolfaHdBlob(sheet.src);
  if (hd) {
    _solfaHd.ready[sheet.src] = true;
    upgradeSolfaSheet(sheet.src);
    await saveSolfaBlob(hd, name);
    return;
  }
  // Native shells cannot download by link, so fetch the bundled file and save it
  // through the same bridge when HD is unavailable.
  if (nativeSolfaBridge()) {
    try {
      const res = await fetch(sheet.src);
      if (res.ok) { await saveSolfaBlob(await res.blob(), name); return; }
    } catch (e) {}
  }
  const a = document.createElement('a');
  a.href = sheet.src;
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
}
async function shareSolfaImage() {
  closeWaMenu();
  const song = currentList[currentSongIdx];
  const sheet = currentSolfaSheet(song);
  if (!sheet) {  return; }
  let blob = null;
  try { blob = await solfaToPng(sheet.src); } catch (e) { blob = null; }
  if (blob) {
    await openImagePreview(blob, song, 'Tonic Solfa — ' + (song.title || 'Song'));
    return;
  }
  // fallback: hand over the original sheet file so it is never a dead end.
  const a = document.createElement('a');
  a.href = sheet.src;
  a.download = sheet.src.split('/').pop();
  document.body.appendChild(a); a.click(); a.remove();
}

// Light tap feedback for every interactive control that has no haptic of its own.
// The haptic() throttle keeps a handler's own haptic from buzzing twice.
(function attachTapHaptics() {
  const SEL = 'button, a, [data-action], .cat-card, .song-item, .solfa-sheet, .tab, .sb-switch, .accent-swatch, input[type="range"]';
  document.addEventListener('click', e => {
    const el = e.target && e.target.closest ? e.target.closest(SEL) : null;
    if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return;
    haptic(7);
  }, false);
})();
