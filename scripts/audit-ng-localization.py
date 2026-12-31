"""Audit active XLIFF translations. No network, catalog writes or build required.

Usage: python3 scripts/audit-ng-localization.py --json /tmp/localization.json
Add --baseline-dir DIRECTORY to verify preservation against an input snapshot.
Use --allow-new-locale ru only when the input snapshot predates the Russian catalog.
Obsolete units are reported and preserved, never deleted or treated as active.
Use --extracted-source FILE to detect drift from an independent Angular extraction.
English baseline bytes remain protected except for exact, hash-authorized additions.
"""
import argparse
import collections
import hashlib
import json
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LOCALES = ROOT / "apps/client/src/locales"
ALLOWLIST = ROOT / "scripts/ng-localization-allowlist.json"
EXPECTED_LOCALES = frozenset("ca de es fr hu it ja ko nl pl pt ru sv tr uk zh".split())


def local_name(tag):
    return tag.rsplit("}", 1)[-1]


def child(node, name):
    return next((e for e in node if local_name(e.tag) == name), None)


def display(node):
    return "".join(node.itertext()).strip() if node is not None else ""


def key(node, omit_target=False):
    if node is None:
        return None
    return (local_name(node.tag), tuple(sorted(node.attrib.items())), node.text or "",
            tuple((key(e, omit_target), e.tail or "") for e in node
                  if not (omit_target and local_name(e.tag) == "target")))


def content_key(node):
    return (node.text or "", tuple((key(e), e.tail or "") for e in node)) if node is not None else None


def wording_key(node):
    """Keep placeholder positions/IDs but ignore metadata and target state."""
    if node is None:
        return None
    return (node.text or "", tuple(
        (e.attrib.get("id"), e.tail or "") for e in node))


def placeholders(node):
    return collections.Counter(e.attrib["id"] for e in node.iter()
                               if e is not node and "id" in e.attrib)


def metadata(node):
    return collections.Counter(tuple(sorted(e.attrib.items())) for e in node.iter()
                               if e is not node and "id" in e.attrib)


def pair_errors(node):
    stack, errors = [], []
    for e in node.iter():
        name = e.attrib.get("id", "")
        if name.startswith("START_"):
            stack.append(re.sub(r"_\d+$", "", name[6:]))
        elif name.startswith("CLOSE_"):
            expected = re.sub(r"_\d+$", "", name[6:])
            if not stack or stack[-1] != expected:
                errors.append("unexpected " + name)
            else:
                stack.pop()
    return errors + ["unclosed " + name for name in stack]


def empty_link_errors(source, target):
    """A visible source link must retain visible text in its translation."""
    visible = set()
    for index, node in enumerate(source):
        name = node.attrib.get("id", "")
        if name.startswith("START_LINK") and (node.tail or "").strip():
            visible.add(name)
    for index, node in enumerate(target):
        if (node.attrib.get("id") in visible and not (node.tail or "").strip()
                and index + 1 < len(target)
                and target[index + 1].attrib.get("id", "").startswith("CLOSE_LINK")):
            return ["visible link label lost"]
    return []


def template_parameters(node):
    return collections.Counter(re.findall(r"\$\{[^}]+\}", "".join(node.itertext())))


def icu_errors(source, target):
    def headers(node):
        return collections.Counter(re.findall(
            r"\{\s*([\w.]+)\s*,\s*(plural|select|selectordinal)\s*,", "".join(node.itertext())))
    if headers(source) != headers(target):
        return ["ICU variable/type mismatch"]
    if not headers(source):
        return []
    text = "".join(target.itertext())
    depth = 0
    for char in text:
        depth += (char == "{") - (char == "}")
        if depth < 0:
            return ["unbalanced ICU braces"]
    if depth or not re.search(r"\bother\s*\{", text):
        return ["invalid ICU expression or missing other branch"]
    return []


def load_units(path):
    root = ET.parse(path).getroot()
    if root.tag != "{urn:oasis:names:tc:xliff:document:1.2}xliff":
        raise ValueError("Unexpected XLIFF namespace")
    units = [e for e in root.iter() if local_name(e.tag) == "trans-unit"]
    ids = [e.attrib["id"] for e in units]
    duplicates = sorted(k for k, n in collections.Counter(ids).items() if n > 1)
    return {e.attrib["id"]: e for e in units}, duplicates


