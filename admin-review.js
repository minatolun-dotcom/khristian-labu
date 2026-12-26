// Admin review + cloud queue UI. Split out of app.js; loaded before app.js and
// uses the same page globals (no module wrapper).
// ─── REVIEW / SYNC UI (Admin account) ───
function cloudAgo(value) {
  const t = typeof value === 'number' ? value : Date.parse(value || '');
  if (!t) return '';
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return m + ' min ago';
  const h = Math.round(m / 60);
  if (h < 24) return h + ' h ago';
  return Math.round(h / 24) + ' d ago';
}
// The queue paints from this cache before the network answers, so coming back to
// the admin page or switching a filter never shows an empty card first.
const cloudQueueCache = { pending: null, approved: null, rejected: null };
let _cloudQueueSeq = 0;
function cloudQueueItems() {
  if (cloudStatusFilter === 'pending') return cloudPending;
  return cloudQueueCache[cloudStatusFilter] || cloudReviewed || [];
}
// Optimistic bookkeeping: the row leaves the queue and the counters move before
// the server answers, so Approve/Reject feels immediate instead of waiting on a
// full layer download.
function cloudQueueDecide(id, decision) {
  const row = cloudPending.find(p => p && p.id === id) || null;
  cloudPending = cloudPending.filter(p => !p || p.id !== id);
  cloudQueueCache.pending = cloudPending;
  const n = row ? 1 : 0;
  cloudCounts.pending = Math.max(0, (Number(cloudCounts.pending) || 0) - n);
  if (decision === 'approved') cloudCounts.approved = (Number(cloudCounts.approved) || 0) + n;
  if (decision === 'rejected') cloudCounts.rejected = (Number(cloudCounts.rejected) || 0) + n;
  // The decided lists are now wrong; they refill when their tab is next opened.
  cloudQueueCache.approved = null;
  cloudQueueCache.rejected = null;
}
function cloudQueueHTML(loading) {
  const items = cloudQueueItems();
  const kindMap = cloudPendingTargetKinds();
  const combinedShown = new Set();
  let html = '<div class="cloud-bar"><span class="cloud-state">Review queue</span>'
    + '<button class="btn btn-primary" data-action="cloudCheckForUpdates">Sync now</button>'
    + '<button class="btn btn-ghost" data-action="openSyncHistory">History</button></div>';
  html += '<div class="cloud-filters" role="group" aria-label="Submission status">';
  [['pending', 'Pending'], ['approved', 'Approved'], ['rejected', 'Rejected']].forEach(([key, label]) => {
    const n = Number(cloudCounts[key]) || 0;
    html += '<button class="cloud-filter' + (cloudStatusFilter === key ? ' is-active' : '') + '" type="button" '
      + 'data-action="cloudFilter" data-status="' + key + '" aria-pressed="' + (cloudStatusFilter === key ? 'true' : 'false') + '">'
      + label + ' <b>' + n + '</b></button>';
  });
  html += '</div>';
  if (loading && !items.length) {
    html += '<div class="cloud-loading"><span class="btn-spinner" aria-hidden="true"></span><span>Loading ' + cloudStatusFilter + '…</span></div>';
  } else if (!items.length) {
    html += cloudStatusFilter === 'pending'
      ? '<div class="cloud-empty">Nothing waiting. Approved changes are already live on every device.</div>'
      : '<div class="cloud-empty">No ' + cloudStatusFilter + ' submissions yet.</div>';
  } else {
    if (cloudStatusFilter === 'pending' && items.length > 1) {
      html += '<div class="cloud-list-head"><span>' + items.length + ' changes waiting for review</span>'
        + '<button class="cloud-link" type="button" data-action="cloudApproveAll">Approve all</button></div>';
    }
    html += '<div class="cloud-list">';
    items.forEach(p => {
      const summary = p.summary || cloudDescribe(p.kind, p.payload);
      const songId = proposalTargetId(p);
      const kinds = songId ? kindMap.get(songId) : null;
      // One badge per song: repeating it on every row of the same song is noise.
      const combined = !!(kinds && kinds.has('song') && kinds.has('chord')) && !combinedShown.has(songId);
      if (combined) combinedShown.add(songId);
      const pendingRow = p.status === 'pending';
      const reviewer = !pendingRow && p.reviewed_by_name ? ' · ' + p.reviewed_by_name : '';
      html += '<div class="cloud-item">'
        + '<div class="cloud-item-main">'
        + '<div class="cloud-item-top"><span class="cloud-item-title">' + esc(proposalSongTitle(p)) + '</span>'
        + cloudItemBadgesHTML(p, combined) + '</div>'
        + '<div class="cloud-summary">' + esc(summary) + '</div>'
        + '<div class="cloud-meta">' + esc(p.submitter_name || 'Anonymous') + ' · ' + cloudAgo(p.created_at) + ' · #' + p.id + esc(reviewer) + '</div>'
        + (p.note && !pendingRow ? '<div class="cloud-reason">“' + esc(p.note) + '”</div>' : '')
        + '</div>'
        + '<div class="cloud-item-actions">'
        + '<button class="btn btn-ghost" type="button" data-action="reviewOpen" data-proposal-id="' + p.id + '">' + (pendingRow ? 'Review' : 'View') + '</button>'
        + (songId ? '<button class="btn btn-ghost" type="button" data-action="reviewHistory" data-song-id="' + escAttr(songId) + '" aria-label="History for this song">History</button>' : '')
        + (pendingRow
          ? '<button class="btn btn-primary" data-action="cloudApprove" data-proposal-id="' + p.id + '">Approve</button>'
            + '<button class="btn btn-ghost" data-action="cloudReject" data-proposal-id="' + p.id + '">Reject</button>'
          : '')
        + '</div></div>';
    });
    html += '</div>';
  }
  return html;
}
function paintCloudPanel(box) {
  if (!box) return;
  box.innerHTML = cloudQueueHTML(!cloudQueueCache.pending);
}
// One round of parallel reads; the panel is repainted from whatever came back.
async function cloudQueueLoad() {
  const seq = ++_cloudQueueSeq;
  const status = cloudStatusFilter;
  const jobs = [
    cloudReq('/api/admin/proposals').catch(() => null),
    cloudReq('/api/admin/proposals/counts').catch(() => null),
  ];
  if (status !== 'pending') jobs.push(cloudReq('/api/admin/proposals?status=' + status).catch(() => null));
  const [pending, counts, reviewed] = await Promise.all(jobs);
  if (seq !== _cloudQueueSeq) return false; // a newer load owns the panel now
  const box = document.getElementById('cloudPanel');
  if (!Array.isArray(pending) && !counts) {
    if (box) box.innerHTML = '<div class="cloud-bar"><span class="cloud-state">Review queue unavailable — check your connection.</span><button class="btn btn-ghost" type="button" data-action="renderCloudPanel">Retry</button></div>';
    return false;
  }
  if (Array.isArray(pending)) {
    cloudPending = pending;
    cloudQueueCache.pending = pending;
  }
  if (counts) cloudCounts = Object.assign({}, cloudCounts, counts);
  if (status !== 'pending') {
    cloudReviewed = Array.isArray(reviewed) ? reviewed : [];
    cloudQueueCache[status] = cloudReviewed;
  }
  if (seq !== _cloudQueueSeq) return false;
  paintCloudPanel(box);
  return true;
}
async function renderCloudPanel() {
  const box = document.getElementById('cloudPanel');
  if (!box) return;
  if (!CLOUD_ON) { box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  let s = cloudSession();
  if (!s && !(await cloudRestoreSession())) {
    box.innerHTML = '<div class="cloud-bar"><span class="cloud-state">Cloud review · admin sign-in required</span><button class="btn btn-ghost" data-action="openAdminAccount">Admin account</button></div>';
    return;
  }
  if (!(await cloudCheckAdmin())) {
    box.innerHTML = '<div class="cloud-bar"><span class="cloud-state">This signed-in account is not an admin.</span><button class="btn btn-ghost" data-action="openAdminAccount">Admin account</button></div>';
    return;
  }
  paintCloudPanel(box);   // cached queue now, network refresh behind it
  await cloudQueueLoad();
}
// ─── ADMIN REVIEW ───
// A submission is a patch (a complete proposed song, or a complete chord chart),
// so a review has three sides: what changed, the version that is published now,
// and the version approval would publish. `reviewCurrent` holds all three.
let reviewCurrent = null;
let reviewTab = 'changes';
let reviewBusy = false;
let reviewRejectId = null;
let reviewFlash = null;
// Chord chips in a review preview are positioned from the *reviewed* chart, not
// from the song the reader currently has open.
let _reviewPosChart = null;
let cloudCounts = { pending: 0, approved: 0, rejected: 0 };
let cloudStatusFilter = 'pending';
let cloudReviewed = [];

const VERSE_TYPE_LABEL = { v: 'Verse', c: 'Chorus', b: 'Bridge', p: 'Reference', pc: 'Pre-Chorus' };
const REVIEW_META_FIELDS = [
  ['title', 'Title'], ['author', 'Author'], ['number', 'Number'], ['key', 'Key'],
  ['solfa', 'Tune sheet'], ['solfa2', 'Tune 2 sheet'], ['solfaNote', 'Tune note'],
];

function proposalTargetId(proposal) {
  const payload = proposal && proposal.payload;
  if (!payload) return proposal && proposal.target ? proposal.target : '';
  if (typeof payload.id === 'string' && payload.id) return payload.id;
  if (typeof payload.from === 'string' && payload.from) return payload.from;
  return '';
}
function proposalSongTitle(proposal) {
  const payload = (proposal && proposal.payload) || {};
  if (proposal && proposal.kind === 'chord') {
    const found = songInCorpus(payload.id);
    return (found && found.song.title) || payload.title || payload.id || 'Song';
  }
  if (payload.song && payload.song.title) return payload.song.title;
  const found = songInCorpus(payload.id);
  return (found && found.song.title) || payload.id || 'Song';
}
function songInCorpus(id) {
  if (!id) return null;
  const books = Object.keys(SONGS);
  for (const cat of books) {
    const book = SONGS[cat];
    if (!book || !Array.isArray(book.songs)) continue;
    const song = book.songs.find(s => s && s.id === id);
    if (song) return { song, cat };
  }
  return null;
}
function isReferenceVerse(v) {
  return (v && (v.type || 'v')) === 'p' && (v.lines || []).some(l => /\bdoh\s+is\b/i.test(l));
}
function lyricVersesOf(song) {
  return ((song && song.verses) || []).filter(v => v && Array.isArray(v.lines) && !isReferenceVerse(v));
}
function keyMetaText(song) {
  const dohVerse = ((song && song.verses) || []).find(v => (v.type || 'v') === 'p' && (v.lines || []).some(l => /\bdoh\s+is\b/i.test(l)));
  if (!dohVerse) return (song && song.key) || '';
  const line = dohVerse.lines.find(l => /\bdoh\s+is\b/i.test(l)) || '';
  return line.replace(/^reference:\s*/i, '').trim();
}
// Same numbering convention as the reader: "Chorus 2" only when a song has two.
function verseLabels(verses) {
  const totals = {};
  (verses || []).forEach(v => { const t = VERSE_TYPE_LABEL[v.type] ? v.type : 'v'; totals[t] = (totals[t] || 0) + 1; });
  const seen = {};
  return (verses || []).map(v => {
    const t = VERSE_TYPE_LABEL[v.type] ? v.type : 'v';
    seen[t] = (seen[t] || 0) + 1;
    return VERSE_TYPE_LABEL[t] + (totals[t] > 1 ? ' ' + seen[t] : '');
  });
}

// ── generic sequence diff (LCS) ──
// Used for verse alignment, line alignment and word-level highlighting. Inputs
// are small (a hymn, not a corpus), so the table is cheap and exact.
function lcsOps(a, b) {
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { ops.push({ op: 'equal', a: i, b: j }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push({ op: 'del', a: i }); i++; }
    else { ops.push({ op: 'ins', b: j }); j++; }
  }
  while (i < n) { ops.push({ op: 'del', a: i }); i++; }
  while (j < m) { ops.push({ op: 'ins', b: j }); j++; }
  return ops;
}
function wordTokens(text) {
  return String(text || '').match(/\S+\s*/g) || [];
}
function wordDiff(before, after) {
  const A = wordTokens(before), B = wordTokens(after);
  const ops = lcsOps(A, B);
  let left = '', right = '';
  ops.forEach(o => {
    if (o.op === 'equal') { const t = esc(A[o.a]); left += t; right += t; }
    else if (o.op === 'del') left += '<del class="df-word-del">' + esc(A[o.a].trim()) + '</del> ';
    else right += '<ins class="df-word-ins">' + esc(B[o.b].trim()) + '</ins> ';
  });
  return { before: left.replace(/\s+$/, ''), after: right.replace(/\s+$/, '') };
}

// ── lyrics diff ──
// Verses align by type + exact content first, so an inserted verse never shifts
// the numbering of every verse after it. Leftover runs of removed and added
// verses pair up positionally as "modified", which is what a human reads.
function verseSignature(v) {
  return (v.type || 'v') + '|' + (v.lines || []).map(l => String(l).trim()).join('\n');
}
function diffLines(beforeLines, afterLines) {
  const A = (beforeLines || []).map(l => String(l));
  const B = (afterLines || []).map(l => String(l));
  const ops = lcsOps(A.map(l => l.trim()), B.map(l => l.trim()));
  const rows = [];
  let dels = [], ins = [];
  const flush = () => {
    const n = Math.max(dels.length, ins.length);
    for (let i = 0; i < n; i++) {
      if (dels[i] !== undefined && ins[i] !== undefined) {
        rows.push({ kind: 'mod', before: dels[i], after: ins[i], words: wordDiff(dels[i], ins[i]) });
      } else if (dels[i] !== undefined) rows.push({ kind: 'del', before: dels[i] });
      else rows.push({ kind: 'ins', after: ins[i] });
    }
    dels = []; ins = [];
  };
  ops.forEach(o => {
    if (o.op === 'equal') { flush(); rows.push({ kind: 'same', before: A[o.a], after: B[o.b] }); }
    else if (o.op === 'del') dels.push(A[o.a]);
    else ins.push(B[o.b]);
  });
  flush();
  return rows;
}
function diffSongLyrics(beforeSong, afterSong) {
  const A = lyricVersesOf(beforeSong);
  const B = lyricVersesOf(afterSong);
  const ops = lcsOps(A.map(verseSignature), B.map(verseSignature));
  const blocks = [];
  let dels = [], ins = [];
  const flush = () => {
    const n = Math.max(dels.length, ins.length);
    for (let i = 0; i < n; i++) {
      if (dels[i] && ins[i]) blocks.push({ kind: 'mod', before: dels[i], after: ins[i] });
      else if (dels[i]) blocks.push({ kind: 'del', before: dels[i] });
      else blocks.push({ kind: 'add', after: ins[i] });
    }
    dels = []; ins = [];
  };
  ops.forEach(o => {
    if (o.op === 'equal') { flush(); blocks.push({ kind: 'same', before: A[o.a], after: B[o.b] }); }
    else if (o.op === 'del') dels.push(A[o.a]);
    else ins.push(B[o.b]);
  });
  flush();
  const beforeLabels = verseLabels(A);
  const afterLabels = verseLabels(B);
  let ai = 0, bi = 0;
  blocks.forEach(block => {
    block.lines = diffLines(block.before ? block.before.lines : [], block.after ? block.after.lines : []);
    if (block.kind === 'same') {
      block.label = afterLabels[bi] || VERSE_TYPE_LABEL.v;
      block.type = block.after.type || 'v';
      ai++; bi++;
    } else if (block.kind === 'add') {
      block.label = afterLabels[bi] || VERSE_TYPE_LABEL.v;
      block.type = block.after.type || 'v';
      bi++;
    } else if (block.kind === 'del') {
      block.label = beforeLabels[ai] || VERSE_TYPE_LABEL.v;
      block.type = block.before.type || 'v';
      ai++;
    } else {
      block.label = afterLabels[bi] || beforeLabels[ai] || VERSE_TYPE_LABEL.v;
      block.type = (block.after && block.after.type) || (block.before && block.before.type) || 'v';
      ai++; bi++;
    }
  });
  return blocks;
}

// ── chord diff ──
// Charts anchor chords either at a character (`pos`) or a fraction (`at`) of the
// line. Both become character positions here, so a chord that merely moved is
// compared against the lyric character it lands on, not against a name list.
function lineChordSpecs(chart, vi, li, len) {
  if (!chart || !len) return [];
  const specs = ceChartSpecs(chart, vi, li);
  if (!Array.isArray(specs)) return [];
  return specs
    .filter(spec => spec && spec.ch)
    .map(spec => ({ ch: String(spec.ch), pos: ceSpecPos(spec, len) }))
    .sort((a, b) => a.pos - b.pos);
}
function matchChordLine(before, after) {
  const usedBefore = new Set(), usedAfter = new Set();
  const pairs = [];
  const take = (bi, ai, status) => {
    usedBefore.add(bi); usedAfter.add(ai);
    pairs.push({ before: before[bi], after: after[ai], status: status });
  };
  before.forEach((b, bi) => {
    const ai = after.findIndex((a, idx) => !usedAfter.has(idx) && a.pos === b.pos && a.ch === b.ch);
    if (ai >= 0) take(bi, ai, 'same');
  });
  before.forEach((b, bi) => {
    if (usedBefore.has(bi)) return;
    const ai = after.findIndex((a, idx) => !usedAfter.has(idx) && a.pos === b.pos);
    if (ai >= 0) take(bi, ai, 'changed');
  });
  before.forEach((b, bi) => {
    if (usedBefore.has(bi)) return;
    const ai = after.findIndex((a, idx) => !usedAfter.has(idx) && a.ch === b.ch);
    if (ai >= 0) take(bi, ai, 'moved');
  });
  return {
    pairs: pairs.sort((a, b) => a.before.pos - b.before.pos),
    removed: before.filter((_, i) => !usedBefore.has(i)),
    added: after.filter((_, i) => !usedAfter.has(i)),
  };
}
function diffChart(beforeChart, afterChart, song) {
  const verses = lyricVersesOf(song);
  const labels = verseLabels(verses);
  const blocks = [];
  verses.forEach((verse, vi) => {
    const lines = [];
    const lineCount = chart => {
      const vl = chart && Array.isArray(chart.verseLines) ? chart.verseLines[vi] : null;
      return Array.isArray(vl) ? vl.length : 0;
    };
    const count = Math.max((verse.lines || []).length, lineCount(beforeChart), lineCount(afterChart));
    for (let li = 0; li < count; li++) {
      const text = String((verse.lines || [])[li] || '');
      const len = text.length || 1;
      const before = lineChordSpecs(beforeChart, vi, li, len);
      const after = lineChordSpecs(afterChart, vi, li, len);
      const match = matchChordLine(before, after);
      const changed = match.pairs.some(p => p.status !== 'same') || match.removed.length || match.added.length;
      lines.push({ index: li, text: text, before: before, after: after, match: match, changed: changed });
    }
    blocks.push({ label: labels[vi] || VERSE_TYPE_LABEL.v, type: verse.type || 'v', lines: lines });
  });
  const beforeKey = (beforeChart && beforeChart.key) || '';
  const afterKey = (afterChart && afterChart.key) || '';
  return { blocks: blocks, keyChanged: !!beforeKey && !!afterKey && beforeKey !== afterKey, beforeKey: beforeKey, afterKey: afterKey };
}
function chartDiffCounts(chordDiff) {
  const counts = { added: 0, removed: 0, changed: 0, moved: 0, same: 0 };
  ((chordDiff && chordDiff.blocks) || []).forEach(block => block.lines.forEach(line => {
    line.match.pairs.forEach(p => { counts[p.status] = (counts[p.status] || 0) + 1; });
    counts.added += line.match.added.length;
    counts.removed += line.match.removed.length;
  }));
  return counts;
}
function lyricDiffCounts(blocks) {
  const counts = { lines: { same: 0, add: 0, del: 0, mod: 0 }, verses: { add: 0, del: 0, mod: 0, same: 0 } };
  (blocks || []).forEach(block => {
    counts.verses[block.kind] = (counts.verses[block.kind] || 0) + 1;
    (block.lines || []).forEach(row => { counts.lines[row.kind] = (counts.lines[row.kind] || 0) + 1; });
  });
  return counts;
}

// ── review model ──
function proposalCategories(proposal, publishedSong) {
  const payload = (proposal && proposal.payload) || {};
  const out = [];
  if (proposal.kind === 'chord') { out.push({ id: 'chords', label: 'Chords' }); return out; }
  if (proposal.kind === 'struct') { out.push({ id: 'structure', label: 'Labu' }); return out; }
  if (payload.op === 'delete') { out.push({ id: 'delete', label: 'Deletes the song' }); return out; }
  // A song published by an earlier approval may not be in the bundled corpus;
  // the server's published snapshot is the better "before" in that case.
  const found = publishedSong ? { song: publishedSong } : songInCorpus(payload.id);
  if (!found) { out.push({ id: 'new', label: 'New song' }); return out; }
  const next = payload.song || {};
  const prev = found.song;
  const prevVerses = JSON.stringify((prev.verses || []).map(v => [v.type || 'v', (v.lines || []).map(l => String(l).trim())]));
  const nextVerses = JSON.stringify((next.verses || []).map(v => [v.type || 'v', (v.lines || []).map(l => String(l).trim())]));
  if (prevVerses !== nextVerses) out.push({ id: 'lyrics', label: 'Lyrics' });
  if (REVIEW_META_FIELDS.some(([field]) => String(prev[field] == null ? '' : prev[field]) !== String(next[field] == null ? '' : next[field]))) {
    out.push({ id: 'details', label: 'Song details' });
  }
  if (!out.length) out.push({ id: 'nochange', label: 'No visible change' });
  return out;
}
function buildReview(proposal, published) {
  const id = proposalTargetId(proposal);
  const found = songInCorpus(id);
  const pub = published && typeof published === 'object' ? published : null;
  const publishedSong = pub && pub.song && typeof pub.song === 'object' ? pub.song : null;
  // "Original" is the published layer as the server replays it, so a device that
  // has not synced yet cannot show a stale before-picture. Fall back to the
  // synced corpus only when the server has nothing published for this song.
  const originalSong = publishedSong || (found ? found.song : null);
  const originalCat = publishedSong
    ? (pub.cat || (found && found.cat) || (proposal.payload && proposal.payload.cat) || '')
    : (found ? found.cat : ((proposal.payload && proposal.payload.cat) || ''));
  const localChart = found ? chordChartFor(found.song) : null;
  const review = {
    proposal: proposal,
    id: id,
    published: pub,
    cats: [],
    originalSong: originalSong,
    originalCat: originalCat,
    originalChart: (pub && pub.chart) ? pub.chart : localChart,
    proposedSong: null,
    proposedChart: null,
    deleted: false,
    deferred: false,
    invalid: '',
    stale: false,
    legacy: false,
    diff: [],
    chordDiff: null,
  };
  review.cats = proposalCategories(proposal, publishedSong);
  if (proposal.kind === 'song') {
    const payload = proposal.payload || {};
    if (payload.op === 'delete') review.deleted = true;
    else if (payload.song && typeof payload.song === 'object' && Array.isArray(payload.song.verses)) review.proposedSong = payload.song;
    else review.invalid = 'This submission does not contain a valid song.';
    if (!review.invalid && !review.originalSong && !review.deleted) review.deferred = true; // a brand-new song
    review.proposedChart = review.originalChart;
    if (!review.invalid && !review.deferred) review.proposalCats = review.cats;
  } else if (proposal.kind === 'chord') {
    const chart = proposal.payload && proposal.payload.chart;
    if (chart && typeof chart === 'object' && Array.isArray(chart.lines)) review.proposedChart = chart;
    else review.invalid = 'This submission does not contain a valid chord chart.';
    review.proposedSong = review.originalSong;
  }
  try {
    if (proposal.kind === 'song' && !review.invalid && !review.deferred && !review.deleted) {
      review.diff = diffSongLyrics(review.originalSong, review.proposedSong);
    }
    if (review.originalSong && review.proposedChart) {
      review.chordDiff = diffChart(review.originalChart, review.proposedChart, review.originalSong);
    }
  } catch (error) {
    review.invalid = review.invalid || 'This submission could not be compared.';
  }
  return review;
}

// ── review preview (renderer parity) ──
// Reuses the reader's own markup and chord machinery, with the reviewed chart
// standing in for the open song's chart. Nothing here is a second renderer.
function reviewSongHTML(song, chart, withChords) {
  if (!song) return '<div class="rv-empty">This song is not in the songbook yet — approval will add it.</div>';
  const verses = lyricVersesOf(song);
  const labels = verseLabels(verses);
  const meta = [];
  if (song.author) meta.push(esc(song.author));
  const key = keyMetaText(song);
  if (key) meta.push('Key: ' + esc(key));
  if (song.number) meta.push('No. ' + esc(song.number));
  let html = '<div class="rv-song"><div class="rv-song-head"><h2>' + esc(song.title) + '</h2>'
    + (meta.length ? '<div class="rv-song-meta">' + meta.join(' · ') + '</div>' : '') + '</div>';
  html += '<div class="rv-lyrics">' + verses.map((v, i) =>
    '<div class="verse ' + (VERSE_TYPE_LABEL[v.type] ? v.type : 'v') + '"><div class="verse-type ' + (VERSE_TYPE_LABEL[v.type] ? v.type : 'v') + '">'
    + labels[i] + '</div><p>' + esc((v.lines || []).join('\n')) + '</p></div>').join('') + '</div>';
  if (withChords) {
    html += chart
      ? chordSheetHTML(song, chart, { review: true })
      : '<div class="rv-chords-empty">No chord chart for this song.</div>';
  }
  return html + '</div>';
}

function reviewMetaDiffHTML(original, proposed) {
  const rows = [];
  REVIEW_META_FIELDS.forEach(([field, label]) => {
    const before = String((original || {})[field] == null ? '' : original[field]);
    const after = String((proposed || {})[field] == null ? '' : proposed[field]);
    if (before === after) return;
    rows.push('<div class="df-meta-row"><span class="df-meta-label">' + esc(label) + '</span>'
      + (before ? '<del>' + esc(before) + '</del>' : '<span class="df-meta-none">empty</span>')
      + '<span class="df-meta-arrow" aria-hidden="true">→</span>'
      + (after ? '<ins>' + esc(after) + '</ins>' : '<span class="df-meta-none">removed</span>') + '</div>');
  });
  if (!rows.length) return '';
  return '<div class="df-meta"><div class="df-section-title">Song details</div>' + rows.join('') + '</div>';
}

function reviewVerseRowsHTML(block) {
  return (block.lines || []).map(row => {
    if (row.kind === 'same') {
      return '<div class="df-row df-same"><span class="df-sign" aria-hidden="true">·</span><p>' + esc(row.after) + '</p></div>';
    }
    if (row.kind === 'del') {
      return '<div class="df-row df-del"><span class="df-sign" aria-hidden="true">−</span><p>' + esc(row.before) + '</p></div>';
    }
    if (row.kind === 'ins') {
      return '<div class="df-row df-ins"><span class="df-sign" aria-hidden="true">+</span><p>' + esc(row.after) + '</p></div>';
    }
    return '<div class="df-row df-mod"><span class="df-sign" aria-hidden="true">±</span><p>'
      + '<span class="df-before">' + row.words.before + '</span>'
      + '<span class="df-after">' + row.words.after + '</span></p></div>';
  }).join('');
}

function lyricChangesHTML(review) {
  let html = '';
  const blocks = review.diff || [];
  if (review.deleted) {
    html += '<div class="df-alert df-alert-del"><strong>This submission deletes the song.</strong>'
      + '<span>Approving removes “' + esc(review.originalSong ? review.originalSong.title : review.id) + '” from its songbook.</span></div>';
  }
  const meta = reviewMetaDiffHTML(review.originalSong, review.proposedSong);
  if (meta) html += meta;
  if (!blocks.length && !review.deferred) {
    html += '<div class="df-empty">No lyric changes in this submission.</div>';
  }
  blocks.forEach(block => {
    const badge = block.kind === 'same' ? 'unchanged' : block.kind === 'mod' ? 'modified' : block.kind === 'add' ? 'added' : 'removed';
    html += '<section class="df-block df-' + block.kind + '">'
      + '<div class="df-verse-head"><span class="df-verse-label">' + esc(block.label) + '</span>'
      + '<span class="df-badge">' + badge + '</span></div>'
      + reviewVerseRowsHTML(block) + '</section>';
  });
  if (review.deferred) {
    html += '<div class="df-block df-add"><div class="df-verse-head"><span class="df-verse-label">New song</span><span class="df-badge">added</span></div>'
      + (review.proposedSong ? '<div class="df-row df-ins"><span class="df-sign" aria-hidden="true">+</span><p>' + esc(review.proposedSong.title) + '</p></div>' : '')
      + '<p class="df-note">Approval adds it to ' + esc(review.originalCat || (review.proposal.payload && review.proposal.payload.cat) || 'its songbook') + ' and marks it for review of the printed sheet.</p></div>';
  }
  return html;
}

function chordChipHTML(entry, cls, len) {
  const pct = len > 1 ? (entry.pos / (len - 1)) * 100 : 0;
  const left = Math.max(0, Math.min(100, pct));
  const shift = left < 6 ? 0 : left > 94 ? 100 : 50;
  return '<span class="rv-chord ' + cls + '" data-pct="' + left.toFixed(2) + '" data-shift="' + shift + '">'
    + esc(entry.ch) + '</span>';
}
function chordDiffLineHTML(line) {
  if (!line.changed) {
    return '<div class="df-chord-line is-same"><div class="rv-chord-row">'
      + (line.after.length ? line.after.map(e => chordChipHTML(e, 'is-same', line.text.length || 1)).join('') : '<span class="rv-chord-none">no chords</span>')
      + '</div><p class="df-chord-text">' + esc(line.text || ' ') + '</p></div>';
  }
  const notes = [];
  line.match.pairs.forEach(pair => {
    if (pair.status === 'changed') notes.push(esc(pair.before.ch) + ' → ' + esc(pair.after.ch));
    else if (pair.status === 'moved') notes.push(esc(pair.after.ch) + ' moved');
  });
  line.match.removed.forEach(entry => notes.push('−' + esc(entry.ch)));
  line.match.added.forEach(entry => notes.push('+' + esc(entry.ch)));
  return '<div class="df-chord-line is-changed">'
    + '<div class="rv-chord-row is-before">' + line.before.map(e => {
      const pair = line.match.pairs.find(p => p.before === e);
      const cls = !pair ? 'is-del' : pair.status === 'same' ? 'is-same' : 'is-old';
      return chordChipHTML(e, cls, line.text.length || 1);
    }).join('') + '</div>'
    + '<div class="rv-chord-row is-after">' + line.after.map(e => {
      const pair = line.match.pairs.find(p => p.after === e);
      const cls = !pair ? 'is-add' : pair.status === 'same' ? 'is-same' : 'is-new';
      return chordChipHTML(e, cls, line.text.length || 1);
    }).join('') + '</div>'
    + '<p class="df-chord-text">' + esc(line.text || ' ') + '</p>'
    + '<div class="df-chord-notes">' + notes.join(' · ') + '</div></div>';
}
function chordChangesHTML(review) {
  const diff = review.chordDiff;
  if (!diff) return '<div class="df-empty">No chord chart to compare.</div>';
  const counts = chartDiffCounts(diff);
  if (!counts.added && !counts.removed && !counts.changed && !counts.moved && !diff.keyChanged) {
    return '<div class="df-empty">This submission does not change any chord.</div>';
  }
  let html = diff.keyChanged
    ? '<div class="df-key-change">Key <del>' + esc(diff.beforeKey) + '</del> <span aria-hidden="true">→</span> <ins>' + esc(diff.afterKey) + '</ins></div>'
    : '';
  if (counts.removed || counts.changed || counts.moved) {
    html += '<div class="df-legend"><span class="df-legend-item"><i class="rv-chord is-del"></i>removed</span>'
      + '<span class="df-legend-item"><i class="rv-chord is-old"></i>was</span>'
      + '<span class="df-legend-item"><i class="rv-chord is-new"></i>now</span>'
      + '<span class="df-legend-item"><i class="rv-chord is-add"></i>added</span></div>';
  }
  diff.blocks.forEach(block => {
    const changed = block.lines.some(l => l.changed);
    html += '<section class="df-block df-chord-verse' + (changed ? ' df-mod' : ' df-same') + '">'
      + '<div class="df-verse-head"><span class="df-verse-label">' + esc(block.label) + '</span>'
      + (changed ? '<span class="df-badge">chords changed</span>' : '<span class="df-badge">unchanged</span>') + '</div>'
      + block.lines.map(chordDiffLineHTML).join('') + '</section>';
  });
  return html;
}
function reviewSummaryText(review) {
  if (review.invalid) return review.invalid;
  const bits = [];
  const lyric = lyricDiffCounts(review.diff);
  const verseChanges = lyric.verses.add + lyric.verses.del + lyric.verses.mod;
  if (verseChanges) bits.push(verseChanges + ' verse' + (verseChanges === 1 ? '' : 's') + ' changed');
  const lineChanges = lyric.lines.add + lyric.lines.del + lyric.lines.mod;
  if (lineChanges) bits.push(lineChanges + ' line' + (lineChanges === 1 ? '' : 's'));
  const chords = chartDiffCounts(review.chordDiff);
  const chordTotal = chords.added + chords.removed + chords.changed + chords.moved;
  if (chordTotal) bits.push(chordTotal + ' chord' + (chordTotal === 1 ? '' : 's') + ' changed');
  if (review.chordDiff && review.chordDiff.keyChanged) bits.push('key changed');
  if (review.deleted) bits.push('deletes the song');
  if (review.deferred) bits.push('new song');
  return bits.length ? bits.join(' · ') : 'No content changes in this submission';
}
function reviewCatChipsHTML(cats) {
  return (cats || []).map(cat => '<span class="rv-cat rv-cat-' + escAttr(cat.id) + '">' + esc(cat.label) + '</span>').join('');
}
function reviewNoticeHTML(type, text) {
  return '<div class="review-notice is-' + type + '">' + esc(text) + '</div>';
}
function applyReviewChipPositions(root) {
  if (!root) return;
  root.querySelectorAll('.rv-chord[data-pct]').forEach(el => {
    el.style.setProperty('--rv-left', el.dataset.pct + '%');
    el.style.setProperty('--rv-shift', (el.dataset.shift || '50') + '%');
  });
}

// ── review page ──
function reviewErrorFrom(error) {
  const raw = cloudErrorText(error);
  if (/changed after this was submitted|stale|conflict/i.test(raw)) {
    return 'This song changed after the submission was made, so approving would overwrite that change. Sync, then ask for a fresh submission (or reject this one).';
  }
  if (/already reviewed|reviewed by someone else/i.test(raw)) {
    return 'Someone already reviewed this submission. Reload the queue to see the current state.';
  }
  return raw;
}
async function openReview(id, push) {
  if (!CLOUD_ON) return;
  reviewCurrent = null;
  reviewFlash = null;
  reviewTab = 'changes';
  reviewBusy = false;
  _reviewPosChart = null;
  chordTranspose = 0;
  showView('review');
  if (push !== false) navPush();
  window.scrollTo(0, 0);
  document.getElementById('reviewKicker').textContent = 'Submission #' + id;
  document.getElementById('reviewTitle').textContent = 'Loading…';
  document.getElementById('reviewMeta').textContent = '';
  document.getElementById('reviewCats').innerHTML = '';
  document.getElementById('reviewSummary').textContent = '';
  document.getElementById('reviewNotice').hidden = true;
  document.getElementById('reviewBar').hidden = true;
  document.getElementById('reviewBody').innerHTML = '<div class="rv-loading"><span class="btn-spinner" aria-hidden="true"></span><span>Loading submission…</span></div>';
  let proposal = null;
  let published = null;
  try {
    proposal = await cloudReq('/api/admin/proposals/' + Number(id));
    if (proposal && proposal.published && typeof proposal.published === 'object') published = proposal.published;
  } catch (error) {
    // Older Workers have no detail route; the queue row already carries the patch.
    proposal = cloudPending.concat(cloudReviewed).find(p => Number(p.id) === Number(id)) || null;
    if (!proposal) reviewCurrent = { error: reviewErrorFrom(error) };
  }
  if (!reviewCurrent) {
    if (!proposal) reviewCurrent = { error: 'This submission could not be loaded. It may already have been reviewed.' };
    else {
      reviewCurrent = buildReview(proposal, published);
      reviewCurrent.stale = !!(proposal.stale);
      // Proposals written before revision tracking existed have no fingerprint.
      // The Worker answers with `legacy` (and still checks the publish clock).
      reviewCurrent.legacy = proposal.legacy != null
        ? !!proposal.legacy
        : proposal.status === 'pending' && proposal.base_rev == null;
    }
  }
  const loaded = reviewCurrent;
  renderReview();
  // Deep link back into a review after a reload/back gesture.
  navReplaceReview(id);
  // Chaining to the next submission needs the queue; a direct link has none yet.
  if (loaded && !cloudPending.length) {
    cloudReq('/api/admin/proposals').then(rows => {
      if (!Array.isArray(rows) || reviewCurrent !== loaded || cloudPending.length) return;
      cloudPending = rows;
      if (loaded.proposal && loaded.proposal.status !== 'pending') renderReview();
    }).catch(() => {});
  }
}
function nextPendingProposal(excludeId) {
  const hit = cloudPending.find(p => p && p.status === 'pending' && Number(p.id) !== Number(excludeId));
  return hit || null;
}
function cloudPendingLength() {
  return cloudPending.filter(p => p && p.status === 'pending').length;
}
function reviewNext() {
  const cur = reviewCurrent;
  const next = nextPendingProposal(cur && cur.proposal ? cur.proposal.id : null);
  if (!next) return;
  reviewFlash = null;
  openReview(next.id);
}
function navReplaceReview(id) {
  if (_restoring) return;
  try { history.replaceState(Object.assign(buildState(), { proposalId: Number(id) }), ''); } catch (e) {}
}
function renderReview() {
  const cur = reviewCurrent;
  const titleEl = document.getElementById('reviewTitle');
  const metaEl = document.getElementById('reviewMeta');
  const kickerEl = document.getElementById('reviewKicker');
  const catsEl = document.getElementById('reviewCats');
  const summaryEl = document.getElementById('reviewSummary');
  const noticeEl = document.getElementById('reviewNotice');
  const body = document.getElementById('reviewBody');
  const bar = document.getElementById('reviewBar');
  document.querySelectorAll('#reviewTabs .review-tab').forEach(tab => {
    const on = tab.dataset.tab === reviewTab;
    tab.classList.toggle('is-active', on);
    tab.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  body.classList.toggle('is-plain', reviewTab !== 'changes');
  if (!cur) return;
  if (cur.error) {
    kickerEl.textContent = 'Review';
    titleEl.textContent = 'Submission unavailable';
    metaEl.textContent = '';
    catsEl.innerHTML = '';
    summaryEl.textContent = '';
    noticeEl.hidden = false;
    noticeEl.className = 'review-notice is-error';
    noticeEl.textContent = cur.error;
    body.innerHTML = '';
    bar.hidden = true;
    return;
  }
  const proposal = cur.proposal;
  const pending = proposal.status === 'pending';
  kickerEl.textContent = pending ? 'Pending review · #' + proposal.id : 'Reviewed · #' + proposal.id + ' · ' + proposal.status;
  titleEl.textContent = proposalSongTitle(proposal);
  const metaBits = [
    proposal.submitter_name ? proposal.submitter_name : 'Anonymous',
    cloudAgo(proposal.created_at),
    cur.originalCat ? cloudBookName(cur.originalCat) : '',
    proposal.kind === 'chord' ? 'Chord chart' : 'Song content',
  ].filter(Boolean);
  metaEl.textContent = metaBits.join(' · ');
  catsEl.innerHTML = reviewCatChipsHTML(cur.cats);
  summaryEl.textContent = cur.invalid ? cur.invalid : reviewSummaryText(cur);
  const nextPending = pending ? null : nextPendingProposal(cur.proposal.id);
  bar.hidden = !pending && !nextPending;
  document.querySelectorAll('#reviewBar .btn').forEach(btn => { btn.disabled = false; });
  const rejectBtn = document.querySelector('#reviewBar .review-bar-reject');
  const approveBtn = document.querySelector('#reviewBar .review-bar-approve');
  const nextBtn = document.querySelector('#reviewBar .review-bar-next');
  if (rejectBtn) rejectBtn.hidden = !pending;
  if (approveBtn) {
    approveBtn.hidden = !pending;
    // A stale submission is refused by the Worker; do not offer the tap at all.
    approveBtn.disabled = !!cur.stale;
  }
  if (nextBtn) {
    nextBtn.hidden = !nextPending;
    if (nextPending) nextBtn.textContent = 'Review next pending (' + cloudPendingLength() + ')';
  }
  let notice = '';
  if (reviewFlash) {
    notice = reviewNoticeHTML(reviewFlash.type, reviewFlash.text);
  } else if (!pending) {
    // reviewNoticeHTML escapes its text, so these go in raw — escaping them
    // here too showed a reviewer name containing "&" as "&amp;".
    const who = proposal.reviewed_by_name ? ' by ' + proposal.reviewed_by_name : '';
    notice = reviewNoticeHTML('info', 'This submission was ' + proposal.status + who
      + (proposal.reviewed_at ? ' ' + cloudAgo(proposal.reviewed_at) : '') + '.'
      + (proposal.note ? ' Reason: ' + proposal.note : ''));
  }
  if (cur.invalid) notice = reviewNoticeHTML('error', cur.invalid);
  let noticeType = notice ? 'info' : '';
  if (notice) noticeType = /is-error/.test(notice) ? 'error' : 'info';
  if (pending && cur.stale) {
    notice = reviewNoticeHTML('warn', 'This song changed after the submission was made (another approval or a direct edit). Approving it would overwrite that change, so the Worker will refuse it — sync the songbook and ask for a fresh submission, or reject this one.');
    noticeType = 'warn';
  } else if (pending && cur.legacy) {
    const legacyNote = reviewNoticeHTML('warn', 'Submitted before revision tracking, so there is no fingerprint to compare. Nothing has been published for this song since, but check Original before approving — if that is wrong the Worker will refuse it.');
    notice = notice ? legacyNote + notice : legacyNote;
    noticeType = 'warn';
  }
  noticeEl.hidden = !notice;
  if (notice) { noticeEl.className = 'review-notice is-' + noticeType; noticeEl.innerHTML = notice; }
  else { noticeEl.className = 'review-notice'; noticeEl.textContent = ''; }
  if (reviewTab === 'original') {
    body.innerHTML = '<div class="rv-pane"><div class="rv-pane-head">Published now</div>'
      + reviewSongHTML(cur.originalSong, cur.originalChart, true) + '</div>';
    _reviewPosChart = cur.originalChart;
  } else if (reviewTab === 'proposed') {
    if (cur.deleted) {
      body.innerHTML = '<div class="rv-pane"><div class="df-alert df-alert-del"><strong>Approving deletes this song.</strong>'
        + '<span>It disappears from its songbook on every device.</span></div></div>';
      _reviewPosChart = null;
    } else if (cur.invalid) {
      body.innerHTML = '<div class="rv-pane"><div class="rv-empty">' + esc(cur.invalid) + '</div></div>';
      _reviewPosChart = null;
    } else {
      body.innerHTML = '<div class="rv-pane"><div class="rv-pane-head">After approval</div>'
        + reviewSongHTML(cur.proposedSong, cur.proposedChart, true) + '</div>';
      _reviewPosChart = cur.proposedChart;
    }
  } else {
    _reviewPosChart = null;
    let changes = '';
    if (proposal.kind === 'struct') {
      changes = reviewStructChangesHTML(proposal);
    } else {
      changes = lyricChangesHTML(cur);
      if (proposal.kind === 'chord' || (cur.chordDiff && chartDiffCounts(cur.chordDiff).changed)) {
        changes += '<div class="df-section-title">Chords</div>' + chordChangesHTML(cur);
      } else if (proposal.kind === 'song') {
        changes += '<p class="df-note">Chord chart is unchanged by this submission.</p>';
      }
    }
    body.innerHTML = '<div class="rv-pane">' + changes + '</div>';
  }
  applyReviewChipPositions(body);
  if (_reviewPosChart) layoutChordSheetPositions(body);
}
function reviewStructChangesHTML(proposal) {
  const payload = proposal.payload || {};
  const labels = {
    addGroup: 'New main songbook', addBook: 'New songbook', renameGroup: 'Rename main songbook',
    renameBook: 'Rename songbook', deleteBook: 'Delete songbook', deleteGroup: 'Delete main songbook',
  };
  const song = payload.song || {};
  const rows = [];
  if (payload.id) rows.push('<div class="df-meta-row"><span class="df-meta-label">Target ID</span><span>' + esc(payload.id) + '</span></div>');
  if (song.name) rows.push('<div class="df-meta-row"><span class="df-meta-label">Name</span><ins>' + esc(song.name) + '</ins></div>');
  if (song.desc) rows.push('<div class="df-meta-row"><span class="df-meta-label">Description</span><ins>' + esc(song.desc) + '</ins></div>');
  if (Array.isArray(song.books)) rows.push('<div class="df-meta-row"><span class="df-meta-label">Books</span><span>' + esc(song.books.join(', ')) + '</span></div>');
  return '<div class="df-block df-mod"><div class="df-verse-head"><span class="df-verse-label">'
    + esc(labels[payload.op] || 'Songbook change') + '</span><span class="df-badge">structure</span></div>'
    + (rows.length ? '<div class="df-meta">' + rows.join('') + '</div>' : '')
    + '<p class="df-note">Songbook structure changes are reviewed here; the library tree updates when this is approved.</p></div>';
}
function setReviewTab(tab) {
  if (!['changes', 'original', 'proposed'].includes(tab) || tab === reviewTab) return;
  reviewTab = tab;
  renderReview();
  window.scrollTo(0, 0);
}
function closeReview(push) {
  _reviewPosChart = null;
  reviewCurrent = null;
  cloudStatusFilter = 'pending';
  openAdminAccount(push);
}
async function reviewApprove(btn) {
  const cur = reviewCurrent;
  if (reviewBusy || !cur || !cur.proposal || cur.proposal.status !== 'pending') return;
  if (cur.stale) {
    reviewFlash = { type: 'error', text: 'This song changed after the submission was made, so it cannot be approved as reviewed. Sync the songbook and ask for a fresh submission, or reject this one.' };
    renderReview();
    return;
  }
  if (cur.legacy) {
    confirmDangerous(
      'Submission #' + cur.proposal.id + ' was made before revision tracking, so this build cannot detect whether “' + proposalSongTitle(cur.proposal) + '” changed since. Approve only if the Original tab looks right.',
      'Approve anyway',
      () => { reviewApproveNow(btn); },
    );
    return;
  }
  await reviewApproveNow(btn);
}
async function reviewApproveNow(btn) {
  const cur = reviewCurrent;
  if (reviewBusy || !cur || !cur.proposal || cur.proposal.status !== 'pending') return;
  reviewBusy = true;
  const noticeEl = document.getElementById('reviewNotice');
  const approveBtn = document.querySelector('#reviewBar .review-bar-approve');
  setCloudButtonBusy(approveBtn, true, 'Approving…');
  noticeEl.hidden = true;
  try {
    await cloudReq('/api/admin/approve', { body: { ids: [cur.proposal.id] } });
    const title = proposalSongTitle(cur.proposal);
    cur.proposal.status = 'approved';
    cloudQueueDecide(cur.proposal.id, 'approved');
    reviewFlash = null;
    // The decision lands in the published layer in the background; the admin is
    // sent back to the queue where that decision is visible straight away.
    cloudAfterReview();
    closeReview();
    showAdminAccountMsg('Approved “' + title + '”. Published — every device picks it up on its next sync.');
  } catch (error) {
    reviewFlash = { type: 'error', text: reviewErrorFrom(error) };
    renderReview();
  } finally {
    reviewBusy = false;
    if (approveBtn && approveBtn.isConnected) setCloudButtonBusy(approveBtn, false);
  }
}
function reviewReject(btn) {
  const cur = reviewCurrent;
  if (!cur || !cur.proposal || cur.proposal.status !== 'pending') return;
  reviewRejectId = cur.proposal.id;
  const lead = document.getElementById('reviewRejectLead');
  if (lead) lead.textContent = '“' + proposalSongTitle(cur.proposal) + '” from '
    + (cur.proposal.submitter_name || 'Anonymous') + ' will be rejected. The published song is not touched.';
  const reason = document.getElementById('reviewRejectReason');
  if (reason) reason.value = '';
  const err = document.getElementById('reviewRejectErr');
  if (err) err.textContent = '';
  openModal('reviewRejectModal');
  setTimeout(() => document.getElementById('reviewRejectReason')?.focus(), 80);
}
function closeReviewReject() {
  reviewRejectId = null;
  closeModal('reviewRejectModal');
}
async function confirmReviewReject(btn) {
  const id = reviewRejectId;
  if (reviewBusy || !id) return;
  reviewBusy = true;
  const reasonEl = document.getElementById('reviewRejectReason');
  const note = reasonEl ? reasonEl.value.trim().slice(0, 300) : '';
  const err = document.getElementById('reviewRejectErr');
  if (err) err.textContent = '';
  setCloudButtonBusy(btn, true, 'Rejecting…');
  try {
    await cloudReq('/api/admin/reject', { body: { ids: [id], note: note } });
    const title = reviewCurrent && reviewCurrent.proposal ? proposalSongTitle(reviewCurrent.proposal) : 'Submission #' + id;
    cloudQueueDecide(id, 'rejected');
    closeModal('reviewRejectModal');
    reviewRejectId = null;
    reviewFlash = null;
    // Same as approving: back to the queue, with the rejection noted there.
    closeReview();
    showAdminAccountMsg('Rejected “' + title + '”. Nothing was published.');
    cloudQueueLoad();
  } catch (error) {
    if (err) err.textContent = reviewErrorFrom(error);
  } finally {
    reviewBusy = false;
    if (btn && btn.isConnected) setCloudButtonBusy(btn, false);
  }
}

// ── per-song moderation history (admin only) ──
async function openReviewHistory(songId) {
  if (!songId) return;
  const body = document.getElementById('reviewHistoryBody');
  const title = document.getElementById('reviewHistoryTitle');
  if (title) title.textContent = 'History · ' + ((songInCorpus(songId) || {}).song || {}).title || songId;
  if (body) body.innerHTML = '<div class="rv-loading"><span class="btn-spinner" aria-hidden="true"></span><span>Loading history…</span></div>';
  openModal('reviewHistoryModal');
  let data = null;
  try { data = await cloudReq('/api/admin/song-revisions?id=' + encodeURIComponent(songId)); } catch (error) { data = null; }
  if (!body) return;
  if (!data) { body.innerHTML = '<p class="review-history-empty">History is unavailable right now.</p>'; return; }
  const published = (data.published || []).slice().sort((a, b) => Number(b.seq) - Number(a.seq));
  const reviewed = data.reviewed || [];
  let html = '';
  html += '<div class="rv-history-block"><div class="df-section-title">Published revisions (' + published.length + ')</div>';
  html += published.length ? published.map(row => '<div class="rv-history-row">'
    + '<span class="rv-history-when">' + esc(cloudAgo(row.published_at)) + '</span>'
    + '<span class="rv-history-what">' + esc(row.kind === 'chord' ? 'Chord chart' : 'Song content') + '</span>'
    + (row.proposal_id ? '<span class="rv-history-who">from review #' + row.proposal_id + '</span>' : '<span class="rv-history-who">direct admin edit</span>')
    + '</div>').join('') : '<p class="review-history-empty">Nothing published for this song yet.</p>';
  html += '</div><div class="rv-history-block"><div class="df-section-title">Decisions (' + reviewed.length + ')</div>';
  html += reviewed.length ? reviewed.map(row => '<div class="rv-history-row is-' + esc(row.status) + '">'
    + '<span class="rv-history-when">' + esc(cloudAgo(row.reviewed_at || row.created_at)) + '</span>'
    + '<span class="rv-history-what">' + esc(row.status === 'approved' ? 'Approved' : 'Rejected')
    + ' · ' + esc(row.submitter_name || 'Anonymous') + '</span>'
    + '<span class="rv-history-who">' + esc(row.reviewed_by_name || 'admin')
    + (row.note ? ' — ' + esc(row.note) : '') + '</span></div>').join('') : '<p class="review-history-empty">No decisions recorded yet.</p>';
  html += '</div>';
  body.innerHTML = html;
}
function closeReviewHistory() { closeModal('reviewHistoryModal'); }

// ── dashboard ──
function cloudPendingTargetKinds() {
  const map = new Map();
  cloudPending.forEach(p => {
    const id = proposalTargetId(p);
    if (!id) return;
    if (!map.has(id)) map.set(id, new Set());
    map.get(id).add(p.kind);
  });
  return map;
}
function cloudItemBadgesHTML(proposal, combined) {
  const badges = [];
  if (proposal.status && proposal.status !== 'pending') {
    badges.push('<span class="cloud-badge is-' + esc(proposal.status) + '">' + esc(proposal.status) + '</span>');
  }
  proposalCategories(proposal).forEach(cat => badges.push('<span class="cloud-badge">' + esc(cat.label) + '</span>'));
  if (combined) badges.push('<span class="cloud-badge is-combined">Lyrics + chords</span>');
  // Written before migration 0003: approval cannot check whether the song moved.
  if (proposal.status === 'pending' && proposal.base_rev == null) {
    badges.push('<span class="cloud-badge is-legacy">pre-tracking</span>');
  }
  return badges.join('');
}
async function cloudSetFilter(status) {
  if (!['pending', 'approved', 'rejected'].includes(status)) return;
  cloudStatusFilter = status;
  // Cached rows for this tab paint immediately; the refresh lands behind them.
  paintCloudPanel(document.getElementById('cloudPanel'));
  await cloudQueueLoad();
}

function cloudErrorText(error) {
  // No response at all — see cloudReq(). "Failed to fetch" is a developer string
  // that leaves a user no way to tell a dead Worker from a bad password.
  if (error && error.cloudUnreachable) {
    if (error.timeout) return 'The cloud service is taking too long to answer. Try again in a moment.';
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return 'You’re offline. Reconnect to the internet and try again.';
    }
    return 'Can’t reach the cloud service. It may be down for a moment — try again in a minute.';
  }
  const raw = error && error.message ? error.message : 'Request failed';
  const brace = raw.indexOf('{');
  if (brace !== -1) {
    try {
      const data = JSON.parse(raw.slice(brace));
      if (data && (data.message || data.error)) return data.message || data.error;
    } catch (e) {}
  }
  return raw.replace(/^cloud \d+\s*/, '') || 'Request failed';
}
// An inline error under a form vanishes with the form, and the sync loop can fail
// without any form on screen at all. The admin banner keeps the fact on the page
// and clears itself only once a request answers again.
function cloudBannerCopy(error) {
  if (!error) return null;
  if (error.timeout) return {
    title: 'The cloud service is slow to answer',
    text: 'It may be busy. Changes are saved on this device and will sync once it responds.',
  };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return {
    title: 'You’re offline',
    text: 'Changes are saved on this device and will sync when you reconnect.',
  };
  return {
    title: 'Can’t reach the cloud service',
    text: 'It may be down for a moment. Changes are saved on this device and will sync when it’s back.',
  };
}
function renderCloudDownBanner() {
  const copy = cloudBannerCopy(typeof cloudDownError === 'function' ? cloudDownError() : null);
  document.querySelectorAll('.cloud-down-banner').forEach(el => {
    el.hidden = !copy;
    if (!copy) return;
    const title = el.querySelector('.cloud-down-title');
    const text = el.querySelector('.cloud-down-text');
    if (title) title.textContent = copy.title;
    if (text) text.textContent = copy.text;
  });
}
async function cloudProbe() {
  if (!CLOUD_ON) return false;
  try { await cloudReq('/api/health', { timeout: 6000 }); return true; }
  catch (e) { return false; }
}
async function cloudBannerRetry(btn) {
  if (!btn || btn.disabled) return;
  const idle = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Checking…';
  try { await cloudProbe(); }
  finally {
    if (btn.isConnected) { btn.disabled = false; btn.textContent = idle; }
    renderCloudDownBanner();
  }
}
if (typeof window !== 'undefined') window.addEventListener('labu-cloud-status', renderCloudDownBanner);
async function cloudSignInWith(login, pass, err, btn, passInput, onSuccess) {
  if (err) err.textContent = '';
  if (!login || !pass) {
    if (err) err.textContent = 'Email or username and password are required';
    return false;
  }
  // The request takes a moment; the spinner is the only thing proving the tap
  // registered, so it goes up before the network call.
  setCloudButtonBusy(btn, true, 'Signing in…');
  try {
    const d = await cloudReq('/api/login', {
      body: { login: login, password: pass },
    });
    if (!d || !d.user) throw new Error('Sign in failed');
    // The Worker sets an HttpOnly cookie. Keep only display data in memory.
    cloudSaveSession({ email: (d.user && (d.user.email || d.user.login)) || login, user: d.user || null });
    _cloudCookieChecked = true;
    cloudAdmin = false;
    if (!(await cloudCheckAdmin())) {
      cloudSaveSession(null);
      throw new Error('This account is not an admin.');
    }
    if (passInput) passInput.value = '';
    await cloudLoadLayer(true);
    if (onSuccess) await onSuccess();
    return true;
  } catch (e) {
    if (err) err.textContent = cloudErrorText(e);
    return false;
  } finally { if (btn && btn.isConnected) setCloudButtonBusy(btn, false); }
}
async function cloudSignOut() {
  try {
    // Revoke the HttpOnly cookie even if the local panel was already cleared.
    await cloudReq('/api/auth/sign-out', { body: {} });
  } catch (e) {}
  cloudSaveSession(null);
  _cloudCookieChecked = true;
  cloudAdmin = false;
  cloudPending = [];
  if (currentView === 'adminAccount') await renderAdminAccount();
  else renderCloudPanel();
}
function setCloudButtonBusy(btn, busy, label) {
  if (!btn) return;
  const idle = btn.dataset.idleLabel || btn.textContent.trim();
  btn.dataset.idleLabel = idle;
  clearTimeout(btn._cloudFeedbackTimer);
  if (!busy) {
    btn.disabled = false;
    btn.classList.remove('is-busy', 'is-done');
    btn.removeAttribute('aria-busy');
    btn.textContent = idle;
    return;
  }
  btn.disabled = true;
  btn.classList.remove('is-done');
  btn.classList.add('is-busy');
  btn.setAttribute('aria-busy', 'true');
  btn.replaceChildren();
  const spinner = document.createElement('span');
  spinner.className = 'btn-spinner';
  spinner.setAttribute('aria-hidden', 'true');
  const text = document.createElement('span');
  text.textContent = label || idle;
  btn.append(spinner, text);
}
function flashCloudButton(btn, label) {
  if (!btn) return;
  const idle = btn.dataset.idleLabel || btn.textContent.trim();
  btn.dataset.idleLabel = idle;
  clearTimeout(btn._cloudFeedbackTimer);
  btn.disabled = false;
  btn.classList.remove('is-busy');
  btn.classList.add('is-done');
  btn.removeAttribute('aria-busy');
  btn.replaceChildren();
  const check = document.createElement('span');
  check.className = 'btn-check';
  check.setAttribute('aria-hidden', 'true');
  check.textContent = '✓';
  const text = document.createElement('span');
  text.textContent = label;
  btn.append(check, text);
  btn._cloudFeedbackTimer = setTimeout(() => {
    if (!btn.isConnected) return;
    btn.classList.remove('is-done');
    btn.textContent = idle;
  }, 1200);
}
// An approval appends rows to the published layer, so the reload is incremental
// (since the last seq this device holds) instead of re-downloading the whole
// layer, and it runs after the queue has already moved.
async function cloudAfterReview() {
  if (!songsReady) return;
  try {
    await cloudLoadLayer(false);
    await cloudApplyLayerToCorpus();
  } catch (e) { /* the queue already shows the decision; the next poll retries */ }
  paintCloudPanel(document.getElementById('cloudPanel'));
  cloudQueueLoad();
}
async function cloudApprove(id, btn) {
  setCloudButtonBusy(btn, true, 'Approving…');
  try { await cloudReq('/api/admin/approve', { body: { ids: [id] } }); }
  catch (e) { setCloudButtonBusy(btn, false); showAdminAccountMsg(reviewErrorFrom(e)); return; }
  cloudQueueDecide(id, 'approved');
  paintCloudPanel(document.getElementById('cloudPanel')); // the row goes now
  showAdminAccountMsg('Approved — syncing to all devices');
  cloudAfterReview();
}
async function cloudApproveAll(btn) {
  const ids = cloudPending.map(p => p.id);
  if (!ids.length) return;
  setCloudButtonBusy(btn, true, 'Approving…');
  try { await cloudReq('/api/admin/approve', { body: { ids: ids } }); }
  catch (e) { setCloudButtonBusy(btn, false); showAdminAccountMsg(reviewErrorFrom(e)); await renderCloudPanel(); return; }
  ids.forEach(id => cloudQueueDecide(id, 'approved'));
  paintCloudPanel(document.getElementById('cloudPanel'));
  showAdminAccountMsg('Approved ' + ids.length + ' — syncing to all devices');
  cloudAfterReview();
}
async function cloudReject(id, btn) {
  setCloudButtonBusy(btn, true, 'Rejecting…');
  try { await cloudReq('/api/admin/reject', { body: { ids: [id] } }); }
  catch (e) { setCloudButtonBusy(btn, false); showAdminAccountMsg(reviewErrorFrom(e)); return; }
  cloudQueueDecide(id, 'rejected');
  paintCloudPanel(document.getElementById('cloudPanel'));
  cloudAfterReview();
}

// ponytail: fetch the gzipped corpus (small + fast on slow mobile links).
// Devices with a warm IndexedDB cache (DATA_VERSION-keyed) never fetch. A 404
// (corpus absent from the bundle) falls back to the CORS-open Pages copy; a 5xx
// is a real outage → surface the error + Retry, never silently re-download.
// Plain songs.json stays last (5MB) for WebViews without DecompressionStream.
async function fetchSongsJSON() {
  const qs = dataQuery();
  const PAGES = 'https://labu.lengkhawm.online/';
  if (typeof DecompressionStream !== 'undefined') {
    for (const u of ['songs.json.gzip' + qs, PAGES + 'songs.json.gzip' + qs]) {
      try {
        const res = await fetch(u);
        if (res.ok) {
          const ds = new DecompressionStream('gzip');
          const buf = await new Response(res.body.pipeThrough(ds)).text();
          return JSON.parse(buf);
        }
        if (res.status !== 404) break; // 5xx: real outage, don't rescue from Pages
      } catch (e) { /* next source */ }
    }
  }
  const res = await fetch('songs.json' + qs);
  if (res.ok) return await res.json();
  if (res.status === 404) {
    const pages = await fetch(PAGES + 'songs.json' + qs);
    if (pages.ok) return await pages.json();
  }
  throw new Error('HTTP ' + res.status + ' loading songs.json');
}

async function loadSongs() {
  try {
    // Fetch the approved overlay alongside the base corpus so the extra round trip
    // doesn't add to startup time.
    const layerReady = cloudLoadLayer().catch(() => {});
    const cacheKey = corpusCacheKey();
    let cache = null;
    try { cache = await idbGet('cache', cacheKey); } catch (e) {}
    if (cache && cache.version === DATA_VERSION && cache.hash === CORPUS_HASH && cache.data && Object.keys(cache.data).length) {
      SONGS = cache.data;
    } else {
      SONGS = await fetchSongsJSON();
      idbPut('cache', { version: DATA_VERSION, hash: CORPUS_HASH, data: SONGS }, cacheKey).catch(() => {});
      // ponytail: this fetch only happens when IndexedDB is empty (first visit per
      // DATA_VERSION), which races SW activation — so the SW never gets a chance to
      // runtime-cache the corpus. Warm it once the SW takes control (unconditional:
      // control may land mid-load) so future visits (fresh IDB, private mode) stay
      // instant + offline via the SW cache too.
      if (navigator.serviceWorker) {
        // Warm the SW corpus cache — but only from a page the worker actually
        // controls. `ready` means a worker is active, not that it has claimed
        // this page yet, and a fetch from an uncontrolled page never reaches the
        // worker, so a cold install used to leave the corpus out of the cache.
        const warmCorpusCache = () => fetch('songs.json.gzip' + dataQuery()).catch(() => {});
        navigator.serviceWorker.ready.then(() => {
          if (navigator.serviceWorker.controller) { warmCorpusCache(); return; }
          navigator.serviceWorker.addEventListener('controllerchange', warmCorpusCache, { once: true });
        }).catch(() => {});
      }
    }
    // Replay the approved layer, then this device's own edits, BEFORE deriving
    // indexes, so created songbooks/books exist when CAT_ORDER/BOOK_GROUP are built.
    // Never let a slow/absent cloud hold up the books: the cached layer is already
    // in memory, and a full check re-applies once the network answers.
    const layerNow = await Promise.race([
      layerReady.then(() => true),
      new Promise(resolve => setTimeout(() => resolve(false), 2000)),
    ]);
    applyPublished();
    if (!layerNow) layerReady.then(() => { if (CLOUD_ON && songsReady) cloudCheckForUpdates(true); });
    try { (await idbGetAll('edits')).forEach(applyEdit); } catch (e) {}
    GROUPS = SONGS.groups || [];
    reindexBooks();
    buildSearchIndex();
    updateStats();
    if (currentView === 'settings') renderSongbookPrefs();
    songsReady = true;
    renderGroups();
    renderFavRecents();
  } catch (err) {
    showLoadError(err);
    throw err;
  }
}

// ponytail: paint home from a tiny groups.json so the full corpus parse doesn't block the grid.
async function loadMeta() {
  try {
    const res = await fetch('groups.json' + dataQuery());
    if (!res.ok) return;
    const m = await res.json();
    CORPUS_HASH = typeof m.dataHash === 'string' ? m.dataHash : '';
    GROUPS = (m.groups || []).slice();
    (m.groups || []).forEach(g => (g.books || []).forEach(b => { BOOK_META[b.code] = b.count || 0; BOOK_META_NAME[b.code] = b.name || b.code; }));
  } catch (e) { /* full load below surfaces errors */ }
}
function bookCount(code) { return (SONGS[code] && SONGS[code].songs) ? SONGS[code].songs.length : (BOOK_META[code] || 0); }
function bookName(code) { return (SONGS[code] && SONGS[code].info && SONGS[code].info.name) ? SONGS[code].info.name : (BOOK_META_NAME[code] || code); }
async function ensureSongs() { if (songsReady) return; if (songsDone) { try { await songsDone; } catch (e) {} } }

function showLoadError(err) {
  console.error('[Khristian Labu] failed to load songs:', err);
  const isFile = location.protocol === 'file:';
  const msg = isFile
    ? 'Cannot load songs.json from a file:// page. Serve the folder over http first — run:  python -m http.server  then open  http://localhost:8000'
    : ('Failed to load songs: ' + (err && err.message ? err.message : err));
  const d = document.getElementById('heroDesc');
  if (d) d.textContent = msg;
  const s = document.getElementById('statSongs');
  if (s) s.textContent = '!';
  const b = document.getElementById('retryDataBtn');
  if (b) b.classList.remove('is-hidden'); // offer a one-tap retry instead of a manual reload
  const hv = document.getElementById('homeView');
  if (hv) hv.classList.add('home-error');
}
// ponytail: retry the corpus load in place — loadSongs() reassigns SONGS and only
// marks songsReady after the whole chain succeeds, so re-running it is safe even
// if the first attempt failed partway through.
async function retryLoad() {
  const b = document.getElementById('retryDataBtn'); if (b) b.classList.add('is-hidden');
  const d = document.getElementById('heroDesc'); if (d) d.textContent = 'Loading songs…';
  const s = document.getElementById('statSongs'); if (s) s.textContent = '…';
  songsReady = false;
  songsDone = loadSongs().catch(e => console.error('[Khristian Labu] retry failed:', e));
  await songsDone;
  if (songsReady) { try { await prewarmViews(); } catch (e) { console.error('[Khristian Labu] prewarm failed:', e); } }
}

function saveSongs() {
  return idbPut('cache', { version: DATA_VERSION, hash: CORPUS_HASH, data: SONGS }, corpusCacheKey());
}

function updateStats() {
  const hv = document.getElementById('homeView');
  if (hv) hv.classList.remove('home-error');
  // Count only the collections the reader kept on. The admin export still means
  // every song, so it keeps the full-corpus count.
  const groups = enabledGroups();
  let total = 0;
  groups.forEach(g => (g.books || []).forEach(k => total += (SONGS[k]?.songs?.length || 0)));
  const s = total.toLocaleString();
  document.getElementById('statSongs').textContent = s;
  // GROUPS are collections; the "Songbooks" stat counts the actual books inside
  // them so the hero isn't misleading.
  const books = groups.reduce((n, g) => n + ((g.books && g.books.length) || 0), 0);
  document.getElementById('statBooks').textContent = books;
  document.getElementById('heroDesc').textContent = s + ' laa and songs of faith';
  setHomeHead(currentHomeGrid === 'categoryGrid' ? currentGroup : null);
  const metaText = books + ' labu \u00b7 ' + s + ' laa';
  const hbm = document.getElementById('homeBrandMeta');
  if (hbm) hbm.textContent = metaText;
  const hbmd = document.getElementById('homeBrandMetaDesk');
  if (hbmd) hbmd.textContent = metaText;
  const opt = document.getElementById('exportAllOption');
  if (opt) {
    const allTotal = CAT_ORDER.reduce((n, k) => n + (SONGS[k]?.songs?.length || 0), 0);
    opt.textContent = 'All Songs (' + allTotal.toLocaleString() + ')';
  }
}
