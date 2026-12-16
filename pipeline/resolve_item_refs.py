#!/usr/bin/env python3
"""
Resolves item-level citations (第三号, 前号, 次号, 同号, 前二号, 前各号, 第七号ロ, 前号ト …)
that reresolve_refs.py leaves `unresolved` because 号-items are not nodes (CLAUDE.md rule 6).

Items are still not nodes: a resolved item citation points at the PARAGRAPH that holds the
items (`target_ids`), plus `target_items` — each an ordinal path into that paragraph's list,
[k] for the k-th 号 (0-based) or [k, j] for its j-th イロハ sub-item — which app.js uses to
scroll to and flash the exact item block. The ordinals are counted from `clauses_ja` with the
same marker rules as app.js's detectItemMarker/renderClauses (level-1 kanji numerals, イロハ
in sequence, a 百-marker only once the list has reached the 90s), so the two always agree.

Only drafting conventions that are unambiguous are applied:
  第N号 (bare)   -> item N of the same paragraph
  前号 / 次号     -> the item before / after the one the citation sits in
  前N号 / 前各号  -> the N items before it / all items before it
  同号           -> the item cited most recently in the same paragraph
  …イ/ロ suffix  -> that sub-item; a trailing (1)/(2) narrows no further than the sub-item.
A citation whose position can't be tied to an item (e.g. 前号 outside any item) stays unresolved.

Usage: python3 pipeline/resolve_item_refs.py <feed_id>      (idempotent; run after reresolve_refs.py)
"""
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import ja_refs  # noqa: E402

FEEDS_DIR = Path(__file__).parent.parent / "feeds"
N = "[一二三四五六七八九十百]+"
IROHA = "イロハニホヘトチリヌルヲワカヨタレソツネナラムウヰノオクヤマケフコエテアサキユメミシヱヒモセス"
LEVEL1_RE = re.compile(r"^([一二三四五六七八九十百]+(?:の[一二三四五六七八九十]+)?)")
LEVEL2_RE = re.compile(rf"^([{IROHA}])")
SUB = rf"(?P<sub>[{IROHA}])?(?:[(（][0-9０-９]+[)）])?"
PATTERNS = [
    ("abs", re.compile(rf"^第(?P<n>{N})号(?:の(?P<n2>{N}))?{SUB}$")),
    ("prev", re.compile(rf"^前号{SUB}$")),
    ("next", re.compile(rf"^次号{SUB}$")),
    ("same", re.compile(rf"^同号{SUB}$")),
    ("prevN", re.compile(rf"^前(?P<n>{N})号$")),
    ("prevAll", re.compile(r"^前各号$")),
    ("nextAndAbs", re.compile(rf"^次号及び第(?P<n>{N})号$")),
    ("absRange", re.compile(rf"^第(?P<n>{N})号から第(?P<m>{N})号まで$")),
]
# A bare item number right after a citation of ANOTHER article/paragraph belongs to that one:
# 「前条第一項第二号及び第三号」 — the 第三号 is 前条第一項's, not this paragraph's.
CONNECTOR_RE = re.compile(r"(?:及び|並びに|又は|若しくは|、|から)$")


def marker_value(marker):
    """'三' -> (3,), '二の二' -> (2, 2)."""
    return tuple(ja_refs.k2i(x) for x in marker.split("の"))


def item_structure(clauses):
    """[(level1 ordinal, start offset, marker, [(sub ordinal, start, kana), ...])] — mirrors app.js."""
    items, pos, iroha_index, last_value = [], 0, -1, 0
    for c in clauses:
        text = c["text"]
        if c.get("clause_type") == "enumeration_item":
            m1 = LEVEL1_RE.match(text)
            if m1 and "百" in m1.group(1) and last_value < 90:
                m1 = None  # 百パーセント etc.: a 百-marker only continues a list already in the 90s
            m2 = LEVEL2_RE.match(text)
            if m1:
                items.append([len(items), pos, m1.group(1), []])
                last_value = marker_value(m1.group(1))[0]
                iroha_index = -1
            elif m2 and iroha_index + 1 < len(IROHA) and m2.group(1) == IROHA[iroha_index + 1] and items:
                iroha_index += 1
                items[-1][3].append((len(items[-1][3]), pos, m2.group(1)))
        pos += len(text)
    return items


# 第一条第七号ロ, 第五条第二項第一号, 前条第三号, 同項第二号 …: reresolve_refs.py resolves the article
# or paragraph part; this pins the item inside it (for 第一条, the definition itself).
ABS_ITEM_RE = re.compile(
    rf"^(?:第{N}条(?:の{N})*|前条|次条|同条)?(?:第{N}項|前項|次項|同項)?(?<=[条項])"
    rf"第(?P<n>{N})号(?:の(?P<n2>{N}))?{SUB}$")