def audit_catalog(source_units, units, locale, policy, baseline=None):
    errors = []
    stats = {"active": 0, "obsolete": len(set(units) - set(source_units)),
             "missing": len(set(source_units) - set(units)), "empty": 0,
             "states": {}, "source_identical": 0, "assessed_exceptions": 0,
             "placeholder_mismatches": 0, "metadata_mismatches": 0,
             "pairing_mismatches": 0, "source_mismatches": 0,
             "added_translations": 0, "target_content_changes": 0, "wording_changes": 0,
             "metadata_only_changes": 0, "inline_only_changes": 0,
             "state_only_reviews": 0}
    exceptions = policy.get("identical", {}).get(locale, {})
    corrections = policy.get("corrections", {}).get(locale, {})
    reviews = set(policy.get("reviewed_existing", {}).get(locale, []))
    used_exceptions = set()
    retained = {identifier for identifier, entry in policy.get("extraction_exceptions", {}).items()
                if entry.get("classification") == "retained-obsolete"}
    stats["retained_obsolete"] = len(retained & set(source_units) & set(units))
    stats["active_runtime"] = len((set(source_units) & set(units)) - retained)
    for id in sorted(set(source_units) - set(units)):
        errors.append({"id": id, "error": "missing active source identifier"})
    for id, original in source_units.items():
        if id not in units:
            continue
        unit = units[id]
        source, target = child(unit, "source"), child(unit, "target")
        reference = child(original, "source")
        stats["active"] += 1
        if source is None or key(source) != key(reference):
            stats["source_mismatches"] += 1
            errors.append({"id": id, "error": "source differs from English catalog"})
        if target is None or (not display(target) and not list(target)):
            stats["empty"] += 1
            errors.append({"id": id, "error": "missing/empty target"})
            continue
        if baseline is not None and id not in baseline:
            stats["added_translations"] += 1
        state = target.attrib.get("state", "")
        stats["states"][state] = stats["states"].get(state, 0) + 1
        if state not in {"translated", "final", "signed-off"}:
            errors.append({"id": id, "error": "unreviewed target state: " + state})
        if placeholders(reference) != placeholders(target):
            stats["placeholder_mismatches"] += 1
            errors.append({"id": id, "error": "placeholder identifiers/multiplicities differ"})
        if metadata(reference) != metadata(target):
            stats["metadata_mismatches"] += 1
            errors.append({"id": id, "error": "placeholder metadata differs from current source"})
        pairing = pair_errors(target)
        if pairing:
            stats["pairing_mismatches"] += 1
            errors.append({"id": id, "error": "placeholder pairing", "details": pairing})
        if template_parameters(reference) != template_parameters(target):
            errors.append({"id": id, "error": "runtime ${parameter} mismatch"})
        for error in icu_errors(reference, target) + empty_link_errors(reference, target):
            errors.append({"id": id, "error": error})
        if display(reference) == display(target):
            stats["source_identical"] += 1
            entry = exceptions.get(id, {})
            if entry.get("source") != display(reference) or len(entry.get("reason", "")) < 12:
                errors.append({"id": id, "error": "source-identical target without specific justification"})
            else:
                used_exceptions.add(id)
                stats["assessed_exceptions"] += 1
        if baseline and id in baseline:
            before = baseline[id]
            old = child(before, "target")
            correction = policy.get("unit_corrections", {}).get(locale, {}).get(id, {})
            if (key(before, omit_target=True) != key(unit, omit_target=True)
                    and not authorized_unit_correction(before, unit, correction)):
                errors.append({"id": id, "error": "source/context changed relative to input snapshot"})
            if old is not None and key(old) != key(target):
                eligible = (old.attrib.get("state") == "new" or
                            old.attrib.get("state", "").startswith("needs-") or
                            display(old) == display(reference))
                if not eligible and not corrections.get(id, {}).get("reason"):
                    errors.append({"id": id, "error": "unrelated valid translation changed"})
                if content_key(old) != content_key(target):
                    stats["target_content_changes"] += 1
                    if re.sub(r"\s+", " ", display(old)) != re.sub(r"\s+", " ", display(target)):
                        stats["wording_changes"] += 1
                    elif wording_key(old) != wording_key(target):
                        stats["inline_only_changes"] += 1
                    else:
                        stats["metadata_only_changes"] += 1
                else:
                    stats["state_only_reviews"] += 1
                    if display(old) != display(reference) and id not in reviews:
                        errors.append({"id": id, "error": "state-only change lacks recorded linguistic review"})
    for id in sorted(set(exceptions) - used_exceptions):
        errors.append({"id": id, "error": "stale or overbroad source-identical exception"})
    if baseline:
        for id in set(baseline) - set(source_units):
            if id not in units or key(baseline[id]) != key(units[id]):
                errors.append({"id": id, "error": "obsolete unit modified/deleted"})
    return stats, errors


def source_context_hash(unit):
    return hashlib.sha256(json.dumps(
        key(unit, omit_target=True), ensure_ascii=False).encode()).hexdigest()


