#!/usr/bin/env python3
"""Transcribe the printed tonic-solfa notation from the Biakna Late PDF.

chord_audit.mjs says melody-note coverage is "intentionally not guessed: the
PDF's solfa glyph layer is lossy". It is not: the glyphs are set in a custom
"Solfa" font whose ToUnicode map is wrong, but wrong in a consistent way. A
rendered legend of every code that appears in the notation proves the mapping:

    code      1   2   3   4   5   6   7     d  r  m  f  s  l  t
    printed   d1  r1  m1  f1  s1  l1  t1    d  r  m  f  s  l  t

(1-7 are the same seven letters with a subscript, i.e. one octave down. Upper
octave letters extract with the same code as the plain letter, so octave is not
recoverable from text — and is not needed for harmony, which depends on scale
degree alone.)

Rhythm markers are unambiguous: `:` opens a beat, `|` is a bar line, `-`/`–`
holds the previous note for a beat. A line therefore decodes to scale degrees
with beat positions, which is what chord fitting needs.

The book prints each tune as a four-part short score: two staves, each carrying
two voices, with the verse lines printed *between* the staves. So voices belong
to the same system when a verse block sits between them; the next system starts
on the following staff with no verse block in between. The first voice of every
system is the melody. Some pages set fewer voices, so the grouping works from
the printed lyric blocks rather than from a fixed voices-per-system count.

Which pages hold a tune comes from build_solfa's plan — the same table that
crops the sheets the reader shows. Indexing the raw start list by song number
is wrong: that list is page-ordered and holds extra stops and several starts
per multi-tune entry.

Usage:
    .venv-solfa/bin/python scripts/solfa_transcribe.py --dump BL_1
    .venv-solfa/bin/python scripts/solfa_transcribe.py --check
    .venv-solfa/bin/python scripts/solfa_transcribe.py --out /tmp/solfa.json
"""
import argparse
import json
import re
import sys
from pathlib import Path

import pypdfium2 as pdfium

sys.path.insert(0, str(Path(__file__).resolve().parent))
from solfa_scan import page_lines  # noqa: E402
import build_solfa as B  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
PDF = ROOT / "Tonic Solfa" / "Biakna Late.pdf"
SONGS = ROOT / "web" / "songs.json"

# code -> scale degree (1..7)
DEGREE = {
    "d": 1, "r": 2, "m": 3, "f": 4, "s": 5, "l": 6, "t": 7,
    "1": 1, "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 7,
}
HOLD = {"-", "\u2013", "\u2014"}
# Characters that may appear in a notation line: the seven degrees in both
# octaves, the beat/bar/hold marks, and the few marks the extractor emits for
# ties and brackets.
NOTATION_CHARS = set("drmfsltDRMFSLTHW1234567:|-,.\u2013\u2014'")
# Codes that appear in notation lines but are not part of the seven degrees:
# `H` is an upper-octave `s` in this edition, and a handful of chromatic
# glyphs (fe, ta, ...) extract to stray letters. They are counted, not guessed.
UNKNOWN = set("Hefeabgjkopuvz")

# A leading part name ("Doh", "Soh,", "Me", "Ray", "Fah", "Lah", "Te") is set
# on the outer voices only. It is not music and must not decode as notes.
VOICE_LABEL = re.compile(r"^\s*(Doh|Soh|Me|Ray|Fah|Lah|Te)\b[,\s]*", re.I)


def is_lyric(line):
    """A printed verse line: ordinary text height, no beat or bar marks."""
    if not (5.6 <= line["h"] <= 7.0):
        return False
    text = line["text"]
    if ":" in text or "|" in text:
        return False
    letters = sum(1 for c in text if c.isalpha())
    return letters >= 4 and letters >= 0.5 * max(1, len(text.strip()))


def is_notation(line):
    """A notation line: carries beat or bar marks and is mostly glyphs."""
    text = line["text"]
    if ":" not in text and "|" not in text:
        return False
    core = [c for c in text if not c.isspace()]
    if not core:
        return False
    good = sum(1 for c in core if c in NOTATION_CHARS)
    if good / len(core) < 0.8:
        return False
    # Most lines extract at the full glyph height, but a few voices come out
    # smaller (h~5) and used to be missed entirely.
    return line["h"] >= 4.4


