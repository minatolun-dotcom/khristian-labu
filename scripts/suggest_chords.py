#!/usr/bin/env python3
"""Suggest a chord chart from the printed solfa melody of each BL tune.

The app's charts until now were written by hand over the lyric canvas, one
chord per word or so. This script derives a proposal from the printed tune
itself: the melody decoded by solfa_transcribe.py, harmonised with the diatonic
triads of the printed key.

The result is only a *proposal*. It is written to chord-suggestions.json, the
chord editor offers it as "Suggest chords", and an admin accepts or ignores it.
Nothing in chords.json is touched.

Method, all deterministic:
  * one chord per printed bar, on its downbeat;
  * candidates are the six usable diatonic triads of the key (tonic..submediant);
  * a candidate scores on the melody notes in the bar, weighted towards the
    downbeat, on root agreement with the bar's first note, and on ordinary
    hymn progressions (down a fifth / up a fourth), with a penalty for
    repeating the previous chord and a bonus for resolving to the tonic on the
    last bar of the tune.

The printed systems and the app's lyric lines need not correspond one to one:
the book may print two lyric lines on one system, set several systems for one
line, or repeat a line. So the melody is treated as one stream and cut at the
lyric line's share of the verse syllables, snapped to the nearest printed bar
line. A tune whose systems cannot be decoded at all gets no suggestion, and
the editor reports that no transcription is available.

Usage:
    .venv-solfa/bin/python scripts/suggest_chords.py --check
    .venv-solfa/bin/python scripts/suggest_chords.py --dump BL_1
    .venv-solfa/bin/python scripts/suggest_chords.py
"""
import argparse
import json
import re
import sys
from pathlib import Path

import pypdfium2 as pdfium

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import solfa_transcribe as T  # noqa: E402
import build_solfa as B  # noqa: E402

OUT = ROOT / "web" / "chord-suggestions.json"

PC = {"C": 0, "C#": 1, "Db": 1, "D": 2, "D#": 3, "Eb": 3, "E": 4, "Fb": 4,
      "E#": 5, "F": 5, "F#": 6, "Gb": 6, "G": 7, "G#": 8, "Ab": 8, "A": 9,
      "A#": 10, "Bb": 10, "B": 11, "Cb": 11, "B#": 0}
SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
FLAT = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"]
FLAT_KEYS = {"F", "Bb", "Eb", "Ab", "Db", "Gb", "Cb"}
MAJOR = [0, 2, 4, 5, 7, 9, 11]
# degree index (0-based) -> (scale offset, quality, roman)
TRIADS = [(0, "", "I"), (2, "m", "ii"), (4, "m", "iii"),
          (5, "", "IV"), (7, "", "V"), (9, "m", "vi")]
VOWEL = re.compile(r"[aeiouy]+", re.I)


def norm_key(raw):
    s = str(raw or "").strip()
    s = s.replace("Doh is", "").replace("doh is", "").replace("Key", "").strip()
    s = s.replace(" flat", "b").replace(" sharp", "#")
    for name in (s, s[:2], s[:1]):
        if name in PC:
            return name
    return None


def tonic_pc(key):
    return PC.get(key)


def chord_name(key, offset, quality):
    t = tonic_pc(key)
    name = (FLAT if key in FLAT_KEYS else SHARP)[(t + offset) % 12]
    return name + quality


def note_pc(key, deg):
    """Scale degree (1-based) to pitch class in the key."""
    return (tonic_pc(key) + MAJOR[(deg - 1) % 7]) % 12


def triad_pcs(key, offset, quality):
    root = tonic_pc(key) + offset
    third = 3 if quality == "m" else 4
    return {(root) % 12, (root + third) % 12, (root + 7) % 12}


def score_bar(key, notes, cand, prev, line_end, tune_end):
    """notes: [(beat, deg)] in this bar. Returns a comparable score."""
    if not notes:
        return -1e9
    pcs = triad_pcs(key, cand[0], cand[1])
    root_pc = (tonic_pc(key) + cand[0]) % 12
    score = 0.0
    first_note = True
    for beat, deg in notes:
        pc = note_pc(key, deg)
        weight = 3.0 if first_note else (2.0 if beat % 3 == 0 else 1.0)
        if pc in pcs:
            score += weight
        elif (pc - root_pc) % 12 in (2, 9):
            score += weight * 0.15  # a ninth/second over the chord is a mild rub
        else:
            score -= weight * 0.6
        if first_note and pc == root_pc:
            score += 1.2
        first_note = False
    if prev:
        prev_root = (tonic_pc(key) + prev[0]) % 12
        if (prev_root - root_pc) % 12 == 5:  # root falls a fifth
            score += 1.0
        elif (root_pc - prev_root) % 12 == 5:  # root rises a fourth
            score += 0.6
        if cand[0] == prev[0]:
            score -= 1.5  # repeated chords read as no change
        elif cand[0] == 4:  # iii is the weakest triad in a hymn
            score -= 0.8
        elif cand[0] == 2:
            score -= 0.3
    if line_end:
        # Every phrase ends somewhere; the tonic and the dominant are the
        # ordinary resting points, the mediant and submediant are not.
        if cand[0] == 0:
            score += 1.6
        elif cand[0] == 7:
            score += 0.8
        elif cand[0] in (2, 4):
            score -= 1.0
    if tune_end:
        score += 3.0 if cand[0] == 0 else -2.0
    return score