def authorized_unit_correction(before, after, entry):
    return (len(entry.get("reason", "")) >= 12
            and entry.get("before_sha256") == source_context_hash(before)
            and entry.get("after_sha256") == source_context_hash(after))


def source_baseline_errors(current_path, baseline_path, policy):
    """Restore only exact authorized additions/corrections before byte comparison."""
    current, baseline = current_path.read_bytes(), baseline_path.read_bytes()
    if current == baseline:
        return []
    unit_pattern = rb'<trans-unit\b[^>]*id="([^"\r\n]+)"[^>]*>.*?</trans-unit>'
    before = {m.group(1).decode(): m.group() for m in re.finditer(
        unit_pattern, baseline, re.S)}
    pattern = re.compile(rb'^[ \t]*' + unit_pattern + rb'\r?\n', re.M | re.S)
    invalid = []

    def restore_authorized(match):
        identifier = match.group(1).decode("utf-8")
        raw = match.group().strip()
        digest = hashlib.sha256(raw).hexdigest()
        if identifier in before:
            if raw == before[identifier]:
                return match.group()
            entry = policy.get("source_corrections", {}).get(identifier, {})
            if (len(entry.get("reason", "")) >= 12
                    and entry.get("before_sha256") == hashlib.sha256(before[identifier]).hexdigest()
                    and entry.get("after_sha256") == digest):
                return match.group().replace(raw, before[identifier], 1)
        else:
            entry = policy.get("source_additions", {}).get(identifier, {})
            if entry.get("sha256") == digest and len(entry.get("reason", "")) >= 12:
                return b""
        invalid.append(identifier)
        return match.group()

    restored = pattern.sub(restore_authorized, current)
    if restored != baseline or invalid:
        return [{"locale": "en", "error": "English source catalog modified",
                 "unauthorized_units": sorted(invalid)}]
    return []


def compare_extracted_sources(sources, extracted_path, policy=None):
    policy = policy or {}
    extracted, duplicates = load_units(extracted_path)
    comparison = {
        "extracted_identifiers": len(extracted),
        "missing_from_maintained": sorted(set(extracted) - set(sources)),
        "not_in_extraction": sorted(set(sources) - set(extracted)),
        "message_mismatches": [],
        "duplicate_identifiers": duplicates,
    }

    def message(node):
        # The installed merge configuration uses trim:true. Only the OUTER
        # ASCII whitespace of the source message is compared after trimming.
        # Interior text, placeholder expressions and every attribute stay exact.
        children = list(node)
        first = (node.text or "").lstrip(" \t\r\n")
        if not children:
            first = first.rstrip(" \t\r\n")
        return (first, tuple(
            (local_name(e.tag), tuple(sorted(e.attrib.items())),
             (e.tail or "").rstrip(" \t\r\n") if index == len(children) - 1
             else e.tail or "") for index, e in enumerate(children)))

    for identifier in sorted(set(sources) & set(extracted)):
        if message(child(sources[identifier], "source")) != message(
                child(extracted[identifier], "source")):
            comparison["message_mismatches"].append(identifier)
    exceptions = policy.get("extraction_exceptions", {})
    explained = []
    for identifier in comparison["not_in_extraction"]:
        entry = exceptions.get(identifier, {})
        unit = sources[identifier]
        consumer_valid = True
        if entry.get("classification") == "outside-client-graph":
            consumer_path = (ROOT / entry.get("consumer_path", "")).resolve()
            consumer_valid = (consumer_path.is_relative_to(ROOT.resolve())
                              and consumer_path.is_file()
                              and bool(entry.get("consumer_marker"))
                              and entry["consumer_marker"] in consumer_path.read_text())
        if (consumer_valid and entry.get("source") == display(child(unit, "source"))
                and entry.get("source_context_sha256") == source_context_hash(unit)
                and entry.get("classification") in {"outside-client-graph", "retained-obsolete"}
                and entry.get("consumer") and len(entry.get("reason", "")) >= 12):
            explained.append(identifier)
    comparison["justified_not_in_extraction"] = explained
    comparison["unjustified_not_in_extraction"] = sorted(
        set(comparison["not_in_extraction"]) - set(explained))
    errors = [{"locale": "en", "id": identifier, "error": "stale extraction exception"}
              for identifier in sorted(set(exceptions) - set(comparison["not_in_extraction"]))]
    for field, description in [
        ("missing_from_maintained", "extracted active source identifier missing from maintained catalog"),
        ("unjustified_not_in_extraction", "maintained source identifier absent from extraction"),
        ("message_mismatches", "maintained source message differs from extraction"),
        ("duplicate_identifiers", "duplicate extracted source identifier"),
    ]:
        errors.extend({"locale": "en", "id": identifier, "error": description}
                      for identifier in comparison[field])
    return comparison, errors