def decode_line(text):
    """Notation text -> (events, bar_beats, unknown_count).

    `bar_beats` holds the beat at which each bar line falls, so a caller can
    group notes into real bars instead of guessing a bar length.
    """
    text = VOICE_LABEL.sub("", text, count=1)
    events, bar_beats, unknown = [], [], 0
    beat = 0
    for ch in text:
        if ch == ":":
            beat += 1
        elif ch == "|":
            bar_beats.append(beat)
            beat += 1
        elif ch in DEGREE:
            events.append({"beat": beat, "deg": DEGREE[ch]})
        elif ch in HOLD or ch == " ":
            continue
        elif ch.isalnum():
            unknown += 1
    return events, bar_beats, unknown


def tune_starts(plan, song):
    """The printed start rows for a song, in reading order.

    Reuses build_solfa's plan, so transcription reads exactly the pages the
    reader's solfa sheet was cropped from. A song that shares another tune's
    engraving follows that entry.
    """
    num = str(song.get("number"))
    if num in B.NO_SOLFA:
        return []
    # Follow shared-engraving links to the tune that is actually printed: the
    # app's own numbering may chain (265 -> 26 -> 25), and the intermediate
    # number can hold a words-only stop with no staves.
    seen = set()
    while num in B.SHARED and num not in seen:
        seen.add(num)
        num = B.SHARED[num]
    if num in plan and plan[num]:
        return plan[num]
    # A page printed without a "Doh is" cue still gets a crop boundary row;
    # C1 (a chorus page) lives only in that extra-stop table.
    row = next((r for r in B.load_rows()
                if r.get("extra") and str(r.get("num")) == num), None)
    return [row] if row else []


def pages_for(rows, start):
    i = rows.index(start)
    nxt = rows[i + 1] if i + 1 < len(rows) else None
    pages = [start["page"]]
    if nxt and nxt["page"] != start["page"] and nxt["key_y"] < 450:
        pages.append(nxt["page"])
    return pages, nxt


def transcribe(pdf, rows, start):
    """Decode one tune into its printed systems.

    Returns (start, systems) where each system is a list of voices in print
    order; the first voice of each system is the melody. Staves are the voices
    set on one five-line staff; a short-score system is two staves with the
    verse block printed between them. Staves are therefore paired by the lyric
    block, not by their vertical distance: in this book the gap between the two
    staves of one system is larger than the gap to the next system.
    """
    pages, nxt = pages_for(rows, start)
    systems = []

    for page_no in pages:
        staves = []          # [{'voices': [...], 'after': bool}]
        staff = []
        staff_y = None
        staff_after = False  # a verse block printed above this staff
        lyric_seen = False   # verse text since the current staff began

        def flush_staff():
            nonlocal staff
            if staff:
                staves.append({"voices": staff, "after": staff_after})
            staff = []

        for ln in page_lines(pdf[page_no - 1]):
            if page_no == start["page"] and ln["y"] > start["key_y"] + 2:
                continue  # above this tune's "Doh is" cue
            if nxt and page_no == nxt["page"] and ln["y"] < nxt["key_y"] - 40:
                continue  # past the next tune's title
            if is_notation(ln):
                events, bar_beats, unknown = decode_line(ln["text"])
                if not events:
                    continue
                voice = {
                    "page": page_no,
                    "y": round(ln["y"], 1),
                    "bars": len(bar_beats),
                    "bar_beats": bar_beats,
                    "unknown": unknown,
                    "events": events,
                    "text": ln["text"],
                }
                if staff_y is None:
                    staff = [voice]
                elif staff_y - ln["y"] <= 16:
                    staff.append(voice)   # same staff, next voice
                else:
                    flush_staff()
                    staff_after = lyric_seen
                    lyric_seen = False
                    staff = [voice]
                staff_y = ln["y"]
            elif is_lyric(ln) and staff_y is not None:
                lyric_seen = True
        flush_staff()

        # Pair each lower staff with the upper staff it shares a verse block
        # with. A system never spans a page break.
        cur = []
        for st in staves:
            voices = st["voices"]
            if st["after"] and len(cur) == 1:
                # A verse block between two staves means they are one system,
                # whether each staff carries two voices or a single one.
                cur.append(voices)
                systems.append(cur)
                cur = []
            else:
                if cur:
                    systems.append(cur)
                cur = [voices]
        if cur:
            systems.append(cur)

    # Flatten staves into the system's voices, in print order.
    flat = [[v for staff in system for v in staff] for system in systems]
    return start, [s for s in flat if s]


