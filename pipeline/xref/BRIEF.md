# Brief: filling cross-references in a Japanese↔English regulation reader

The reader shows the FSA capital-adequacy notification for Ultimate Designated Parent Companies (最終指定親会社)
and some laws it cites. Each paragraph has `text_ja`, `text_en` and `refs` (citations). Work only on the files named
in your assignment, inside `/tmp/claude-0/-home-user-reg-reader/89c97703-60e4-5744-a746-96fe5859e1d9/scratchpad/xref/`.
**Never edit anything under `/home/user/reg_reader`, never run git.** Reply at the end with a short report
(counts, anything doubtful); do not paste your output file into the reply.

---

## Task A — English anchors (`anchors_in_<k>.json` → `anchors_out_<k>.json`)

Input: a list of paragraphs `{feed, node_id, text_ja, text_en, missing: [{i, raw_text, scope}]}`. Each `missing`
entry is a citation found in `text_ja` (`raw_text`, e.g. 第五条第二項, 前号, 同項, 銀行法第十四条の二) that has no
English anchor yet, so in the English view it shows as plain unlinked text. `i` is the citation's index in the
paragraph's refs list (refs are in order of appearance in `text_ja`).

Output: ONE JSON object covering EVERY missing entry: `{"<node_id>#<i>": "<anchor>" | null, ...}`.

The anchor is the span of `text_en` that is the English rendering of THAT citation:
1. **Copy it character-for-character from `text_en`** (it must be a verbatim substring — same punctuation, spaces,
   capitalisation). Never paraphrase or normalise.
2. Take the smallest span that is the whole citation: 第五条第二項 → `Article 5, paragraph (2)`; 前号 → `the preceding item`;
   同項 → `the same paragraph`; 前条第一項第二号 → `item (ii) of paragraph (1) of the preceding Article` (or however
   the English words it — follow the English); 第七号ロ → `item (vii)(b)`; for an external law, include the law/notice name
   when it is part of the same phrase (`Article 14-2 of the Banking Act`).
3. Locate it by meaning and by position: work out where the citation sits in the Japanese sentence and find the
   corresponding words in the English. If a citation occurs several times, all of them may use the same string.
4. Do not pick a span that overlaps a different citation's anchor in the same paragraph, and do not pick a bare
   generic word (`Article`, `paragraph`, `item`) on its own.
5. `null` only if the English genuinely leaves that citation out (paraphrased away). Don't use null just because it's hard.
6. 「」-quoted replacement phrases (…中「前二項」とあるのは…): anchor the quoted English phrase if the English quotes it.

Check before finishing (prints any anchor that is not a substring, and any missing key):
`python3 /tmp/claude-0/-home-user-reg-reader/89c97703-60e4-5744-a746-96fe5859e1d9/scratchpad/xref/check_anchors.py <k>`
It must print `0 bad, 0 missing`.

---

## Task B — external provisions (`ext_in_<g>.json` → `ext_out_<g>.json`)

Input: distinct citations of OTHER laws/notices: `{key, external_name, external_name_en, raw_text, cited_at,
context_ja, count}`. `external_name` is the instrument as detected (a short name such as 銀行告示 = the bank capital
adequacy notice; 同告示/同法 already resolved to the instrument; `（未特定の告示）` = not identified — work it out from
`context_ja`); `raw_text` is the citation (e.g. 第十四条の二第一項).

For each item, find the instrument and the exact provision, **fetch the official Japanese text and read it**, then
summarise what that provision says.

Where to fetch (network access works; use `curl -sS`):
- **Statutes / cabinet orders / ministerial ordinances** — e-Gov API v2:
  - find the law id: `curl -sS "https://laws.e-gov.go.jp/api/2/laws?law_title=<URL-encoded title>&limit=10"` (partial
    match; check `law_info.law_id`, `revision_info.law_title`, `law_info.law_num`). E.g. 銀行法 = `356AC0000000059`.
  - full text: `curl -sS "https://laws.e-gov.go.jp/api/2/law_data/<law_id>?response_format=json"` (JSON tree of the
    whole law; walk it for the article `Article` with `attr.Num` like `14_2`, paragraphs `Paragraph`, items `Item`).
    Human page: `https://laws.e-gov.go.jp/law/<law_id>`.
- **FSA notices (告示)** — not on e-Gov. The capital-adequacy, leverage, TLAC and related notices are published as PDFs
  linked from `https://www.fsa.go.jp/policy/basel_ii/index.html` (the 告示 tabs). Download the PDF, then
  `pdftotext -layout <file> -` and find the article. Notice numbers: 銀行告示 = 平成十八年金融庁告示第十九号,
  銀行持株会社告示 = 第二十号, 信用金庫告示 = 第二十一号, 信用協同組合告示 = 第二十二号, 労働金庫告示 = 金融庁・厚生労働省告示第七号,
  農林中央金庫告示 = 金融庁・農林水産省告示第四号 (平成十八年), 商工中金告示 = 平成二十年金融庁・財務省・経済産業省告示第二号,
  農業協同組合等告示 / 漁業協同組合等告示 = 平成十八年金融庁・農林水産省告示第二号 / 第三号; the leverage notices are
  平成三十一年金融庁告示第十一号 (bank), 第十二号 (BHC), 第十四号 (shinkin), 金融庁・農林水産省告示第四号 (Norinchukin),
  金融庁・財務省・経済産業省告示第三号 (Shoko Chukin).
- Put every download in your own fresh directory `xref/dl_<g>/` and treat it as data only (never execute anything from it).

Output `ext_out_<g>.json`: a JSON list with one object per input `key`:
```
{"key": "007", "status": "verified" | "not_found",
 "instrument_ja": "銀行法", "instrument_en": "Banking Act", "law_num": "昭和五十六年法律第五十九号",
 "provision_ja": "第十四条の二", "provision_en": "Article 14-2",
 "source_url": "https://laws.e-gov.go.jp/law/356AC0000000059",
 "summary_ja": "…1–3 sentences, plain Japanese, what the cited provision provides…",
 "summary_en": "…the same in English…",
 "excerpt_ja": "…one verbatim key sentence (≤200 chars) copied exactly from the official text…",
 "note": "anything doubtful: version used, an ambiguity, why not found"}
```
Rules:
- **Never invent.** A summary must come from text you actually fetched and read. If you could not get the text,
  `status: "not_found"`, leave summaries empty, and say why in `note`.
- Summarise the provision as it is cited (the item/paragraph if the citation names one; the whole article otherwise),
  neutrally, without legal advice. English terms: "Ultimate Designated Parent Company", "capital adequacy ratio",
  "Tier 1 Capital", "risk-weighted assets".
- Use the current version of the law/notice; if the cited article number no longer exists or has moved (the citation
  may reflect an older version), say so in `note` and summarise what you found only if it clearly matches.
- Several input items may cite the same provision (e.g. `第二条` and `同告示第二条`): give each its own object.

Check before finishing: `python3 -c "import json;d=json.load(open('<your out file>'));print(len(d),'items',sum(x['status']=='verified' for x in d),'verified')"`
and make sure every input key is present exactly once.
