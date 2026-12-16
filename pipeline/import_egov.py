#!/usr/bin/env python3
"""
Imports the FULL current text of a statute / cabinet order / ministerial ordinance from the
e-Gov law API (v2, structured JSON) as a feed: feeds/<feed_id>/{feed.json, manifest.json}.

Japanese only — these are reference texts that citations in the main notification jump into,
so there is no translation and no clause/cue analysis (`text_en` is null; the app shows the
Japanese in the English view, labelled). Structure follows the main feed's conventions so the
same linking and item-jump machinery works:
  chapter / section (節) / subsection (款) / division (目) -> group nodes
  article -> <feed>.art14-2;  paragraph -> <feed>.art14-2.p1
  items (号), sub-items (イロハ) and (1)(2)… stay INSIDE the paragraph as enumeration_item
  clauses ("一…", "イ…", "（１）…"), exactly as in the main feed, so a citation of 第三号ロ
  resolves to the paragraph + `target_items` (see resolve_item_refs.py / link_external_refs.py).
Included: MainProvision and the law's original 附則 (as a last group "附則"). Not included:
the 附則 of amending acts, appended tables/forms (別表/様式) — noted in the manifest.

Usage: python3 pipeline/import_egov.py <law_id> <feed_id> "<English title>" [--keep-en]
"""
import json
import re
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).parent.parent
API = "https://laws.e-gov.go.jp/api/2/law_data/{}?response_format=json"
GROUP = {"Part": ("part", "PartTitle"), "Chapter": ("chapter", "ChapterTitle"), "Section": ("section", "SectionTitle"),
         "Subsection": ("subsection", "SubsectionTitle"), "Division": ("division", "DivisionTitle")}
SKIP_TEXT_TAGS = {"Rt"}  # ruby readings


def text_of(n):
    """All text under a node (sentences, columns joined with a full-width space)."""
    if isinstance(n, str):
        return n
    if n.get("tag") in SKIP_TEXT_TAGS:
        return ""
    parts = []
    for c in n.get("children", []):
        t = text_of(c)
        if t:
            parts.append(t)
    sep = "　" if n.get("tag") in ("ItemSentence", "Subitem1Sentence", "Subitem2Sentence", "Subitem3Sentence") and \
        any(isinstance(c, dict) and c.get("tag") == "Column" for c in n.get("children", [])) else ""
    return sep.join(parts)


def child(n, tag):
    return next((c for c in n.get("children", []) if isinstance(c, dict) and c.get("tag") == tag), None)


def children(n, tag):
    return [c for c in n.get("children", []) if isinstance(c, dict) and c.get("tag") == tag]


def table_text(n):
    """A TableStruct inside a provision, flattened row by row (rare in statutes)."""
    rows = []
    for row in [x for x in walk_tags(n) if x.get("tag") == "TableRow"]:
        rows.append(" | ".join(text_of(c) for c in children(row, "TableColumn")))
    return "\n".join(rows)


def walk_tags(n):
    if isinstance(n, dict):
        yield n
        for c in n.get("children", []):
            yield from walk_tags(c)


def sub_clauses(n, level):
    """Item / Subitem1..3 -> clause list, title glued to its text (as in the main feed)."""
    tag = {1: "Item", 2: "Subitem1", 3: "Subitem2", 4: "Subitem3"}[level]
    out = []
    for it in children(n, tag):
        title = text_of(child(it, f"{tag}Title") or {}).strip()
        sent = child(it, f"{tag}Sentence")
        body = text_of(sent) if sent else ""
        for ts in [x for x in walk_tags(it) if x.get("tag") == "TableStruct"]:
            body += "\n" + table_text(ts)
        out.append({"clause_type": "enumeration_item", "text": title + body})
        if level < 4:
            out += sub_clauses(it, level + 1)
    return out


def split_title(t):
    t = t.strip()
    m = re.match(r"^(第[一二三四五六七八九十百]+[編章節款目](?:の[一二三四五六七八九十]+)*)[\s　]*(.*)$", t)
    return (m.group(1), m.group(2) or None) if m else (None, t)


def num_key(attr_num):
    return attr_num.replace("_", "-")


