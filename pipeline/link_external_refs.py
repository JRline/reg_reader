#!/usr/bin/env python3
"""
Links external citations to the FULL texts of the cited laws/notices held in other feeds
(imported by import_egov.py / import_fsa_notice.py): the article, the paragraph and — via
`target_items`, as in resolve_item_refs.py — the exact 号/イロハ item. Pure post-processing.

Every external ref of the feed is (re)linked on each run, so stale targets never survive.
A citation whose instrument has no feed, or whose provision isn't in it, stays
`external_unavailable`; any summary it carries (apply_xref_fills.py) is then what the popover
shows.

Usage:
    python3 link_external_refs.py <feed_id> [<chapter_id>]     (chapter_id is accepted and ignored:
                                                                the whole feed is processed)
"""
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import ja_refs  # noqa: E402
from resolve_item_refs import item_structure, marker_value  # noqa: E402

FEEDS_DIR = Path(__file__).parent.parent / "feeds"

# instrument name (as ja_refs.py names it in external_name) -> feed id. Matched exactly, or as
# the END of external_name (which can carry leftover text in front, e.g. 「…又は債務者について特定債務等の…」).
LAW_NAME_TO_FEED = {
    # statutes, cabinet orders, ministerial ordinances (e-Gov, import_egov.py)
    "銀行法": "jp-banking-act",
    "金融商品取引法": "jp-fiea",
    "金融商品取引法施行令": "jp-fiea-enforcement-order",
    "金融商品取引業等に関する内閣府令": "jp-fibo-cabinet-office-order",
    "連結財務諸表の用語、様式及び作成方法に関する規則": "jp-mof-consolidated-fs-regulation",
    "連結財務諸表規則": "jp-mof-consolidated-fs-regulation",
    "財務諸表等の用語、様式及び作成方法に関する規則": "jp-mof-fs-regulation",
    "資金決済に関する法律": "jp-payment-services-act",
    "預金保険法": "jp-deposit-insurance-act",
    "農業協同組合法": "jp-agricultural-coop-act",
    "水産業協同組合法": "jp-fishery-coop-act",
    "保険業法": "jp-insurance-business-act",
    "信用金庫法": "jp-shinkin-bank-act",
    "株式会社商工組合中央金庫法": "jp-shoko-chukin-act",
    "協同組合による金融事業に関する法律": "jp-coop-finance-act",
    "労働金庫法": "jp-labour-bank-act",
    "商品先物取引法": "jp-commodity-derivatives-act",
    "中小企業信用保険法": "jp-sme-credit-insurance-act",
    "貸金業法施行令": "jp-money-lending-order",
    "外国弁護士による法律事務の取扱い等に関する法律": "jp-foreign-lawyers-act",
    "特定債務等の調整の促進のための特定調停に関する法律": "jp-specified-conciliation-act",
    # FSA notices (import_fsa_notice.py)
    "最終指定親会社TLAC告示": "jp-tlac-notification",
    "銀行告示": "fsa-bank-capital",
    "銀行持株会社告示": "fsa-bhc-capital",
    "信用金庫告示": "fsa-shinkin-capital",
    "信用協同組合告示": "fsa-credit-coop-capital",
    "労働金庫告示": "fsa-labour-bank-capital",
    "農林中央金庫告示": "fsa-norinchukin-capital",
    "商工中金告示": "fsa-shoko-chukin-capital",
    "農業協同組合等告示": "fsa-agri-coop-capital",
    "漁業協同組合等告示": "fsa-fishery-coop-capital",
    "銀行レバレッジ告示": "fsa-bank-leverage",
    "銀行持株会社レバレッジ告示": "fsa-bhc-leverage",
    "信用金庫レバレッジ告示": "fsa-shinkin-leverage",
    "農林中央金庫レバレッジ告示": "fsa-norinchukin-leverage",
    "商工中金レバレッジ告示": "fsa-shoko-chukin-leverage",
    "銀行TLAC告示": "fsa-bank-tlac",
    "銀行持株会社TLAC告示": "fsa-bhc-tlac",
    "単体自己資本規制比率告示": "fsa-fibo-single-capital",
}
_NAMES_LONGEST_FIRST = sorted(LAW_NAME_TO_FEED, key=len, reverse=True)

N = "[一二三四五六七八九十百]+"
IROHA = "イロハニホヘトチリヌルヲワカヨタレソツネナラムウヰノオクヤマケフコエテアサキユメミシヱヒモセス"
CITATION_RE = re.compile(
    rf"第(?P<art>{N})条(?P<artsub>(?:の{N})*)"
    rf"(?:第(?P<para>{N})項)?"
    rf"(?:第(?P<item>{N})号(?:の(?P<item2>{N}))?(?P<sub>[{IROHA}])?)?"
)
TO_ARABIC = str.maketrans("０１２３４５６７８９", "0123456789")


def walk(node):
    yield node
    for c in node.get("children", []):
        yield from walk(c)