def melody_stream(systems):
    """The soprano voices concatenated into one stream.

    Returns (events, bar_starts, spans) where spans[i] = (start, end) indexes
    the events contributed by printed system i.
    """
    events, bars, spans = [], [], []
    offset = 0
    for system in systems:
        voice = system[0]
        if not voice.get("events"):
            spans.append((len(events), len(events)))
            continue
        lo = min(e["beat"] for e in voice["events"])
        start = len(events)
        events.extend((offset + e["beat"] - lo, e["deg"]) for e in voice["events"])
        bars.extend(offset + b - lo for b in voice.get("bar_beats", []) if b - lo > 0)
        spans.append((start, len(events)))
        offset += max(e["beat"] for e in voice["events"]) - lo + 1
    return events, sorted(set(bars)), [s for s in spans if s[0] < s[1]]


def _group_cuts(events, syllables, spans):
    """Assign whole printed systems to lyric lines, keeping their order.

    Each line takes at least one system; the assignment minimises how far each
    line's note count falls from its share of the verse syllables. This covers
    a line that runs over two systems (the book repeats or extends a phrase).
    """
    k, n_lines = len(spans), len(syllables)
    if k < n_lines:
        return None
    total = sum(max(1, c) for c in syllables)
    want = [len(events) * max(1, c) / total for c in syllables]
    INF = float("inf")
    # dp[line][system] = best cost after giving `line` lines the first systems
    dp = [[INF] * (k + 1) for _ in range(n_lines + 1)]
    back = [[0] * (k + 1) for _ in range(n_lines + 1)]
    dp[0][0] = 0
    for line in range(1, n_lines + 1):
        for end in range(line, k - (n_lines - line) + 1):
            for start in range(line - 1, end):
                if dp[line - 1][start] == INF:
                    continue
                got = spans[end - 1][1] - spans[start][0]
                cost = dp[line - 1][start] + abs(got - want[line - 1])
                if cost < dp[line][end]:
                    dp[line][end] = cost
                    back[line][end] = start
    if dp[n_lines][k] == INF:
        return None
    cuts, end = [spans[-1][1]], k
    for line in range(n_lines, 0, -1):
        start = back[line][end]
        cuts.append(spans[start][0])
        end = start
    return list(reversed(cuts))


def _proportional_cuts(events, bars, syllables):
    """Cut at each line's share of the syllables, snapped to bar lines."""
    total = sum(max(1, c) for c in syllables)
    cuts = [0]
    acc = 0
    n = len(events)
    for i, c in enumerate(syllables[:-1]):
        acc += max(1, c)
        target = round(n * acc / total)
        raw = min(max(0, target), n - 1)
        beat = events[raw][0]
        at_or_before = [b for b in bars if b <= beat]
        cut_beat = at_or_before[-1] if at_or_before else beat
        idx = next((j for j, (b, _) in enumerate(events) if b >= cut_beat), n)
        # A bar line shared by two boundaries must not collapse a line: fall
        # back to the unsnapped note index, which is always further on.
        if idx <= cuts[-1]:
            idx = max(cuts[-1] + 1, raw)
        # Leave at least one note for every remaining line.
        room = n - (len(syllables) - 1 - i)
        cuts.append(min(idx, room))
    cuts.append(n)
    if len(set(cuts)) < len(cuts) or any(b <= a for a, b in zip(cuts, cuts[1:])):
        return None
    return cuts


def _valid_cuts(cuts, n):
    return bool(cuts) and cuts[0] == 0 and cuts[-1] == n \
        and all(a < b for a, b in zip(cuts, cuts[1:]))


