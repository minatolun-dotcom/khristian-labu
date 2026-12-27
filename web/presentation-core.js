// Shared core for the slide presentation (main overlay + presenter window).
// Slide building, theme/font defaults, settings form, and the cross-window bus.
(function () {
  'use strict';

  const STORAGE_KEY = 'labu-present-settings';
  const SESSION_KEY = 'labu-present-session';
  const BUS_NAME = 'labu-present-v1';
  const BUS_FALLBACK_KEY = 'labu-present-bus';

  const FONTS = {
    times:        { label: 'Times New Roman', css: '"Times New Roman", Times, "Liberation Serif", serif' },
    archivo:      { label: 'Archivo Narrow', css: '"Archivo Narrow", "Arial Narrow", Arial, sans-serif' },
    arialnarrow:  { label: 'Arial Narrow', css: '"Arial Narrow", "Archivo Narrow", Arial, sans-serif' },
    georgia:      { label: 'Georgia', css: 'Georgia, "Times New Roman", serif' },
    garamond:     { label: 'EB Garamond', css: '"EB Garamond", Georgia, serif' },
    baskerville:  { label: 'Libre Baskerville', css: '"Libre Baskerville", Georgia, serif' },
    crimson:      { label: 'Crimson Pro', css: '"Crimson Pro", Georgia, serif' },
    literata:     { label: 'Literata', css: 'Literata, Georgia, serif' },
    lora:         { label: 'Lora', css: 'Lora, Georgia, serif' },
    merriweather: { label: 'Merriweather', css: 'Merriweather, Georgia, serif' },
    sourceserif:  { label: 'Source Serif 4', css: '"Source Serif 4", Georgia, serif' },
    newsreader:   { label: 'Newsreader', css: 'Newsreader, Georgia, serif' },
    spectral:     { label: 'Spectral', css: 'Spectral, Georgia, serif' },
    alegreya:     { label: 'Alegreya', css: 'Alegreya, Georgia, serif' },
    outfit:       { label: 'Outfit', css: 'Outfit, system-ui, sans-serif' },
    inter:        { label: 'Inter', css: 'Inter, system-ui, sans-serif' },
    arial:        { label: 'Arial / Sans', css: 'Arial, Helvetica, sans-serif' },
  };

  const THEMES = {
    classic:  { name: 'Classic',  bg: '#FFFFFF', text: '#000000', accent: '#000000' },
    ivory:    { name: 'Ivory',    bg: '#F7F1E3', text: '#231F18', accent: '#8F2F23' },
    slate:    { name: 'Slate',    bg: '#1E293B', text: '#F8FAFC', accent: '#F2C14E' },
    midnight: { name: 'Midnight', bg: '#0B0E14', text: '#F1E9DA', accent: '#D8A93A' },
    royal:    { name: 'Royal',    bg: '#1B2A4A', text: '#F8F1DD', accent: '#E0B451' },
    forest:   { name: 'Forest',   bg: '#12382C', text: '#F2F7EF', accent: '#E5C36A' },
    rose:     { name: 'Rose',     bg: '#3B1722', text: '#FBEAE8', accent: '#F0B6A4' },
  };

  // Average glyph width in em for each bundled font. Used to fit lyrics on one
  // line at the largest readable size.
  const FONT_WIDTH = {
    times: 0.54, archivo: 0.43, arialnarrow: 0.43, georgia: 0.54, garamond: 0.42, baskerville: 0.55,
    crimson: 0.43, literata: 0.51, lora: 0.50, merriweather: 0.52, sourceserif: 0.51,
    newsreader: 0.46, spectral: 0.48, alegreya: 0.44, outfit: 0.50, inter: 0.53, arial: 0.54,
  };

  const SETTINGS_VERSION = 4;

  const DEFAULT_SETTINGS = {
    v: SETTINGS_VERSION,
    theme: 'classic',
    bg: THEMES.classic.bg,
    text: THEMES.classic.text,
    accent: THEMES.classic.accent,
    titleFont: 'times',
    titleBold: true,
    titleItalic: false,
    titleSize: 8,
    subFont: 'times',
    subBold: false,
    subItalic: false,
    subSize: 3.0,
    bodyFont: 'arialnarrow',
    bodyBold: true,
    bodyItalic: false,
    bodySize: 5.6,
    chorusItalic: true,
    autoAdvance: false,
    interval: 8,
    loop: false,
  };

  const HEX_RE = /^#[0-9a-f]{6}$/i;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function clampNum(n, lo, hi, d) {
    n = Number(n);
    if (!isFinite(n)) return d;
    return Math.min(hi, Math.max(lo, n));
  }
  function hexOr(v, d) { return HEX_RE.test(String(v || '')) ? String(v).toLowerCase() : d; }
  function bool(v, d) { return v == null ? d : !!v; }
  function round1(n) { return Math.round(Number(n) * 10) / 10; }
  function fmtSize(n) { const v = round1(n); return String(v); }

  function defaultSettings() { return Object.assign({}, DEFAULT_SETTINGS); }

  function sanitize(input) {
    const s = Object.assign({}, DEFAULT_SETTINGS, input || {});
    if (!input || input.v !== SETTINGS_VERSION) {
      // Settings saved before the larger default sizes keep the old defaults
      // only if the user had not changed them.
      if (Number(input && input.bodySize) === 3.8) s.bodySize = DEFAULT_SETTINGS.bodySize;
      if (Number(input && input.titleSize) === 6.6) s.titleSize = DEFAULT_SETTINGS.titleSize;
      if (Number(input && input.subSize) === 2.2) s.subSize = DEFAULT_SETTINGS.subSize;
      if (Number(input && input.subSize) === 2.6) s.subSize = DEFAULT_SETTINGS.subSize;
      // v4: Arial Narrow is the new default song text font. Older builds saved
      // the previous default (Archivo Narrow) in every stored form.
      if (input && Number(input.v || 0) < 4 && input.bodyFont === 'archivo') s.bodyFont = DEFAULT_SETTINGS.bodyFont;
    }
    s.v = SETTINGS_VERSION;
    if (!THEMES[s.theme] && s.theme !== 'custom') s.theme = 'classic';
    s.bg = hexOr(s.bg, DEFAULT_SETTINGS.bg);
    s.text = hexOr(s.text, DEFAULT_SETTINGS.text);
    s.accent = hexOr(s.accent, DEFAULT_SETTINGS.accent);
    s.titleFont = FONTS[s.titleFont] ? s.titleFont : DEFAULT_SETTINGS.titleFont;
    s.subFont = FONTS[s.subFont] ? s.subFont : DEFAULT_SETTINGS.subFont;
    s.bodyFont = FONTS[s.bodyFont] ? s.bodyFont : DEFAULT_SETTINGS.bodyFont;
    s.titleBold = bool(s.titleBold, DEFAULT_SETTINGS.titleBold);
    s.titleItalic = bool(s.titleItalic, DEFAULT_SETTINGS.titleItalic);
    s.subBold = bool(s.subBold, DEFAULT_SETTINGS.subBold);
    s.subItalic = bool(s.subItalic, DEFAULT_SETTINGS.subItalic);
    s.bodyBold = bool(s.bodyBold, DEFAULT_SETTINGS.bodyBold);
    s.bodyItalic = bool(s.bodyItalic, DEFAULT_SETTINGS.bodyItalic);
    s.chorusItalic = bool(s.chorusItalic, DEFAULT_SETTINGS.chorusItalic);
    s.autoAdvance = bool(s.autoAdvance, DEFAULT_SETTINGS.autoAdvance);
    s.loop = bool(s.loop, DEFAULT_SETTINGS.loop);
    s.titleSize = round1(clampNum(s.titleSize, 3, 16, DEFAULT_SETTINGS.titleSize));
    s.subSize = round1(clampNum(s.subSize, 1, 7, DEFAULT_SETTINGS.subSize));
    s.bodySize = round1(clampNum(s.bodySize, 2, 10, DEFAULT_SETTINGS.bodySize));
    s.interval = Math.round(clampNum(s.interval, 2, 60, DEFAULT_SETTINGS.interval));
    return s;
  }

  function loadSettings() {
    let raw = null;
    try { raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'); } catch (e) {}
    const out = sanitize(raw || {});
    if (raw && raw.v !== SETTINGS_VERSION) saveSettings(out);
    return out;
  }
  function saveSettings(s) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitize(s))); } catch (e) {}
  }
  function saveSession(snap) {
    try { localStorage.setItem(SESSION_KEY, JSON.stringify(snap)); } catch (e) {}
  }
  function loadSession() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch (e) { return null; }
  }
  function clearSession() {
    try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
  }

  function withTheme(settings, id) {
    if (id === 'custom') return sanitize(Object.assign({}, settings, { theme: 'custom' }));
    const t = THEMES[id];
    if (!t) return settings;
    return sanitize(Object.assign({}, settings, { theme: id, bg: t.bg, text: t.text, accent: t.accent }));
  }
  function withPatch(settings, patch) {
    const p = Object.assign({}, patch || {});
    const next = Object.assign({}, settings, p);
    if ('bg' in p || 'text' in p || 'accent' in p) next.theme = 'custom';
    return sanitize(next);
  }

  // ─── Slide building ───
  function normalizeType(t) {
    return ['v', 'c', 'b', 'pc', 'p'].indexOf(t) >= 0 ? t : 'v';
  }

  function isDohRef(v) {
    return (v.type || 'v') === 'p' && (v.lines || []).some(function (l) { return /\bdoh\s+is\b/i.test(l); });
  }

  function buildSlides(song, bookLabel) {
    const title = (song && song.title ? String(song.title) : '').trim() || 'Untitled';
    const book = (bookLabel || '').trim();
    const num = song && song.number != null ? String(song.number).trim() : '';
    let subtitle = '';
    if (book && num) subtitle = book + ' · No. ' + num;
    else if (book) subtitle = book;
    else if (num) subtitle = 'No. ' + num;

    const slides = [{ kind: 'title', type: 'title', title: title, subtitle: subtitle, lines: [] }];
    const rawVerses = (song && Array.isArray(song.verses)) ? song.verses : [];
    const norm = rawVerses
      .filter(function (v) { return v && Array.isArray(v.lines) && v.lines.length && !isDohRef(v); })
      .map(function (v) {
        return { type: normalizeType(v.type || 'v'), lines: v.lines.map(function (l) { return String(l == null ? '' : l); }) };
      });
    if (!norm.length) return slides;

    const choruses = norm.filter(function (v) { return v.type === 'c'; });
    const uniqueChoruses = [];
    const seen = {};
    choruses.forEach(function (c) {
      const k = c.lines.join('\n');
      if (!seen[k]) { seen[k] = true; uniqueChoruses.push(c); }
    });
    const nonChorus = norm.filter(function (v) { return v.type !== 'c'; });
    let ordered;

    if (uniqueChoruses.length === 1 && nonChorus.some(function (v) { return v.type === 'v'; })) {
      // Standard hymnal flow: each verse block is followed by the chorus.
      const chorus = uniqueChoruses[0];
      const blocks = [];
      nonChorus.forEach(function (st) {
        if (!blocks.length || st.type === 'v') blocks.push([st]);
        else blocks[blocks.length - 1].push(st);
      });
      ordered = [];
      blocks.forEach(function (block) {
        block.forEach(function (st) { ordered.push(st); });
        ordered.push(chorus);
      });
    } else {
      ordered = norm;
    }

    const chorusLabels = {};
    if (uniqueChoruses.length > 1) {
      uniqueChoruses.forEach(function (c, i) { chorusLabels[c.lines.join('\n')] = 'Chorus ' + (i + 1); });
    }
    const totals = {
      b: ordered.filter(function (v) { return v.type === 'b'; }).length,
      pc: ordered.filter(function (v) { return v.type === 'pc'; }).length,
      p: ordered.filter(function (v) { return v.type === 'p'; }).length,
    };
    const counts = { v: 0, b: 0, pc: 0, p: 0 };
    ordered.forEach(function (st) {
      let label;
      let verseNo = 0;
      if (st.type === 'c') {
        label = uniqueChoruses.length > 1 ? (chorusLabels[st.lines.join('\n')] || 'Chorus') : 'Chorus';
      } else if (st.type === 'b') {
        counts.b++;
        label = 'Bridge' + (totals.b > 1 ? ' ' + counts.b : '');
      } else if (st.type === 'pc') {
        counts.pc++;
        label = 'Pre-Chorus' + (totals.pc > 1 ? ' ' + counts.pc : '');
      } else if (st.type === 'p') {
        counts.p++;
        label = 'Reference' + (totals.p > 1 ? ' ' + counts.p : '');
      } else {
        counts.v++;
        verseNo = counts.v;
        label = 'Verse ' + counts.v;
      }
      slides.push({ kind: 'stanza', type: st.type, label: label, verse: verseNo, lines: st.lines.slice() });
    });
    return slides;
  }

  function fontWidth(fontId) {
    return FONT_WIDTH[fontId] || 0.5;
  }
  function round2(n) { return Math.round(n * 100) / 100; }
  function plainText(text) {
    return String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  }

  let _measureCtx = null;
  // Width of one line in em. Uses the browser's real font metrics when canvas
  // is available, so the line stays on one line without guessing character widths.
  function textEm(text, fontId, bold, italic) {
    const str = plainText(text);
    if (!str) return 0;
    try {
      if (typeof document !== 'undefined') {
        if (!_measureCtx) _measureCtx = document.createElement('canvas').getContext('2d');
        if (_measureCtx) {
          const f = FONTS[fontId] || FONTS.times;
          _measureCtx.font = (italic ? 'italic ' : '') + (bold ? '700' : '400') + ' 100px ' + f.css;
          const w = _measureCtx.measureText(str).width / 100;
          if (w > 0) return w * 1.01;
        }
      }
    } catch (e) {}
    return str.length * fontWidth(fontId);
  }

  // Scale factor (<= 1) so long titles/stanzas stay inside the slide. For
  // stanzas, first pick the largest size where every lyric line stays on one
  // line; if a line is too long for that, allow wrapping and fit by height.
  // box is the slide's pixel size; when omitted, assume 16:9.
  const MIN_FIT = 0.1;
  const FIT_CACHE_MAX = 600;
  const _fitCache = new Map();
  function computeFitFactor(slide, s, box) {
    let wPu = 100, hPu = 56.25;
    if (box && box.w > 0 && box.h > 0) {
      const puPx = Math.min(box.w / 100, box.h * 1.8 / 100);
      wPu = box.w / puPx;
      hPu = box.h / puPx;
    }
    const availW = wPu - 12; // 6pu padding on each side
    if (slide.kind === 'title') {
      const title = plainText(slide.title || '');
      const subH = slide.subtitle ? (s.subSize * 1.35 + 2.4) : 0;
      const availH = hPu - 10 - subH; // 5pu padding top/bottom
      const base = s.titleSize || DEFAULT_SETTINGS.titleSize;
      const titleEm = textEm(title || 'M', s.titleFont, s.titleBold, s.titleItalic);
      const oneW = availW / (Math.max(0.5, titleEm) * base);
      const oneH = availH / (base * 1.14);
      const oneLine = Math.min(1, oneW, oneH);
      if (oneLine >= 0.7) return round2(Math.max(0.38, oneLine));
      for (let f = 1; f >= 0.38; f -= 0.04) {
        const size = base * f;
        const lines = Math.max(1, Math.ceil((titleEm * size) / availW));
        if (lines * size * 1.14 <= availH) return round2(f);
      }
      return 0.38;
    }
    const lines = slide.lines || [];
    const base = s.bodySize || DEFAULT_SETTINGS.bodySize;
    const labelH = slide.type === 'v' ? 7.4 : 5.6; // badge/label row
    const availH = hPu - 10 - labelH;
    const italic = slide.type === 'c' ? s.chorusItalic : s.bodyItalic;
    const ems = [];
    let maxEm = 0.5;
    for (let i = 0; i < lines.length; i++) {
      const em = textEm(lines[i] || '', s.bodyFont, s.bodyBold, italic);
      ems.push(em);
      if (em > maxEm) maxEm = em;
    }
    const n = Math.max(1, lines.length);
    const oneW = availW / (maxEm * base);
    const oneH = availH / (n * base * 1.28);
    const oneLine = Math.min(1, oneW, oneH);
    if (oneLine >= 0.32) return round2(Math.max(MIN_FIT, oneLine));
    for (let f = 1; f >= MIN_FIT; f -= 0.04) {
      const size = base * f;
      let total = 0;
      for (let i = 0; i < ems.length; i++) {
        total += Math.max(1, Math.ceil((ems[i] * size) / availW));
      }
      if (Math.max(1, total) * size * 1.28 <= availH) return round2(f);
    }
    return MIN_FIT;
  }
  function fitFactor(slide, settings, box) {
    if (!slide) return 1;
    const s = settings || DEFAULT_SETTINGS;
    const bw = box && box.w > 0 ? Math.round(box.w) : 0;
    const bh = box && box.h > 0 ? Math.round(box.h) : 0;
    const fontsStatus = (typeof document !== 'undefined' && document.fonts && document.fonts.status) ? document.fonts.status : 'loaded';
    const contentKey = slide.kind === 'title'
      ? 't|' + (slide.title || '') + '|' + (slide.subtitle || '')
      : 's|' + (slide.type || '') + '|' + (slide.verse || 0) + '|' + (slide.label || '') + '|' + (slide.lines || []).join('\u0001');
    const key = contentKey + '|' + [s.titleFont, s.titleBold ? 1 : 0, s.titleItalic ? 1 : 0, s.titleSize, s.subSize, s.bodyFont, s.bodyBold ? 1 : 0, s.bodyItalic ? 1 : 0, s.bodySize, s.chorusItalic ? 1 : 0, bw, bh, fontsStatus].join(',');
    const cached = _fitCache.get(key);
    if (cached !== undefined) return cached;
    const val = computeFitFactor(slide, s, box);
    if (_fitCache.size >= FIT_CACHE_MAX) _fitCache.clear();
    _fitCache.set(key, val);
    return val;
  }

  function slideLabelHTML(slide) {
    let verseNo = slide.verse;
    if (slide.type === 'v' && !verseNo) {
      const m = /^Verse\s+(\d+)$/.exec(slide.label || '');
      if (m) verseNo = m[1];
    }
    if (slide.type === 'v' && verseNo) {
      return '<div class="pres-stanza-label pres-verse-badge" aria-label="Verse ' + esc(verseNo) + '">' + esc(verseNo) + '</div>';
    }
    return '<div class="pres-stanza-label">' + esc(slide.label) + '</div>';
  }

  function slideHTML(slide) {
    if (!slide) return '';
    if (slide.kind === 'title') {
      return '<div class="pres-slide pres-slide-title" data-type="title">'
        + '<div class="pres-title-inner">'
        + '<h1 class="pres-title">' + esc(slide.title) + '</h1>'
        + (slide.subtitle ? '<div class="pres-subtitle">' + esc(slide.subtitle) + '</div>' : '')
        + '</div></div>';
    }
    const cls = 'pres-slide pres-slide-stanza' + (slide.type === 'c' ? ' pres-slide-chorus' : '');
    const lines = (slide.lines || []).map(function (line) {
      return line ? '<p>' + esc(line) + '</p>' : '<p class="pres-line-empty">&nbsp;</p>';
    }).join('');
    return '<div class="' + cls + '" data-type="' + esc(slide.type) + '">'
      + slideLabelHTML(slide)
      + '<div class="pres-stanza-lines">' + lines + '</div>'
      + '</div>';
  }

  const _varsSanitizeCache = typeof WeakMap === 'function' ? new WeakMap() : null;
  function applySlideVars(el, settings) {
    if (!el) return;
    // Same settings object: nothing changed. Avoid sanitize and style writes.
    if (settings && typeof settings === 'object' && el.__presVarsRef === settings) return;
    let s;
    if (settings && typeof settings === 'object' && _varsSanitizeCache) {
      s = _varsSanitizeCache.get(settings);
      if (!s) { s = sanitize(settings); _varsSanitizeCache.set(settings, s); }
    } else {
      s = sanitize(settings || {});
    }
    const titleFont = FONTS[s.titleFont] || FONTS.times;
    const subFont = FONTS[s.subFont] || FONTS.times;
    const bodyFont = FONTS[s.bodyFont] || FONTS.archivo;
    const sig = [s.bg, s.text, s.accent, titleFont.css, s.titleBold ? 1 : 0, s.titleItalic ? 1 : 0, s.titleSize, subFont.css, s.subBold ? 1 : 0, s.subItalic ? 1 : 0, s.subSize, bodyFont.css, s.bodyBold ? 1 : 0, s.bodyItalic ? 1 : 0, s.bodySize, s.chorusItalic ? 1 : 0].join('|');
    if (settings && typeof settings === 'object') el.__presVarsRef = settings;
    if (el.__presVarsSig === sig) return;
    el.__presVarsSig = sig;
    el.style.setProperty('--pres-bg', s.bg);
    el.style.setProperty('--pres-text', s.text);
    el.style.setProperty('--pres-accent', s.accent);
    el.style.setProperty('--pres-title-font', titleFont.css);
    el.style.setProperty('--pres-title-weight', s.titleBold ? '700' : '400');
    el.style.setProperty('--pres-title-style', s.titleItalic ? 'italic' : 'normal');
    el.style.setProperty('--pres-title-size', String(s.titleSize));
    el.style.setProperty('--pres-sub-font', subFont.css);
    el.style.setProperty('--pres-sub-weight', s.subBold ? '700' : '400');
    el.style.setProperty('--pres-sub-style', s.subItalic ? 'italic' : 'normal');
    el.style.setProperty('--pres-sub-size', String(s.subSize));
    el.style.setProperty('--pres-body-font', bodyFont.css);
    el.style.setProperty('--pres-body-weight', s.bodyBold ? '700' : '400');
    el.style.setProperty('--pres-body-style', s.bodyItalic ? 'italic' : 'normal');
    el.style.setProperty('--pres-body-size', String(s.bodySize));
    el.style.setProperty('--pres-chorus-style', s.chorusItalic ? 'italic' : 'normal');
  }

  // ─── Slide export (PNG images + PowerPoint) ───
  // Slides are drawn directly on a canvas at a fixed 16:9 size, so downloads
  // match the projector without depending on html2canvas or print CSS.
  const EXPORT_W = 1920;
  const EXPORT_H = 1080;

  function canvasFont(weight, italic, px, css) {
    return (italic ? 'italic ' : '') + String(weight || 400) + ' ' + Math.max(1, px) + 'px ' + css;
  }

  function setLetterSpacing(ctx, px) {
    try { ctx.letterSpacing = px ? px + 'px' : '0px'; } catch (e) {}
  }

  function roundedRect(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  function breakLongWord(ctx, word, maxWidth) {
    const out = [];
    let part = '';
    for (let i = 0; i < word.length; i++) {
      const test = part + word[i];
      if (part && ctx.measureText(test).width > maxWidth) {
        out.push(part);
        part = word[i];
      } else {
        part = test;
      }
    }
    if (part) out.push(part);
    return out.length ? out : [''];
  }

  // Wrap one line of text to the slide's content width.
  function wrapLine(ctx, text, maxWidth) {
    const str = String(text == null ? '' : text).trim();
    if (!str) return [''];
    const words = str.split(/\s+/);
    const lines = [];
    let cur = '';
    words.forEach(function (word) {
      const test = cur ? cur + ' ' + word : word;
      if (cur && ctx.measureText(test).width > maxWidth) {
        lines.push(cur);
        cur = word;
      } else {
        cur = test;
      }
      if (ctx.measureText(cur).width > maxWidth) {
        const parts = breakLongWord(ctx, cur, maxWidth);
        while (parts.length > 1) lines.push(parts.shift());
        cur = parts[0] || '';
      }
    });
    if (cur) lines.push(cur);
    return lines.length ? lines : [''];
  }

  function loadExportFonts(slide, s) {
    if (typeof document === 'undefined' || !document.fonts) return Promise.resolve();
    const jobs = [];
    function add(fontId, weight, italic) {
      const f = FONTS[fontId] || FONTS.times;
      // Load every family in the stack so a system font (Arial Narrow) and its
      // bundled fallback (Archivo Narrow) are both ready before drawing.
      f.css.split(',').map(function (part) { return part.trim(); }).filter(Boolean).forEach(function (family) {
        try {
          const job = document.fonts.load((italic ? 'italic ' : '') + weight + ' 100px ' + family, 'Aa');
          if (job && job.catch) job.catch(function () {});
          jobs.push(job);
        } catch (e) {}
      });
    }
    if (slide.kind === 'title') {
      add(s.titleFont, s.titleBold ? 700 : 400, s.titleItalic);
      if (slide.subtitle) add(s.subFont, s.subBold ? 700 : 400, s.subItalic);
    } else {
      add(s.bodyFont, 700, false);
      add(s.bodyFont, s.bodyBold ? 700 : 400, slide.type === 'c' ? s.chorusItalic : s.bodyItalic);
    }
    return Promise.all(jobs).catch(function () {});
  }

  function drawTitleSlide(ctx, slide, s, W, H, pu, fit) {
    const maxW = W - 12 * pu;
    const cx = W / 2;
    const titleCss = (FONTS[s.titleFont] || FONTS.times).css;
    const titlePx = pu * s.titleSize * fit;
    const titleWeight = s.titleBold ? 700 : 400;
    const titleLh = titlePx * 1.12;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = s.text;
    ctx.globalAlpha = 1;
    ctx.font = canvasFont(titleWeight, s.titleItalic, titlePx, titleCss);
    const titleLines = wrapLine(ctx, slide.title || '', maxW);

    let subLines = [];
    let subPx = 0;
    let subLh = 0;
    let subGap = 0;
    let subCss = '';
    let subWeight = 400;
    if (slide.subtitle) {
      subCss = (FONTS[s.subFont] || FONTS.times).css;
      subWeight = s.subBold ? 700 : 400;
      subPx = pu * s.subSize;
      subLh = subPx * 1.35;
      subGap = 2.4 * pu;
      ctx.font = canvasFont(subWeight, s.subItalic, subPx, subCss);
      subLines = wrapLine(ctx, slide.subtitle, maxW);
    }
    const total = titleLines.length * titleLh + (subLines.length ? subGap + subLines.length * subLh : 0);
    let y = (H - total) / 2;
    ctx.font = canvasFont(titleWeight, s.titleItalic, titlePx, titleCss);
    titleLines.forEach(function (line) {
      if (line) ctx.fillText(line, cx, y + titleLh / 2);
      y += titleLh;
    });
    if (subLines.length) {
      y += subGap;
      ctx.font = canvasFont(subWeight, s.subItalic, subPx, subCss);
      ctx.globalAlpha = 0.88;
      subLines.forEach(function (line) {
        if (line) ctx.fillText(line, cx, y + subLh / 2);
        y += subLh;
      });
      ctx.globalAlpha = 1;
    }
  }

  function drawStanzaSlide(ctx, slide, s, W, H, pu, fit) {
    const maxW = W - 12 * pu;
    const cx = W / 2;
    const bodyCss = (FONTS[s.bodyFont] || FONTS.archivo).css;
    const ink = s.text;
    const labelPx = 2.05 * pu;
    const labelWeight = 700;
    const badgeSize = 5.2 * pu;
    const badgeGap = 2.2 * pu;
    const labelGap = 2.4 * pu;
    const pillPadX = 2.4 * pu;
    const pillPadY = 0.7 * pu;
    const pillRadius = 1.3 * pu;
    let labelKind = '';
    let labelText = '';
    let verseNo = 0;
    if (slide.type === 'v') {
      verseNo = slide.verse;
      if (!verseNo) {
        const m = /^Verse\s+(\d+)$/.exec(slide.label || '');
        if (m) verseNo = m[1];
      }
    }
    if (slide.type === 'v' && verseNo) {
      labelKind = 'badge';
    } else if (slide.label) {
      labelKind = slide.type === 'c' ? 'chorus' : 'plain';
      labelText = String(slide.label).toUpperCase();
    }

    let labelH = 0;
    let labelAdvance = 0;
    let pillW = 0;
    let pillH = 0;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = ink;
    ctx.globalAlpha = 1;

    if (labelKind === 'badge') {
      labelH = badgeSize;
      labelAdvance = badgeSize + badgeGap;
    } else if (labelKind === 'chorus') {
      setLetterSpacing(ctx, 0.14 * labelPx);
      ctx.font = canvasFont(labelWeight, false, labelPx, bodyCss);
      pillW = ctx.measureText(labelText).width + pillPadX * 2;
      pillH = labelPx * 1.1 + pillPadY * 2;
      labelH = pillH;
      labelAdvance = pillH + badgeGap;
    } else if (labelKind === 'plain') {
      setLetterSpacing(ctx, 0.16 * labelPx);
      ctx.font = canvasFont(labelWeight, false, labelPx, bodyCss);
      labelH = labelPx * 1.1;
      labelAdvance = labelH + labelGap;
    }
    setLetterSpacing(ctx, 0);

    const linePx = pu * s.bodySize * fit;
    const lineLh = linePx * 1.28;
    const italic = slide.type === 'c' ? s.chorusItalic : s.bodyItalic;
    ctx.font = canvasFont(s.bodyBold ? 700 : 400, italic, linePx, bodyCss);
    const outLines = [];
    (slide.lines || []).forEach(function (raw) {
      wrapLine(ctx, raw, maxW).forEach(function (l) { outLines.push(l); });
    });
    if (!outLines.length) outLines.push('');

    const total = labelAdvance + outLines.length * lineLh;
    let y = (H - total) / 2;
    const top = y;

    if (labelKind === 'badge') {
      ctx.fillStyle = ink;
      ctx.beginPath();
      ctx.arc(cx, top + badgeSize / 2, badgeSize / 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = s.bg;
      ctx.font = canvasFont(700, false, 2.9 * pu, bodyCss);
      ctx.fillText(String(verseNo), cx, top + badgeSize / 2);
      ctx.fillStyle = ink;
    } else if (labelKind === 'chorus') {
      ctx.fillStyle = ink;
      roundedRect(ctx, cx - pillW / 2, top, pillW, pillH, pillRadius);
      ctx.fill();
      ctx.fillStyle = s.bg;
      setLetterSpacing(ctx, 0.14 * labelPx);
      ctx.font = canvasFont(labelWeight, false, labelPx, bodyCss);
      ctx.fillText(labelText, cx, top + pillH / 2);
      setLetterSpacing(ctx, 0);
      ctx.fillStyle = ink;
    } else if (labelKind === 'plain') {
      ctx.fillStyle = s.accent;
      setLetterSpacing(ctx, 0.16 * labelPx);
      ctx.font = canvasFont(labelWeight, false, labelPx, bodyCss);
      ctx.fillText(labelText, cx, top + labelH / 2);
      setLetterSpacing(ctx, 0);
      ctx.fillStyle = ink;
    }
    y += labelAdvance;
    ctx.font = canvasFont(s.bodyBold ? 700 : 400, italic, linePx, bodyCss);
    ctx.fillStyle = ink;
    outLines.forEach(function (line) {
      if (line) ctx.fillText(line, cx, y + lineLh / 2);
      y += lineLh;
    });
  }

  async function renderSlideCanvas(slide, settings, opts) {
    if (!slide) throw new Error('Missing slide');
    if (typeof document === 'undefined') throw new Error('Export needs a browser');
    const s = sanitize(settings || {});
    const width = Math.max(320, Math.round(Number(opts && opts.width) || EXPORT_W));
    const height = Math.max(180, Math.round(Number(opts && opts.height) || EXPORT_H));
    await loadExportFonts(slide, s);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas is not available');
    ctx.fillStyle = s.bg;
    ctx.fillRect(0, 0, width, height);
    const pu = Math.min(width / 100, height * 1.8 / 100);
    const fit = fitFactor(slide, s, { w: width, h: height });
    setLetterSpacing(ctx, 0);
    if (slide.kind === 'title') drawTitleSlide(ctx, slide, s, width, height, pu, fit);
    else drawStanzaSlide(ctx, slide, s, width, height, pu, fit);
    return canvas;
  }

  let pptxLoading = null;
  function loadPptxLibrary() {
    if (typeof window === 'undefined') return Promise.reject(new Error('PowerPoint export needs a browser'));
    if (window.PptxGenJS) return Promise.resolve();
    if (pptxLoading) return pptxLoading;
    pptxLoading = new Promise(function (resolve, reject) {
      const script = document.createElement('script');
      script.src = 'assets/vendor/pptxgen.bundle.js';
      script.async = true;
      script.onload = function () {
        if (window.PptxGenJS) resolve();
        else { pptxLoading = null; reject(new Error('PowerPoint library did not start')); }
      };
      script.onerror = function () {
        pptxLoading = null;
        reject(new Error('Could not load the PowerPoint library'));
      };
      document.head.appendChild(script);
    });
    return pptxLoading;
  }

  // Each slide becomes a full-size PNG on its own PowerPoint slide (16:9),
  // so the downloaded deck keeps the exact look of the app.
  async function buildPptxBase64(slides, settings, meta) {
    const list = Array.isArray(slides) ? slides : [];
    if (!list.length) throw new Error('No slides to export');
    await loadPptxLibrary();
    const pptx = new window.PptxGenJS();
    pptx.layout = 'LAYOUT_WIDE'; // 13.333 x 7.5 in, 16:9
    pptx.title = String((meta && meta.title) || 'Slides').slice(0, 120);
    pptx.author = 'Khristian Labu';
    for (let i = 0; i < list.length; i++) {
      const canvas = await renderSlideCanvas(list[i], settings, { width: EXPORT_W, height: EXPORT_H });
      const data = canvas.toDataURL('image/png');
      const s = pptx.addSlide();
      s.addImage({ data: data, x: 0, y: 0, w: 13.333, h: 7.5 });
    }
    const out = await pptx.write({ outputType: 'base64' });
    return String(out || '');
  }

  // ─── Settings form ───
  function fontOptions(selected) {
    return Object.keys(FONTS).map(function (id) {
      return '<option value="' + id + '"' + (id === selected ? ' selected' : '') + '>' + esc(FONTS[id].label) + '</option>';
    }).join('');
  }
  function field(id) { return ' data-pres-field="' + id + '"'; }
  function rangeRow(label, key, min, max, step, unit, settings) {
    const val = settings[key];
    return '<label class="pres-range"><span class="pres-range-top"><span>' + label + '</span>'
      + '<span class="pres-range-val" data-pres-value="' + key + '">' + fmtSize(val) + (unit || '') + '</span></span>'
      + '<input type="range" min="' + min + '" max="' + max + '" step="' + step + '" value="' + val + '"' + field(key) + ' aria-label="' + label + '"></label>';
  }
  function selectRow(label, key, settings) {
    return '<label class="pres-select"><span>' + label + '</span>'
      + '<select' + field(key) + ' aria-label="' + label + '">' + fontOptions(settings[key]) + '</select></label>';
  }
  function checkRow(label, key, settings) {
    return '<label class="pres-check"><input type="checkbox"' + field(key) + (settings[key] ? ' checked' : '') + '><span>' + label + '</span></label>';
  }

  function settingsHTML(settings) {
    const s = sanitize(settings || {});
    const themeBtns = Object.keys(THEMES).map(function (id) {
      const t = THEMES[id];
      return '<button type="button" class="pres-theme-btn' + (s.theme === id ? ' active' : '') + '" data-pres-theme="' + id + '" aria-pressed="' + (s.theme === id ? 'true' : 'false') + '">'
        + '<span class="pres-theme-swatch pres-swatch-' + id + '" aria-hidden="true"></span><span>' + esc(t.name) + '</span></button>';
    }).join('')
      + '<button type="button" class="pres-theme-btn' + (s.theme === 'custom' ? ' active' : '') + '" data-pres-theme="custom" aria-pressed="' + (s.theme === 'custom' ? 'true' : 'false') + '">'
      + '<span class="pres-theme-swatch pres-swatch-custom" aria-hidden="true"></span><span>Custom</span></button>';

    return '<div class="pres-settings">'
      + '<section class="pres-set-section">'
      + '<div class="pres-set-head">Theme</div>'
      + '<div class="pres-theme-grid" role="group" aria-label="Slide themes">' + themeBtns + '</div>'
      + '<div class="pres-color-row">'
      + '<label class="pres-color"><span>Background</span><input type="color" value="' + s.bg + '"' + field('bg') + ' aria-label="Background color"></label>'
      + '<label class="pres-color"><span>Text</span><input type="color" value="' + s.text + '"' + field('text') + ' aria-label="Text color"></label>'
      + '<label class="pres-color"><span>Accent</span><input type="color" value="' + s.accent + '"' + field('accent') + ' aria-label="Accent color"></label>'
      + '</div>'
      + '</section>'

      + '<section class="pres-set-section">'
      + '<div class="pres-set-head">Title slide</div>'
      + selectRow('Song name font', 'titleFont', s)
      + rangeRow('Song name size', 'titleSize', 3, 16, 0.1, '', s)
      + '<div class="pres-toggles">' + checkRow('Bold', 'titleBold', s) + checkRow('Italic', 'titleItalic', s) + '</div>'
      + selectRow('Songbook / No. font', 'subFont', s)
      + rangeRow('Songbook / No. size', 'subSize', 1, 7, 0.1, '', s)
      + '<div class="pres-toggles">' + checkRow('Bold', 'subBold', s) + checkRow('Italic', 'subItalic', s) + '</div>'
      + '</section>'

      + '<section class="pres-set-section">'
      + '<div class="pres-set-head">Song slides</div>'
      + selectRow('Song text font', 'bodyFont', s)
      + rangeRow('Song text size', 'bodySize', 2, 10, 0.1, '', s)
      + '<div class="pres-toggles">' + checkRow('Bold', 'bodyBold', s) + checkRow('Italic', 'bodyItalic', s) + '</div>'
      + '<div class="pres-toggles">' + checkRow('Italic chorus', 'chorusItalic', s) + '</div>'
      + '</section>'

      + '<section class="pres-set-section">'
      + '<div class="pres-set-head">Automatic advance</div>'
      + checkRow('Advance slides automatically', 'autoAdvance', s)
      + rangeRow('Seconds per slide', 'interval', 2, 60, 1, 's', s)
      + checkRow('Loop at the end', 'loop', s)
      + '</section>'

      + '<div class="pres-set-foot"><button type="button" class="pres-reset-btn" data-pres-action="reset">Reset to defaults</button></div>'
      + '</div>';
  }

  function applySettingsForm(root, settings) {
    if (!root) return;
    const s = sanitize(settings || {});
    root.querySelectorAll('[data-pres-field]').forEach(function (el) {
      const key = el.dataset.presField;
      if (!(key in s)) return;
      if (el.type === 'checkbox') {
        if (el.checked !== !!s[key]) el.checked = !!s[key];
      } else if (el.type === 'color') {
        if (String(el.value).toLowerCase() !== s[key]) el.value = s[key];
      } else if (el.type === 'range' || el.type === 'number') {
        if (String(el.value) !== String(s[key])) el.value = String(s[key]);
      } else if (el.value !== String(s[key])) {
        el.value = String(s[key]);
      }
    });
    root.querySelectorAll('[data-pres-value]').forEach(function (el) {
      const key = el.dataset.presValue;
      if (!(key in s)) return;
      el.textContent = fmtSize(s[key]) + (key === 'interval' ? 's' : '');
    });
    root.querySelectorAll('[data-pres-theme]').forEach(function (btn) {
      const on = btn.dataset.presTheme === s.theme;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function readField(el) {
    if (!el) return undefined;
    if (el.type === 'checkbox') return el.checked;
    if (el.type === 'range' || el.type === 'number' || el.type === 'color') {
      if (el.type === 'color') return el.value;
      return Number(el.value);
    }
    return el.value;
  }

  function bindSettings(root, handlers) {
    if (!root || !handlers) return;
    const onInput = function (e) {
      const el = e.target && e.target.closest ? e.target.closest('[data-pres-field]') : null;
      if (!el || !root.contains(el)) return;
      const key = el.dataset.presField;
      if (!key) return;
      if (handlers.onPatch) {
        const patch = {};
        patch[key] = readField(el);
        handlers.onPatch(patch);
      }
    };
    root.addEventListener('input', onInput);
    root.addEventListener('change', onInput);
    root.addEventListener('click', function (e) {
      const target = e.target && e.target.closest ? e.target : null;
      if (!target) return;
      const themeBtn = target.closest('[data-pres-theme]');
      if (themeBtn && root.contains(themeBtn)) {
        if (handlers.onTheme) handlers.onTheme(themeBtn.dataset.presTheme);
        return;
      }
      const actBtn = target.closest('[data-pres-action]');
      if (actBtn && root.contains(actBtn)) {
        if (actBtn.dataset.presAction === 'reset' && handlers.onReset) handlers.onReset();
      }
    });
  }

  // ─── Cross-window bus (BroadcastChannel + localStorage fallback) ───
  let busCounter = 0;
  function createBus(onMessage) {
    const id = 'b' + Date.now().toString(36) + '-' + (++busCounter) + '-' + Math.random().toString(36).slice(2, 7);
    let bc = null;
    try {
      if ('BroadcastChannel' in window) {
        bc = new BroadcastChannel(BUS_NAME);
        bc.onmessage = function (e) {
          const data = e && e.data;
          if (!data || data._from === id) return;
          onMessage(data);
        };
      }
    } catch (e) { bc = null; }

    function post(msg) {
      const data = Object.assign({}, msg, { _from: id });
      if (bc) {
        try { bc.postMessage(data); } catch (e) {}
      } else {
        try { localStorage.setItem(BUS_FALLBACK_KEY, JSON.stringify(Object.assign({}, data, { _id: Math.random().toString(36).slice(2) }))); } catch (e) {}
      }
    }

    let storageHandler = null;
    if (!bc) {
      storageHandler = function (e) {
        if (e.key !== BUS_FALLBACK_KEY || !e.newValue) return;
        try {
          const data = JSON.parse(e.newValue);
          if (data && data._from !== id) onMessage(data);
        } catch (err) {}
      };
      window.addEventListener('storage', storageHandler);
    }

    return {
      post: post,
      close: function () {
        if (bc) { try { bc.close(); } catch (e) {} }
        if (storageHandler) window.removeEventListener('storage', storageHandler);
      },
    };
  }

  window.LabuPresentCore = {
    FONTS: FONTS,
    THEMES: THEMES,
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    defaultSettings: defaultSettings,
    sanitize: sanitize,
    loadSettings: loadSettings,
    saveSettings: saveSettings,
    saveSession: saveSession,
    loadSession: loadSession,
    clearSession: clearSession,
    withTheme: withTheme,
    withPatch: withPatch,
    buildSlides: buildSlides,
    slideHTML: slideHTML,
    applySlideVars: applySlideVars,
    fitFactor: fitFactor,
    renderSlideCanvas: renderSlideCanvas,
    buildPptxBase64: buildPptxBase64,
    EXPORT_WIDTH: EXPORT_W,
    EXPORT_HEIGHT: EXPORT_H,
    settingsHTML: settingsHTML,
    applySettingsForm: applySettingsForm,
    bindSettings: bindSettings,
    createBus: createBus,
    esc: esc,
  };
})();
