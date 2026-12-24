"""Check only IBKR preview additions against every configured locale."""
import json
import re
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NS = {"x": "urn:oasis:names:tc:xliff:document:1.2"}


class IbkrPreviewLocalizationTest(unittest.TestCase):
    def test_complete_valid_catalogs_and_preserved_placeholders(self):
        source_file = ROOT / "apps/client/src/app/components/broker-import-dialog/ibkr-flex-preview.messages.ts"
        messages = dict(re.findall(r"\$localize`:\@\@(ibkrPreview_[^:]+):(.*?)`", source_file.read_text(), re.S))
        self.assertEqual(len(messages), 64)
        locales = json.loads((ROOT / "apps/client/project.json").read_text())["i18n"]["locales"]
        files = {"en": "apps/client/src/locales/messages.xlf"}
        files.update({key: value["translation"] for key, value in locales.items()})
        self.assertEqual(
            set(files),
            {
                "en", "ca", "de", "es", "fr", "it", "ja", "ko",
                "nl", "pl", "pt", "sv", "tr", "uk", "zh",
            },
        )
        for locale, filename in files.items():
            with self.subTest(locale=locale):
                units = ET.parse(ROOT / filename).findall(".//x:trans-unit", NS)
                ids = [unit.attrib["id"] for unit in units]
                self.assertEqual(len(ids), len(set(ids)))
                indexed = {unit.attrib["id"]: unit for unit in units}
                different = 0
                for key, source in messages.items():
                    unit = indexed[key]
                    src = unit.find("x:source", NS)
                    self.assertEqual("".join(src.itertext()), source)
                    if locale == "en":
                        continue
                    target = unit.find("x:target", NS)
                    self.assertIsNotNone(target)
                    self.assertEqual(target.attrib.get("state"), "translated")
                    value = "".join(target.itertext())
                    self.assertTrue(value.strip())
                    different += value != source
                    self.assertEqual([x.attrib for x in src.findall(".//x:x", NS)], [x.attrib for x in target.findall(".//x:x", NS)])
                if locale != "en":
                    # Genuine cognates such as Compatible may equal the English label.
                    self.assertGreater(different, 35)


if __name__ == "__main__":
    unittest.main()
