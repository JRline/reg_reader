#!/usr/bin/env python3
"""
Imports the FULL text of an FSA notice (告示) from the FSA's consolidated PDF as a feed:
feeds/<feed_id>/{feed.json, manifest.json, tables.json, images.json, images/*.png}.

Japanese only, no translation and no clause/cue analysis — a reference text that citations in
the main notification jump into. Uses extract_chapter_v2.py's page reader (tables as
{{T:<id>}} tokens, formula images as {{F:<id>}} tokens, sub/superscripts, 号/イロハ segments)
over the whole document, adding 章 detection. Main provisions only: from the first article to
the first 附則 heading.
  - tables: the PDF's ruled grid as extracted (not hand-checked) -> tables.json
  - formula images: cropped from the page as PNG -> images/<id>.png, listed in images.json; the
    app shows the image where the formula is (these formulas are not transcribed)
Node ids follow the main feed: <feed>.art14-2, .p1; items stay inside the paragraph as
enumeration_item clauses, so 第三号ロ citations resolve to paragraph + target_items.

Usage: python3 pipeline/import_fsa_notice.py <pdf> <feed_id> "<title_ja>" "<English title>" <source_url>
"""
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

import pdfplumber
from PIL import Image

sys.path.insert(0, str(Path(__file__).parent))
import extract_chapter_v2 as X  # noqa: E402
import ja_refs  # noqa: E402

ROOT = Path(__file__).parent.parent
N = "[一二三四五六七八九十百]+"
CHAPTER_RE = re.compile(rf"^(第{N}章(?:の{N})*)[ 　]+(.+)$")
SUPPL_RE = re.compile(r"^附[ 　]*則")
HEADING_RE = re.compile(r"^[(（][^()（）]+[)）]$")  # an article's marginal heading — half- or full-width brackets


def article_key(number):
    nums = [ja_refs.k2i(x) for x in re.findall(N, number)]
    if "から" in number:
        return f"art{nums[0]}to{nums[-1]}"
    return "art" + "-".join(str(n) for n in nums)


def group_key(number):
    nums = [ja_refs.k2i(x) for x in re.findall(N, number)]
    return "-".join(map(str, nums))


def node(id_, type_, **kw):
    n = {"id": id_, "type": type_, "number": None, "heading": None, "heading_en": None, "text_ja": None, "text_en": None,
         "clauses_ja": [], "clauses_en": [], "refs": [], "defined_terms": [], "children": []}
    n.update(kw)
    return n


