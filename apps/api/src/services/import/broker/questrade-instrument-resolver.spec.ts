import {
  QuestradeInstrumentResolver,
  questradeInstrumentKey
} from './questrade-instrument-resolver';
import { QUESTRADE_COLUMNS, QuestradeAdapter } from './questrade.adapter';

const adapter = new QuestradeAdapter();
const xic =
  '2026-12-01,2026-12-02,Buy,XIC,iShares Core ETF,10,40,-400,0,-400,CAD,00000000,Trades,Margin';
const msft =
  '2026-12-02,2026-12-03,Buy,MSFT,Microsoft Corp,2,410,-820,-4.95,-824.95,USD,00000000,Trades,Margin';
const rows = (...data: string[]) =>
  adapter.parse([QUESTRADE_COLUMNS.join(','), ...data].join('\n')).rows;
const listing = (
  symbol: string,
  currency = 'CAD',
  exchange = 'TOR',
  assetSubClass = 'ETF'
) => ({
  symbol,
  currency,
  exchange,
  assetSubClass,
  name: 'Verified provider name'
});
function fixture(symbols = ['XIC.TO'], quote = listing('XIC.TO')) {
  const provider = {
    search: jest.fn<
      Promise<{ items: { symbol: string }[]; status: 'OK' | 'UNAVAILABLE' }>,
      [{ query: string; requestTimeout: number }]
    >(async () => ({
      items: symbols.map((symbol) => ({ symbol })),
      status: 'OK'
    })),
    getListingQuote: jest.fn<
      Promise<typeof quote>,
      [{ symbol: string; requestTimeout: number }]
    >(async () => quote)
  };
  return { provider, resolver: new QuestradeInstrumentResolver(provider) };
}