def audit(locales_dir=LOCALES, policy=None, baseline_dir=None, extracted_source=None,
          allow_new_locale=None):
    policy = policy or {}
    source_path = locales_dir / "messages.xlf"
    sources, duplicates = load_units(source_path)
    result = {"source_identifiers": len(sources), "source_sha256": hashlib.sha256(source_path.read_bytes()).hexdigest(),
              "source_duplicates": duplicates, "locales": {}, "errors": []}
    for id, unit in sources.items():
        for error in pair_errors(child(unit, "source")):
            result["errors"].append({"locale": "en", "id": id, "error": "source pairing: " + error})
    if baseline_dir:
        result["errors"].extend(source_baseline_errors(
            source_path, baseline_dir / "messages.xlf", policy))
    if allow_new_locale is not None:
        if allow_new_locale != "ru" or baseline_dir is None:
            result["errors"].append({"locale": allow_new_locale,
                                     "error": "new locale authorization requires a baseline and an approved locale"})
        elif (baseline_dir / "messages.ru.xlf").exists():
            result["errors"].append({"locale": "ru",
                                     "error": "new locale authorization is unnecessary: baseline catalog exists"})
    if extracted_source:
        result["extraction_comparison"], errors = compare_extracted_sources(sources, extracted_source, policy)
        result["errors"].extend(errors)
    paths = {path.name[len("messages."):-len(".xlf")]: path
             for path in locales_dir.glob("messages.*.xlf")}
    for locale in sorted(EXPECTED_LOCALES - set(paths)):
        result["errors"].append({"locale": locale, "error": "missing expected locale catalog"})
    for locale in sorted(set(paths) - EXPECTED_LOCALES):
        result["errors"].append({"locale": locale, "error": "unexpected locale catalog"})
    for path in sorted(locales_dir.glob("messages.*.xlf")):
        locale = path.name[len("messages."):-len(".xlf")]
        try:
            units, duplicates = load_units(path)
            baseline = None
            if baseline_dir is not None:
                baseline_path = baseline_dir / path.name
                if locale == "ru" and allow_new_locale == "ru" and not baseline_path.exists():
                    baseline = {}
                else:
                    baseline, baseline_duplicates = load_units(baseline_path)
                    if baseline_duplicates:
                        result["errors"].append({"locale": locale,
                                                 "error": "duplicate baseline identifiers",
                                                 "details": baseline_duplicates})
            stats, errors = audit_catalog(sources, units, locale, policy, baseline)
            stats["duplicate_identifiers"] = duplicates
            stats["obsolete_identifiers"] = sorted(set(units) - set(sources))
            result["locales"][locale] = stats
            result["errors"].extend({"locale": locale, **error} for error in errors)
            result["errors"].extend({"locale": locale, "id": id, "error": "duplicate identifier"} for id in duplicates)
        except (ET.ParseError, ValueError, KeyError, OSError) as error:
            result["errors"].append({"locale": locale, "error": str(error)})
    if result["source_duplicates"]:
        result["errors"].append({"locale": "en", "error": "duplicate source identifiers"})
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--json", type=Path, help="Write the full machine-readable report")
    parser.add_argument("--baseline-dir", type=Path, help="Input catalog snapshot for preservation checks")
    parser.add_argument("--allow-new-locale", choices=("ru",),
                        help="Explicitly authorize Russian only when absent from the input snapshot")
    parser.add_argument("--allowlist", type=Path, default=ALLOWLIST)
    parser.add_argument("--extracted-source", type=Path,
                        help="Independent Angular extraction to compare with the maintained English catalog")
    args = parser.parse_args()
    policy = json.loads(args.allowlist.read_text()) if args.allowlist.exists() else {}
    result = audit(policy=policy, baseline_dir=args.baseline_dir,
                   extracted_source=args.extracted_source,
                   allow_new_locale=args.allow_new_locale)
    if args.json:
        args.json.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    print("Active English source identifiers:", result["source_identifiers"])
    for locale, stats in result["locales"].items():
        print(locale, json.dumps({k: v for k, v in stats.items() if k != "obsolete_identifiers"}, ensure_ascii=False))
    if "extraction_comparison" in result:
        print("Extraction comparison:", json.dumps(result["extraction_comparison"]))
    print("Errors:", len(result["errors"]))
    for error in result["errors"][:25]:
        print(json.dumps(error, ensure_ascii=False))
    return bool(result["errors"])


if __name__ == "__main__":
    sys.exit(main())
