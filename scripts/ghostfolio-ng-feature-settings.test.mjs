import { parseTemplate, XmlParser } from '@angular/compiler';
import { Xliff1TranslationParser } from '@angular/localize/tools';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const settings =
  'apps/client/src/app/components/user-account-settings/user-account-settings.html';
const chapters = 'apps/client/src/app/pages/about/ghostfolio-ng/chapters/';
const templates = [
  settings,
  `${chapters}returns.chapter.html`,
  `${chapters}calendar.chapter.html`
];
const ids = [
  'ngShowOverviewHoldings',
  'ngShowOverviewHoldingsHint',
  'ngShowPnlCalendar',
  'ngShowPnlCalendarHint',
  'ngGuideReturnsSelection',
  'ngGuideCalendarIntro'
];
const locales = [
  'ca',
  'de',
  'es',
  'fr',
  'it',
  'ja',
  'ko',
  'nl',
  'pl',
  'pt',
  'sv',
  'tr',
  'uk',
  'zh'
];
const normalize = (value) => value.replace(/\s+/g, ' ').trim();
const catalog = (locale = '') =>
  readFileSync(
    `apps/client/src/locales/messages${locale ? `.${locale}` : ''}.xlf`,
    'utf8'
  );

function unit(content, id) {
  const matches = [
    ...content.matchAll(
      new RegExp(
        `<trans-unit\\b[^>]*\\bid="${id}"[^>]*>[\\s\\S]*?<\\/trans-unit>`,
        'g'
      )
    )
  ];
  assert.equal(matches.length, 1, id);
  return matches[0][0];
}

function source(unitText) {
  const parsed = new XmlParser().parse(unitText, 'source.xlf');
  assert.deepEqual(parsed.errors, []);
  const node = parsed.rootNodes[0].children.find(
    (child) => child.name === 'source'
  );
  return normalize(node.children.map((child) => child.value).join(''));
}

test('overview and guide messages match Angular template sources', () => {
  const messages = new Map();
  function visit(nodes) {
    for (const node of nodes) {
      const message = node.i18n;
      if (ids.includes(message?.customId)) {
        assert.ok(!messages.has(message.customId), message.customId);
        messages.set(
          message.customId,
          normalize(message.nodes.map((item) => item.value).join(''))
        );
      }
      visit(node.attributes ?? []);
      visit(node.children ?? []);
    }
  }
  for (const file of templates) {
    const parsed = parseTemplate(readFileSync(file, 'utf8'), file);
    assert.equal(parsed.errors, null);
    visit(parsed.nodes);
  }
  assert.deepEqual(new Set(messages.keys()), new Set(ids));
  const english = catalog();
  for (const id of ids) {
    assert.equal(source(unit(english, id)), messages.get(id), id);
  }
});

for (const locale of locales) {
  test(`${locale}: all six messages have current sources and valid translations`, () => {
    const english = catalog();
    const localized = catalog(locale);
    const units = ids.map((id) => {
      const entry = unit(localized, id);
      assert.equal(source(entry), source(unit(english, id)), `${locale}/${id}`);
      assert.match(entry, /<target state="translated">[^<]+<\/target>/);
      return entry;
    });
    const content = `<xliff version="1.2"><file source-language="en" target-language="${locale}" datatype="plaintext" original="ng2.template"><body>${units.join('')}</body></file></xliff>`;
    const parser = new Xliff1TranslationParser();
    const analysis = parser.analyze(`${locale}.xlf`, content);
    assert.equal(analysis.canParse, true);
    const parsed = parser.parse(`${locale}.xlf`, content, analysis.hint);
    assert.deepEqual(parsed.diagnostics.messages, []);
    assert.deepEqual(new Set(Object.keys(parsed.translations)), new Set(ids));
    for (const id of ids) {
      const translation = parsed.translations[id];
      assert.ok(translation.text.trim(), `${locale}/${id}`);
      assert.notEqual(
        normalize(translation.text),
        source(unit(english, id)),
        `${locale}/${id}`
      );
      assert.deepEqual(translation.placeholderNames, []);
    }
  });
}