def melody_of(systems):
    """First voice of each system, concatenated: the tune as scale degrees."""
    return [e["deg"] for s in systems for e in s[0]["events"]]


def tune_for(pdf, rows, plan, song):
    """Pick the printed tune that matches a song's charted key.

    A multi-tune entry prints the base tune and its alternate; the chart key
    decides which one to read. Falls back to the first printed tune.
    """
    starts = tune_starts(plan, song)
    if not starts:
        return None, []
    parts = str(song.get("key") or "").split()
    key = parts[0].replace(".", "") if parts else ""
    for row in starts:
        row_key = str(row.get("key", "")).replace("Doh is", "").strip().split()[:1]
        if key and row_key and row_key[0].rstrip(".") == key:
            return row, transcribe(pdf, rows, row)[1]
    return starts[0], transcribe(pdf, rows, starts[0])[1]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dump", help="print one tune's transcription (BL_id)")
    ap.add_argument("--check", action="store_true", help="report corpus-wide transcription quality")
    ap.add_argument("--out", help="write JSON for every tune to this path")
    args = ap.parse_args()

    pdf = pdfium.PdfDocument(str(PDF))
    rows = B.load_rows()
    plan = B.build_plan(rows)
    songs = {s["id"]: s for s in json.loads(SONGS.read_text())["BL"]["songs"]}

    if args.dump:
        song = songs.get(args.dump)
        if not song:
            print("unknown song", args.dump)
            return
        start, systems = tune_for(pdf, rows, plan, song)
        if not start:
            print(args.dump, "has no printed tune")
            return
        print("id", args.dump, "| song", song.get("title"),
              "| printed", start.get("key"), "| page", start["page"],
              "| systems", len(systems))
        for sysv in systems:
            v = sysv[0]
            print(" system p%d y%.0f voices=%d bars=%d %r"
                  % (v["page"], v["y"], len(sysv), v["bars"], v["text"]))
            print("    ", " ".join("%d@%d" % (e["deg"], e["beat"]) for e in v["events"]))
        return

    out, stats = {}, {"tunes": 0, "barlines": 0, "clean_four_voice_systems": 0,
                      "unknown_chars": 0, "intervals": 0, "steps": 0}
    for sid, song in songs.items():
        start, systems = tune_for(pdf, rows, plan, song)
        if not systems:
            continue
        stats["tunes"] += 1
        stats["unknown_chars"] += sum(v["unknown"] for s in systems for v in s)
        if any(v["bars"] for s in systems for v in s if v is s[0]):
            stats["barlines"] += 1
        if all(len(s) >= 2 for s in systems):
            stats["clean_four_voice_systems"] += 1
        mel = melody_of(systems)
        for a, b in zip(mel, mel[1:]):
            d = min((a - b) % 7, (b - a) % 7)
            stats["intervals"] += 1
            stats["steps"] += d <= 1
        out[song["id"]] = {
            "key": song.get("key"),
            "printed": start.get("key"),
            "page": start["page"],
            "systems": [
                {"page": s[0]["page"], "y": s[0]["y"], "voices": len(s),
                 "bars": s[0]["bars"], "bar_beats": s[0]["bar_beats"],
                 "events": s[0]["events"]}
                for s in systems
            ],
        }

    if args.check:
        t = stats
        print(json.dumps({
            "tunes": t["tunes"],
            "with_barlines": t["barlines"],
            "all_multi_voice_systems": t["clean_four_voice_systems"],
            "unknown_glyph_chars": t["unknown_chars"],
            "stepwise_motion": round(t["steps"] / max(t["intervals"], 1), 3),
            "intervals": t["intervals"],
        }, indent=1))

    if args.out:
        Path(args.out).write_text(json.dumps(out, ensure_ascii=False, indent=1))
        print("wrote", args.out, len(out), "tunes")


if __name__ == "__main__":
    main()