describe('Questrade instrument discovery', () => {
  it('requires explicit selection even for one Canadian candidate', async () => {
    const { provider, resolver } = fixture();
    const [result] = await resolver.resolve(rows(xic));
    expect(result).toMatchObject({
      ticker: 'XIC',
      currency: 'CAD',
      status: 'CONFIRMATION_REQUIRED',
      affectedRows: 1
    });
    expect(result.selected).toBeUndefined();
    expect(result.candidates[0]).toMatchObject({
      symbol: 'XIC.TO',
      exchange: 'TOR',
      assetSubClass: 'ETF'
    });
    expect(provider.search).toHaveBeenCalledWith({
      query: 'XIC',
      requestTimeout: 8000
    });
    expect(provider.getListingQuote).toHaveBeenCalledWith({
      symbol: 'XIC.TO',
      requestTimeout: 8000
    });
    const [confirmed] = await resolver.resolve(rows(xic), {
      [result.key]: result.candidates[0].key
    });
    expect(confirmed.status).toBe('CONFIRMED');
    expect(provider.getListingQuote).toHaveBeenCalledTimes(2);
  });
  it('recognizes a USD stock using the same provider contract', async () => {
    const { resolver } = fixture(
      ['MSFT'],
      listing('MSFT', 'USD', 'NMS', 'STOCK')
    );
    expect((await resolver.resolve(rows(msft)))[0].candidates[0]).toMatchObject(
      { symbol: 'MSFT', currency: 'USD', assetSubClass: 'STOCK' }
    );
  });
  it('groups distinct executions across source accounts without sending descriptions or account numbers', async () => {
    const { resolver, provider } = fixture();
    const [result] = await resolver.resolve(
      rows(xic, xic.replace('00000000', '00000001'))
    );
    expect(result.affectedRows).toBe(2);
    expect(provider.search).toHaveBeenCalledTimes(1);
    expect(provider.getListingQuote).toHaveBeenCalledTimes(1);
  });
  it.each([
    listing('XIC.TO', 'USD'),
    listing('XIC.TO', 'CAD', 'NMS'),
    listing('XIC.TO', 'CAD', 'TOR', 'MUTUALFUND'),
    listing('OTHER.TO')
  ])('rejects incompatible quote %j', async (quote) => {
    const { resolver } = fixture(['XIC.TO'], quote);
    expect((await resolver.resolve(rows(xic)))[0]).toMatchObject({
      status: 'UNRESOLVED',
      reason: 'NO_MATCH',
      candidates: []
    });
  });
  it('does not erase a meaningful class suffix', async () => {
    const { resolver, provider } = fixture(
      ['DLR.TO', 'DLR-U.TO'],
      listing('DLR-U.TO', 'USD')
    );
    const [result] = await resolver.resolve(
      rows(msft.replace('MSFT,Microsoft Corp', 'DLR.U,US dollar ETF'))
    );
    expect(result.candidates.map((candidate) => candidate.symbol)).toEqual([
      'DLR-U.TO'
    ]);
    expect(provider.getListingQuote).toHaveBeenCalledTimes(1);
  });
  it('keeps multiple compatible venues separate and unselected', async () => {
    const { resolver, provider } = fixture(['XIC.TO', 'XIC.V']);
    provider.getListingQuote.mockImplementation(async ({ symbol }) =>
      listing(symbol, 'CAD', symbol.endsWith('.V') ? 'VAN' : 'TOR')
    );
    const [result] = await resolver.resolve(rows(xic));
    expect(result.candidates).toHaveLength(2);
    expect(result.status).toBe('CONFIRMATION_REQUIRED');
    expect(result.selected).toBeUndefined();
  });
  it('blocks conflicting descriptions rather than grouping different instruments silently', async () => {
    const { resolver, provider } = fixture();
    const [result] = await resolver.resolve(
      rows(xic, xic.replace('iShares Core ETF', 'Other issuer'))
    );
    expect(result.reason).toBe('DESCRIPTION_CONFLICT');
    expect(provider.search).not.toHaveBeenCalled();
  });
  it('rejects stale or forged choices and unknown group keys', async () => {
    const { resolver } = fixture();
    const key = questradeInstrumentKey('XIC', 'CAD');
    expect(
      (await resolver.resolve(rows(xic), { [key]: 'forged' }))[0].reason
    ).toBe('INVALID_CHOICE');
    await expect(
      resolver.resolve(rows(xic), { unknown: 'forged' })
    ).rejects.toThrow('Unknown Questrade instrument choice');
  });
  it('distinguishes partial provider failure from absence of candidates', async () => {
    const { resolver, provider } = fixture();
    provider.search.mockResolvedValueOnce({
      items: [{ symbol: 'XIC.TO' }],
      status: 'UNAVAILABLE'
    });
    expect((await resolver.resolve(rows(xic)))[0].reason).toBe(
      'PROVIDER_UNAVAILABLE'
    );
    provider.getListingQuote.mockRejectedValueOnce(new Error('timeout'));
    expect((await resolver.resolve(rows(xic)))[0].reason).toBe(
      'PROVIDER_UNAVAILABLE'
    );
    expect((await resolver.resolve(rows(xic)))[0].status).toBe(
      'CONFIRMATION_REQUIRED'
    );
  });
  it('does not look up ambiguous or unsupported rows', async () => {
    const { resolver, provider } = fixture();
    expect(
      await resolver.resolve(
        rows(xic, xic, msft.replace(',Trades,', ',Others,'))
      )
    ).toEqual([]);
    expect(provider.search).not.toHaveBeenCalled();
  });
  it('uses a leading dot only as a discovery hint, preserving the original identity', async () => {
    const { resolver, provider } = fixture(['CASH.TO'], listing('CASH.TO'));
    const [result] = await resolver.resolve(
      rows(xic.replace(',XIC,', ',.CASH,'))
    );
    expect(result.ticker).toBe('.CASH');
    expect(result.key).toBe(questradeInstrumentKey('.CASH', 'CAD'));
    expect(result.status).toBe('CONFIRMATION_REQUIRED');
    expect(provider.search).toHaveBeenCalledWith({
      query: 'CASH',
      requestTimeout: 8000
    });
  });
  it('accepts a verified Canadian Securities Exchange listing', async () => {
    const { resolver } = fixture(
      ['XIC.CN'],
      listing('XIC.CN', 'CAD', 'CNQ', 'STOCK')
    );
    const [result] = await resolver.resolve(rows(xic));
    expect(result.candidates[0]).toMatchObject({
      exchange: 'CNQ',
      symbol: 'XIC.CN'
    });
  });
  it('does not cross an explicitly supplied exchange suffix', async () => {
    const { resolver, provider } = fixture(['XIC.V']);
    const [result] = await resolver.resolve(
      rows(xic.replace(',XIC,', ',XIC.TO,'))
    );
    expect(result.reason).toBe('NO_MATCH');
    expect(provider.getListingQuote).not.toHaveBeenCalled();
  });
  it('rejects a previous confirmation when listing evidence changes', async () => {
    const { resolver, provider } = fixture();
    const [result] = await resolver.resolve(rows(xic));
    provider.getListingQuote.mockResolvedValueOnce({
      ...listing('XIC.TO'),
      name: 'Different name'
    });
    expect(
      (
        await resolver.resolve(rows(xic), {
          [result.key]: result.candidates[0].key
        })
      )[0].reason
    ).toBe('INVALID_CHOICE');
  });
  it('distinguishes a missing quote from a network failure', async () => {
    const { resolver, provider } = fixture();
    provider.getListingQuote.mockRejectedValueOnce(
      Object.assign(new Error('not found'), { name: 'NotFoundError' })
    );
    expect((await resolver.resolve(rows(xic)))[0].reason).toBe('NO_MATCH');
  });
  it('does not look up a malformed ticker', async () => {
    const { resolver, provider } = fixture();
    expect(
      (await resolver.resolve(rows(xic.replace(',XIC,', ',XIC/INVALID,'))))[0]
        .reason
    ).toBe('INVALID_TICKER');
    expect(provider.search).not.toHaveBeenCalled();
  });
  it('keeps CAD and USD identity groups distinct and reuses evidence only within a request', async () => {
    const { resolver, provider } = fixture();
    const [a, b] = await resolver.resolve(
      rows(xic, xic.replace(',CAD,', ',USD,'))
    );
    expect(a.key).not.toBe(b.key);
    expect([a, b].find((item) => item.currency === 'USD').reason).toBe(
      'NO_MATCH'
    );
    expect(provider.search).toHaveBeenCalledTimes(1);
    expect(provider.getListingQuote).toHaveBeenCalledTimes(1);
  });
  it('stops issuing requests when its lookup budget is exhausted', async () => {
    const { resolver, provider } = fixture();
    const now = jest.spyOn(Date, 'now').mockReturnValue(0);
    try {
      provider.search.mockImplementationOnce(async () => {
        now.mockReturnValue(30_001);
        return { items: [{ symbol: 'XIC.TO' }], status: 'OK' };
      });
      expect((await resolver.resolve(rows(xic)))[0].reason).toBe(
        'LOOKUP_LIMIT'
      );
      expect(provider.getListingQuote).not.toHaveBeenCalled();
    } finally {
      now.mockRestore();
    }
  });
  it('bounds distinct instrument lookups and retains unresolved groups', async () => {
    const { resolver, provider } = fixture([]);
    const result = await resolver.resolve(
      rows(
        ...Array.from({ length: 26 }, (_, i) => xic.replace(',XIC,', `,T${i},`))
      )
    );
    expect(result).toHaveLength(26);
    expect(provider.search).toHaveBeenCalledTimes(25);
    expect(
      result.filter((item) => item.reason === 'LOOKUP_LIMIT')
    ).toHaveLength(1);
  });
});
