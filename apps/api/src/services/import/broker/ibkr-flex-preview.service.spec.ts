import { BrokerImportInput } from '@ghostfolio/common/interfaces/broker-import.interface';

import { ibkrCsv, ibkrProfile } from './__fixtures__/ibkr-flex.synthetic';
import { BrokerImportService } from './broker-import.service';
import { IbkrFlexPreviewService } from './ibkr-flex-preview.service';

jest.mock('@ghostfolio/api/services/fetch/fetch.service', () => ({
  FetchService: class FetchService {}
}));

const input = (): BrokerImportInput => ({
  format: 'IBKR_ACTIVITY_FLEX',
  csv: ibkrCsv(),
  accountId: '',
  useOperationDate: false
});
const candidate = {
  key: 'YAHOO:AAPL',
  symbol: 'AAPL',
  isin: 'US0378331005',
  currency: 'USD',
  exchange: 'NMS',
  sources: ['Published independent listing'],
  dataSource: 'YAHOO',
  name: 'Synthetic identity evidence'
};
const resolution = () => ({
  isin: candidate.isin,
  status: 'AUTOMATIC',
  reason: 'UNIQUE',
  selected: candidate.key,
  candidates: [candidate]
});

describe('IBKR preview identity and write isolation', () => {
  function fixture() {
    const resolve = jest.fn(async () => [resolution()]);
    const preview = new IbkrFlexPreviewService({ resolve } as never);
    const denied = jest.fn(() => {
      throw Error('A writer or account service was accessed');
    });
    const forbidden = new Proxy({}, { get: denied });
    const service = new BrokerImportService(
      forbidden as never,
      forbidden as never,
      { resolve } as never,
      forbidden as never,
      forbidden as never,
      preview
    );
    return { service, resolve, denied };
  }
  it('returns a verified identity through the read-only resolver and never touches financial dependencies', async () => {
    const { service, resolve, denied } = fixture();
    const before = input();
    const copy = JSON.stringify(before);
    const response = await service.run(before, 'owner', true);
    expect(response.report.operations[0].identity).toMatchObject({
      status: 'VERIFIED',
      selected: candidate.key
    });
    expect(response.report.operations[0].instrumentCurrency).toBe('USD');
    expect(response.digest).toBe('');
    expect(response.operations).toEqual([]);
    expect(resolve).toHaveBeenCalledWith(
      [{ isin: candidate.isin, ticker: 'AAPL', currency: 'USD' }],
      'owner'
    );
    expect(denied).not.toHaveBeenCalled();
    expect(JSON.stringify(before)).toBe(copy);
  });
  it('prefers in-report ISIN/listing evidence and accessible catalog before discovery', async () => {
    const local = jest.fn(async () => resolution());
    const resolve = jest.fn();
    const report = (
      await new IbkrFlexPreviewService({
        resolve,
        resolveFlexIdentity: local
      } as never).preview({ ...input(), csv: ibkrProfile() }, 'owner')
    ).report;
    expect(local).toHaveBeenCalledWith(
      {
        isin: candidate.isin,
        ticker: 'AAPL',
        currency: 'USD',
        exchange: 'NASDAQ'
      },
      'owner'
    );
    expect(resolve).not.toHaveBeenCalled();
    expect(report.operations[0].identity.status).toBe('VERIFIED');
  });
  it('caps external identity groups while retaining all source operations', async () => {
    const csv = Array.from({ length: 27 }, (_, i) =>
      ibkrCsv({ Symbol: 'SYNTHETIC-' + i, TransactionID: 'ID-' + i })
        .split('\n')
        .slice(2, 4)
        .join('\n')
    ).join('\n');
    const resolve = jest.fn(async () => []);
    const report = (
      await new IbkrFlexPreviewService({ resolve } as never).preview(
        { ...input(), csv },
        'owner'
      )
    ).report;
    expect(report.operations).toHaveLength(27);
    expect(resolve).toHaveBeenCalledTimes(25);
    expect(report.diagnostics.some((d) => d.code === 'IDENTITY_LIMIT')).toBe(
      true
    );
  });
  it('blocks execution in the service before parsing, discovery or any financial read/write', async () => {
    const { service, resolve, denied } = fixture();
    await expect(service.run(input(), 'owner', false)).rejects.toThrow(
      'preview-only'
    );
    expect(resolve).not.toHaveBeenCalled();
    expect(denied).not.toHaveBeenCalled();
  });
  it('keeps multiple verified listings separate from automatic selection', async () => {
    const { service, resolve } = fixture();
    resolve.mockResolvedValue([
      {
        ...resolution(),
        status: 'CONFIRMATION_REQUIRED',
        candidates: [
          candidate,
          {
            ...candidate,
            key: 'YAHOO:AAPL.DE',
            symbol: 'AAPL.DE',
            exchange: 'GER'
          }
        ]
      }
    ]);
    const op = (await service.run(input(), 'owner', true)).report.operations[0];
    expect(op.identity.status).toBe('MULTIPLE');
    expect(op.identity.selected).toBeNull();
  });
  it('does not infer an ISIN from Conid or a matching ticker', async () => {
    const { service, resolve } = fixture();
    const result = await service.run(
      { ...input(), csv: ibkrCsv({}, { omit: ['ISIN'] }) },
      'owner',
      true
    );
    expect(result.report.operations[0].identity.status).toBe('INSUFFICIENT');
    expect(resolve).not.toHaveBeenCalled();
  });
  it('does not select a listing from a different market or with different identity/currency', async () => {
    for (const change of [
      { exchange: 'LSE' },
      { isin: 'US5949181045' },
      { currency: 'EUR' }
    ]) {
      const { service, resolve } = fixture();
      resolve.mockResolvedValue([
        { ...resolution(), candidates: [{ ...candidate, ...change }] }
      ]);
      expect(
        (await service.run(input(), 'owner', true)).report.operations[0]
          .identity.status
      ).toBe('INSUFFICIENT');
    }
  });
  it('keeps provider failures inspectable without writes or an automatic choice', async () => {
    const { service, resolve, denied } = fixture();
    resolve.mockRejectedValue(Error('provider unavailable'));
    const report = (await service.run(input(), 'owner', true)).report;
    expect(report.operations[0].identity.status).toBe('INSUFFICIENT');
    expect(report.diagnostics.some((d) => d.code === 'PROVIDER')).toBe(true);
    expect(denied).not.toHaveBeenCalled();
  });
  it('does not resolve unsupported instruments or invalid identifiers', async () => {
    const { service, resolve } = fixture();
    for (const changes of [{ AssetClass: 'OPT' }, { ISIN: 'invalid' }])
      await service.run({ ...input(), csv: ibkrCsv(changes) }, 'owner', true);
    expect(resolve).not.toHaveBeenCalled();
  });
  it('rejects a Flex file disguised as Directa before any financial dependency is accessed', async () => {
    const { service, denied, resolve } = fixture();
    await expect(
      service.run({ ...input(), format: 'DIRECTA' }, 'owner', false)
    ).rejects.toThrow();
    expect(denied).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
  });
});
