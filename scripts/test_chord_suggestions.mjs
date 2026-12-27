#!/usr/bin/env node
// Regression test for chord-suggestions.json.
//
// The file is a build artifact: scripts/suggest_chords.py reads the printed
// solfa and proposes one chord per bar, and the chord editor offers the result
// as an admin-approved suggestion. Nothing else validates it, so a noisy
// extraction or a broken alignment could ship charts that look plausible but
// sit on the wrong syllables.
//
// Always checked (fast):
//   * schema — key/lines/at/ch, `at` inside [0,1) and strictly increasing;
//   * coverage — every song with a printed sheet has a suggestion, and every
//     suggestion points at a real song;
//   * alignment — one entry per lyric line of the first verse.
//
// Checked when the local transcription toolchain is present: regenerating
// twice yields identical bytes, and those bytes are what is checked in.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const suggestionsFile = path.join(root, 'web', 'chord-suggestions.json');
const songs = JSON.parse(fs.readFileSync(path.join(root, 'web', 'songs.json'), 'utf8')).BL.songs;
const byId = new Map(songs.map((song) => [song.id, song]));

const raw = fs.readFileSync(suggestionsFile, 'utf8');
const data = JSON.parse(raw);

assert.ok(data && typeof data === 'object' && !Array.isArray(data), 'suggestions are an object keyed by song id');
assert.ok(Object.keys(data).length > 0, 'suggestions are not empty');

// The melody is harmonised from scale degrees, so the only suffixes the
// generator can emit are a plain major triad or a minor one.
const CHORD = /^[A-G][#b]?m?$/;

let lines = 0;
let chords = 0;
for (const [id, entry] of Object.entries(data)) {
  const song = byId.get(id);
  assert.ok(song, `${id}: suggestion has no matching song`);
  assert.ok(entry && typeof entry === 'object', `${id}: entry is an object`);
  assert.match(entry.key, /^[A-G][#b]?$/, `${id}: key is a note name`);
  assert.ok(Array.isArray(entry.lines) && entry.lines.length, `${id}: has chord lines`);

  const verse = (song.verses || [])[0];
  const lyricLines = (verse && verse.lines) || [];
  assert.equal(entry.lines.length, lyricLines.length,
    `${id}: one chord line per lyric line of the first verse`);

  entry.lines.forEach((line, li) => {
    assert.ok(Array.isArray(line) && line.length, `${id}: line ${li + 1} is not empty`);
    let last = -1;
    for (const spec of line) {
      assert.equal(typeof spec.at, 'number', `${id}: line ${li + 1} at is a number`);
      assert.ok(Number.isFinite(spec.at) && spec.at >= 0 && spec.at < 1,
        `${id}: line ${li + 1} at ${spec.at} is inside the lyric line`);
      // Two chords rounding to the same character would silently drop one in
      // the editor, so the positions must strictly advance.
      assert.ok(spec.at > last, `${id}: line ${li + 1} at ${spec.at} does not advance`);
      last = spec.at;
      assert.match(spec.ch, CHORD, `${id}: line ${li + 1} chord ${spec.ch}`);
      chords += 1;
    }
    lines += 1;
  });
}

// A song with a printed sheet is expected to transcribe; a song without one
// (the unset-solfa hymns) is the only legitimate omission.
const covered = new Set(Object.keys(data));
for (const song of songs) {
  if (song.solfa) {
    assert.ok(covered.has(song.id), `${song.id}: has a printed sheet but no suggestion`);
  }
}

// Determinism. The toolchain (python venv + the source PDF) is local-only, so
// the regeneration half is skipped where it is not available.
const py = path.join(root, '.venv-solfa', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const pdf = path.join(root, 'Tonic Solfa', 'Biakna Late.pdf');
if (fs.existsSync(py) && fs.existsSync(pdf)) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'labu-suggest-test-'));
  try {
    const outputs = ['a.json', 'b.json'].map((name) => {
      const out = path.join(tmp, name);
      execFileSync(py, [path.join(root, 'scripts', 'suggest_chords.py'), `--out=${out}`],
        { cwd: root, stdio: 'pipe', timeout: 300000 });
      return fs.readFileSync(out, 'utf8');
    });
    assert.equal(outputs[0], outputs[1], 'two runs produce identical suggestions');
    assert.equal(outputs[0], raw,
      'chord-suggestions.json is what the generator produces (run npm run suggest:chords)');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`PASS  chord suggestions (${Object.keys(data).length} tunes, ${lines} lines, ${chords} chords, deterministic)`);
} else {
  console.log(`PASS  chord suggestions structure (${Object.keys(data).length} tunes, ${lines} lines, ${chords} chords)`);
  console.log('SKIP  regeneration check (.venv-solfa or the source PDF is not present)');
}
