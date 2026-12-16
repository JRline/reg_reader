#!/usr/bin/env python3
"""check_anchors.py <k> — validates anchors_out_<k>.json against anchors_in_<k>.json."""
import json, sys
from pathlib import Path
D = Path(__file__).parent
k = sys.argv[1]
inp = json.load(open(D / f"anchors_in_{k}.json"))
out = json.load(open(D / f"anchors_out_{k}.json"))
bad = missing = nulls = 0
for n in inp:
    for m in n["missing"]:
        key = f"{n['node_id']}#{m['i']}"
        if key not in out:
            missing += 1
            print("MISSING", key, m["raw_text"])
            continue
        a = out[key]
        if a is None:
            nulls += 1
        elif not isinstance(a, str) or a not in n["text_en"]:
            bad += 1
            print("NOT A SUBSTRING", key, m["raw_text"], "->", repr(a)[:120])
        elif a.strip() in ("Article", "paragraph", "item", "the", "Paragraph", "Item"):
            bad += 1
            print("TOO GENERIC", key, repr(a))
print(f"{bad} bad, {missing} missing ({nulls} null)")
