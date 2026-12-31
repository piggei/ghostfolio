"""Localization audit regressions, including the complete current catalogs.

Run: python3 -m unittest discover -s scripts -p 'test_ng_localization.py'
No application build or database is used.
"""
import copy
import importlib.util
import json
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

SPEC = importlib.util.spec_from_file_location(
    "audit_ng_localization", Path(__file__).with_name("audit-ng-localization.py"))
audit = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(audit)


def unit(source="Hello", target="Bonjour", state="translated"):
    return ET.fromstring(
        '<trans-unit id="greeting"><source>' + source + '</source>'
        '<target state="' + state + '">' + target + '</target>'
        '<context-group><context context-type="sourcefile">a.html</context>'
        '</context-group></trans-unit>')


def check(value, policy=None, before=None, source=None):
    return audit.audit_catalog(
        {"greeting": source or unit()}, {"greeting": value}, "fr",
        policy or {}, {"greeting": before} if before is not None else None)


class LocalizationAuditTests(unittest.TestCase):
    def errors(self, value, **kwargs):
        return [e["error"] for e in check(value, **kwargs)[1]]

    def test_complete_real_catalogs_and_determinism(self):
        policy = json.loads(audit.ALLOWLIST.read_text())
        first = audit.audit(policy=policy)
        self.assertEqual(first["errors"], [])
        self.assertGreater(first["source_identifiers"], 1400)
        project = json.loads((audit.ROOT / "apps/client/project.json").read_text())
        self.assertEqual(set(first["locales"]), set(project["i18n"]["locales"]))
        self.assertEqual(first, audit.audit(policy=policy))

    def write_catalogs(self, directory):
        root = Path(directory)
        root.mkdir(parents=True, exist_ok=True)
        xml = ('<xliff xmlns="urn:oasis:names:tc:xliff:document:1.2">'
               '<file><body>{}</body></file></xliff>')
        source = '<trans-unit id="greeting"><source>Hello</source></trans-unit>'
        target = ('<trans-unit id="greeting"><source>Hello</source>'
                  '<target state="translated">Bonjour</target></trans-unit>')
        (root / "messages.xlf").write_text(xml.format(source))
        for locale in audit.EXPECTED_LOCALES:
            (root / f"messages.{locale}.xlf").write_text(xml.format(target))
        return root

    def test_missing_locale_catalog_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            root = self.write_catalogs(directory)
            (root / "messages.it.xlf").unlink()
            result = audit.audit(root)
            self.assertIn({"locale": "it", "error": "missing expected locale catalog"},
                          result["errors"])

    def test_missing_russian_catalog_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            root = self.write_catalogs(directory)
            (root / "messages.ru.xlf").unlink()
            self.assertIn({"locale": "ru", "error": "missing expected locale catalog"},
                          audit.audit(root)["errors"])

    def test_russian_catalog_is_complete_and_preserves_runtime_parameters(self):
        sources, _ = audit.load_units(audit.LOCALES / "messages.xlf")
        units, duplicates = audit.load_units(audit.LOCALES / "messages.ru.xlf")
        self.assertEqual(duplicates, [])
        self.assertEqual(set(units), set(sources))
        for identifier, original in sources.items():
            source = audit.child(original, "source")
            target = audit.child(units[identifier], "target")
            self.assertEqual(target.attrib["state"], "translated", identifier)
            self.assertEqual(audit.metadata(source), audit.metadata(target), identifier)
            self.assertEqual(audit.template_parameters(source),
                             audit.template_parameters(target), identifier)

    def test_russian_icu_plural_categories(self):
        units, _ = audit.load_units(audit.LOCALES / "messages.ru.xlf")
        for identifier in ("1541521390115871091", "7309206099560156141",
                           "6278975207599702712"):
            target = audit.display(audit.child(units[identifier], "target"))
            for category in ("=1", "one", "few", "many", "other"):
                self.assertIn(category + " {", target, identifier)

    def test_new_russian_baseline_requires_explicit_authorization(self):
        with tempfile.TemporaryDirectory() as directory:
            current = self.write_catalogs(Path(directory) / "current")
            baseline = self.write_catalogs(Path(directory) / "baseline")
            (baseline / "messages.ru.xlf").unlink()
            result = audit.audit(current, baseline_dir=baseline)
            self.assertTrue(any(e["locale"] == "ru" for e in result["errors"]))
            result = audit.audit(current, baseline_dir=baseline, allow_new_locale="ru")
            self.assertEqual(result["errors"], [])
            self.assertEqual(result["locales"]["ru"]["added_translations"], 1)

    def test_new_russian_authorization_does_not_skip_other_missing_baselines(self):
        with tempfile.TemporaryDirectory() as directory:
            current = self.write_catalogs(Path(directory) / "current")
            baseline = self.write_catalogs(Path(directory) / "baseline")
            (baseline / "messages.ru.xlf").unlink()
            (baseline / "messages.it.xlf").unlink()
            result = audit.audit(current, baseline_dir=baseline, allow_new_locale="ru")
            self.assertTrue(any(e["locale"] == "it" for e in result["errors"]))
            self.assertFalse(any(e["locale"] == "ru" for e in result["errors"]))

    def test_new_russian_authorization_does_not_bypass_catalog_validation(self):
        with tempfile.TemporaryDirectory() as directory:
            current = self.write_catalogs(Path(directory) / "current")
            baseline = self.write_catalogs(Path(directory) / "baseline")
            (baseline / "messages.ru.xlf").unlink()
            path = current / "messages.ru.xlf"
            path.write_text(path.read_text().replace('state="translated"', 'state="new"'))
            result = audit.audit(current, baseline_dir=baseline, allow_new_locale="ru")
            self.assertIn({"locale": "ru", "id": "greeting",
                           "error": "unreviewed target state: new"}, result["errors"])

    def test_new_locale_authorization_cannot_disable_existing_baseline(self):
        with tempfile.TemporaryDirectory() as directory:
            current = self.write_catalogs(Path(directory) / "current")
            baseline = self.write_catalogs(Path(directory) / "baseline")
            path = current / "messages.ru.xlf"
            path.write_text(path.read_text().replace("Bonjour", "Changed"))
            result = audit.audit(current, baseline_dir=baseline, allow_new_locale="ru")
            errors = [e["error"] for e in result["errors"] if e["locale"] == "ru"]
            self.assertIn("new locale authorization is unnecessary: baseline catalog exists", errors)
            self.assertIn("unrelated valid translation changed", errors)

    def test_new_locale_authorization_requires_baseline_and_approved_locale(self):
        with tempfile.TemporaryDirectory() as directory:
            root = self.write_catalogs(directory)
            for locale in ("ru", "it"):
                result = audit.audit(root, allow_new_locale=locale)
                self.assertIn({"locale": locale,
                               "error": "new locale authorization requires a baseline and an approved locale"},
                              result["errors"])

    def test_unexpected_locale_catalog_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            root = self.write_catalogs(directory)
            (root / "messages.zz.xlf").write_bytes((root / "messages.it.xlf").read_bytes())
            result = audit.audit(root)
            self.assertIn({"locale": "zz", "error": "unexpected locale catalog"},
                          result["errors"])

    def test_unexpected_filename_cannot_substitute_expected_locale(self):
        with tempfile.TemporaryDirectory() as directory:
            root = self.write_catalogs(directory)
            (root / "messages.it.xlf").rename(root / "messages.it.backup.xlf")
            errors = audit.audit(root)["errors"]
            self.assertIn({"locale": "it", "error": "missing expected locale catalog"}, errors)
            self.assertIn({"locale": "it.backup", "error": "unexpected locale catalog"}, errors)

    def test_extraction_rejects_changed_source_and_placeholder_metadata(self):
        with tempfile.TemporaryDirectory() as directory:
            root = self.write_catalogs(directory)
            extracted = root / "independent.xlf"
            extracted.write_text((root / "messages.xlf").read_text().replace('Hello', 'Changed'))
            result = audit.audit(root, extracted_source=extracted)
            self.assertEqual(result["extraction_comparison"]["message_mismatches"], ['greeting'])
            source = unit(source='<x id="START_LINK" equiv-text="original"/>Hello'
                                 '<x id="CLOSE_LINK"/>')
            xml = ('<xliff xmlns="urn:oasis:names:tc:xliff:document:1.2">'
                   '<file><body>{}</body></file></xliff>')
            extracted.write_text(xml.format(ET.tostring(source, encoding='unicode')
                                            .replace('original', 'changed')))
            _, errors = audit.compare_extracted_sources({'greeting': source}, extracted)
            self.assertTrue(any(e['error'] == 'maintained source message differs from extraction'
                                for e in errors))

    def test_extracted_active_identifier_missing_from_maintained_source(self):
        with tempfile.TemporaryDirectory() as directory:
            root = self.write_catalogs(directory)
            extracted = root / "independent.xlf"
            extracted.write_text((root / "messages.xlf").read_text().replace(
                '</body>', '<trans-unit id="missing"><source>New message</source>'
                '</trans-unit></body>'))
            result = audit.audit(root, extracted_source=extracted)
            self.assertEqual(result["extraction_comparison"]["missing_from_maintained"],
                             ["missing"])
            self.assertTrue(any(e.get("id") == "missing" for e in result["errors"]))

    def test_extraction_drift_reports_retained_units_without_deleting(self):
        with tempfile.TemporaryDirectory() as directory:
            root = self.write_catalogs(directory)
            extracted = root / "independent.xlf"
            extracted.write_text('<xliff xmlns="urn:oasis:names:tc:xliff:document:1.2">'
                                 '<file><body/></file></xliff>')
            before = (root / "messages.xlf").read_bytes()
            result = audit.audit(root, extracted_source=extracted)
            self.assertEqual(result["extraction_comparison"]["not_in_extraction"],
                             ["greeting"])
            self.assertEqual(before, (root / "messages.xlf").read_bytes())

    def test_source_addition_requires_exact_authorization_and_keeps_byte_guard(self):
        import hashlib
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            before = root / "before.xlf"
            current = root / "current.xlf"
            prefix = '<xliff xmlns="urn:oasis:names:tc:xliff:document:1.2"><file><body>\n'
            existing = '<trans-unit id="original"><source>Original</source></trans-unit>\n'
            suffix = '</body></file></xliff>'
            addition = '<trans-unit id="authorized"><source>New source</source></trans-unit>'
            before.write_text(prefix + existing + suffix)
            current.write_text(prefix + existing + addition + '\n' + suffix)
            self.assertTrue(audit.source_baseline_errors(current, before, {}))
            policy = {"source_additions": {"authorized": {
                "sha256": hashlib.sha256(addition.encode()).hexdigest(),
                "reason": "Explicitly authorized generated source addition."}}}
            self.assertEqual(audit.source_baseline_errors(current, before, policy), [])
            current.write_text(prefix + existing + addition.replace('New source', 'Tampered')
                               + '\n' + suffix)
            self.assertTrue(audit.source_baseline_errors(current, before, policy))
            current.write_text(prefix + existing.replace('Original', 'Changed')
                               + addition + '\n' + suffix)
            self.assertTrue(audit.source_baseline_errors(current, before, policy))

    def test_license_units_and_production_error_setting(self):
        sources, _ = audit.load_units(audit.LOCALES / 'messages.xlf')
        title, attribution = '4324036818087557361', '3846030592263427485'
        self.assertIn(title, sources)
        source = audit.child(sources[attribution], 'source')
        self.assertEqual(audit.placeholders(source), {
            'START_LINK': 1, 'START_LINK_1': 1, 'CLOSE_LINK': 2})
        for locale in audit.EXPECTED_LOCALES:
            units, _ = audit.load_units(audit.LOCALES / f'messages.{locale}.xlf')
            for identifier in (title, attribution):
                target = audit.child(units[identifier], 'target')
                self.assertEqual(target.attrib['state'], 'translated')
                self.assertNotEqual(audit.display(target), audit.display(
                    audit.child(sources[identifier], 'source')))
            target = audit.child(units[attribution], 'target')
            for name in ['Twemoji', 'Twitter, Inc.', 'CC BY 4.0']:
                self.assertIn(name, audit.display(target))
            self.assertEqual(audit.metadata(source), audit.metadata(target))
        project = json.loads((audit.ROOT / 'apps/client/project.json').read_text())
        build = project['targets']['build']
        self.assertEqual(build['configurations']['production']['i18nMissingTranslation'], 'error')
        self.assertNotIn('i18nMissingTranslation', build['options'])
        for name, config in build['configurations'].items():
            if name != 'production':
                self.assertNotIn('i18nMissingTranslation', config)

    def test_retained_exception_is_exact_and_cannot_hide_new_drift(self):
        with tempfile.TemporaryDirectory() as directory:
            root = self.write_catalogs(directory)
            extracted = root / "independent.xlf"
            extracted.write_text('<xliff xmlns="urn:oasis:names:tc:xliff:document:1.2">'
                                 '<file><body/></file></xliff>')
            sources, _ = audit.load_units(root / 'messages.xlf')
            entry = {'source': 'Hello', 'classification': 'retained-obsolete',
                     'consumer': 'none; historical catalog entry',
                     'reason': 'Retain this exact historic identifier after manual review.',
                     'source_context_sha256': audit.source_context_hash(sources['greeting'])}
            policy = {'extraction_exceptions': {'greeting': entry}}
            comparison, errors = audit.compare_extracted_sources(sources, extracted, policy)
            self.assertEqual(errors, [])
            self.assertEqual(comparison['justified_not_in_extraction'], ['greeting'])
            entry['source'] = 'Outdated source'
            self.assertTrue(audit.compare_extracted_sources(sources, extracted, policy)[1])
            entry['source'] = 'Hello'
            extracted.write_bytes((root / 'messages.xlf').read_bytes())
            self.assertIn('stale extraction exception', [
                e['error'] for e in audit.compare_extracted_sources(sources, extracted, policy)[1]])

    def test_source_comparison_preserves_interior_and_expression_whitespace(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'extracted.xlf'
            xml = ('<xliff xmlns="urn:oasis:names:tc:xliff:document:1.2">'
                   '<file><body>{}</body></file></xliff>')
            source = unit(source='Hello  world')
            path.write_text(xml.format(ET.tostring(unit(source='Hello world'), encoding='unicode')))
            self.assertTrue(audit.compare_extracted_sources({'greeting': source}, path)[1])
            source = unit(source='<x id="I" equiv-text="value == &quot;a  b&quot;"/>')
            path.write_text(xml.format(ET.tostring(source, encoding='unicode').replace('a  b', 'a b')))
            self.assertTrue(audit.compare_extracted_sources({'greeting': source}, path)[1])
            source = unit(source=' Hello world ')
            path.write_text(xml.format(ET.tostring(unit(source='Hello world'), encoding='unicode')))
            self.assertEqual(audit.compare_extracted_sources({'greeting': source}, path)[1], [])

    def test_exact_authorized_source_correction_does_not_allow_arbitrary_edits(self):
        import hashlib
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            before, after = root / 'before.xlf', root / 'after.xlf'
            original = '<trans-unit id="greeting"><source>Old metadata</source></trans-unit>'
            updated = original.replace('Old', 'Canonical')
            wrapper = ('<xliff xmlns="urn:oasis:names:tc:xliff:document:1.2">'
                       '<file><body>\n{}\n</body></file></xliff>')
            before.write_text(wrapper.format(original))
            after.write_text(wrapper.format(updated))
            policy = {'source_corrections': {'greeting': {
                'before_sha256': hashlib.sha256(original.encode()).hexdigest(),
                'after_sha256': hashlib.sha256(updated.encode()).hexdigest(),
                'reason': 'Exact individually reviewed source metadata correction.'}}}
            self.assertEqual(audit.source_baseline_errors(after, before, policy), [])
            after.write_text(wrapper.format(updated.replace('metadata', 'tampered')))
            self.assertTrue(audit.source_baseline_errors(after, before, policy))

    def test_broker_runtime_messages_have_canonical_english_and_translated_targets(self):
        import re
        path = audit.ROOT / 'apps/client/src/app/components/broker-import-dialog/broker-import.messages.ts'
        messages = dict(re.findall(r'@@(broker2_\w+):([^`]+)`', path.read_text()))
        sources, _ = audit.load_units(audit.LOCALES / 'messages.xlf')
        self.assertTrue(messages)
        for identifier, text in messages.items():
            self.assertIn(identifier, sources)
            self.assertEqual(audit.display(audit.child(sources[identifier], 'source')), text)
        for locale in audit.EXPECTED_LOCALES:
            units, _ = audit.load_units(audit.LOCALES / f'messages.{locale}.xlf')
            for identifier in messages:
                self.assertEqual(audit.child(units[identifier], 'target').attrib['state'], 'translated')

    def test_missing_and_empty(self):
        stats, errors = audit.audit_catalog(
            {"greeting": unit()}, {}, "fr", {})
        self.assertEqual(stats["missing"], 1)
        self.assertTrue(errors)
        self.assertIn("missing/empty target", self.errors(unit(target="")))

    def test_xml_namespace_and_duplicate_identifiers(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "test.xlf"
            path.write_text('<xliff xmlns="urn:oasis:names:tc:xliff:document:1.2">'
                            '<file><body><trans-unit id="a"/>'
                            '<trans-unit id="a"/></body></file></xliff>')
            self.assertEqual(audit.load_units(path)[1], ["a"])
            path.write_text('<xliff><file/></xliff>')
            with self.assertRaises(ValueError):
                audit.load_units(path)
            path.write_text('<xliff>')
            with self.assertRaises(ET.ParseError):
                audit.load_units(path)

    def test_placeholder_identifiers_and_multiplicity(self):
        source = unit(source='Hello <x id="INTERPOLATION"/>')
        value = unit(source='Hello <x id="INTERPOLATION"/>', target='Bonjour')
        self.assertIn("placeholder identifiers/multiplicities differ",
                      self.errors(value, source=source))
        value = unit(source='Hello <x id="INTERPOLATION"/>',
                     target='<x id="INTERPOLATION"/><x id="INTERPOLATION"/>')
        self.assertIn("placeholder identifiers/multiplicities differ",
                      self.errors(value, source=source))

    def test_metadata_is_checked_even_when_ids_match(self):
        source = unit(source='<x id="I" equiv-text="current"/>')
        value = unit(source='<x id="I" equiv-text="current"/>',
                     target='<x id="I" equiv-text="old"/>')
        self.assertIn("placeholder metadata differs from current source",
                      self.errors(value, source=source))

    def test_pairs_must_nest(self):
        target = '<x id="START_LINK"/><x id="START_TAG_SPAN"/>'
        target += '<x id="CLOSE_LINK"/><x id="CLOSE_TAG_SPAN"/>'
        self.assertTrue(audit.pair_errors(ET.fromstring('<target>'+target+'</target>')))
        valid = '<x id="START_LINK"/><x id="START_TAG_SPAN"/>'
        valid += '<x id="CLOSE_TAG_SPAN"/><x id="CLOSE_LINK"/>'
        self.assertEqual(audit.pair_errors(ET.fromstring('<target>'+valid+'</target>')), [])

    def test_icu_variables_keywords_braces_and_other(self):
        source = ET.fromstring('<source>{N, plural, =1 {one} other {many}}</source>')
        for text in ['{M, plural, =1 {un} other {plusieurs}}',
                     '{N, pluriel, =1 {un} other {plusieurs}}',
                     '{N, plural, =1 {un} autres {plusieurs}}',
                     '{N, plural, =1 {un} other {plusieurs}']:
            self.assertTrue(audit.icu_errors(source, ET.fromstring('<target>'+text+'</target>')))
        valid = ET.fromstring('<target>{N, plural, =1 {un} other {plusieurs}}</target>')
        self.assertEqual(audit.icu_errors(source, valid), [])

    def test_link_text_cannot_move_outside_the_link(self):
        source = ET.fromstring('<source>Open <x id="START_LINK"/>guide'
                               '<x id="CLOSE_LINK"/></source>')
        empty = ET.fromstring('<target>Ouvrir le guide<x id="START_LINK"/>'
                              '<x id="CLOSE_LINK"/></target>')
        self.assertEqual(audit.empty_link_errors(source, empty),
                         ["visible link label lost"])
        valid = ET.fromstring('<target>Ouvrir le <x id="START_LINK"/>guide'
                              '<x id="CLOSE_LINK"/></target>')
        self.assertEqual(audit.empty_link_errors(source, valid), [])

    def test_runtime_parameters_preserved(self):
        value = unit(source='Maximum ${thresholdMax}%', target='Maximum ${thresholdMin}%')
        self.assertIn('runtime ${parameter} mismatch', self.errors(value, source=value))

    def test_states_are_not_accepted_without_translation_review(self):
        self.assertIn('unreviewed target state: new', self.errors(unit(state='new')))
        before = unit(state='new')
        self.assertIn('state-only change lacks recorded linguistic review',
                      self.errors(unit(), before=before))
        policy = {'reviewed_existing': {'fr': ['greeting']}}
        self.assertEqual(self.errors(unit(), before=before, policy=policy), [])

    def test_identical_needs_specific_current_justification(self):
        value = unit(target='Hello')
        self.assertIn('source-identical target without specific justification', self.errors(value))
        policy = {'identical': {'fr': {'greeting': {
            'source': 'Hello', 'reason': 'Reviewed product name with exact spelling.'}}}}
        self.assertEqual(self.errors(value, policy=policy), [])
        policy['identical']['fr']['greeting']['source'] = 'Outdated'
        self.assertIn('source-identical target without specific justification',
                      self.errors(value, policy=policy))
        self.assertIn('stale or overbroad source-identical exception',
                      self.errors(unit(), policy=policy))

    def test_source_and_context_preservation(self):
        before = unit()
        value = unit(source='Changed')
        self.assertIn('source differs from English catalog', self.errors(value))
        value = unit()
        value.find('context-group/context').text = 'changed.html'
        self.assertIn('source/context changed relative to input snapshot',
                      self.errors(value, before=before))

    def test_unrelated_valid_translation_preserved(self):
        self.assertIn('unrelated valid translation changed',
                      self.errors(unit(target='Salut'), before=unit()))
        policy = {'corrections': {'fr': {'greeting': {'reason': 'Correct a documented wording defect.'}}}}
        self.assertEqual(self.errors(unit(target='Salut'), before=unit(), policy=policy), [])

    def test_obsolete_units_preserved(self):
        sources = {'greeting': unit()}
        before = {'greeting': unit(), 'old': unit(target='Ancien')}
        value = copy.deepcopy(before)
        value['old'].find('target').text = 'Modified'
        stats, errors = audit.audit_catalog(sources, value, 'fr', {}, before)
        self.assertEqual(stats['obsolete'], 1)
        self.assertIn('obsolete unit modified/deleted', [e['error'] for e in errors])

    def test_english_source_bytes_protected(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            catalogs = root / 'current'
            baseline = root / 'baseline'
            catalogs.mkdir()
            baseline.mkdir()
            text = '<xliff xmlns="urn:oasis:names:tc:xliff:document:1.2"><file><body/></file></xliff>'
            (catalogs/'messages.xlf').write_text(text+'\n')
            (baseline/'messages.xlf').write_text(text)
            result = audit.audit(catalogs, baseline_dir=baseline)
            self.assertIn('English source catalog modified', [e['error'] for e in result['errors']])


if __name__ == '__main__':
    unittest.main()