def pin_items_in_target(r, by_id):
    """For a resolved citation naming an item of another article/paragraph, point at that item."""
    m = ABS_ITEM_RE.match(r["raw_text"])
    if not m or r.get("resolution_status") != "resolved" or not r.get("target_ids"):
        return False
    target = by_id.get(r["target_ids"][-1])
    if target is None:
        return False
    if target.get("type") == "article":  # 第N条第M号 = the item of its (first) paragraph
        paras = [c for c in target.get("children", []) if c.get("type") == "paragraph"]
        target = paras[0] if paras else None
    if target is None or target.get("type") != "paragraph":
        return False
    clauses = target.get("clauses_ja") or []
    if "".join(c["text"] for c in clauses) != (target.get("text_ja") or ""):
        return False
    items = item_structure(clauses)
    v = (ja_refs.k2i(m.group("n")),) + ((ja_refs.k2i(m.group("n2")),) if m.group("n2") else ())
    it = next((x for x in items if marker_value(x[2]) == v), None)
    if not it:
        return False
    path = [it[0]]
    if m.group("sub"):
        sub = next((x for x in it[3] if x[2] == m.group("sub")), None)
        if not sub:
            return False
        path.append(sub[0])
    new = {"target_ids": [target["id"]], "target_items": [path]}
    if any(r.get(k) != v2 for k, v2 in new.items()):
        r.update(new)
        return True
    return False


def walk(node):
    yield node
    for c in node.get("children", []):
        yield from walk(c)


def resolve_paragraph(node, feed_id):
    clauses = node.get("clauses_ja") or []
    text = node.get("text_ja") or ""
    if not clauses or "".join(c["text"] for c in clauses) != text:
        return 0
    items = item_structure(clauses)
    if not items:
        return 0
    by_value = {marker_value(it[2]): it for it in items}
    seen, last_target, changed = {}, None, 0
    prev_end, prev_raw = -10, ""
    for r in node.get("refs", []):
        raw = r["raw_text"]
        nth = seen.get(raw, 0)
        seen[raw] = nth + 1
        # position of this occurrence
        p = -1
        for _ in range(nth + 1):
            p = text.find(raw, p + 1)
        carried = (p - prev_end) <= 4 and CONNECTOR_RE.search(text[max(prev_end, 0):p] or "x") is not None \
            and re.search(r"[条項]", prev_raw) is not None and "号" in prev_raw
        prev_end, prev_raw = p + len(raw), raw if r.get("scope") == "internal" else "条項号"
        if r.get("scope") != "internal":
            if "号" in raw:
                last_target = None  # a following 同号 would be that law's item
            continue
        kind = m = None
        for k, pat in PATTERNS:
            m = pat.match(raw)
            if m:
                kind = k
                break
        if not kind:
            if "号" in raw:  # an item of another article/paragraph: a following 同号 is that one, unknown here
                last_target = None
            continue
        if carried and kind in ("abs", "absRange"):
            continue
        if r.get("resolution_status") == "resolved" and not r.get("target_items"):
            continue  # resolved some other way; leave it
        current = None
        for it in items:
            if it[1] <= p:
                current = it
        targets = None
        sub = m.groupdict().get("sub")
        if kind == "abs":
            v = (ja_refs.k2i(m.group("n")),) + ((ja_refs.k2i(m.group("n2")),) if m.group("n2") else ())
            it = by_value.get(v)
            targets = [[it[0]]] if it else None
        elif kind in ("prev", "next") and current is not None:
            o = current[0] + (-1 if kind == "prev" else 1)
            targets = [[o]] if 0 <= o < len(items) else None
        elif kind == "same" and last_target is not None:
            targets = [[last_target[0]]]
        elif kind == "prevN" and current is not None:
            n = ja_refs.k2i(m.group("n"))
            targets = [[o] for o in range(current[0] - n, current[0])] if current[0] - n >= 0 else None
        elif kind == "prevAll" and current is not None and current[0] > 0:
            targets = [[o] for o in range(current[0])]
        elif kind == "absRange":
            a, b = by_value.get((ja_refs.k2i(m.group("n")),)), by_value.get((ja_refs.k2i(m.group("m")),))
            targets = [[o] for o in range(a[0], b[0] + 1)] if a and b and a[0] <= b[0] else None
        elif kind == "nextAndAbs" and current is not None:
            it = by_value.get((ja_refs.k2i(m.group("n")),))
            o = current[0] + 1
            targets = [[o], [it[0]]] if it and o < len(items) else None
        if targets and sub:
            subs = items[targets[0][0]][3]
            hit = next((s for s in subs if s[2] == sub), None)
            targets = [[targets[0][0], hit[0]]] if hit else None
        if not targets:
            continue
        new = {"resolution_status": "resolved", "target_ids": [node["id"]], "target_feed": feed_id, "target_items": targets}
        if any(r.get(k) != v for k, v in new.items()):
            r.update(new)
            changed += 1
        last_target = targets[-1]
    return changed


def main():
    feed_id = sys.argv[1]
    path = FEEDS_DIR / feed_id / "feed.json"
    feed = json.loads(path.read_text(encoding="utf-8"))
    changed = sum(resolve_paragraph(n, feed_id) for n in walk(feed["root"]) if n.get("type") == "paragraph")
    by_id = {n["id"]: n for n in walk(feed["root"])}
    pinned = sum(pin_items_in_target(r, by_id) for n in walk(feed["root"]) for r in n.get("refs", [])
                 if r.get("scope") == "internal" and not r.get("target_items") or (r.get("target_items") and ABS_ITEM_RE.match(r["raw_text"])))
    print(f"citations of another provision's item pinned to that item: {pinned}")
    path.write_text(json.dumps(feed, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"item-level citations newly resolved/updated: {changed}")


if __name__ == "__main__":
    main()