def build(law, feed_id):
    body = child(law, "LawBody")
    root = {"id": feed_id, "type": "document", "number": None, "heading": None, "heading_en": None,
            "text_ja": None, "text_en": None, "clauses_ja": [], "clauses_en": [], "refs": [], "defined_terms": [], "children": []}
    counts = {"articles": 0, "paragraphs": 0}

    def article_node(art, prefix, parent):
        aid = f"{prefix}.art{num_key(art['attr']['Num'])}"
        cap = text_of(child(art, "ArticleCaption") or {}).strip()
        node = {"id": aid, "type": "article", "number": text_of(child(art, "ArticleTitle") or {}).strip(),
                "heading": cap.strip("（）()") or None, "heading_en": None, "text_ja": None, "text_en": None,
                "summary_ja": None, "summary_en": None, "translation_status": "reviewed",
                "clauses_ja": [], "clauses_en": [], "refs": [], "defined_terms": [], "children": []}
        for k, para in enumerate(children(art, "Paragraph"), start=1):
            pnum = text_of(child(para, "ParagraphNum") or {}).strip() or None
            sent = child(para, "ParagraphSentence")
            main = text_of(sent) if sent else ""
            for ts in [x for x in para.get("children", []) if isinstance(x, dict) and x.get("tag") == "TableStruct"]:
                main += "\n" + table_text(ts)
            clauses = ([{"clause_type": "main", "text": main}] if main else []) + sub_clauses(para, 1)
            text = "".join(c["text"] for c in clauses)
            if not text:
                continue
            node["children"].append({"id": f"{aid}.p{para['attr'].get('Num', k)}", "type": "paragraph", "number": pnum,
                                     "heading": None, "text_ja": text, "text_en": None, "translation_status": "reviewed",
                                     "clauses_ja": clauses, "clauses_en": [], "refs": [], "defined_terms": [], "children": []})
            counts["paragraphs"] += 1
        counts["articles"] += 1
        parent["children"].append(node)

    def walk_main(n, prefix, parent):
        for c in n.get("children", []):
            if not isinstance(c, dict):
                continue
            tag = c.get("tag")
            if tag in GROUP:
                typ, title_tag = GROUP[tag]
                number, heading = split_title(text_of(child(c, title_tag) or {}))
                gid = f"{parent['id']}.{typ[:3]}{num_key(c['attr']['Num'])}"
                g = {"id": gid, "type": typ, "number": number, "heading": heading, "heading_en": None,
                     "text_ja": None, "text_en": None, "clauses_ja": [], "clauses_en": [], "refs": [], "defined_terms": [], "children": []}
                parent["children"].append(g)
                walk_main(c, prefix, g)
            elif tag == "Article":
                article_node(c, prefix, parent)
            elif tag == "Paragraph":  # a law with no articles (one-paragraph cabinet orders etc.)
                pseudo = {"tag": "Article", "attr": {"Num": "1"}, "children": [c]}
                article_node(pseudo, prefix, parent)

    main_prov = child(body, "MainProvision")
    walk_main(main_prov, feed_id, root)
    expected = sum(1 for x in walk_tags(main_prov) if x.get("tag") == "Article")
    if counts["articles"] < expected:
        print(f"  WARNING: imported {counts['articles']} of {expected} main-provision articles", file=sys.stderr)
    # the law's own original 附則 (amending acts' 附則 carry AmendLawNum)
    for sp in children(body, "SupplProvision"):
        if (sp.get("attr") or {}).get("AmendLawNum"):
            continue
        g = {"id": f"{feed_id}.suppl", "type": "chapter", "number": None, "heading": "附則", "heading_en": "Supplementary Provisions",
             "text_ja": None, "text_en": None, "clauses_ja": [], "clauses_en": [], "refs": [], "defined_terms": [], "children": []}
        root["children"].append(g)
        walk_main(sp, f"{feed_id}.suppl", g)
        break
    return root, counts


def main():
    law_id, feed_id, title_en = sys.argv[1:4]
    keep_en = "--keep-en" in sys.argv
    with urllib.request.urlopen(API.format(law_id), timeout=120) as r:
        data = json.load(r)
    law = data["law_full_text"]
    rev = data["revision_info"]
    root, counts = build(law, feed_id)
    out = ROOT / "feeds" / feed_id
    out.mkdir(parents=True, exist_ok=True)
    # carry over an existing hand-made English rendering only where the Japanese is unchanged
    carried = 0
    old_path = out / "feed.json"
    if keep_en and old_path.exists():
        old = json.loads(old_path.read_text(encoding="utf-8"))
        old_by = {}
        stack = [old["root"]]
        while stack:
            n = stack.pop(); old_by[n["id"]] = n; stack += n.get("children", [])
        stack = [root]
        while stack:
            n = stack.pop(); stack += n.get("children", [])
            o = old_by.get(n["id"])
            if o and o.get("heading_en") and n["type"] == "article":
                n["heading_en"] = o["heading_en"]
            if o and n["type"] == "paragraph" and o.get("text_en") and o.get("text_ja") == n["text_ja"]:
                n["text_en"] = o["text_en"]; n["clauses_en"] = o.get("clauses_en") or [{"clause_type": "main", "text": o["text_en"]}]
                carried += 1
    feed = {"feed_id": feed_id, "schema_version": "1.0", "root": root}
    old_path.write_text(json.dumps(feed, ensure_ascii=False, indent=1), encoding="utf-8")
    manifest = {
        "feed_id": feed_id, "title_ja": rev["law_title"], "title_en": title_en,
        "issuing_authority": "e-Gov law data (Digital Agency)", "jurisdiction": "JP",
        "source_url": f"https://laws.e-gov.go.jp/law/{law_id}", "source_pdf": None,
        "effective_date": rev.get("amendment_enforcement_date"),
        "version_label": f"{data['law_info']['law_num']} — e-Gov revision {rev['law_revision_id']}",
        "language_pair": ["ja"], "category": "statute",
        "scope_note": "Full current text from e-Gov (main provisions and the original supplementary provisions; "
                      "amending acts' supplementary provisions and appended tables/forms are not included). "
                      "Japanese only — reference text for citations from the other feeds.",
        "related_feeds": [],
    }
    (out / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"{feed_id}: {rev['law_title']} — {counts['articles']} articles, {counts['paragraphs']} paragraphs"
          + (f", English carried over for {carried} paragraph(s)" if keep_en else ""))


if __name__ == "__main__":
    main()
