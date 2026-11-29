"""Validate the Broker Import chapter against every configured XLIFF catalog."""

import json
import re
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NS = {"x": "urn:oasis:names:tc:xliff:document:1.2"}
CHAPTER = ROOT / "apps/client/src/app/pages/about/ghostfolio-ng/chapters/broker.chapter.html"


def normalized(text):
    return " ".join(text.split())


class BrokerGuideCatalogTest(unittest.TestCase):
    def test_all_configured_languages_have_complete_matching_messages(self):
        project = json.loads((ROOT / "apps/client/project.json").read_text())
        messages = dict(re.findall(r'i18n="@@(ngGuideBroker[^" ]+)"[^>]*>(.*?)</', CHAPTER.read_text(), re.S))
        self.assertGreaterEqual(len(messages), 14)
        catalogs = {"en": "apps/client/src/locales/messages.xlf"}
        catalogs.update({locale: entry["translation"] for locale, entry in project["i18n"]["locales"].items()})
        self.assertEqual(len(catalogs), 14)
        for locale, filename in catalogs.items():
            with self.subTest(locale=locale):
                tree = ET.parse(ROOT / filename)
                units = tree.findall(".//x:trans-unit", NS)
                ids = [unit.attrib["id"] for unit in units]
                self.assertEqual(len(ids), len(set(ids)), "Duplicate message IDs")
                indexed = {unit.attrib["id"]: unit for unit in units}
                for message_id, source in messages.items():
                    unit = indexed[message_id]
                    source_node = unit.find("x:source", NS)
                    self.assertEqual(normalized("".join(source_node.itertext())), normalized(source))
                    if locale == "en":
                        continue
                    target = unit.find("x:target", NS)
                    self.assertIsNotNone(target)
                    self.assertEqual(target.attrib.get("state"), "translated")
                    self.assertTrue(normalized("".join(target.itertext())))
                    self.assertNotEqual(normalized("".join(target.itertext())), normalized(source))
                    self.assertEqual(
                        [node.attrib.get("id") for node in source_node.findall(".//x:x", NS)],
                        [node.attrib.get("id") for node in target.findall(".//x:x", NS)],
                        "Placeholder mismatch",
                    )
                    if message_id.endswith("Proposal"):
                        self.assertIn("#8491", "".join(target.itertext()))


if __name__ == "__main__":
    unittest.main()