def main():
    pdf_path, feed_id, title_ja, title_en, source_url = sys.argv[1:6]
    out = ROOT / "feeds" / feed_id
    (out / "images").mkdir(parents=True, exist_ok=True)
    pdf = pdfplumber.open(pdf_path)
    tables, images, lines = [], [], []
    for pno, page in enumerate(pdf.pages, start=1):
        for ln in X.page_lines(page, pno, tables, images):
            lines.append(ln.strip())
    lines = [l for l in lines if l and not X.PAGE_NUM_RE.match(l)]
    # body: from the chapter heading (if any) right before the first article, to the first 附則
    first_art = next(i for i, l in enumerate(lines) if X.ARTICLE_NUM_RE.match(l) and l.startswith("第一条"))
    start = first_art
    for j in range(first_art - 1, max(first_art - 6, -1), -1):
        if CHAPTER_RE.match(lines[j]) and "（" not in lines[j] and "(" not in lines[j]:
            start = j
            break
    end = next((i for i in range(first_art, len(lines)) if SUPPL_RE.match(lines[i]) and len(lines[i]) < 40), len(lines))
    body = lines[start:end]
    tables, body = X.merge_split_tables(tables, body)

    root = node(feed_id, "document")
    chapter = None
    groups = {}  # path key -> node
    path, pending_heading, cur = [], None, None
    articles = []

    def container():
        if path:
            return groups[tuple((p["number"]) for p in path)]
        return chapter or root

    i = 0
    while i < len(body):
        s = body[i]
        cm = CHAPTER_RE.match(s)
        if cm and len(s) < 60 and not X.ARTICLE_NUM_RE.match(s):
            chapter = node(f"{feed_id}.ch{group_key(cm.group(1))}", "chapter", number=cm.group(1), heading=X.clean(cm.group(2)))
            root["children"].append(chapter)
            path, groups = [], {}
            i += 1
            continue
        sm = X.SECTION_RE.match(s)
        if sm and len(s) < 60:
            level = X.LEVEL[sm.group(2)]
            heading = sm.group(3)
            nxt = body[i + 1] if i + 1 < len(body) else ""
            if nxt and not HEADING_RE.match(nxt) and not X.ARTICLE_NUM_RE.match(nxt) and not X.SECTION_RE.match(nxt) and len(nxt) < 30:
                heading += nxt
                i += 1
            number = f"第{sm.group(1)}{sm.group(2)}"
            path = [p for p in path if p["level"] < level] + [{"level": level, "number": number}]
            parent = groups[tuple(p["number"] for p in path[:-1])] if len(path) > 1 else (chapter or root)
            typ = {1: "section", 2: "subsection", 3: "division"}[level]
            g = node(f"{parent['id']}.{typ[:3]}{group_key(number)}", typ, number=number, heading=X.clean(heading))
            parent["children"].append(g)
            groups[tuple(p["number"] for p in path)] = g
            i += 1
            continue
        if HEADING_RE.match(s):
            pending_heading = s.strip("()（）")
            i += 1
            continue
        if s.startswith(("(", "（")) and not s.endswith((")", "）")) and i + 2 < len(body) and body[i + 1].endswith((")", "）")) \
                and X.ARTICLE_NUM_RE.match(body[i + 2]):
            pending_heading = (s + body[i + 1]).strip("()（）")
            i += 2
            continue
        dm = X.ARTICLE_RANGE_DELETED_RE.match(s)
        am = X.ARTICLE_NUM_RE.match(s)
        if dm or am:
            number = X.clean(s.split("削除")[0]) if dm else s[: am.end() - 1]
            cur = {"number": number, "heading": pending_heading, "parent": container(),
                   "lines": [] if dm else [s[am.end():]], "deleted": bool(dm) or s[am.end():].strip() == "削除"}
            articles.append(cur)
            pending_heading = None
            i += 1
            continue
        if cur:
            cur["lines"].append(s)
        i += 1

    seen_ids, n_par = set(), 0
    for a in articles:
        aid = f"{feed_id}.{article_key(a['number'])}"
        if aid in seen_ids:  # a repeated number (e.g. a stray TOC line) — keep the first
            continue
        seen_ids.add(aid)
        art = node(aid, "article", number=a["number"], heading=X.clean(a["heading"]) if a["heading"] else None,
                   summary_ja=None, summary_en=None, translation_status="reviewed")
        a["parent"]["children"].append(art)
        if a["deleted"]:
            art["children"].append(node(f"{aid}.p1", "paragraph", text_ja="削除", clauses_ja=[{"clause_type": "main", "text": "削除"}],
                                        translation_status="reviewed"))
            continue
        paragraphs, cur_num, cur_lines = [], None, []
        for ln in a["lines"]:
            m = X.PARAGRAPH_NUM_RE.match(ln)
            if m:
                if cur_lines:
                    paragraphs.append((cur_num, cur_lines))
                cur_num, cur_lines = m.group(1), [ln[m.end():]]
            else:
                cur_lines.append(ln)
        if cur_lines:
            paragraphs.append((cur_num, cur_lines))
        k = 0
        for num, ls in paragraphs:
            segs = X.segment_paragraph(ls)
            text = "".join(sg["text"] for sg in segs)
            if not text:
                continue
            k += 1
            art["children"].append(node(f"{aid}.p{k}", "paragraph", number=num, text_ja=text, translation_status="reviewed",
                                        clauses_ja=[{"clause_type": "enumeration_item" if sg["marker"] else "main", "text": sg["text"]} for sg in segs]))
            n_par += 1

    # tables / images actually used in the text
    used_t = {m for n in _walk(root) for m in re.findall(r"\{\{T:([^}]+)\}\}", n.get("text_ja") or "")}
    used_f = {m for n in _walk(root) for m in re.findall(r"\{\{F:([^}]+)\}\}", n.get("text_ja") or "")}
    node_of = {}
    for n in _walk(root):
        for m in re.findall(r"\{\{[TF]:([^}]+)\}\}", n.get("text_ja") or ""):
            node_of.setdefault(m, n["id"])
    tj = {"_comment": "Tables as extracted from the FSA's PDF grid by import_fsa_notice.py (not hand-checked).", "tables": {}}
    for t in tables:
        if t["id"] in used_t:
            rows = [[c if c is not None else "" for c in r] for r in t["rows"]]
            tj["tables"][t["id"]] = {"node_id": node_of[t["id"]], "header_rows": 0, "rows_ja": rows, "rows_en": None}
    (out / "tables.json").write_text(json.dumps(tj, ensure_ascii=False, indent=1), encoding="utf-8")

    # crop formula images (one page render per page that has any)
    by_page = {}
    for im in images:
        if im["id"] in used_f:
            by_page.setdefault(im["page"], []).append(im)
    img_index, dpi = {}, 200
    with tempfile.TemporaryDirectory() as td:
        for pno, ims in by_page.items():
            base = Path(td) / f"p{pno}"
            subprocess.run(["pdftoppm", "-r", str(dpi), "-f", str(pno), "-l", str(pno), "-png", "-singlefile", pdf_path, str(base)], check=True)
            page_img = Image.open(f"{base}.png")
            s = dpi / 72
            for im in ims:
                x0, y0, x1, y1 = im["bbox"]
                crop = page_img.crop((int((x0 - 2) * s), int((y0 - 2) * s), int((x1 + 2) * s), int((y1 + 2) * s)))
                crop.save(out / "images" / f"{im['id']}.png", optimize=True)
                img_index[im["id"]] = {"src": f"images/{im['id']}.png", "inline": im["inline"], "node_id": node_of.get(im["id"]),
                                       "width": round(x1 - x0, 1), "height": round(y1 - y0, 1)}
    (out / "images.json").write_text(json.dumps({"_comment": "Formula images cropped from the PDF (not transcribed).", "images": img_index},
                                                ensure_ascii=False, indent=1), encoding="utf-8")

    feed = {"feed_id": feed_id, "schema_version": "1.0", "root": root}
    (out / "feed.json").write_text(json.dumps(feed, ensure_ascii=False, indent=1), encoding="utf-8")
    manifest = {"feed_id": feed_id, "title_ja": title_ja, "title_en": title_en, "issuing_authority": "Financial Services Agency",
                "jurisdiction": "JP", "source_url": source_url, "source_pdf": source_url, "effective_date": None,
                "version_label": "FSA consolidated text (全体版) as published at the source URL",
                "language_pair": ["ja"], "category": "notice",
                "scope_note": "Full main provisions extracted from the FSA's consolidated PDF (supplementary provisions not included). "
                              "Japanese only; tables as extracted from the PDF and formulas as images, neither hand-checked.",
                "related_feeds": []}
    (out / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    n_art = sum(1 for n in _walk(root) if n["type"] == "article")
    print(f"{feed_id}: {n_art} articles, {n_par} paragraphs, {len(tj['tables'])} tables, {len(img_index)} formula images")


def _walk(n):
    yield n
    for c in n.get("children", []):
        yield from _walk(c)


if __name__ == "__main__":
    main()
