// Slide Studio — build an event from songbook songs, edit its slides, preview
// it like a presenter view, and start the show. Projection goes to a second
// screen when one is detected; otherwise the normal presenter popup opens.
(function () {
  'use strict';

  const Core = window.LabuPresentCore;
  const root = document.getElementById('studioRoot');
  if (!Core || !root) return;

  const STORE_KEY = 'labu-studio-v2';
  const LEGACY_EVENT_KEY = 'labu-studio-event-v1';
  const MAX_EVENTS = 100;
  const MAX_EVENT_NAME = 80;
  const TYPES = {
    v: 'Verse',
    c: 'Chorus',
    b: 'Bridge',
    pc: 'Pre-Chorus',
    p: 'Reference',
  };
  const IC = {
    pen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
    back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5"/><polyline points="12 19 5 12 12 5"/></svg>',
    chev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 6 15 12 9 18"/></svg>',
    download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
    settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
    undo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/></svg>',
    redo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 14 5-5-5-5"/><path d="M4 20v-7a4 4 0 0 1 4-4h12"/></svg>',
  };

  const esc = Core.esc;
  let store = loadStore();
  let event = activeEvent();
  try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch (e) {}
  let editingEventId = null;
  let expandedEvents = new Set([event.id]);
  let addPanelEventId = null;
  let settings = Core.loadSettings();
  let searchQuery = '';
  let searchTimer = null;
  let activeSongUid = event.songs[0] ? event.songs[0].uid : null;
  let selected = null;
  let live = null;
  let liveTick = null;
  let editor = null;
  let settingsOpen = false;
  let downloadOpen = false;
  let downloading = false;
  let downloadCtx = null;
  let deferredStudioRender = false;
  let studioRenderTimer = null;
  let built = false;
  let bus = null;
  let resizeTimer = null;
  let drag = null;
  let songDrag = null;
  let suppressClickUntil = 0;
  let clipboardSlide = null;
  let undoStack = [];
  let redoStack = [];
  const MAX_UNDO = 40;
  const el = {};

  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  function defaultLabel(type) {
    if (type === 'c') return 'Chorus';
    if (type === 'b') return 'Bridge';
    if (type === 'pc') return 'Pre-Chorus';
    if (type === 'p') return 'Reference';
    return 'Verse';
  }

  function normalizeSlide(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (raw.kind === 'title' || raw.type === 'title') {
      return {
        uid: raw.uid || uid(),
        kind: 'title',
        type: 'title',
        title: String(raw.title == null ? 'Untitled' : raw.title),
        subtitle: String(raw.subtitle == null ? '' : raw.subtitle),
        lines: [],
      };
    }
    const type = TYPES[raw.type] ? raw.type : 'v';
    let lines = Array.isArray(raw.lines) ? raw.lines.map(function (l) { return String(l == null ? '' : l); }) : [''];
    if (!lines.length) lines = [''];
    let verse = 0;
    let label;
    if (type === 'v') {
      verse = Math.max(1, Math.round(Number(raw.verse) || 0) || 1);
      label = 'Verse ' + verse;
    } else {
      label = String(raw.label || '').trim() || defaultLabel(type);
    }
    return {
      uid: raw.uid || uid(),
      kind: 'stanza',
      type: type,
      label: label,
      verse: verse,
      lines: lines,
    };
  }

  function normalizeSong(raw) {
    if (!raw || !Array.isArray(raw.slides)) return null;
    const slides = raw.slides.map(normalizeSlide).filter(Boolean);
    if (!slides.length) return null;
    return {
      uid: String(raw.uid || uid()),
      songId: String(raw.songId || ''),
      title: String(raw.title || (slides[0] && slides[0].title) || 'Untitled'),
      bookLabel: String(raw.bookLabel || ''),
      number: raw.number != null ? String(raw.number) : '',
      slides: slides,
    };
  }
  function normalizeStoreEvent(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const songs = Array.isArray(raw.songs) ? raw.songs.map(normalizeSong).filter(Boolean) : [];
    return {
      id: String(raw.id || uid()),
      name: String(raw.name == null ? 'Untitled event' : raw.name).slice(0, MAX_EVENT_NAME),
      songs: songs,
    };
  }
  function loadStore() {
    let raw = null;
    try { raw = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch (e) {}
    let events = [];
    if (raw && Array.isArray(raw.events)) {
      events = raw.events.map(normalizeStoreEvent).filter(Boolean);
    }
    if (!events.length) {
      let legacy = null;
      try { legacy = JSON.parse(localStorage.getItem(LEGACY_EVENT_KEY) || 'null'); } catch (e) {}
      if (legacy && Array.isArray(legacy.songs)) {
        const ev = normalizeStoreEvent({ id: uid(), name: legacy.name, songs: legacy.songs });
        if (ev) events.push(ev);
      }
    }
    if (!events.length) events.push({ id: uid(), name: 'Sunday Service', songs: [] });
    events = events.slice(0, MAX_EVENTS);
    let activeId = raw && typeof raw.activeId === 'string' ? raw.activeId : '';
    if (!events.some(function (e) { return e.id === activeId; })) activeId = events[0].id;
    return { activeId: activeId, events: events };
  }
  function activeEvent() {
    for (let i = 0; i < store.events.length; i++) if (store.events[i].id === store.activeId) return store.events[i];
    store.activeId = store.events[0].id;
    return store.events[0];
  }
  function saveEvent() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch (e) {}
    if (typeof window.accountMarkDirty === 'function') window.accountMarkDirty();
  }

  // ─── Undo / redo for slide changes ───
  function updateUndoButtons() {
    if (!el.undoBtn) return;
    el.undoBtn.disabled = !undoStack.length;
    el.redoBtn.disabled = !redoStack.length;
    const u = undoStack[undoStack.length - 1];
    const r = redoStack[redoStack.length - 1];
    el.undoBtn.title = u ? 'Undo ' + u.label + ' (Ctrl+Z)' : 'Nothing to undo';
    el.redoBtn.title = r ? 'Redo ' + r.label + ' (Ctrl+Y)' : 'Nothing to redo';
  }
  function clearHistory() {
    undoStack = [];
    redoStack = [];
    updateUndoButtons();
  }
  function slideSnapshot(label) {
    return {
      eventId: event.id,
      songs: clone(event.songs),
      selected: selected ? { songUid: selected.songUid, idx: selected.idx } : null,
      activeSongUid: activeSongUid,
      label: label || 'slide change',
    };
  }
  function pushUndo(label) {
    if (!event) return;
    undoStack.push(slideSnapshot(label));
    if (undoStack.length > MAX_UNDO) undoStack.shift();
    redoStack = [];
    updateUndoButtons();
  }
  function restoreSnapshot(snap) {
    if (!snap) return false;
    const ev = store.events.find(function (e) { return e.id === snap.eventId; });
    if (!ev) return false;
    if (ev.id !== event.id) {
      store.activeId = ev.id;
      event = ev;
      expandedEvents.add(ev.id);
    }
    event.songs = clone(snap.songs);
    activeSongUid = snap.activeSongUid && event.songs.some(function (s) { return s.uid === snap.activeSongUid; })
      ? snap.activeSongUid
      : (event.songs[0] ? event.songs[0].uid : null);
    selected = snap.selected ? { songUid: snap.selected.songUid, idx: snap.selected.idx } : null;
    ensureSelection();
    saveEvent();
    syncLiveDeck();
    renderAll();
    return true;
  }
  function focusSelectedThumb() {
    if (selected) focusDragHandle(selected.songUid, selected.idx);
  }
  function undoSlideChange() {
    if (editor || settingsOpen || downloadOpen) return;
    if (!undoStack.length) { showToast('Nothing to undo'); return; }
    const snap = undoStack.pop();
    const current = slideSnapshot(snap.label);
    if (!restoreSnapshot(snap)) {
      undoStack.push(snap);
      updateUndoButtons();
      showToast('Could not undo.');
      return;
    }
    redoStack.push(current);
    updateUndoButtons();
    showToast('Undo: ' + snap.label);
    focusSelectedThumb();
  }
  function redoSlideChange() {
    if (editor || settingsOpen || downloadOpen) return;
    if (!redoStack.length) { showToast('Nothing to redo'); return; }
    const snap = redoStack.pop();
    const current = slideSnapshot(snap.label);
    if (!restoreSnapshot(snap)) {
      redoStack.push(snap);
      updateUndoButtons();
      showToast('Could not redo.');
      return;
    }
    undoStack.push(current);
    if (undoStack.length > MAX_UNDO) undoStack.shift();
    updateUndoButtons();
    showToast('Redo: ' + snap.label);
    focusSelectedThumb();
  }

  function findSong(songUid) {
    for (let i = 0; i < event.songs.length; i++) if (event.songs[i].uid === songUid) return event.songs[i];
    return null;
  }
  function findSongIndex(songUid) {
    for (let i = 0; i < event.songs.length; i++) if (event.songs[i].uid === songUid) return i;
    return -1;
  }
  function localHostId() {
    return window.LabuPresent && typeof window.LabuPresent.hostId === 'function' ? window.LabuPresent.hostId() : '';
  }
  function fromThisWindow(msg) {
    const id = localHostId();
    return !!(msg && (!msg.hostId || !id || msg.hostId === id));
  }
  // A Studio show always runs in this window, so another tab’s show is not ours.
  function isOurLive() {
    return !!(live && live.host === 'studio' && window.LabuPresent && typeof window.LabuPresent.isStudioHost === 'function' && window.LabuPresent.isStudioHost());
  }
  function isLive() { return !!live && fromThisWindow(live); }

  function ensureSelection() {
    if (selected) {
      const s = findSong(selected.songUid);
      if (s && selected.idx >= 0 && selected.idx < s.slides.length) return;
    }
    if (activeSongUid) {
      const a = findSong(activeSongUid);
      if (a && a.slides.length) { selected = { songUid: a.uid, idx: 0 }; return; }
    }
    if (event.songs.length && event.songs[0].slides.length) {
      activeSongUid = event.songs[0].uid;
      selected = { songUid: event.songs[0].uid, idx: 0 };
      return;
    }
    selected = null;
  }

  function tagFor(slide) {
    if (!slide) return '';
    return slide.kind === 'title' ? 'Title' : (slide.label || '');
  }
  function slideLabelFor(slide) {
    return slide.kind === 'title' ? 'Title' : (slide.label || '');
  }

  // ─── Live deck ───
  function buildLiveDeck() {
    const out = [];
    event.songs.forEach(function (song) {
      (song.slides || []).forEach(function (slide, idx) {
        const copy = Object.assign({}, slide, {
          lines: (slide.lines || []).slice(),
          songTitle: song.title,
          songUid: song.uid,
          songSlideIndex: idx,
        });
        out.push(copy);
      });
    });
    return out;
  }
  function flatIndexFor(songUid, idx) {
    let flat = 0;
    for (let i = 0; i < event.songs.length; i++) {
      const s = event.songs[i];
      if (s.uid === songUid) return flat + idx;
      flat += s.slides.length;
    }
    return -1;
  }
  function syncLiveDeck() {
    if (!isOurLive() || !window.LabuPresent || !window.LabuPresent.isActive()) return;
    const deck = buildLiveDeck();
    if (!deck.length) {
      if (typeof window.LabuPresent.end === 'function') window.LabuPresent.end();
      showToast('Show ended — the event has no slides.');
      return;
    }
    if (typeof window.LabuPresent.setDeck === 'function') window.LabuPresent.setDeck(deck);
  }

  // ─── DOM ───
  function buildDom() {
    root.innerHTML = ''
      + '<div class="st-app">'
      +   '<header class="st-top">'
      +     '<div class="st-top-left">'
      +       '<button type="button" class="st-ico-btn st-back" data-st-act="back" aria-label="Back" title="Back">' + IC.back + '</button>'
      +       '<div class="st-brand"><span class="st-brand-mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/><polygon points="10 8 15 10 10 12"/></svg></span>'
      +         '<div class="st-brand-copy"><div class="st-kicker">Slide Studio</div>'
      +         '<input type="text" class="st-event-name" id="stEventName" maxlength="80" aria-label="Event name" placeholder="Event name"></div></div>'
      +     '</div>'
      +     '<div class="st-top-right">'
      +       '<span class="st-pill" id="stScreenPill">1 screen</span>'
      +       '<button type="button" class="st-btn" id="stDownloadBtn" data-st-act="download">' + IC.download + '<span>Download</span></button>'
      +       '<button type="button" class="st-btn" id="stSettingsBtn" data-st-act="settings" aria-expanded="false">' + IC.settings + '<span>Style</span></button>'
      +       '<button type="button" class="st-btn primary" id="stStartBtn" data-st-act="start">Start show</button>'
      +     '</div>'
      +   '</header>'
      +   '<div class="st-body">'
      +     '<aside class="st-side" aria-label="Events">'
      +       '<div class="st-panel" id="stEventsPanel"></div>'
      +     '</aside>'
      +     '<main class="st-main" id="stMain">'
      +       '<section class="st-live" aria-label="Preview">'
      +         '<div class="st-previews">'
      +           '<div class="st-preview st-preview-cur"><div class="st-pv-head"><span id="stCurLabel">Preview</span><span class="st-pv-tag" id="stCurTag"></span></div><div class="st-frame" id="stCurFrame"></div></div>'
      +           '<div class="st-preview st-preview-next"><div class="st-pv-head"><span>Up next</span><span class="st-pv-tag" id="stNextTag"></span></div><div class="st-frame" id="stNextFrame"></div></div>'
      +         '</div>'
      +         '<div class="st-livebar" role="group" aria-label="Show controls">'
      +           '<div class="st-lb-group">'
      +             '<button type="button" class="st-btn" id="stPrev" data-st-act="live-prev" aria-label="Previous slide" title="Previous slide (←)">← Prev</button>'
      +             '<button type="button" class="st-btn primary" id="stPlay" data-st-act="live-toggle" title="Auto-advance (A)">Start auto</button>'
      +             '<button type="button" class="st-btn" id="stNext" data-st-act="live-next" aria-label="Next slide" title="Next slide (→ or Space)">Next →</button>'
      +           '</div>'
      +           '<div class="st-lb-group">'
      +             '<button type="button" class="st-btn" id="stBlank" data-st-act="live-blank" title="Blank screen (B)">Blank</button>'
      +             '<span class="st-counter" id="stCounter">0 / 0</span>'
      +             '<span class="st-auto-status" id="stAutoStatus">Preview — ready to present</span>'
      +           '</div>'
      +           '<div class="st-progress" aria-hidden="true"><span class="st-progress-fill" id="stProgressFill"></span></div>'
      +         '</div>'
      +       '</section>'
      +       '<section class="st-slides-wrap" aria-label="All slides">'
      +         '<div class="st-sec-head"><h2>Slides</h2>'
      +           '<div class="st-sec-actions">'
      +             '<button type="button" class="st-ico-btn" id="stUndoBtn" data-st-act="undo" aria-label="Undo" title="Undo (Ctrl+Z)" disabled>' + IC.undo + '</button>'
      +             '<button type="button" class="st-ico-btn" id="stRedoBtn" data-st-act="redo" aria-label="Redo" title="Redo (Ctrl+Y)" disabled>' + IC.redo + '</button>'
      +           '</div>'
      +         '</div>'
      +         '<div id="stSlideSections"></div>'
      +       '</section>'
      +     '</main>'
      +   '</div>'
      +   '<div class="st-drawer-backdrop" id="stDrawerBackdrop" data-st-act="close-settings"></div>'
      +   '<aside class="st-drawer" id="stDrawer" aria-label="Slide style">'
      +     '<div class="st-drawer-head"><h2>Slide style</h2><button type="button" class="st-ico-btn" data-st-act="close-settings" aria-label="Close style">' + IC.close + '</button></div>'
      +     '<div class="st-drawer-body" id="stSettingsHost"></div>'
      +   '</aside>'
      +   '<div class="st-toast" id="stToast" role="status" aria-live="polite"></div>'
      +   '<div class="st-editor-backdrop" id="stEditorBackdrop" hidden></div>'
      +   '<div class="st-editor" id="stEditor" role="dialog" aria-modal="true" aria-labelledby="stEdHeading" hidden>'
      +     '<div class="st-editor-head"><h2 id="stEdHeading">Edit slide</h2><button type="button" class="st-ico-btn" data-st-act="close-editor" aria-label="Close editor">' + IC.close + '</button></div>'
      +     '<div class="st-editor-body">'
      +       '<div class="st-ed-preview"><div class="st-frame" id="stEdPreview"></div></div>'
      +       '<label class="st-field"><span>Slide type</span><select id="stEdType">'
      +         '<option value="title">Title slide</option>'
      +         '<option value="v">Verse</option>'
      +         '<option value="c">Chorus</option>'
      +         '<option value="b">Bridge</option>'
      +         '<option value="pc">Pre-Chorus</option>'
      +         '<option value="p">Reference</option>'
      +       '</select></label>'
      +       '<label class="st-field" id="stEdVerseRow"><span>Verse number</span><input type="number" id="stEdNum" min="1" max="99" step="1"></label>'
      +       '<label class="st-field" id="stEdLabelRow"><span>Label</span><input type="text" id="stEdLabel" maxlength="40" placeholder="Chorus"></label>'
      +       '<label class="st-field" id="stEdTitleRow"><span>Song name</span><input type="text" id="stEdTitleInput" maxlength="120"></label>'
      +       '<label class="st-field" id="stEdSubRow"><span>Songbook / number line</span><input type="text" id="stEdSubInput" maxlength="120"></label>'
      +       '<label class="st-field" id="stEdLinesRow"><span>Lyrics (one line per row)</span><textarea id="stEdLines" rows="7" spellcheck="true"></textarea></label>'
      +     '</div>'
      +     '<div class="st-editor-foot">'
      +       '<button type="button" class="st-btn danger" id="stEdDelete" data-st-act="editor-delete">Delete slide</button>'
      +       '<span class="st-spacer"></span>'
      +       '<button type="button" class="st-btn" data-st-act="close-editor">Cancel</button>'
      +       '<button type="button" class="st-btn primary" data-st-act="editor-save">Save slide</button>'
      +     '</div>'
      +   '</div>'
      + '</div>';

    el.eventName = document.getElementById('stEventName');
    el.pill = document.getElementById('stScreenPill');
    el.settingsBtn = document.getElementById('stSettingsBtn');
    el.startBtn = document.getElementById('stStartBtn');
    el.eventsPanel = document.getElementById('stEventsPanel');
    el.main = document.getElementById('stMain');
    el.curCard = document.querySelector('.st-preview-cur');
    el.curFrame = document.getElementById('stCurFrame');
    el.nextFrame = document.getElementById('stNextFrame');
    el.curTag = document.getElementById('stCurTag');
    el.nextTag = document.getElementById('stNextTag');
    el.curLabel = document.getElementById('stCurLabel');
    el.prev = document.getElementById('stPrev');
    el.next = document.getElementById('stNext');
    el.play = document.getElementById('stPlay');
    el.blank = document.getElementById('stBlank');
    el.counter = document.getElementById('stCounter');
    el.autoStatus = document.getElementById('stAutoStatus');
    el.progressFill = document.getElementById('stProgressFill');
    el.slideSections = document.getElementById('stSlideSections');
    el.drawer = document.getElementById('stDrawer');
    el.drawerBackdrop = document.getElementById('stDrawerBackdrop');
    el.settingsHost = document.getElementById('stSettingsHost');
    el.toast = document.getElementById('stToast');
    el.editor = document.getElementById('stEditor');
    el.editorBackdrop = document.getElementById('stEditorBackdrop');
    el.edPreview = document.getElementById('stEdPreview');
    el.edType = document.getElementById('stEdType');
    el.edVerseRow = document.getElementById('stEdVerseRow');
    el.edLabelRow = document.getElementById('stEdLabelRow');
    el.edTitleRow = document.getElementById('stEdTitleRow');
    el.edSubRow = document.getElementById('stEdSubRow');
    el.edLinesRow = document.getElementById('stEdLinesRow');
    el.edNum = document.getElementById('stEdNum');
    el.edLabel = document.getElementById('stEdLabel');
    el.edTitleInput = document.getElementById('stEdTitleInput');
    el.edSubInput = document.getElementById('stEdSubInput');
    el.edLines = document.getElementById('stEdLines');
    el.edDelete = document.getElementById('stEdDelete');
    el.edHeading = document.getElementById('stEdHeading');
    el.undoBtn = document.getElementById('stUndoBtn');
    el.redoBtn = document.getElementById('stRedoBtn');

    el.settingsHost.innerHTML = Core.settingsHTML(settings);
    Core.bindSettings(el.settingsHost, {
      onPatch: applySettingsPatch,
      onTheme: applyTheme,
      onReset: resetSettings,
    });

    // Delegated clicks inside the studio.
    root.addEventListener('click', function (e) {
      if (Date.now() < suppressClickUntil) { suppressClickUntil = 0; e.preventDefault(); e.stopPropagation(); return; }
      const t = e.target;
      if (!t || !t.closest) return;
      const actEl = t.closest('[data-st-act]');
      if (actEl) {
        if (el.editor.contains(actEl)) handleEditorAct(actEl);
        else handleAct(actEl);
        return;
      }
      const thumbBtn = t.closest('[data-st-slide]');
      if (thumbBtn) { selectSlide(thumbBtn.dataset.song, Number(thumbBtn.dataset.idx)); return; }
    });

    root.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (!el.editor.hidden) { e.preventDefault(); closeEditor(); return; }
      if (settingsOpen) { e.preventDefault(); closeSettings(); return; }
    });
    root.addEventListener('keydown', function (e) {
      const focusedSlide = e.target && e.target.closest ? e.target.closest('.st-thumb-main') : null;
      if (focusedSlide && (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
        const songUid = focusedSlide.dataset.song;
        const idx = Number(focusedSlide.dataset.idx);
        // Alt + arrow reorders the slide. Plain arrows move the selection.
        if (e.altKey) {
          const to = idx + ((e.key === 'ArrowLeft' || e.key === 'ArrowUp') ? -1 : 1);
          moveSlideTo(songUid, idx, to);
          focusDragHandle(songUid, to);
          return;
        }
        const song = findSong(songUid);
        if (!song) return;
        const step = slideArrowStep(focusedSlide, e.key);
        const to = idx + step;
        if (to < 0 || to >= song.slides.length) return;
        selectSlide(songUid, to);
        focusDragHandle(songUid, to);
        return;
      }
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const thumbBtn = e.target && e.target.closest ? e.target.closest('[data-st-slide]') : null;
      if (thumbBtn) {
        e.preventDefault();
        selectSlide(thumbBtn.dataset.song, Number(thumbBtn.dataset.idx));
      }
    });

    root.addEventListener('pointerdown', onThumbPointerDown);
    root.addEventListener('pointerdown', onSongPointerDown);
    window.addEventListener('pointermove', onThumbPointerMove);
    window.addEventListener('pointerup', onThumbPointerUp);
    window.addEventListener('pointercancel', onThumbPointerCancel);
    window.addEventListener('touchmove', onThumbTouchMove, { passive: false });
    window.addEventListener('pointermove', onSongPointerMove);
    window.addEventListener('pointerup', onSongPointerUp);
    window.addEventListener('pointercancel', onSongPointerCancel);
    window.addEventListener('touchmove', onSongTouchMove, { passive: false });
    root.addEventListener('contextmenu', function (e) {
      if (!e.target || !e.target.closest) return;
      if (e.target.closest('.st-thumb') && drag) e.preventDefault();
      if (e.target.closest('.st-song-row') && songDrag) e.preventDefault();
    });

    el.eventName.addEventListener('input', function () {
      event.name = el.eventName.value;
      saveEvent();
      if (!el.eventsPanel) return;
      const row = el.eventsPanel.querySelector('.st-ev[data-st-ev="' + event.id + '"]');
      const title = row && row.querySelector('.st-ev-head .st-song-title');
      if (title) title.textContent = event.name || 'Untitled event';
    });

    root.addEventListener('keydown', function (e) {
      const t = e.target;
      if (!t || !t.classList || !t.classList.contains('st-event-edit-input')) return;
      if (e.key === 'Enter') { e.preventDefault(); saveRenameEvent(t.dataset.eventEdit); }
      else if (e.key === 'Escape') { e.preventDefault(); cancelRenameEvent(); }
    });

    root.addEventListener('input', function (e) {
      if (!e.target || e.target.id !== 'stSearch') return;
      searchQuery = e.target.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(renderSearchResults, 100);
    });

    // Editor fields update the small preview live.
    [el.edType, el.edNum, el.edLabel, el.edTitleInput, el.edSubInput, el.edLines].forEach(function (input) {
      input.addEventListener('input', onEditorFieldChange);
      input.addEventListener('change', onEditorFieldChange);
    });

    built = true;
    buildDownloadDialog();
  }

  function showToast(msg) {
    if (!el.toast) return;
    el.toast.textContent = msg;
    el.toast.classList.add('show');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(function () { el.toast.classList.remove('show'); }, 2600);
  }

  // ─── Sidebar: events (collapsible) + songs + inline search ───
  function liveSongUidNow() {
    if (!isOurLive() || !live || !live.slides || !live.slides.length) return null;
    const slide = live.slides[live.index];
    return slide && slide.songUid ? slide.songUid : null;
  }

  function songNumberOf(song) {
    if (!song) return '';
    if (song.number != null && String(song.number).trim() !== '') return String(song.number).trim();
    const entry = typeof SONG_BY_ID !== 'undefined' && song.songId ? SONG_BY_ID[song.songId] : null;
    return entry && entry.song && entry.song.number != null ? String(entry.song.number).trim() : '';
  }

  function renderEventsPanel() {
    if (!el.eventsPanel) return;
    if (editingEventId && !store.events.some(function (e) { return e.id === editingEventId; })) editingEventId = null;
    if (addPanelEventId && !store.events.some(function (e) { return e.id === addPanelEventId; })) addPanelEventId = null;
    const liveSongUid = liveSongUidNow();
    let html = '<button type="button" class="st-btn primary st-event-add" data-st-act="event-new">' + IC.plus + '<span>New event</span></button>'
      + '<div class="st-event-list" id="stEventList">';
    html += store.events.map(function (ev) {
      const on = ev.id === event.id;
      const open = expandedEvents.has(ev.id);
      const n = ev.songs.length;
      let head;
      if (ev.id === editingEventId) {
        head = '<div class="st-ev-edit">'
          + '<input type="text" class="st-event-edit-input" data-event-edit="' + esc(ev.id) + '" maxlength="' + MAX_EVENT_NAME + '" value="' + esc(ev.name) + '" aria-label="Event name" placeholder="Event name">'
          + '<button type="button" class="st-btn st-btn-sm primary" data-st-act="event-rename-save" data-event="' + esc(ev.id) + '">Save</button>'
          + '<button type="button" class="st-ico-btn" data-st-act="event-rename-cancel" aria-label="Cancel rename" title="Cancel">' + IC.close + '</button>'
          + '</div>';
      } else {
        head = '<div class="st-ev-head">'
          + '<button type="button" class="st-ev-toggle" data-st-act="event-toggle" data-event="' + esc(ev.id) + '" aria-expanded="' + (open ? 'true' : 'false') + '" title="' + (open ? 'Collapse event' : 'Open event') + '">'
          + '<span class="st-ev-chev" aria-hidden="true">' + IC.chev + '</span>'
          + '<span class="st-ev-dot" aria-hidden="true"></span>'
          + '<span class="st-song-copy"><span class="st-song-title">' + esc(ev.name || 'Untitled event') + '</span>'
          + '<span class="st-song-meta">' + n + ' song' + (n === 1 ? '' : 's') + '</span></span>'
          + '</button>'
          + '<button type="button" class="st-ico-btn" data-st-act="event-rename" data-event="' + esc(ev.id) + '" aria-label="Rename ' + esc(ev.name || 'event') + '" title="Rename event">' + IC.pen + '</button>'
          + '<button type="button" class="st-ico-btn danger" data-st-act="event-delete" data-event="' + esc(ev.id) + '" aria-label="Delete ' + esc(ev.name || 'event') + '" title="Delete event">' + IC.trash + '</button>'
          + '</div>';
      }
      let body = '';
      if (open) {
        if (!n) body += '<div class="st-ev-empty">No songs in this event yet.</div>';
        body += ev.songs.map(function (song, i) {
          const selectedSong = ev.id === event.id && song.uid === activeSongUid;
          const playing = !!liveSongUid && song.uid === liveSongUid;
          const count = song.slides.length;
          const num = songNumberOf(song);
          return '<div class="st-song-row' + (selectedSong ? ' active' : '') + (playing ? ' is-live' : '') + '" data-st-song-row="' + esc(song.uid) + '">'
            + '<button type="button" class="st-song-main" data-st-act="select-song" data-event="' + esc(ev.id) + '" data-song="' + esc(song.uid) + '" title="Show this song\'s slides">'
            + '<span class="st-song-num' + (num ? ' is-song-no' : '') + '">' + esc(num || String(i + 1)) + '</span>'
            + '<span class="st-song-copy"><span class="st-song-title">' + esc(song.title) + '</span>'
            + '<span class="st-song-meta">' + count + ' slide' + (count === 1 ? '' : 's') + (song.bookLabel ? ' · ' + esc(song.bookLabel) : '') + '</span></span>'
            + '</button>'
            + '</div>';
        }).join('');
        if (addPanelEventId === ev.id) {
          body += '<div class="st-add-box">'
            + '<div class="st-add-head"><span>Add songs to this event</span><button type="button" class="st-ico-btn" data-st-act="event-add-close" aria-label="Close song search" title="Close">' + IC.close + '</button></div>'
            + '<div class="st-search-wrap"><input type="search" id="stSearch" class="st-search" placeholder="Search title, number, lyrics…" autocomplete="off" aria-label="Search songs to add" value="' + esc(searchQuery) + '"></div>'
            + '<div class="st-search-meta" id="stSearchMeta"></div>'
            + '<div class="st-results" id="stResults"></div>'
            + '</div>';
        } else {
          body += '<button type="button" class="st-btn st-ev-add-toggle" data-st-act="event-add-toggle" data-event="' + esc(ev.id) + '">' + IC.plus + '<span>Add songs</span></button>';
        }
      }
      return '<section class="st-ev' + (on ? ' active' : '') + (open ? ' open' : '') + '" data-st-ev="' + esc(ev.id) + '">'
        + head + (open ? '<div class="st-ev-body">' + body + '</div>' : '') + '</section>';
    }).join('');
    html += '</div>';
    el.eventsPanel.innerHTML = html;
    if (addPanelEventId) renderSearchResults();
  }

  function focusRenameInput() {
    setTimeout(function () {
      const input = el.eventsPanel && el.eventsPanel.querySelector('.st-event-edit-input');
      if (!input) return;
      try { input.focus(); input.select(); } catch (e) {}
    }, 30);
  }

  function focusSearchInput() {
    setTimeout(function () {
      const input = el.eventsPanel && el.eventsPanel.querySelector('#stSearch');
      if (!input) return;
      try { input.focus(); } catch (e) {}
    }, 30);
  }

  function toggleEvent(id) {
    const ev = store.events.find(function (e) { return e.id === id; });
    if (!ev) return;
    if (expandedEvents.has(id)) {
      expandedEvents.delete(id);
      if (addPanelEventId === id) addPanelEventId = null;
      renderAll();
      return;
    }
    expandedEvents.add(id);
    if (ev.id !== event.id) {
      editingEventId = null;
      store.activeId = ev.id;
      event = ev;
      activeSongUid = event.songs[0] ? event.songs[0].uid : null;
      selected = null;
      clearHistory();
      saveEvent();
      syncLiveDeck();
    }
    renderAll();
    setTimeout(function () {
      const row = el.eventsPanel && el.eventsPanel.querySelector('.st-ev[data-st-ev="' + id + '"]');
      if (row && row.scrollIntoView) { try { row.scrollIntoView({ block: 'nearest' }); } catch (e) {} }
    }, 20);
  }

  function addEvent() {
    if (store.events.length >= MAX_EVENTS) { showToast('You can keep up to ' + MAX_EVENTS + ' events.'); return; }
    const ev = { id: uid(), name: 'New event', songs: [] };
    store.events.push(ev);
    store.activeId = ev.id;
    event = ev;
    activeSongUid = null;
    selected = null;
    editingEventId = ev.id;
    addPanelEventId = null;
    expandedEvents.add(ev.id);
    clearHistory();
    saveEvent();
    syncLiveDeck();
    renderAll();
    focusRenameInput();
  }

  function startRenameEvent(id) {
    if (!store.events.some(function (e) { return e.id === id; })) return;
    editingEventId = id;
    renderAll();
    focusRenameInput();
  }

  function cancelRenameEvent() {
    editingEventId = null;
    renderAll();
  }

  function saveRenameEvent(id) {
    const ev = store.events.find(function (e) { return e.id === id; });
    const input = el.eventsPanel && el.eventsPanel.querySelector('.st-event-edit-input');
    editingEventId = null;
    if (!ev) { renderAll(); return; }
    const name = String(input ? input.value : '').trim().slice(0, MAX_EVENT_NAME);
    if (name && name !== ev.name) {
      ev.name = name;
      saveEvent();
    }
    renderAll();
  }

  function deleteEvent(id) {
    const idx0 = store.events.findIndex(function (e) { return e.id === id; });
    if (idx0 < 0) return;
    const ev = store.events[idx0];
    const count = ev.songs.length;
    const msg = 'Delete the event “' + (ev.name || 'Untitled event') + '”'
      + (count ? ' and its ' + count + ' song' + (count === 1 ? '' : 's') : '') + '? This cannot be undone.';
    const run = function () {
      const idx = store.events.findIndex(function (e) { return e.id === id; });
      if (idx < 0) return;
      const removed = store.events[idx];
      store.events.splice(idx, 1);
      if (!store.events.length) store.events.push({ id: uid(), name: 'New event', songs: [] });
      expandedEvents.delete(id);
      if (addPanelEventId === id) addPanelEventId = null;
      if (removed.id === event.id) {
        store.activeId = store.events[Math.min(idx, store.events.length - 1)].id;
        event = activeEvent();
        activeSongUid = event.songs[0] ? event.songs[0].uid : null;
        selected = null;
        expandedEvents.add(event.id);
      }
      editingEventId = null;
      clearHistory();
      saveEvent();
      syncLiveDeck();
      renderAll();
      showToast('Deleted “' + (removed.name || 'event') + '”');
    };
    if (typeof window.confirmDangerous === 'function') window.confirmDangerous(msg, 'Delete', run);
    else run();
  }

  function songSearchResults() {
    if (typeof SONGS === 'undefined' || !SONGS) return [];
    const keys = (typeof enabledBookKeys === 'function' ? enabledBookKeys() : Object.keys(SONGS)).filter(function (k) {
      return SONGS[k] && Array.isArray(SONGS[k].songs);
    });
    const raw = String(searchQuery || '').trim();
    const norm = typeof normText === 'function' ? normText : function (s) { return String(s || '').toLowerCase(); };
    const nq = norm(raw);
    const out = [];
    const lyricHits = [];
    for (let pass = 0; pass < 2; pass++) {
      for (let ki = 0; ki < keys.length; ki++) {
        const k = keys[ki];
        const list = SONGS[k].songs;
        for (let i = 0; i < list.length; i++) {
          const s = list[i];
          if (!nq) continue;
          const hay = s._l != null ? s._l : norm((s.title || '') + ' ' + (s.author || '') + ' ' + (s.key || '') + ' ' + (s.number || ''));
          const inMeta = hay.indexOf(nq) >= 0;
          if (pass === 0) {
            if (inMeta) {
              out.push({ song: s, key: k });
              if (out.length >= 40) return out;
            }
          } else if (!inMeta && s._ll && s._ll.length && s._ll.some(function (t) { return t.indexOf(nq) >= 0; })) {
            lyricHits.push({ song: s, key: k });
            if (out.length + lyricHits.length >= 40) break;
          }
        }
        if (pass === 1 && out.length + lyricHits.length >= 40) break;
      }
    }
    return out.concat(lyricHits).slice(0, 40);
  }

  function renderSearchResults() {
    if (!el.eventsPanel || !addPanelEventId) return;
    const target = store.events.find(function (e) { return e.id === addPanelEventId; });
    if (!target) return;
    const meta = el.eventsPanel.querySelector('#stSearchMeta');
    const resultsEl = el.eventsPanel.querySelector('#stResults');
    if (!meta || !resultsEl) return;
    if (typeof songsReady !== 'undefined' && !songsReady) {
      meta.textContent = 'Loading songs…';
      resultsEl.innerHTML = '';
      return;
    }
    const q = String(searchQuery || '').trim();
    if (!q) {
      meta.textContent = '';
      resultsEl.innerHTML = '<div class="st-empty"><strong>Find songs to add</strong><span>Type a song title, number or a lyric line. Tap Add to put the song in this event.</span></div>';
      return;
    }
    const results = songSearchResults();
    meta.textContent = results.length ? (results.length === 40 ? 'First 40 matches' : results.length + ' match' + (results.length === 1 ? '' : 'es')) : 'No matches';
    if (!results.length) {
      resultsEl.innerHTML = '<div class="st-empty"><strong>No songs found</strong><span>Try a different word, song number or title.</span></div>';
      return;
    }
    resultsEl.innerHTML = results.map(function (r) {
      const s = r.song;
      const book = typeof bookName === 'function' ? bookName(r.key) : r.key;
      const added = target.songs.some(function (x) { return x.songId === s.id; });
      return '<div class="st-result">'
        + '<div class="st-result-copy"><span class="st-result-title">' + esc(s.title || 'Untitled') + '</span>'
        + '<span class="st-result-meta">' + (s.number ? 'No. ' + esc(s.number) + ' · ' : '') + esc(book) + (added ? ' · In event' : '') + '</span></div>'
        + '<button type="button" class="st-add-btn" data-st-act="add-song" data-song-id="' + esc(s.id) + '" data-event="' + esc(target.id) + '"' + (added ? ' disabled' : '') + '>' + (added ? 'Added' : '+ Add') + '</button>'
        + '</div>';
    }).join('');
  }

  function makeSongItem(song, bookLabel) {
    if (!song) return null;
    const book = String(bookLabel || '').trim();
    let slides = [];
    try { slides = Core.buildSlides(song, book); } catch (e) { slides = []; }
    slides = slides.map(function (s) {
      const copy = normalizeSlide(s);
      copy.uid = uid();
      return copy;
    });
    if (!slides.length) return null;
    return {
      uid: uid(),
      songId: String(song.id || ''),
      title: song.title || 'Untitled',
      bookLabel: book,
      number: song.number != null ? String(song.number) : '',
      slides: slides,
    };
  }

  function addSongById(songId, eventId) {
    if (typeof SONG_BY_ID === 'undefined') return;
    const entry = SONG_BY_ID[songId];
    if (!entry) return;
    const target = (eventId && store.events.find(function (e) { return e.id === eventId; })) || event;
    const song = entry.song;
    const bookLabel = (typeof bookName === 'function' ? bookName(entry.key) : entry.catName) || '';
    const item = makeSongItem(song, bookLabel);
    if (!item) { showToast('This song has no lyrics to show.'); return; }
    if (target.id !== event.id) {
      store.activeId = target.id;
      event = target;
      activeSongUid = target.songs[0] ? target.songs[0].uid : null;
      selected = null;
      expandedEvents.add(target.id);
      clearHistory();
    }
    pushUndo('Add song “' + item.title + '”');
    target.songs.push(item);
    expandedEvents.add(target.id);
    activeSongUid = item.uid;
    selected = { songUid: item.uid, idx: 0 };
    saveEvent();
    syncLiveDeck();
    renderAll();
    showToast('Added “' + item.title + '”');
    setTimeout(scrollSlidesTop, 40);
    focusSearchInput();
  }

  function selectSong(eventId, songUid) {
    const ev = (eventId && store.events.find(function (e) { return e.id === eventId; })) || event;
    const song = ev.songs.find(function (s) { return s.uid === songUid; });
    if (!song) return;
    if (ev.id !== event.id) {
      store.activeId = ev.id;
      event = ev;
      clearHistory();
      saveEvent();
      syncLiveDeck();
    }
    activeSongUid = songUid;
    selected = { songUid: songUid, idx: 0 };
    renderAll();
    scrollSlidesTop();
    setTimeout(function () {
      const btn = el.eventsPanel && el.eventsPanel.querySelector('.st-song-row.active .st-song-main');
      if (btn) { try { btn.focus({ preventScroll: true }); } catch (e) {} }
    }, 20);
  }

  function selectSlide(songUid, idx) {
    const song = findSong(songUid);
    if (!song || !song.slides[idx]) return;
    selected = { songUid: songUid, idx: idx };
    activeSongUid = songUid;
    if (isOurLive()) {
      const flat = flatIndexFor(songUid, idx);
      if (flat >= 0) send({ cmd: 'goto', index: flat });
    }
    renderPreviews();
    updateThumbStates();
  }

  function scrollSlidesTop() {
    if (el.slideSections) el.slideSections.scrollTop = 0;
  }

  // ─── Slide sections (only the selected song) ───
  function renderSections() {
    if (!el.slideSections) return;
    if (!event.songs.length) {
      el.slideSections.innerHTML = '<div class="st-empty st-empty-wide"><strong>Your event is empty</strong><span>Add songs from the left. Each song becomes a set of slides you can preview, drag to reorder and edit before you present.</span>'
        + '<button type="button" class="st-btn primary" data-st-act="event-add-toggle" data-event="' + esc(event.id) + '">Add songs</button></div>';
      return;
    }
    let song = findSong(activeSongUid);
    if (!song) { song = event.songs[0]; activeSongUid = song.uid; }
    const si = findSongIndex(song.uid);
    const count = song.slides.length;
    const num = songNumberOf(song);
    const offset = flatIndexFor(song.uid, 0);
    let html = '<section class="st-song-sec" data-st-sec="' + esc(song.uid) + '">'
      + '<header class="st-song-head">'
      + '<div class="st-song-head-copy"><span class="st-song-head-num">' + (si + 1) + '</span><div class="st-song-head-text">'
      + '<h3>' + esc(song.title) + '</h3>'
      + '<span>' + (num ? 'No. ' + esc(num) + ' · ' : '') + count + ' slide' + (count === 1 ? '' : 's') + (song.bookLabel ? ' · ' + esc(song.bookLabel) : '') + '</span>'
      + '</div></div>'
      + '<div class="st-song-head-acts">'
      + '<button type="button" class="st-ico-btn" data-st-act="song-up" data-song="' + esc(song.uid) + '" aria-label="Move song up" title="Move song up"' + (si === 0 ? ' disabled' : '') + '>↑</button>'
      + '<button type="button" class="st-ico-btn" data-st-act="song-down" data-song="' + esc(song.uid) + '" aria-label="Move song down" title="Move song down"' + (si === event.songs.length - 1 ? ' disabled' : '') + '>↓</button>'
      + '<button type="button" class="st-btn st-btn-sm" data-st-act="add-slide" data-song="' + esc(song.uid) + '">' + IC.plus + '<span>Slide</span></button>'
      + '</div></header>'
      + '<div class="st-thumbs">';
    song.slides.forEach(function (slide, idx) {
      const flat = offset + idx;
      html += '<div class="st-thumb" data-song="' + esc(song.uid) + '" data-idx="' + idx + '">'
        + '<button type="button" class="st-thumb-main" data-st-slide data-song="' + esc(song.uid) + '" data-idx="' + idx + '" data-flat="' + flat + '" title="' + (isOurLive() ? 'Click to show this slide live' : 'Click to preview this slide') + '">'
        + '<span class="st-thumb-frame" data-song="' + esc(song.uid) + '" data-idx="' + idx + '">' + Core.slideHTML(slide) + '</span>'
        + '</button>'
        + '<div class="st-thumb-meta"><span class="st-thumb-num">' + (idx + 1) + '</span><span class="st-thumb-label">' + esc(tagFor(slide)) + '</span></div>'
        + '<div class="st-thumb-acts">'
        + '<button type="button" class="st-ico-btn" data-st-act="slide-edit" data-song="' + esc(song.uid) + '" data-idx="' + idx + '" aria-label="Edit slide" title="Edit slide">' + IC.pen + '</button>'
        + '</div></div>';
    });
    html += '</div></section>';
    el.slideSections.innerHTML = html;
    fitThumbs();
    updateThumbStates();
  }

  function fitThumbs() {
    if (!el.slideSections) return;
    const frames = el.slideSections.querySelectorAll('.st-thumb-frame');
    if (!frames.length) return;
    // Read all sizes first so the browser lays out the thumbnails only once.
    const boxes = new Array(frames.length);
    for (let i = 0; i < frames.length; i++) {
      boxes[i] = { w: frames[i].clientWidth, h: frames[i].clientHeight };
    }
    for (let i = 0; i < frames.length; i++) {
      const frame = frames[i];
      Core.applySlideVars(frame, settings);
      const song = findSong(frame.dataset.song);
      const slide = song && song.slides[Number(frame.dataset.idx)];
      if (!slide) continue;
      const sEl = frame.querySelector('.pres-slide');
      if (sEl) {
        const fit = Core.fitFactor(slide, settings, boxes[i]);
        sEl.style.setProperty('--pres-fit', String(fit));
      }
    }
  }

  function updateThumbStates() {
    if (!el.slideSections) return;
    const ourLive = isOurLive();
    const liveSlide = ourLive && live.slides && live.slides.length ? live.slides[live.index] : null;
    const liveSongUid = liveSlide && liveSlide.songUid ? liveSlide.songUid : null;
    el.slideSections.querySelectorAll('.st-thumb').forEach(function (thumb) {
      const main = thumb.querySelector('.st-thumb-main');
      if (!main) return;
      const isSel = !!selected && main.dataset.song === selected.songUid && Number(main.dataset.idx) === selected.idx;
      const isLiveThumb = ourLive && Number(main.dataset.flat) === live.index;
      thumb.classList.toggle('selected', isSel);
      thumb.classList.toggle('live', isLiveThumb);
      main.setAttribute('aria-current', isLiveThumb ? 'true' : (isSel ? 'true' : 'false'));
      main.title = ourLive ? 'Click to show this slide live' : 'Click to preview this slide';
    });
    if (el.eventsPanel) {
      el.eventsPanel.querySelectorAll('.st-song-row').forEach(function (row) {
        row.classList.toggle('is-live', !!liveSongUid && row.dataset.stSongRow === liveSongUid);
      });
    }
  }

  // ─── Previews + live bar ───
  function renderFrame(frame, slide, emptyText) {
    if (!frame) return;
    Core.applySlideVars(frame, settings);
    if (!slide) {
      frame.classList.add('st-frame-empty');
      frame.innerHTML = '<div class="st-frame-empty-text">' + esc(emptyText || '') + '</div>';
      return;
    }
    frame.classList.remove('st-frame-empty');
    frame.innerHTML = Core.slideHTML(slide);
    const sEl = frame.querySelector('.pres-slide');
    if (sEl) {
      const fit = Core.fitFactor(slide, settings, { w: frame.clientWidth, h: frame.clientHeight });
      sEl.style.setProperty('--pres-fit', String(fit));
    }
  }

  function previewPair() {
    if (isLive() && live.slides && live.slides.length) {
      const cur = live.slides[live.index] || null;
      const next = live.slides[live.index + 1] || null;
      return { cur: cur, next: next, live: true };
    }
    const deck = buildLiveDeck();
    let flat = -1;
    if (selected) flat = flatIndexFor(selected.songUid, selected.idx);
    if (flat < 0 && activeSongUid) flat = flatIndexFor(activeSongUid, 0);
    if (flat < 0) flat = 0;
    return { cur: deck[flat] || null, next: deck[flat + 1] || null, live: false, flat: flat, total: deck.length };
  }

  function renderPreviews() {
    if (!el.curFrame) return;
    const pair = previewPair();
    const blanked = !!pair.live && !!live.blackout;
    if (el.curCard) {
      el.curCard.classList.toggle('is-live', !!pair.live);
      el.curCard.classList.toggle('is-blank', blanked);
    }
    el.curFrame.dataset.blank = blanked ? 'Screen is blank' : '';
    if (pair.live) {
      const curSong = pair.cur && pair.cur.songTitle ? pair.cur.songTitle : '';
      const nextSong = pair.next && pair.next.songTitle ? pair.next.songTitle : '';
      el.curLabel.textContent = blanked ? 'Screen blank' : 'Live slide';
      el.curTag.textContent = (curSong ? curSong + ' · ' : '') + tagFor(pair.cur) + (live.external ? ' · second screen' : '');
      el.nextTag.textContent = pair.next ? (nextSong && nextSong !== curSong ? nextSong + ' · ' : '') + tagFor(pair.next) : 'End of show';
      renderFrame(el.curFrame, pair.cur, 'Waiting for slide…');
      renderFrame(el.nextFrame, pair.next, 'End of show');
    } else {
      el.curLabel.textContent = 'Preview';
      el.curTag.textContent = pair.cur ? tagFor(pair.cur) : '';
      el.nextTag.textContent = pair.next ? tagFor(pair.next) : (pair.cur ? 'End of event' : '');
      renderFrame(el.curFrame, pair.cur, event.songs.length ? 'Select a slide to preview' : 'Add a song to start');
      renderFrame(el.nextFrame, pair.next, '');
    }
    updateLiveBar();
  }

  function updateLiveBar() {
    if (!el.counter) return;
    const on = isLive();
    const ls = on ? live.settings : settings;
    el.prev.disabled = !on || live.index <= 0;
    el.next.disabled = !on || (live.index >= live.total - 1 && !(ls && ls.loop));
    el.play.disabled = !on || live.total <= 1;
    el.blank.disabled = !on;
    const autoOn = on && !!(ls && ls.autoAdvance) && !!live.playing;
    el.play.textContent = autoOn ? 'Pause auto' : 'Start auto';
    el.play.classList.toggle('active', autoOn);
    el.blank.classList.toggle('active', on && !!live.blackout);
    el.blank.textContent = on && live.blackout ? 'Unblank' : 'Blank';

    if (on) {
      el.counter.textContent = (live.index + 1) + ' / ' + live.total;
    } else {
      const pair = previewPair();
      el.counter.textContent = (pair.total ? (pair.flat + 1) : 0) + ' / ' + (pair.total || 0);
    }
    let status;
    if (!on) status = event.songs.length ? 'Preview — ready to present' : 'Add a song to begin';
    else if (!ls || !ls.autoAdvance) status = 'Auto-advance off';
    else if (live.blackout) status = 'Blank screen';
    else if (live.playing) {
      const rem = liveTick ? Math.max(0, liveTick.remainingMs) : Math.max(0, ls.interval * 1000);
      status = 'Next in ' + Math.max(0, Math.ceil(rem / 1000)) + 's';
    } else status = (live.index >= live.total - 1 && !(ls && ls.loop)) ? 'End of show' : 'Paused';
    el.autoStatus.textContent = status;
    el.autoStatus.classList.toggle('is-paused', !on || !live.playing);
    const prog = on && liveTick ? liveTick.progress : 0;
    el.progressFill.style.transform = 'scaleX(' + Math.max(0, Math.min(1, Number(prog) || 0)) + ')';
  }

  function updateHeader() {
    if (!el.startBtn) return;
    const ourLive = isOurLive();
    if (ourLive) {
      el.startBtn.textContent = 'End show';
      el.startBtn.classList.remove('primary');
      el.startBtn.classList.add('danger');
    } else {
      el.startBtn.textContent = 'Start show';
      el.startBtn.classList.remove('danger');
      el.startBtn.classList.add('primary');
    }
    el.startBtn.disabled = !event.songs.length && !ourLive;

    let pill, cls;
    if (live && live.external) { pill = 'Projector: second screen'; cls = 'live ext'; }
    else if (ourLive) { pill = 'Live on this screen'; cls = 'live'; }
    else if (live) { pill = 'Show running'; cls = 'live'; }
    else if (window.screen && window.screen.isExtended) { pill = 'Second screen detected'; cls = 'ext'; }
    else { pill = '1 screen'; cls = ''; }
    el.pill.textContent = pill;
    el.pill.className = 'st-pill' + (cls ? ' ' + cls : '');
    el.pill.title = live && live.external ? 'Slides are sent to the projector on the second screen. This screen keeps the presenter view.' : 'The show goes to a second screen when the browser allows it.';
  }

  function renderAll() {
    if (!built) return;
    ensureSelection();
    if (document.activeElement !== el.eventName && el.eventName.value !== event.name) el.eventName.value = event.name;
    renderEventsPanel();
    renderSections();
    renderPreviews();
    updateHeader();
    updateUndoButtons();
    if (settingsOpen) Core.applySettingsForm(el.settingsHost, settings);
  }

  // The projector overlay fills the whole app window, so Studio's own UI is not
  // visible while it is the fullscreen output. Skip its preview work then.
  function studioCoveredByShow() {
    const ov = document.getElementById('presentation');
    return !!(ov && ov.classList.contains('external-fs'));
  }

  // ─── Live state from the presentation bus ───
  function onBusMessage(msg) {
    if (!msg) return;
    if (msg.type === 'toast') {
      if (fromThisWindow(msg) && typeof msg.text === 'string') showToast(msg.text);
      return;
    }
    if (msg.type !== 'state' && msg.type !== 'tick' && msg.type !== 'ended' && msg.type !== 'inactive') return;
    if (!fromThisWindow(msg)) return;
    if (msg.type === 'state' && msg.state) {
      const prev = live;
      const prevTick = liveTick;
      live = msg.state;
      const sameSlide = prev && prev.index === live.index && prev.playing === live.playing && !!live.blackout === !!prev.blackout && prev.settings && live.settings && prev.settings.interval === live.settings.interval;
      if (!sameSlide) liveTick = null;
      else liveTick = prevTick;
      if (isOurLive() && live.settings) {
        const clean = Core.sanitize(live.settings);
        if (JSON.stringify(clean) !== JSON.stringify(settings)) {
          settings = clean;
          if (settingsOpen) Core.applySettingsForm(el.settingsHost, settings);
          fitThumbs();
        }
      }
      // Keep the selected thumb on the live slide when the presenters moves
      // through the song that is already on screen. Browsing another song keeps its own selection.
      const curSlide = live.slides && live.slides.length ? live.slides[live.index] : null;
      if (curSlide && selected && curSlide.songUid === selected.songUid && selected.idx !== curSlide.songSlideIndex) {
        selected = { songUid: curSlide.songUid, idx: curSlide.songSlideIndex };
      }
      if (!built) return;
      if (studioCoveredByShow() || studioRenderTimer) return;
      renderPreviews();
      updateHeader();
      updateThumbStates();
    } else if (msg.type === 'tick') {
      liveTick = msg;
      if (built && isLive() && !studioCoveredByShow() && !studioRenderTimer) updateLiveBar();
    } else if (msg.type === 'ended' || msg.type === 'inactive') {
      live = null;
      liveTick = null;
      if (!built) return;
      if (deferredStudioRender || studioRenderTimer) {
        deferredStudioRender = false;
        if (studioRenderTimer) { clearTimeout(studioRenderTimer); studioRenderTimer = null; }
        renderAll();
      } else {
        renderPreviews();
        updateHeader();
        updateThumbStates();
      }
    }
  }

  function send(cmd) {
    if (bus) bus.post(Object.assign({ type: 'cmd' }, cmd));
  }

  // ─── Actions ───
  function handleAct(actEl) {
    const act = actEl.dataset.stAct;
    const songUid = actEl.dataset.song;
    const idx = Number(actEl.dataset.idx);
    switch (act) {
      case 'back':
        closeSettings();
        closeEditor();
        if (history.state && history.state.view === 'studio') history.back();
        else if (typeof window.goHome === 'function') window.goHome();
        break;
      case 'settings': openSettings(); break;
      case 'close-settings': closeSettings(); break;
      case 'download': openDownload(); break;
      case 'start':
        if (isOurLive()) endShow(); else startShow();
        break;
      case 'event-new': addEvent(); break;
      case 'event-toggle': toggleEvent(actEl.dataset.event); break;
      case 'event-rename': startRenameEvent(actEl.dataset.event); break;
      case 'event-rename-save': saveRenameEvent(actEl.dataset.event); break;
      case 'event-rename-cancel': cancelRenameEvent(); break;
      case 'event-delete': deleteEvent(actEl.dataset.event); break;
      case 'event-add-toggle':
        if (actEl.dataset.event) {
          expandedEvents.add(actEl.dataset.event);
          addPanelEventId = actEl.dataset.event;
          renderAll();
          focusSearchInput();
        }
        break;
      case 'event-add-close': addPanelEventId = null; renderAll(); break;
      case 'song-up': moveSong(songUid, -1); break;
      case 'song-down': moveSong(songUid, 1); break;
      case 'song-remove': removeSong(songUid, actEl.dataset.event); break;
      case 'add-slide': openEditor(songUid, -1); break;
      case 'slide-edit': openEditor(songUid, idx); break;
      case 'slide-remove': removeSlide(songUid, idx); break;
      case 'undo': undoSlideChange(); break;
      case 'redo': redoSlideChange(); break;
      case 'select-song': selectSong(actEl.dataset.event, songUid); break;
      case 'add-song': addSongById(actEl.dataset.songId, actEl.dataset.event); break;
      case 'live-prev': send({ cmd: 'prev' }); break;
      case 'live-next': send({ cmd: 'next' }); break;
      case 'live-toggle': send({ cmd: 'togglePlay' }); break;
      case 'live-blank': send({ cmd: 'toggleBlackout' }); break;
    }
  }

  function scheduleStudioRenderAfterStart() {
    if (studioRenderTimer) { clearTimeout(studioRenderTimer); studioRenderTimer = null; }
    deferredStudioRender = false;
    studioRenderTimer = setTimeout(function () {
      studioRenderTimer = null;
      // If the projector overlay covers Studio, skip the heavy render until
      // the show ends; Studio is not visible while the slides are on screen.
      if (studioCoveredByShow()) { deferredStudioRender = true; return; }
      renderAll();
    }, 80);
  }

  // From a song page: add the song to the active event when it is not there
  // yet, open Slide Studio, and start its show at this song.
  function presentSong(song, bookLabel) {
    if (!song || isNative()) return false;
    const book = String(bookLabel || song.catName || '').trim();
    let item = song.id ? event.songs.find(function (s) { return s.songId === String(song.id); }) : null;
    if (!item) {
      item = makeSongItem(song, book);
      if (!item) { showToast('This song has no lyrics to show.'); return true; }
      event.songs.push(item);
    }
    expandedEvents.add(event.id);
    activeSongUid = item.uid;
    selected = { songUid: item.uid, idx: 0 };
    saveEvent();
    if (!built) { open(); startShow(); return true; }
    // Open Studio and start the show first. Studio's slide list and previews
    // render after, so the first slide appears without waiting for them.
    showStudioView();
    scheduleStudioRenderAfterStart();
    startShow();
    return true;
  }

  function startShow() {
    if (!event.songs.length) { showToast('Add a song first.'); return; }
    if (!window.LabuPresent || typeof window.LabuPresent.startDeck !== 'function') {
      showToast('Presentation is not available on this device.');
      return;
    }
    const deck = buildLiveDeck();
    if (!deck.length) { showToast('Add a slide first.'); return; }
    ensureSelection();
    let start = 0;
    if (selected) {
      const f = flatIndexFor(selected.songUid, selected.idx);
      if (f >= 0) start = f;
    }
    const songs = event.songs.length;
    scrollSlidesTop();
    window.LabuPresent.startDeck(deck, {
      title: (event.name || 'Slide Studio').trim() || 'Slide Studio',
      subtitle: songs + ' song' + (songs === 1 ? '' : 's') + ' · ' + deck.length + ' slide' + (deck.length === 1 ? '' : 's'),
      host: 'studio',
      songId: 'studio',
      index: start,
    });
  }

  function endShow() {
    if (window.LabuPresent && typeof window.LabuPresent.end === 'function') window.LabuPresent.end();
  }

  function moveSong(songUid, dir) {
    const i = findSongIndex(songUid);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= event.songs.length) return;
    pushUndo('Move song “' + (event.songs[i].title || 'song') + '”');
    const tmp = event.songs[i];
    event.songs[i] = event.songs[j];
    event.songs[j] = tmp;
    saveEvent();
    syncLiveDeck();
    renderAll();
  }

  function moveSongTo(eventId, songUid, to) {
    const ev = store.events.find(function (e) { return e.id === eventId; });
    if (!ev) return;
    const from = ev.songs.findIndex(function (s) { return s.uid === songUid; });
    if (from < 0) return;
    to = Math.max(0, Math.min(ev.songs.length - 1, to));
    if (to === from) return;
    if (ev.id === event.id) pushUndo('Move song “' + (ev.songs[from].title || 'song') + '”');
    else clearHistory();
    const item = ev.songs.splice(from, 1)[0];
    ev.songs.splice(to, 0, item);
    saveEvent();
    if (ev.id === event.id) syncLiveDeck();
    renderAll();
  }

  function removeSong(songUid, eventId) {
    const ev = (eventId && store.events.find(function (e) { return e.id === eventId; })) || event;
    const i = ev.songs.findIndex(function (s) { return s.uid === songUid; });
    if (i < 0) return;
    const name = ev.songs[i].title;
    if (ev.id === event.id) pushUndo('Remove song “' + name + '”');
    else clearHistory();
    ev.songs.splice(i, 1);
    if (ev.id === event.id) {
      if (activeSongUid === songUid) activeSongUid = ev.songs[i] ? ev.songs[i].uid : (ev.songs[0] ? ev.songs[0].uid : null);
      if (selected && selected.songUid === songUid) selected = null;
      ensureSelection();
      syncLiveDeck();
    }
    saveEvent();
    renderAll();
    showToast('Removed “' + name + '”');
    focusActiveSongRow();
  }

  function focusActiveSongRow() {
    setTimeout(function () {
      if (!el.eventsPanel) return;
      const btn = el.eventsPanel.querySelector('.st-song-row.active .st-song-main') || el.eventsPanel.querySelector('.st-song-row .st-song-main');
      if (btn) { try { btn.focus({ preventScroll: true }); } catch (e) {} }
    }, 25);
  }

  function moveSlideTo(songUid, from, to) {
    const song = findSong(songUid);
    if (!song) return;
    if (from < 0 || from >= song.slides.length) return;
    to = Math.max(0, Math.min(song.slides.length - 1, to));
    if (from === to) return;
    pushUndo('Move slide');
    const item = song.slides.splice(from, 1)[0];
    song.slides.splice(to, 0, item);
    if (selected && selected.songUid === songUid) {
      if (selected.idx === from) selected.idx = to;
      else if (from < selected.idx && to >= selected.idx) selected.idx--;
      else if (from > selected.idx && to <= selected.idx) selected.idx++;
    }
    saveEvent();
    syncLiveDeck();
    renderAll();
  }

  // Left/right move one slide. Up/down move one row in the thumbnail grid.
  function slideArrowStep(focusedSlide, key) {
    if (key === 'ArrowLeft') return -1;
    if (key === 'ArrowRight') return 1;
    const grid = focusedSlide && focusedSlide.closest ? focusedSlide.closest('.st-thumbs') : null;
    const items = grid ? Array.prototype.slice.call(grid.querySelectorAll('.st-thumb-main')) : [];
    if (!items.length) return key === 'ArrowUp' ? -1 : 1;
    const firstTop = Math.round(items[0].getBoundingClientRect().top);
    let cols = 0;
    for (let i = 0; i < items.length; i++) {
      if (Math.abs(Math.round(items[i].getBoundingClientRect().top) - firstTop) > 2) break;
      cols++;
    }
    cols = Math.max(1, cols);
    return key === 'ArrowUp' ? -cols : cols;
  }

  function focusDragHandle(songUid, idx) {
    setTimeout(function () {
      if (!el.slideSections) return;
      const btn = el.slideSections.querySelector('.st-thumb[data-song="' + songUid + '"][data-idx="' + idx + '"] .st-thumb-main');
      if (btn) { try { btn.focus({ preventScroll: true }); } catch (e) {} scrollThumbIntoView(btn); }
    }, 20);
  }

  // Keep the selected thumbnail visible inside its scroll container.
  function scrollThumbIntoView(btn) {
    if (!btn || !btn.getBoundingClientRect) return;
    let box = btn.parentElement;
    while (box && box !== document.body) {
      const style = window.getComputedStyle(box);
      if (box.scrollHeight > box.clientHeight + 1 && /(auto|scroll)/.test(style.overflowY)) break;
      box = box.parentElement;
    }
    if (!box || box === document.body) return;
    const r = btn.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    const pad = 12;
    if (r.height >= b.height - pad * 2) {
      // The thumbnail is taller than the list. Keep its top visible.
      if (r.top < b.top + pad || r.bottom > b.bottom - pad) box.scrollTop += (r.top - (b.top + pad));
      return;
    }
    if (r.top < b.top + pad) box.scrollTop -= (b.top + pad - r.top);
    else if (r.bottom > b.bottom - pad) box.scrollTop += (r.bottom - (b.bottom - pad));
  }

  // Focus the selected slide so the arrow keys work as soon as Studio opens.
  function focusSelectedSlide(delay) {
    setTimeout(function () {
      if (document.body.dataset.view !== 'studio' || !el.slideSections) return;
      if (editor || settingsOpen || downloadOpen) return;
      let btn = null;
      if (selected) {
        btn = el.slideSections.querySelector('.st-thumb[data-song="' + selected.songUid + '"][data-idx="' + selected.idx + '"] .st-thumb-main');
      }
      if (!btn) btn = el.slideSections.querySelector('.st-thumb-main');
      if (!btn) return;
      try { btn.focus({ preventScroll: true }); } catch (e) {}
      scrollThumbIntoView(btn);
    }, delay || 20);
  }

  // ─── Drag to reorder slides ───
  function onThumbPointerDown(e) {
    if (drag) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const t = e.target;
    if (!t || !t.closest || !el.slideSections || !el.slideSections.contains(t)) return;
    if (t.closest('.st-ico-btn') || t.closest('.st-thumb-acts')) return;
    const thumb = t.closest('.st-thumb');
    if (!thumb) return;
    const songUid = thumb.dataset.song;
    const fromIdx = Number(thumb.dataset.idx);
    if (!songUid || !isFinite(fromIdx)) return;
    const rect = thumb.getBoundingClientRect();
    const touch = e.pointerType === 'touch';
    drag = {
      pointerId: e.pointerId,
      songUid: songUid,
      fromIdx: fromIdx,
      target: fromIdx,
      thumb: thumb,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      offsetX: e.clientX - rect.left,
      offsetY: e.clientY - rect.top,
      width: rect.width,
      height: rect.height,
      active: false,
      touch: touch,
      holdTimer: null,
      ghost: null,
      grid: null,
      scrollRaf: 0,
    };
    // On touch, press and hold the slide to drag it. A quick swipe scrolls the list.
    if (touch) {
      drag.holdTimer = setTimeout(function () {
        if (!drag || drag.active || !drag.touch) return;
        drag.holdTimer = null;
        beginThumbDrag({ clientX: drag.lastX, clientY: drag.lastY });
      }, 220);
    }
  }

  function beginThumbDrag(e) {
    const d = drag;
    if (!d) return;
    d.active = true;
    suppressClickUntil = Date.now() + 400;
    document.body.classList.add('st-dragging');
    const grid = d.thumb.parentNode;
    d.grid = grid;
    const ghost = d.thumb.cloneNode(true);
    ghost.classList.remove('is-dragging', 'selected', 'live');
    ghost.classList.add('st-drag-ghost');
    ghost.removeAttribute('data-st-slide');
    ghost.querySelectorAll('[data-st-act], [data-st-slide]').forEach(function (b) {
      b.removeAttribute('data-st-act');
      b.removeAttribute('data-st-slide');
      b.setAttribute('tabindex', '-1');
    });
    ghost.style.width = d.width + 'px';
    ghost.style.height = d.height + 'px';
    ghost.style.left = '0px';
    ghost.style.top = '0px';
    ghost.style.transform = 'translate3d(' + (e.clientX - d.offsetX) + 'px,' + (e.clientY - d.offsetY) + 'px,0)';
    document.body.appendChild(ghost);
    d.ghost = ghost;
    // The source tile stays in the grid as a dimmed placeholder. It moves to
    // the drop slot while dragging, so the other tiles shift right away.
    d.thumb.classList.add('is-dragging');
    d.target = d.fromIdx;
    updateDropTarget(e.clientX, e.clientY);
    startThumbAutoScroll(d);
  }

  // Target is the insertion index among the other tiles (0..count).
  function updateDropTarget(x, y) {
    const d = drag;
    if (!d || !d.grid || !d.thumb) return;
    const others = Array.prototype.slice.call(d.grid.querySelectorAll('.st-thumb:not(.is-dragging)'));
    if (!others.length) { d.target = 0; return; }
    let target = others.length;
    for (let i = 0; i < others.length; i++) {
      const r = others[i].getBoundingClientRect();
      const cy = r.top + r.height / 2;
      if (y < cy - 4) { target = i; break; }
      const inRow = y >= r.top - 4 && y <= r.bottom + 4;
      if (inRow) {
        if (x < r.left + r.width / 2) { target = i; break; }
        target = i + 1;
      } else if (y > cy) {
        target = i + 1;
      }
    }
    if (target === d.target) return;
    d.target = target;
    const before = others[target] || null;
    if (before) d.grid.insertBefore(d.thumb, before);
    else d.grid.appendChild(d.thumb);
  }

  function autoScrollThumbs(y) {
    if (!el.slideSections) return false;
    const r = el.slideSections.getBoundingClientRect();
    const edge = Math.min(64, Math.max(28, r.height * 0.22));
    let delta = 0;
    if (y < r.top + edge) delta = -Math.ceil((r.top + edge - y) / 2.5);
    else if (y > r.bottom - edge) delta = Math.ceil((y - (r.bottom - edge)) / 2.5);
    if (!delta) return false;
    delta = Math.max(-16, Math.min(16, delta));
    const prev = el.slideSections.scrollTop;
    el.slideSections.scrollTop = prev + delta;
    return el.slideSections.scrollTop !== prev;
  }

  function stopThumbAutoScroll(d) {
    if (d && d.scrollRaf) {
      cancelAnimationFrame(d.scrollRaf);
      d.scrollRaf = 0;
    }
  }

  function startThumbAutoScroll(d) {
    if (!d || d.scrollRaf) return;
    const tick = function () {
      if (drag !== d || !d.active) { d.scrollRaf = 0; return; }
      if (autoScrollThumbs(d.lastY)) updateDropTarget(d.lastX, d.lastY);
      d.scrollRaf = requestAnimationFrame(tick);
    };
    d.scrollRaf = requestAnimationFrame(tick);
  }

  function moveThumbDrag(x, y) {
    const d = drag;
    if (!d || !d.active || !d.ghost) return;
    d.lastX = x;
    d.lastY = y;
    d.ghost.style.transform = 'translate3d(' + (x - d.offsetX) + 'px,' + (y - d.offsetY) + 'px,0)';
    updateDropTarget(x, y);
  }

  function onThumbPointerMove(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    drag.lastX = e.clientX;
    drag.lastY = e.clientY;
    if (!drag.active) {
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (drag.touch) {
        // Moved before the hold finished: this is a scroll, not a drag.
        if (dist > 8) {
          clearTimeout(drag.holdTimer);
          drag = null;
        }
        return;
      }
      if (dist < 4) return;
      beginThumbDrag(e);
    }
    if (!drag.active) return;
    if (e.cancelable) e.preventDefault();
    moveThumbDrag(e.clientX, e.clientY);
  }

  function onThumbTouchMove(e) {
    const d = drag;
    if (!d || !d.active) return;
    if (e.cancelable) e.preventDefault();
    const t = e.touches && e.touches[0];
    if (!t) return;
    d.lastX = t.clientX;
    d.lastY = t.clientY;
    moveThumbDrag(t.clientX, t.clientY);
  }

  function endThumbDrag(commit) {
    const d = drag;
    if (!d) return;
    if (d.holdTimer) clearTimeout(d.holdTimer);
    stopThumbAutoScroll(d);
    drag = null;
    document.body.classList.remove('st-dragging');
    if (d.ghost && d.ghost.parentNode) d.ghost.parentNode.removeChild(d.ghost);
    if (d.thumb) d.thumb.classList.remove('is-dragging');
    if (d.active) suppressClickUntil = Date.now() + 300;
    if (commit && d.active && d.grid && d.thumb) {
      const tiles = Array.prototype.slice.call(d.grid.querySelectorAll('.st-thumb'));
      const to = tiles.indexOf(d.thumb);
      if (to >= 0 && to !== d.fromIdx) {
        moveSlideTo(d.songUid, d.fromIdx, to);
        focusDragHandle(d.songUid, to);
      }
    }
  }

  function onThumbPointerUp(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    endThumbDrag(true);
  }
  function onThumbPointerCancel(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    endThumbDrag(false);
  }

  // ─── Drag to reorder songs in an event ───
  function onSongPointerDown(e) {
    if (drag || songDrag) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const t = e.target;
    if (!t || !t.closest || !el.eventsPanel || !el.eventsPanel.contains(t)) return;
    if (t.closest('.st-ico-btn')) return;
    const row = t.closest('.st-song-row');
    if (!row) return;
    const evEl = row.closest('.st-ev');
    if (!evEl || !evEl.dataset.stEv) return;
    const ev = store.events.find(function (x) { return x.id === evEl.dataset.stEv; });
    const songUid = row.dataset.stSongRow;
    if (!ev || !songUid) return;
    const fromIdx = ev.songs.findIndex(function (s) { return s.uid === songUid; });
    if (fromIdx < 0) return;
    const rect = row.getBoundingClientRect();
    const touch = e.pointerType === 'touch';
    songDrag = {
      pointerId: e.pointerId, eventId: ev.id, songUid: songUid, fromIdx: fromIdx,
      row: row, list: row.parentNode, startX: e.clientX, startY: e.clientY,
      lastX: e.clientX, lastY: e.clientY,
      offsetX: e.clientX - rect.left, offsetY: e.clientY - rect.top,
      width: rect.width, height: rect.height,
      active: false, touch: touch, holdTimer: null, ghost: null, target: fromIdx, scrollRaf: 0,
    };
    // On touch, press and hold a song row to drag it. A quick swipe scrolls the list.
    if (touch) {
      songDrag.holdTimer = setTimeout(function () {
        if (!songDrag || songDrag.active || !songDrag.touch) return;
        songDrag.holdTimer = null;
        beginSongDrag({ clientX: songDrag.lastX, clientY: songDrag.lastY });
      }, 220);
    }
  }

  function clearSongDropIndicator() {
    const d = songDrag;
    if (!d || !d.list) return;
    d.list.querySelectorAll('.drop-before, .drop-after').forEach(function (b) {
      b.classList.remove('drop-before', 'drop-after');
    });
  }

  function beginSongDrag(e) {
    const d = songDrag;
    if (!d) return;
    d.active = true;
    suppressClickUntil = Date.now() + 400;
    document.body.classList.add('st-dragging');
    const ghost = d.row.cloneNode(true);
    ghost.classList.remove('active', 'is-live', 'is-dragging');
    ghost.classList.add('st-drag-ghost');
    ghost.removeAttribute('data-st-song-row');
    ghost.querySelectorAll('[data-st-act]').forEach(function (b) {
      b.removeAttribute('data-st-act');
      b.setAttribute('tabindex', '-1');
    });
    ghost.style.width = d.width + 'px';
    ghost.style.height = d.height + 'px';
    ghost.style.left = '0px';
    ghost.style.top = '0px';
    ghost.style.transform = 'translate3d(' + (e.clientX - d.offsetX) + 'px,' + (e.clientY - d.offsetY) + 'px,0)';
    document.body.appendChild(ghost);
    d.ghost = ghost;
    // The source row stays in the list as a dimmed placeholder.
    d.row.classList.add('is-dragging');
    updateSongDropTarget(e.clientY);
    startSongAutoScroll(d);
  }

  // Target is the insertion index among the other rows (0..count).
  function updateSongDropTarget(y) {
    const d = songDrag;
    if (!d || !d.list) return;
    const others = Array.prototype.slice.call(d.list.querySelectorAll('.st-song-row:not(.is-dragging)'));
    if (!others.length) { clearSongDropIndicator(); d.target = 0; return; }
    let target = others.length;
    for (let i = 0; i < others.length; i++) {
      const r = others[i].getBoundingClientRect();
      if (y < r.top + r.height / 2) { target = i; break; }
    }
    if (target === d.target && d.list.querySelector('.drop-before, .drop-after')) return;
    clearSongDropIndicator();
    d.target = target;
    if (target < others.length) others[target].classList.add('drop-before');
    else others[others.length - 1].classList.add('drop-after');
  }

  function autoScrollSongList(y) {
    if (!el.eventsPanel) return false;
    const r = el.eventsPanel.getBoundingClientRect();
    const edge = 44;
    let delta = 0;
    if (y < r.top + edge) delta = -Math.ceil((r.top + edge - y) / 2.5);
    else if (y > r.bottom - edge) delta = Math.ceil((y - (r.bottom - edge)) / 2.5);
    if (!delta) return false;
    delta = Math.max(-16, Math.min(16, delta));
    const prev = el.eventsPanel.scrollTop;
    el.eventsPanel.scrollTop = prev + delta;
    return el.eventsPanel.scrollTop !== prev;
  }

  function stopSongAutoScroll(d) {
    if (d && d.scrollRaf) {
      cancelAnimationFrame(d.scrollRaf);
      d.scrollRaf = 0;
    }
  }

  function startSongAutoScroll(d) {
    if (!d || d.scrollRaf) return;
    const tick = function () {
      if (songDrag !== d || !d.active) { d.scrollRaf = 0; return; }
      if (autoScrollSongList(d.lastY)) updateSongDropTarget(d.lastY);
      d.scrollRaf = requestAnimationFrame(tick);
    };
    d.scrollRaf = requestAnimationFrame(tick);
  }

  function moveSongDrag(x, y) {
    const d = songDrag;
    if (!d || !d.active || !d.ghost) return;
    d.lastX = x;
    d.lastY = y;
    d.ghost.style.transform = 'translate3d(' + (x - d.offsetX) + 'px,' + (y - d.offsetY) + 'px,0)';
    updateSongDropTarget(y);
  }

  function onSongPointerMove(e) {
    if (!songDrag || e.pointerId !== songDrag.pointerId) return;
    songDrag.lastX = e.clientX;
    songDrag.lastY = e.clientY;
    if (!songDrag.active) {
      const dx = e.clientX - songDrag.startX;
      const dy = e.clientY - songDrag.startY;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (songDrag.touch) {
        // Moved before the hold finished: this is a scroll, not a drag.
        if (dist > 8) {
          clearTimeout(songDrag.holdTimer);
          songDrag = null;
        }
        return;
      }
      if (dist < 4) return;
      beginSongDrag(e);
    }
    if (!songDrag || !songDrag.active) return;
    if (e.cancelable) e.preventDefault();
    moveSongDrag(e.clientX, e.clientY);
  }

  function onSongTouchMove(e) {
    const d = songDrag;
    if (!d || !d.active) return;
    if (e.cancelable) e.preventDefault();
    const t = e.touches && e.touches[0];
    if (!t) return;
    d.lastX = t.clientX;
    d.lastY = t.clientY;
    moveSongDrag(t.clientX, t.clientY);
  }

  function endSongDrag(commit) {
    const d = songDrag;
    if (!d) return;
    if (d.holdTimer) clearTimeout(d.holdTimer);
    stopSongAutoScroll(d);
    songDrag = null;
    document.body.classList.remove('st-dragging');
    if (d.ghost && d.ghost.parentNode) d.ghost.parentNode.removeChild(d.ghost);
    if (d.row) d.row.classList.remove('is-dragging');
    clearSongDropIndicator();
    if (d.active) suppressClickUntil = Date.now() + 300;
    if (commit && d.active && typeof d.target === 'number' && d.target !== d.fromIdx) {
      moveSongTo(d.eventId, d.songUid, d.target);
    }
  }

  function onSongPointerUp(e) {
    if (!songDrag || e.pointerId !== songDrag.pointerId) return;
    endSongDrag(true);
  }
  function onSongPointerCancel(e) {
    if (!songDrag || e.pointerId !== songDrag.pointerId) return;
    endSongDrag(false);
  }

  // ─── Copy / paste a slide (works across songs in the event) ───
  function copySelectedSlide() {
    if (!selected) ensureSelection();
    if (!selected) return false;
    const song = findSong(selected.songUid);
    const slide = song && song.slides[selected.idx];
    if (!slide) return false;
    clipboardSlide = normalizeSlide(clone(slide));
    showToast('Slide copied');
    return true;
  }

  function pasteSlide() {
    if (!clipboardSlide) return;
    let song = activeSongUid ? findSong(activeSongUid) : null;
    if (!song && selected) song = findSong(selected.songUid);
    if (!song) { showToast('Add a song first.'); return; }
    const slide = normalizeSlide(clone(clipboardSlide));
    slide.uid = uid();
    let at = song.slides.length;
    if (selected && selected.songUid === song.uid) at = Math.min(song.slides.length, selected.idx + 1);
    pushUndo('Paste slide');
    song.slides.splice(at, 0, slide);
    activeSongUid = song.uid;
    selected = { songUid: song.uid, idx: at };
    saveEvent();
    syncLiveDeck();
    renderAll();
    showToast('Slide pasted');
    setTimeout(function () {
      if (!el.slideSections) return;
      const main = el.slideSections.querySelector('.st-thumb.selected .st-thumb-main');
      if (!main) return;
      try { main.scrollIntoView({ block: 'nearest' }); } catch (e) {}
      try { main.focus({ preventScroll: true }); } catch (e) {}
    }, 30);
  }

  function onStudioClipKey(e) {
    if (document.body.dataset.view !== 'studio' || !built || drag || songDrag) return;
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
    const key = String(e.key || '').toLowerCase();
    if (key !== 'c' && key !== 'v') return;
    if (editor || settingsOpen) return;
    const t = e.target;
    const tag = t && t.tagName;
    const inputLike = tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || (t && t.isContentEditable);
    if (inputLike) return;
    if (key === 'c') {
      const sel = window.getSelection && window.getSelection();
      if (sel && String(sel).length) return;
      if (copySelectedSlide()) e.preventDefault();
    } else if (clipboardSlide) {
      e.preventDefault();
      pasteSlide();
    }
  }

  function removeSlide(songUid, idx) {
    const song = findSong(songUid);
    if (!song || !song.slides[idx]) return;
    if (song.slides.length <= 1) { showToast('A song needs at least one slide.'); return; }
    const label = tagFor(song.slides[idx]);
    pushUndo('Delete “' + label + '”');
    song.slides.splice(idx, 1);
    if (selected && selected.songUid === songUid) {
      if (selected.idx === idx) selected.idx = Math.min(idx, song.slides.length - 1);
      else if (selected.idx > idx) selected.idx--;
    }
    saveEvent();
    syncLiveDeck();
    renderAll();
    showToast('Deleted “' + label + '”');
    focusSelectedThumb();
  }

  function openSettings() {
    settingsOpen = true;
    Core.applySettingsForm(el.settingsHost, settings);
    el.drawer.classList.add('open');
    el.drawerBackdrop.classList.add('show');
    el.settingsBtn.setAttribute('aria-expanded', 'true');
  }
  function closeSettings() {
    if (!settingsOpen) return;
    settingsOpen = false;
    el.drawer.classList.remove('open');
    el.drawerBackdrop.classList.remove('show');
    el.settingsBtn.setAttribute('aria-expanded', 'false');
  }

  function applySettingsPatch(patch) {
    settings = Core.withPatch(settings, patch);
    Core.saveSettings(settings);
    if (isOurLive()) send({ cmd: 'setSettings', patch: patch });
    Core.applySettingsForm(el.settingsHost, settings);
    renderPreviews();
    fitThumbs();
  }
  function applyTheme(id) {
    settings = Core.withTheme(settings, id);
    Core.saveSettings(settings);
    if (isOurLive()) send({ cmd: 'setTheme', theme: id });
    Core.applySettingsForm(el.settingsHost, settings);
    renderPreviews();
    fitThumbs();
  }
  function resetSettings() {
    settings = Core.defaultSettings();
    Core.saveSettings(settings);
    if (isOurLive()) send({ cmd: 'resetSettings' });
    Core.applySettingsForm(el.settingsHost, settings);
    renderPreviews();
    fitThumbs();
  }

  // ─── Slide editor ───
  function openEditor(songUid, idx) {
    const song = findSong(songUid);
    if (!song) return;
    let draft;
    if (idx >= 0 && song.slides[idx]) draft = clone(song.slides[idx]);
    else {
      let verseNo = 1;
      song.slides.forEach(function (s) { if (s.kind === 'stanza' && s.type === 'v') verseNo++; });
      draft = { uid: uid(), kind: 'stanza', type: 'v', label: 'Verse ' + verseNo, verse: verseNo, lines: [''] };
      idx = -1;
    }
    editor = { songUid: songUid, idx: idx, draft: draft };
    el.edHeading.textContent = idx >= 0 ? 'Edit slide' : 'Add slide';
    fillEditor(draft);
    el.edDelete.hidden = idx < 0;
    el.editor.hidden = false;
    el.editorBackdrop.hidden = false;
    refreshEditorFields();
    updateEditorPreview();
    setTimeout(function () { try { (draft.kind === 'title' ? el.edTitleInput : el.edLines).focus(); } catch (e) {} }, 30);
  }

  function fillEditor(slide) {
    const isTitle = slide.kind === 'title';
    el.edType.value = isTitle ? 'title' : (TYPES[slide.type] ? slide.type : 'v');
    el.edTitleInput.value = isTitle ? (slide.title || '') : '';
    el.edSubInput.value = isTitle ? (slide.subtitle || '') : '';
    el.edLabel.value = !isTitle && slide.type !== 'v' ? (slide.label || '') : '';
    el.edNum.value = !isTitle && slide.type === 'v' ? String(slide.verse || 1) : '1';
    el.edLines.value = isTitle ? '' : (slide.lines || ['']).join('\n');
  }

  function refreshEditorFields() {
    const type = el.edType.value;
    const isTitle = type === 'title';
    el.edTitleRow.hidden = !isTitle;
    el.edSubRow.hidden = !isTitle;
    el.edLinesRow.hidden = isTitle;
    el.edVerseRow.hidden = isTitle || type !== 'v';
    el.edLabelRow.hidden = isTitle || type === 'v';
    el.edLabel.placeholder = defaultLabel(type);
    if (isTitle) el.edDelete.hidden = !(editor && editor.idx >= 0);
  }

  function onEditorFieldChange(e) {
    if (!editor) return;
    if (e && e.target === el.edType) {
      refreshEditorFields();
      const type = el.edType.value;
      if (type === 'v' && !el.edNum.value) el.edNum.value = '1';
    }
    updateEditorPreview();
  }

  function readEditorSlide() {
    const type = el.edType.value;
    if (type === 'title') {
      return {
        uid: editor && editor.draft && editor.draft.uid ? editor.draft.uid : uid(),
        kind: 'title',
        type: 'title',
        title: (el.edTitleInput.value || '').trim() || 'Untitled',
        subtitle: (el.edSubInput.value || '').trim(),
        lines: [],
      };
    }
    let lines = el.edLines.value.replace(/\r/g, '').split('\n').map(function (l) { return l.replace(/\s+$/g, ''); });
    while (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
    if (!lines.length) lines = [''];
    let verse = 0;
    let label;
    if (type === 'v') {
      verse = Math.max(1, Math.min(99, Math.round(Number(el.edNum.value) || 1)));
      label = 'Verse ' + verse;
    } else {
      label = (el.edLabel.value || '').trim() || defaultLabel(type);
    }
    return {
      uid: editor && editor.draft && editor.draft.uid ? editor.draft.uid : uid(),
      kind: 'stanza',
      type: type,
      label: label,
      verse: verse,
      lines: lines,
    };
  }

  function updateEditorPreview() {
    if (!editor || !el.edPreview) return;
    const draft = readEditorSlide();
    editor.draft = draft;
    renderFrame(el.edPreview, draft, '');
  }

  function closeEditor() {
    if (!editor) return;
    editor = null;
    if (el.editor) el.editor.hidden = true;
    if (el.editorBackdrop) el.editorBackdrop.hidden = true;
  }

  function handleEditorAct(actEl) {
    const act = actEl.dataset.stAct;
    if (act === 'close-editor') { closeEditor(); return; }
    if (act === 'editor-save') { saveEditor(); return; }
    if (act === 'editor-delete') {
      if (!editor) return;
      if (editor.idx < 0) { closeEditor(); return; }
      const songUid = editor.songUid;
      const idx = editor.idx;
      closeEditor();
      removeSlide(songUid, idx);
    }
  }

  function saveEditor() {
    if (!editor) return;
    const song = findSong(editor.songUid);
    if (!song) { closeEditor(); return; }
    const slide = readEditorSlide();
    if (editor.idx >= 0 && song.slides[editor.idx]) {
      pushUndo('Edit “' + tagFor(song.slides[editor.idx]) + '”');
      if (song.slides[editor.idx].uid) slide.uid = song.slides[editor.idx].uid;
      song.slides[editor.idx] = slide;
    } else {
      pushUndo('Add “' + tagFor(slide) + '”');
      slide.uid = slide.uid || uid();
      song.slides.push(slide);
      editor.idx = song.slides.length - 1;
    }
    if (slide.kind === 'title') song.title = slide.title || song.title;
    activeSongUid = song.uid;
    selected = { songUid: song.uid, idx: editor.idx };
    closeEditor();
    saveEvent();
    syncLiveDeck();
    renderAll();
  }

  // ─── Download (PNG images + PowerPoint, one file per song) ───
  function buildDownloadDialog() {
    if (document.getElementById('stDlOverlay')) return;
    const wrap = document.createElement('div');
    wrap.className = 'st-dl-overlay';
    wrap.id = 'stDlOverlay';
    wrap.hidden = true;
    wrap.innerHTML = '<div class="st-dl-backdrop" id="stDlBackdrop"></div>'
      + '<div class="st-dl" id="stDlDialog" role="dialog" aria-modal="true" aria-labelledby="stDlHeading">'
      +   '<div class="st-editor-head"><h2 id="stDlHeading">Download slides</h2><button type="button" class="st-ico-btn" id="stDlClose" aria-label="Close download">' + IC.close + '</button></div>'
      +   '<div class="st-editor-body">'
      +     '<p class="st-dl-style">Uses your current Slide style settings.</p>'
      +     '<fieldset class="st-dl-group">'
      +       '<legend>File type</legend>'
      +       '<label class="st-dl-opt"><input type="radio" name="stDlFormat" value="pptx" checked><span><strong>PowerPoint</strong><em>.pptx — one file for each song</em></span></label>'
      +       '<label class="st-dl-opt"><input type="radio" name="stDlFormat" value="png"><span><strong>PNG images</strong><em>One image for each slide</em></span></label>'
      +     '</fieldset>'
      +     '<fieldset class="st-dl-group" id="stDlScopeGroup">'
      +       '<legend>What to download</legend>'
      +       '<label class="st-dl-opt"><input type="radio" name="stDlScope" value="slide"><span><strong>This slide</strong></span></label>'
      +       '<label class="st-dl-opt"><input type="radio" name="stDlScope" value="song" checked><span><strong>This song</strong><em id="stDlSongMeta"></em></span></label>'
      +       '<label class="st-dl-opt"><input type="radio" name="stDlScope" value="event"><span><strong>All songs in this event</strong><em id="stDlEventMeta"></em></span></label>'
      +     '</fieldset>'
      +     '<p class="st-dl-note" id="stDlNote"></p>'
      +     '<p class="st-dl-status" id="stDlStatus" role="status" aria-live="polite"></p>'
      +   '</div>'
      +   '<div class="st-editor-foot">'
      +     '<span class="st-spacer"></span>'
      +     '<button type="button" class="st-btn" id="stDlCancel">Cancel</button>'
      +     '<button type="button" class="st-btn primary" id="stDlGo">Download</button>'
      +   '</div>'
      + '</div>';
    document.body.appendChild(wrap);
    el.dlOverlay = wrap;
    el.dlDialog = wrap.querySelector('#stDlDialog');
    el.dlClose = wrap.querySelector('#stDlClose');
    el.dlCancel = wrap.querySelector('#stDlCancel');
    el.dlGo = wrap.querySelector('#stDlGo');
    el.dlNote = wrap.querySelector('#stDlNote');
    el.dlStatus = wrap.querySelector('#stDlStatus');
    el.dlScopeGroup = wrap.querySelector('#stDlScopeGroup');
    el.dlSongMeta = wrap.querySelector('#stDlSongMeta');
    el.dlEventMeta = wrap.querySelector('#stDlEventMeta');

    wrap.addEventListener('click', function (e) {
      const t = e.target;
      if (!t || !t.closest) return;
      if (t === wrap || t.closest('#stDlBackdrop') || t.closest('#stDlClose') || t.closest('#stDlCancel')) {
        closeDownload();
        return;
      }
      if (t.closest('#stDlGo')) runDownload();
    });
    wrap.addEventListener('change', function (e) {
      const input = e.target && e.target.closest ? e.target.closest('input[name="stDlFormat"], input[name="stDlScope"]') : null;
      if (input) updateDownloadNote();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && downloadOpen && !downloading) { e.preventDefault(); closeDownload(); }
    });
  }

  function checkedRadio(name) {
    const input = el.dlOverlay && el.dlOverlay.querySelector('input[name="' + name + '"]:checked');
    return input ? input.value : '';
  }

  function currentDownloadSong() {
    if (downloadCtx && downloadCtx.mode === 'song') return downloadCtx.song;
    let song = selected ? findSong(selected.songUid) : null;
    if (!song) song = findSong(activeSongUid);
    if (!song) song = event.songs[0] || null;
    return song;
  }

  function updateDownloadNote() {
    if (!el.dlNote || !downloadCtx) return;
    const format = checkedRadio('stDlFormat') || 'pptx';
    const isSongPage = downloadCtx.mode === 'song';
    const scope = isSongPage ? 'song' : (checkedRadio('stDlScope') || 'song');
    const song = currentDownloadSong();
    const songSlides = song ? song.slides.length : 0;
    let note = '';
    let files = 1;
    if (format === 'pptx') {
      if (scope === 'slide') {
        note = 'One PowerPoint file (.pptx) with this slide.';
      } else if (scope === 'song') {
        note = 'One PowerPoint file (.pptx) with ' + songSlides + ' slide' + (songSlides === 1 ? '' : 's') + '.';
      } else {
        files = event.songs.length;
        note = files + ' separate PowerPoint files (.pptx) — one file for each song. Songs are not combined.';
      }
    } else {
      if (scope === 'slide') {
        note = 'This slide as one PNG image (' + Core.EXPORT_WIDTH + ' × ' + Core.EXPORT_HEIGHT + ').';
      } else if (scope === 'song') {
        files = songSlides;
        note = files + ' separate PNG image' + (files === 1 ? '' : 's') + ' — one image for each slide.';
      } else {
        files = event.songs.reduce(function (sum, item) { return sum + item.slides.length; }, 0);
        note = files + ' separate PNG images — one image for each slide. Songs are not combined.';
      }
    }
    if (files > 1) {
      note += isNative()
        ? ' Your phone will open a share sheet.'
        : ' Your browser may ask to allow multiple downloads.';
    }
    el.dlNote.textContent = note;
  }

  function fillDownloadDialog() {
    if (!downloadCtx || !el.dlOverlay) return;
    const isSongPage = downloadCtx.mode === 'song';
    el.dlScopeGroup.hidden = isSongPage;
    if (!checkedRadio('stDlFormat')) {
      const pptx = el.dlOverlay.querySelector('input[name="stDlFormat"][value="pptx"]');
      if (pptx) pptx.checked = true;
    }
    if (isSongPage) {
      const radio = el.dlOverlay.querySelector('input[name="stDlScope"][value="song"]');
      if (radio) radio.checked = true;
      const count = downloadCtx.song.slides.length;
      el.dlSongMeta.textContent = count + ' slide' + (count === 1 ? '' : 's');
    } else {
      ensureSelection();
      const song = currentDownloadSong();
      const count = song ? song.slides.length : 0;
      el.dlSongMeta.textContent = count + ' slide' + (count === 1 ? '' : 's');
      const songs = event.songs.length;
      el.dlEventMeta.textContent = songs + ' song' + (songs === 1 ? '' : 's') + ' · one file for each song';
      const slideRadio = el.dlOverlay.querySelector('input[name="stDlScope"][value="slide"]');
      if (slideRadio) slideRadio.disabled = !(song && song.slides.length);
    }
    el.dlStatus.textContent = '';
    updateDownloadNote();
  }

  function openDownload() {
    if (downloading) return;
    if (!event.songs.length) { showToast('Add a song to the event first.'); return; }
    ensureSelection();
    downloadCtx = { mode: 'studio' };
    fillDownloadDialog();
    downloadOpen = true;
    el.dlOverlay.hidden = false;
    setTimeout(function () { try { el.dlGo.focus(); } catch (e) {} }, 30);
  }

  function openDownloadForSong(song, bookLabel) {
    if (!song || downloading || !Core) return;
    if (!built) buildDom();
    buildDownloadDialog();
    let slides = [];
    try { slides = Core.buildSlides(song, bookLabel || ''); } catch (e) { slides = []; }
    slides = slides.map(function (s) { return normalizeSlide(s); }).filter(Boolean);
    if (!slides.length) { showToast('This song has no lyrics to show.'); return; }
    downloadCtx = {
      mode: 'song',
      song: {
        uid: 'song-page',
        title: String(song.title || 'Untitled'),
        number: song.number != null ? String(song.number) : '',
        bookLabel: String(bookLabel || ''),
        slides: slides,
      },
    };
    fillDownloadDialog();
    downloadOpen = true;
    el.dlOverlay.hidden = false;
    setTimeout(function () { try { el.dlGo.focus(); } catch (e) {} }, 30);
  }

  function closeDownload() {
    if (downloading || !downloadOpen) return;
    downloadOpen = false;
    downloadCtx = null;
    if (el.dlOverlay) el.dlOverlay.hidden = true;
    if (el.dlStatus) el.dlStatus.textContent = '';
  }

  function safeFileName(name) {
    const clean = String(name == null ? '' : name)
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80);
    return clean || 'slides';
  }

  function songFileBase(song) {
    const num = songNumberOf(song);
    const title = song && song.title ? song.title : 'Untitled';
    return safeFileName((num ? 'No. ' + num + ' - ' : '') + title);
  }

  function base64ToBlob(b64, mime) {
    const bin = atob(String(b64 || ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }

  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result).split(',')[1] || ''); };
      reader.onerror = function () { reject(reader.error || new Error('Could not read file')); };
      reader.readAsDataURL(blob);
    });
  }

  function canvasToBlob(canvas) {
    return new Promise(function (resolve, reject) {
      if (canvas.toBlob) {
        canvas.toBlob(function (blob) {
          if (blob) resolve(blob);
          else reject(new Error('Could not encode the image'));
        }, 'image/png');
        return;
      }
      try {
        const data = String(canvas.toDataURL('image/png')).split(',')[1] || '';
        resolve(base64ToBlob(data, 'image/png'));
      } catch (e) { reject(e); }
    });
  }

  async function deliverFiles(files) {
    if (!files.length) return;
    if (isNative()) {
      const fs = window.Capacitor.Plugins && window.Capacitor.Plugins.Filesystem;
      const share = window.Capacitor.Plugins && window.Capacitor.Plugins.Share;
      if (fs && share) {
        const stamp = Date.now();
        const paths = [];
        try {
          for (let i = 0; i < files.length; i++) {
            const safe = files[i].name.replace(/[^\w.\-]+/g, '_').slice(-80);
            const path = 'labu-' + stamp + '-' + i + '-' + safe;
            await fs.writeFile({ path: path, data: await blobToBase64(files[i].blob), directory: 'CACHE', recursive: true });
            paths.push(path);
          }
          const uris = [];
          for (let i = 0; i < paths.length; i++) {
            const got = await fs.getUri({ path: paths[i], directory: 'CACHE' });
            uris.push(got.uri);
          }
          await share.share({ title: 'Slides', files: uris, dialogTitle: 'Save or share slides' });
        } finally {
          for (let i = 0; i < paths.length; i++) {
            try { await fs.deleteFile({ path: paths[i], directory: 'CACHE' }); } catch (e) {}
          }
        }
        return;
      }
    }
    for (let i = 0; i < files.length; i++) {
      const url = URL.createObjectURL(files[i].blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = files[i].name;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout((function (u) { return function () { URL.revokeObjectURL(u); }; })(url), 60000);
      if (i < files.length - 1) {
        await new Promise(function (resolve) { setTimeout(resolve, 350); });
      }
    }
  }

  async function runDownload() {
    if (downloading || !downloadCtx) return;
    const format = checkedRadio('stDlFormat') || 'pptx';
    const isSongPage = downloadCtx.mode === 'song';
    const scope = isSongPage ? 'song' : (checkedRadio('stDlScope') || 'song');
    const tasks = [];
    if (isSongPage) {
      tasks.push({ song: downloadCtx.song, slides: downloadCtx.song.slides.slice(), prefix: '' });
    } else {
      ensureSelection();
      const song = currentDownloadSong();
      if (!song) { showToast('Add a song to the event first.'); return; }
      if (scope === 'slide') {
        const idx = selected && selected.songUid === song.uid ? selected.idx : 0;
        if (!song.slides[idx]) { showToast('Select a slide first.'); return; }
        tasks.push({ song: song, slides: [song.slides[idx]], prefix: '', slideNo: idx + 1 });
      } else if (scope === 'song') {
        tasks.push({ song: song, slides: song.slides.slice(), prefix: '' });
      } else {
        event.songs.forEach(function (item, i) {
          tasks.push({ song: item, slides: item.slides.slice(), prefix: String(i + 1).padStart(2, '0') + ' - ' });
        });
      }
    }

    const totalFiles = tasks.reduce(function (sum, task) {
      return sum + (format === 'pptx' ? 1 : task.slides.length);
    }, 0);
    if (!totalFiles) return;

    downloading = true;
    el.dlGo.disabled = true;
    el.dlCancel.disabled = true;
    el.dlClose.disabled = true;
    el.dlStatus.textContent = 'Preparing…';
    try {
      const files = [];
      let done = 0;
      for (let i = 0; i < tasks.length; i++) {
        const task = tasks[i];
        const base = songFileBase(task.song);
        if (format === 'pptx') {
          el.dlStatus.textContent = 'Building PowerPoint ' + (done + 1) + ' of ' + totalFiles + '…';
          const b64 = await Core.buildPptxBase64(task.slides, settings, { title: task.song.title || 'Slides' });
          const blob = base64ToBlob(b64, 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
          files.push({ name: (task.prefix || '') + base + '.pptx', blob: blob });
          done++;
        } else {
          for (let j = 0; j < task.slides.length; j++) {
            el.dlStatus.textContent = 'Rendering image ' + (done + 1) + ' of ' + totalFiles + '…';
            const canvas = await Core.renderSlideCanvas(task.slides[j], settings, {
              width: Core.EXPORT_WIDTH,
              height: Core.EXPORT_HEIGHT,
            });
            const blob = await canvasToBlob(canvas);
            const slideNo = task.slideNo || (j + 1);
            files.push({ name: (task.prefix || '') + base + ' - ' + String(slideNo).padStart(2, '0') + '.png', blob: blob });
            done++;
          }
        }
      }
      el.dlStatus.textContent = 'Saving ' + files.length + ' file' + (files.length === 1 ? '' : 's') + '…';
      await deliverFiles(files);
      downloading = false;
      closeDownload();
      showToast('Downloaded ' + files.length + ' file' + (files.length === 1 ? '' : 's'));
    } catch (err) {
      downloading = false;
      el.dlStatus.textContent = '';
      showToast('Could not build the slides. Try again.');
      if (window.console && console.warn) console.warn('Slide download failed', err);
    } finally {
      downloading = false;
      if (el.dlGo) el.dlGo.disabled = false;
      if (el.dlCancel) el.dlCancel.disabled = false;
      if (el.dlClose) el.dlClose.disabled = false;
    }
  }

  // ─── Open / close ───
  function isNative() {
    return !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  }
  function showStudioView(pushFlag) {
    const already = document.body.dataset.view === 'studio';
    if (typeof window.showView === 'function') window.showView('studio');
    window.scrollTo(0, 0);
    if (pushFlag !== false && !already && typeof window.navPush === 'function') window.navPush();
  }
  function open(pushFlag) {
    if (isNative()) return;
    if (!built) buildDom();
    showStudioView(pushFlag);
    renderAll();
    focusSelectedSlide(30);
  }

  function fitVisible() {
    if (document.body.dataset.view !== 'studio' || !built) return;
    renderPreviews();
    fitThumbs();
  }

  // ─── Boot ───
  ensureSelection();

  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(fitVisible, 100);
  });

  if (window.screen && window.screen.addEventListener) {
    try { window.screen.addEventListener('change', function () { if (built) updateHeader(); }); } catch (e) {}
  }

  window.addEventListener('beforeunload', function () {
    clearTimeout(searchTimer);
    clearTimeout(resizeTimer);
    if (bus) bus.close();
  });

  document.addEventListener('fonts-ready-studio', fitVisible);
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(function () {
      if (document.body.dataset.view === 'studio') fitVisible();
    });
  }

  bus = Core.createBus(onBusMessage);

  // Keyboard shortcuts while Studio is presenting. The presentation engine skips
  // its own key handler when Studio is the host, so Studio handles them here.
  function onStudioKey(e) {
    if (document.body.dataset.view !== 'studio' || !isOurLive() || drag || songDrag) return;
    if (e.defaultPrevented) return;
    const t = e.target;
    const tag = t && t.tagName;
    const inputLike = tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || (t && t.isContentEditable);
    if (inputLike) return;
    if (e.key === 'Escape') {
      if (!el.editor.hidden || settingsOpen) return;
      e.preventDefault();
      endShow();
      return;
    }
    if (!el.editor.hidden || settingsOpen) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    switch (e.key) {
      case 'ArrowRight': case 'ArrowDown': case 'PageDown': case ' ':
        if (e.key === ' ' && tag === 'BUTTON') return;
        e.preventDefault(); send({ cmd: 'next' }); break;
      case 'ArrowLeft': case 'ArrowUp': case 'PageUp': case 'Backspace':
        e.preventDefault(); send({ cmd: 'prev' }); break;
      case 'Home':
        e.preventDefault(); send({ cmd: 'goto', index: 0 }); break;
      case 'End':
        e.preventDefault(); send({ cmd: 'goto', index: live.total - 1 }); break;
      case 'a': case 'A':
        e.preventDefault(); send({ cmd: 'togglePlay' }); break;
      case 'b': case 'B':
        e.preventDefault(); send({ cmd: 'toggleBlackout' }); break;
    }
  }
  function onStudioEditKey(e) {
    if (document.body.dataset.view !== 'studio' || !built) return;
    if (drag || songDrag) return;
    if (editor || settingsOpen || downloadOpen) return;
    const t = e.target;
    const tag = t && t.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || (t && t.isContentEditable)) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = String(e.key || '').toLowerCase();
    if (mod && !e.altKey) {
      if (key === 'z' && !e.shiftKey) {
        if (!undoStack.length) return;
        e.preventDefault();
        undoSlideChange();
        return;
      }
      if (key === 'y' || (key === 'z' && e.shiftKey)) {
        if (!redoStack.length) return;
        e.preventDefault();
        redoSlideChange();
        return;
      }
      return;
    }
    if (e.altKey || mod) return;
    if (e.key === 'Delete' || (e.key === 'Backspace' && !isOurLive())) {
      const active = document.activeElement;
      const thumb = active && active.closest ? active.closest('.st-thumb-main') : null;
      if (thumb && el.slideSections && el.slideSections.contains(thumb)) {
        const songUid = thumb.dataset.song;
        const idx = Number(thumb.dataset.idx);
        const song = findSong(songUid);
        if (!song || idx < 0 || idx >= song.slides.length) return;
        e.preventDefault();
        if (!selected || selected.songUid !== songUid || selected.idx !== idx) selectSlide(songUid, idx);
        removeSlide(songUid, idx);
        return;
      }
      const songBtn = active && active.closest ? active.closest('.st-song-main') : null;
      if (songBtn && el.eventsPanel && el.eventsPanel.contains(songBtn)) {
        const songUid = songBtn.dataset.song;
        const eventId = songBtn.dataset.event || '';
        const ev = (eventId && store.events.find(function (x) { return x.id === eventId; })) || event;
        if (!ev || !songUid) return;
        if (!ev.songs.some(function (s) { return s.uid === songUid; })) return;
        e.preventDefault();
        if (ev.id !== event.id) {
          store.activeId = ev.id;
          event = ev;
          activeSongUid = songUid;
          selected = null;
          expandedEvents.add(ev.id);
          clearHistory();
          saveEvent();
          syncLiveDeck();
        }
        removeSong(songUid, ev.id);
      }
    }
  }
  document.addEventListener('keydown', onStudioKey);
  document.addEventListener('keydown', onStudioClipKey);
  document.addEventListener('keydown', onStudioEditKey);

  function reloadFromStorage() {
    store = loadStore();
    event = activeEvent();
    if (!findSong(activeSongUid)) {
      activeSongUid = event.songs[0] ? event.songs[0].uid : null;
      selected = null;
    }
    editingEventId = null;
    addPanelEventId = null;
    expandedEvents = new Set([event.id]);
    clearHistory();
    if (built) renderAll();
  }

  window.LabuStudio = {
    open: function (pushFlag) { open(pushFlag); },
    refresh: function () { renderAll(); },
    closeEditor: closeEditor,
    closeSettings: closeSettings,
    openDownloadForSong: openDownloadForSong,
    presentSong: presentSong,
    exportData: function () { return clone(store); },
    reloadFromStorage: reloadFromStorage,
  };

  // Build hidden markup now so the first open is instant.
  buildDom();
  bus.post({ type: 'hello' });
})();
