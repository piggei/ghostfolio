import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { CAD, REFERENCE_CSV } from './__fixtures__/questrade.synthetic';
import {
  QuestradePreviewDto,
  assertQuestradeRawInput
} from './questrade-preview.dto';

const key = 'a'.repeat(64);
const validate = (value: unknown) => {
  assertQuestradeRawInput(value);
  const errors = validateSync(plainToInstance(QuestradePreviewDto, value), {
    whitelist: true,
    forbidNonWhitelisted: true,
    forbidUnknownValues: true
  });
  if (errors.length) throw Error('Invalid');
};
describe('Q07-D1 strict DTO', () => {
  it('accepts analysis without destination', () =>
    expect(() => validate({ csv: REFERENCE_CSV })).not.toThrow());
  it('accepts bounded fully selected requests', () =>
    expect(() =>
      validate({
        csv: REFERENCE_CSV,
        groupKey: key,
        accountId: CAD,
        symbols: { [key]: key },
        excluded: [key],
        useOperationDate: true,
        resolution: { action: 'NEXT' }
      })
    ).not.toThrow());
  it.each([
    null,
    [],
    {},
    { csv: 1 },
    { csv: '' },
    { csv: 'x', userId: CAD },
    { csv: 'x', format: 'DIRECTA' },
    { csv: 'x', accountId: CAD },
    { csv: 'x', groupKey: 'x' },
    { csv: 'x', groupKey: key, accountId: 'invalid' },
    { csv: 'x', symbols: { [key]: key } },
    { csv: 'x', groupKey: key, accountId: CAD, symbols: { other: key } },
    { csv: 'x', groupKey: key, accountId: CAD, symbols: { [key]: 'bad' } },
    { csv: 'x', groupKey: key, excluded: [key, key] },
    { csv: 'x', excluded: [key] },
    { csv: 'x', useOperationDate: 'true' },
    { csv: 'x', resolution: { action: 'NEXT' } },
    {
      csv: 'x',
      groupKey: key,
      accountId: CAD,
      resolution: { action: 'COMMIT' }
    },
    { csv: 'x', groupKey: key, accountId: CAD, resolution: { token: 'bad' } },
    { csv: 'x', groupKey: key, accountId: CAD, resolution: { owner: CAD } },
    { csv: 'x', groupKey: null },
    { csv: 'x', groupKey: key, accountId: CAD, symbols: null },
    { csv: 'x', excluded: new Array(5001).fill(key) },
    { csv: 'é'.repeat(1_000_001) },
    { csv: '\uD800' }
  ])('rejects invalid payload %j', (value) =>
    expect(() => validate(value)).toThrow()
  );
  it.each(['__proto__', 'constructor', 'prototype'])(
    'rejects special own root key %s',
    (name) => {
      const body = JSON.parse(`{"csv":"x","${name}":{}}`);
      expect(() => validate(body)).toThrow();
    }
  );
  it('rejects inherited and accessor choices without executing getters', () => {
    const read = jest.fn(() => key);
    const choices = Object.create(null);
    Object.defineProperty(choices, key, { enumerable: true, get: read });
    expect(() =>
      validate({ csv: 'x', groupKey: key, accountId: CAD, symbols: choices })
    ).toThrow();
    expect(read).not.toHaveBeenCalled();
    expect(() => validate(Object.create({ csv: 'x' }))).toThrow();
  });
});