_feed_cache = {}


def load_external_feed(feed_id):
    if feed_id not in _feed_cache:
        path = FEEDS_DIR / feed_id / "feed.json"
        if not path.exists():
            _feed_cache[feed_id] = None
        else:
            feed = json.loads(path.read_text(encoding="utf-8"))
            number_to_article = {}
            for n in walk(feed["root"]):
                # main provisions only: a 附則 group repeats article numbers
                if n.get("type") == "article" and n.get("number") and ".suppl" not in n["id"] and ".fusoku" not in n["id"]:
                    number_to_article.setdefault(n["number"], n)
            _feed_cache[feed_id] = {"number_to_article": number_to_article}
    return _feed_cache[feed_id]


def feed_for(name):
    if not name:
        return None
    for law in _NAMES_LONGEST_FIRST:
        if name == law or name.endswith(law):
            return LAW_NAME_TO_FEED[law]
    return None


def para_no(p):
    return 1 if p.get("number") is None else int(str(p["number"]).translate(TO_ARABIC))


ITEM_ONLY_RE = re.compile(rf"^第{N}号")
ART_PREFIX_RE = re.compile(rf"^.*?(第{N}条(?:の{N})*(?:第{N}項)?)")


def link(ref, name=None, raw=None):
    """Fill target_feed/target_ids/target_items if the provision is in a digitized feed."""
    target_feed = feed_for(name if name is not None else ref.get("external_name"))
    ext = load_external_feed(target_feed) if target_feed else None
    if not ext:
        return False
    raw = raw if raw is not None else ref["raw_text"]
    m = None
    for mm in CITATION_RE.finditer(raw):
        m = mm
        break
    if not m:
        return False
    art_number = f"第{m.group('art')}条" + (m.group("artsub") or "")
    art = ext["number_to_article"].get(art_number)
    if not art:
        return False
    paras = [c for c in art.get("children", []) if c.get("type") == "paragraph"]
    target, items = art, None
    if m.group("para") or m.group("item"):
        want = ja_refs.k2i(m.group("para")) if m.group("para") else 1
        target = next((p for p in paras if para_no(p) == want), None)
        if target is None:
            return False
    if m.group("item") and target is not art:
        structure = item_structure(target.get("clauses_ja") or [])
        v = (ja_refs.k2i(m.group("item")),) + ((ja_refs.k2i(m.group("item2")),) if m.group("item2") else ())
        it = next((x for x in structure if marker_value(x[2]) == v), None)
        if it:
            path = [it[0]]
            if m.group("sub"):
                sub = next((x for x in it[3] if x[2] == m.group("sub")), None)
                if sub:
                    path.append(sub[0])
            items = [path]
    ref["target_feed"] = target_feed
    ref["target_ids"] = [target["id"]]
    if items:
        ref["target_items"] = items
    else:
        ref.pop("target_items", None)
    ref["resolution_status"] = "resolved"
    return True


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    feed_id = sys.argv[1]
    feed_path = FEEDS_DIR / feed_id / "feed.json"
    feed = json.loads(feed_path.read_text(encoding="utf-8"))
    linked, unavailable = 0, []
    for node in walk(feed["root"]):
        text = node.get("text_ja") or ""
        prev = None  # (instrument name, article[+paragraph] prefix) of the previous external citation
        for r in node.get("refs", []):
            if r.get("scope") != "external":
                continue
            name, raw = r.get("external_name"), r["raw_text"]
            if name is None and raw.startswith("法第"):
                name = "金融商品取引法"  # 法 = the FIEA in this notification (its Article 1)
            if name and not feed_for(name):
                # a name cut short at a 、 by the extractor (「様式及び作成方法に関する規則」): take the
                # known instrument whose full name ends with it and is written right before the citation
                pos = text.find(raw)
                full = next((law for law in _NAMES_LONGEST_FIRST if law.endswith(name) and law in text[max(0, pos - 80):pos + len(name)]), None)
                if full:
                    name = full
            if ITEM_ONLY_RE.match(raw) and prev and prev[0] == name:
                raw = prev[1] + raw  # 「…第十六条の二第一項第五号、第五号の二及び第九号」: the items carry over
            if link(r, name, raw):
                linked += 1
                pm = ART_PREFIX_RE.match(raw)
                prev = (name, pm.group(1)) if pm else prev
            else:
                r["resolution_status"] = "external_unavailable" if r.get("external_name") else "unresolved"
                r["target_feed"] = None
                r["target_ids"] = []
                r.pop("target_items", None)
                unavailable.append((node["id"], r["raw_text"], r.get("external_name")))
    feed_path.write_text(json.dumps(feed, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"external citations linked into full texts: {linked}; not available: {len(unavailable)}")
    for node_id, raw, name in unavailable[:40]:
        print(f"  [{node_id}] \"{raw}\" ({name})")


if __name__ == "__main__":
    main()
