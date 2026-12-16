#!/usr/bin/env python3
"""
Applies the cross-reference fills kept in pipeline/xref/ to the feeds (idempotent):

  anchors_in_*.json / anchors_out_*.json   {"<node_id>#<i>": "<English anchor>" | null}
                   -> refs[i].text_en, so the citation is a link in the English view too. Each
                      anchor is applied only if it is a verbatim substring of that node's text_en
                      and refs[i] still has the same raw_text it was made for.
  ext_in_*.json +  {key, external_name, raw_text, ...}  and  {key, status, provision_ja/en,
  ext_out_*.json    summary_ja/en, excerpt_ja, source_url, ...}
                   -> every external ref with that (external_name, raw_text): the summary
                      fields, external_provision_*, external_excerpt_ja, external_source_url and
                      external_item_summary_confidence = "verified_from_source". Only items whose
                      status is "verified" (official text fetched and read) are applied.

The files were produced by sub-agents (pipeline/xref/BRIEF.md): anchors chosen from the existing
translations; external summaries written from the official texts fetched from e-Gov and the
FSA's site. Usage: python3 pipeline/apply_xref_fills.py
"""
import glob
import json
import sys
from pathlib import Path

ROOT = Path(__file__).parent.parent
# The renderer links anchors at their occurrences in order, so a bare numeral such as "(2)" could
# land on an unrelated "(2)" — it is applied only when it occurs exactly once in the paragraph.
BARE_NUMERAL_RE = __import__("re").compile(r"^\(?(?:[0-9]+|[ivxlcdm]+|[a-z])(?:-[0-9]+)?\)?$")
XREF = Path(__file__).parent / "xref"


def walk(n):
    yield n
    for c in n.get("children", []):
        yield from walk(c)


def load_ext():
    fills = {}
    for fin in sorted(XREF.glob("ext_in_*.json")):
        fout = fin.with_name(fin.name.replace("ext_in_", "ext_out_"))
        if not fout.exists():
            continue
        by_key = {x["key"]: x for x in json.loads(fout.read_text(encoding="utf-8"))}
        for item in json.loads(fin.read_text(encoding="utf-8")):
            out = by_key.get(item["key"])
            if out and out.get("status") == "verified" and out.get("summary_ja") and out.get("summary_en"):
                fills[(item["external_name"], item["raw_text"])] = out
    return fills


def main():
    anchors, made_for = {}, {}
    for fp in sorted(XREF.glob("anchors_out_*.json")):
        anchors.update(json.loads(fp.read_text(encoding="utf-8")))
    for fp in sorted(XREF.glob("anchors_in_*.json")):
        for n in json.loads(fp.read_text(encoding="utf-8")):
            for m in n["missing"]:
                made_for[f"{n['node_id']}#{m['i']}"] = m["raw_text"]
    ext = load_ext()
    stats = {"anchors_applied": 0, "anchors_rejected": 0, "anchors_null": 0, "ext_applied": 0}
    for fp in sorted(glob.glob(str(ROOT / "feeds" / "*" / "feed.json"))):
        feed = json.loads(Path(fp).read_text(encoding="utf-8"))
        changed = False
        for n in walk(feed["root"]):
            for i, r in enumerate(n.get("refs", [])):
                key = f"{n['id']}#{i}"
                if not r.get("text_en") and key in anchors and made_for.get(key) == r["raw_text"]:
                    a = anchors[key]
                    if a is None:
                        stats["anchors_null"] += 1
                    elif isinstance(a, str) and a.strip() and a in (n.get("text_en") or "") and (not BARE_NUMERAL_RE.match(a.strip()) or n["text_en"].count(a) == 1):
                        r["text_en"] = a
                        stats["anchors_applied"] += 1
                        changed = True
                    else:
                        stats["anchors_rejected"] += 1
                if r.get("scope") == "external" and r.get("resolution_status") != "resolved":
                    out = ext.get((r.get("external_name") or "", r["raw_text"]))
                    if out:
                        new = {
                            "external_item_summary_ja": out["summary_ja"],
                            "external_item_summary_en": out["summary_en"],
                            "external_item_summary_confidence": "verified_from_source",
                            "external_provision_ja": out.get("provision_ja"),
                            "external_provision_en": out.get("provision_en"),
                            "external_excerpt_ja": out.get("excerpt_ja") or None,
                            "external_source_url": out.get("source_url") if str(out.get("source_url", "")).startswith("https://") else None,
                        }
                        if out.get("instrument_en") and not r.get("external_name_en"):
                            new["external_name_en"] = out["instrument_en"]
                        if any(r.get(k) != v for k, v in new.items()):
                            r.update(new)
                            stats["ext_applied"] += 1
                            changed = True
        if changed:
            Path(fp).write_text(json.dumps(feed, ensure_ascii=False, indent=2), encoding="utf-8")
    print(stats)


if __name__ == "__main__":
    main()
