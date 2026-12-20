import { validateQuestradeBackupProvenance } from './questrade-backup-provenance';

const key = 'a'.repeat(64);
const reference = `broker:${key}`;
function record() {
  return {
    key,
    fingerprint: 'b'.repeat(64),
    cashReference: reference,
    orderId: 'original-order',
    details: {
      identitySource: 'ROW_HASH',
      orderIdentity: '',
      outputFingerprint: 'c'.repeat(64),
      operationDate: '2026-12-01',
      valueDate: '2026-12-02',
      sourceTimestamp: '2026-12-01T14:30:01',
      settlementTimestamp: '2026-12-02',
      currency: 'CAD',
      sourceType: 'Buy',
      amount: '-400',
      originalAmount: '0',
      commission: '-4.95',
      netAmount: '-404.95'
    }
  };
}
function links(orderId = 'original-order') {
  return {
    currency: 'CAD',
    orderIds: new Set([orderId]),
    events: [{ importReference: reference, orderId }]
  };
}
function check(value: unknown = record()) {
  const seen = new Set<string>();
  validateQuestradeBackupProvenance([value], links(), seen);
  return seen;
}

describe('Questrade backup provenance', () => {
  it('preserves all provenance fields across JSON and simulated ID remapping', () => {
    const source = record();
    const copy = JSON.parse(JSON.stringify(source)) as ReturnType<
      typeof record
    >;
    copy.orderId = 'restored-order';
    const before = JSON.stringify(copy);
    const seen = new Set<string>();
    validateQuestradeBackupProvenance([copy], links(copy.orderId), seen);
    expect(JSON.stringify(copy)).toBe(before);
    expect(copy.details).toEqual(source.details);
    expect(copy.key).toBe(source.key);
    expect(copy.fingerprint).toBe(source.fingerprint);
    expect(seen).toEqual(new Set([key]));
  });
  it.each(['PROTOCOL', 'ORDER_REFERENCE'])(
    'leaves legacy %s identity to the shared validator',
    (identitySource) => {
      const value = record();
      value.details.identitySource = identitySource;
      expect(check(value).size).toBe(0);
    }
  );
  it('allows a sale whose fees exceed gross proceeds', () => {
    const value = record();
    Object.assign(value.details, {
      sourceType: 'Sell',
      amount: '0.01',
      commission: '-0.03',
      netAmount: '-0.02'
    });
    expect(check(value).has(key)).toBe(true);
  });
  it('allows exact large monetary amounts without Float conversion', () => {
    const value = record();
    Object.assign(value.details, {
      amount: '-9007199254740993',
      commission: '-0.01',
      netAmount: '-9007199254740993.01'
    });
    expect(check(value).has(key)).toBe(true);
  });
  it.each([
    ['identity', { orderIdentity: 'a'.repeat(64) }],
    ['fingerprint', { outputFingerprint: 'bad' }],
    ['invalid civil date', { operationDate: '2026-02-30' }],
    [
      'reverse settlement',
      { valueDate: '2026-11-30', settlementTimestamp: '2026-11-30' }
    ],
    ['source date mismatch', { sourceTimestamp: '2026-12-02' }],
    ['timezone invention', { sourceTimestamp: '2026-12-01T14:30:01Z' }],
    ['invalid time', { sourceTimestamp: '2026-12-01T24:00:00' }],
    ['settlement date mismatch', { settlementTimestamp: '2026-12-03' }],
    ['currency', { currency: 'USD' }],
    ['FX leg', { originalAmount: '1' }],
    ['refund', { commission: '4.95', netAmount: '-395.05' }],
    ['net mismatch', { netAmount: '-404.94' }],
    ['sub-cent net', { netAmount: '-404.951' }],
    ['wrong sign', { sourceType: 'Sell' }],
    ['unsupported action', { sourceType: 'Dividend' }]
  ] as const)('rejects %s', (_label, change) => {
    const value = record();
    Object.assign(value.details, change);
    expect(() => check(value)).toThrow('Invalid Questrade backup provenance');
  });
  it('rejects malformed source hash and cash reference', () => {
    expect(() => check({ ...record(), fingerprint: 'invalid' })).toThrow();
    expect(() =>
      check({ ...record(), cashReference: 'broker:wrong' })
    ).toThrow();
  });
  it('rejects missing or incorrectly linked activities', () => {
    expect(() => check({ ...record(), orderId: null })).toThrow();
    expect(() => check({ ...record(), orderId: 'other' })).toThrow();
    expect(() =>
      validateQuestradeBackupProvenance(
        [record()],
        {
          ...links(),
          events: [{ importReference: reference, orderId: 'other' }]
        },
        new Set()
      )
    ).toThrow();
  });
  it('rejects ambiguous cash events', () => {
    const scope = links();
    scope.events.push({ ...scope.events[0] });
    expect(() =>
      validateQuestradeBackupProvenance([record()], scope, new Set())
    ).toThrow();
  });
  it('rejects a duplicate source key across included accounts', () => {
    const seen = check();
    expect(() =>
      validateQuestradeBackupProvenance([record()], links(), seen)
    ).toThrow();
  });
  it('rejects shared order or cash reference even with a legacy record', () => {
    const legacy = {
      ...record(),
      key: 'd'.repeat(64),
      details: { identitySource: 'PROTOCOL' }
    };
    expect(() =>
      validateQuestradeBackupProvenance([record(), legacy], links(), new Set())
    ).toThrow();
  });
  it('does not partially register accepted keys on failure', () => {
    const seen = new Set<string>();
    const broken = {
      ...record(),
      key: 'd'.repeat(64),
      cashReference: 'bad',
      orderId: 'other'
    };
    expect(() =>
      validateQuestradeBackupProvenance([record(), broken], links(), seen)
    ).toThrow();
    expect(seen.size).toBe(0);
  });
});