def line_slices(events, bars, syllables, spans):
    """Cut the melody into one slice per lyric line.

    Exact correspondence wins: one printed system per line, or two lines per
    system. Failing that, whole systems are assigned to lines by note count,
    and only when the book prints fewer systems than lyric lines does the cut
    fall inside a system (snapped to a printed bar line).
    """
    n_lines = len(syllables)
    if not n_lines or len(events) < n_lines:
        return None
    if len(spans) == n_lines:
        cuts = [s[0] for s in spans] + [spans[-1][1]]
    elif len(spans) * 2 == n_lines:
        # Two lyric lines share each printed system: cut at its midpoint, and
        # keep the boundary between systems, for two cuts per system.
        cuts = [0]
        for a, b in spans:
            mid = min(max((a + b) // 2, a + 1), b - 1) if b - a > 1 else a
            beat = events[mid][0]
            at_or_before = [x for x in bars if x <= beat]
            cut_beat = at_or_before[-1] if at_or_before else beat
            idx = next((i for i, (x, _) in enumerate(events) if x >= cut_beat), b)
            cuts.append(min(max(idx, a + 1), b - 1) if b - a > 1 else mid)
            cuts.append(b)
    else:
        cuts = _group_cuts(events, syllables, spans)
        if not _valid_cuts(cuts, len(events)):
            cuts = _proportional_cuts(events, bars, syllables)
        if not _valid_cuts(cuts, len(events)):
            return None
    if not _valid_cuts(cuts, len(events)):
        return None
    out = []
    for a, b in zip(cuts, cuts[1:]):
        ev = events[a:b]
        if not ev:
            return None
        t0 = ev[0][0]
        local = [(beat - t0, deg) for beat, deg in ev]
        local_bars = [x - t0 for x in bars if t0 < x <= ev[-1][0]]
        out.append((local, local_bars))
    return out


def harmonise(key, notes, bars, final_line):
    """One lyric line's notes -> [{at, ch}] with one chord per printed bar."""
    if not notes or tonic_pc(key) is None:
        return []
    total = max(b for b, _ in notes) + 1
    starts = [b for b in bars if 0 < b < total]
    if not starts:
        step = max(1, round(total / max(1, min(4, total // 2))))
        starts = list(range(step, total, step))
    groups = []
    edges = [0] + starts + [total]
    for a, b in zip(edges, edges[1:]):
        bar = [(beat, deg) for beat, deg in notes if a <= beat < b]
        if bar:
            groups.append((a, bar))
    out, prev = [], None
    for i, (start, bar) in enumerate(groups):
        line_end = i == len(groups) - 1
        tune_end = final_line and line_end
        best, best_score = None, -1e9
        for cand in TRIADS:
            s = score_bar(key, bar, cand, prev, line_end, tune_end)
            if s > best_score:
                best, best_score = cand, s
        if prev is not None and best[0] == prev[0] and not line_end:
            # prefer a real change on an interior bar unless nothing else fits
            alts = [c for c in TRIADS if c[0] != prev[0]]
            alt, alt_score = max(((c, score_bar(key, bar, c, prev, line_end, tune_end))
                                  for c in alts), key=lambda cs: cs[1])
            if alt_score >= best_score - 1.2:
                best, best_score = alt, alt_score
        out.append({"at": round(min(start / total, 0.999), 3),
                    "ch": chord_name(key, best[0], best[1])})
        prev = best
    dedup = []
    for spec in out:
        if not dedup or dedup[-1]["ch"] != spec["ch"]:
            dedup.append(spec)
    return dedup


def syllables(line):
    return max(1, len(VOWEL.findall(line or "")))


def suggestion_for(key, systems, lyric_lines):
    events, bars, spans = melody_stream(systems)
    if not events:
        return None
    slices = line_slices(events, bars, [syllables(l) for l in lyric_lines], spans)
    if not slices:
        return None
    return [harmonise(key, notes, bars_, i == len(slices) - 1)
            for i, (notes, bars_) in enumerate(slices)]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dump", help="print one tune's suggestion (BL_id)")
    ap.add_argument("--check", action="store_true", help="report coverage")
    ap.add_argument("--out", default=str(OUT))
    args = ap.parse_args()

    pdf = pdfium.PdfDocument(str(T.PDF))
    rows = B.load_rows()
    plan = B.build_plan(rows)
    songs = {s["id"]: s for s in json.loads(T.SONGS.read_text())["BL"]["songs"]}
    charts = json.loads((ROOT / "web" / "chords.json").read_text())

    wanted = [args.dump] if args.dump else list(songs)
    out, skipped = {}, 0
    for sid in wanted:
        song = songs.get(sid)
        if not song:
            continue
        chart = charts.get(sid) or charts.get(sid + "__t2")
        key = norm_key((chart or {}).get("key") or song.get("key"))
        lines = (song["verses"][0]["lines"] if song.get("verses") else [])
        if not key or not lines:
            skipped += 1
            continue
        start, systems = T.tune_for(pdf, rows, plan, {"number": song.get("number"), "key": key})
        if not systems:
            skipped += 1
            continue
        suggestion = suggestion_for(key, systems, lines)
        if not suggestion:
            skipped += 1
            continue
        if args.dump:
            print(sid, song["title"], "key", key, "printed", start.get("key"),
                  "page", start["page"], "systems", len(systems))
            for i, ln in enumerate(suggestion):
                print(" line", i + 1, [(s["at"], s["ch"]) for s in ln])
            return
        out[sid] = {"key": key, "lines": suggestion}

    if args.dump:
        print("no suggestion for", args.dump)
        return

    if args.check:
        print(json.dumps({"tunes_with_suggestion": len(out), "skipped": skipped}, indent=1))

    Path(args.out).write_text(json.dumps(out, ensure_ascii=False, indent=1))
    print("wrote", args.out, len(out), "tunes", "skipped", skipped)


if __name__ == "__main__":
    main()
