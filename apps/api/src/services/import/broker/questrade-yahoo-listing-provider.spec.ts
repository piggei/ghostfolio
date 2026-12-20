import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { YahooFinanceService } from '@ghostfolio/api/services/data-provider/yahoo-finance/yahoo-finance.service';

import type { QuestradeListingProvider } from './questrade-instrument-resolver';
import { QuestradeYahooListingProvider } from './questrade-yahoo-listing-provider';

jest.mock(
  '@ghostfolio/api/services/data-provider/yahoo-finance/yahoo-finance.service',
  () => ({ YahooFinanceService: class {} })
);

describe('Q07-D1 concrete Yahoo API adapter', () => {
  const search = jest.fn(async () => ({
    status: 'OK',
    items: [{ symbol: 'XIC.TO' }]
  }));
  const quote = jest.fn(async () => ({
    symbol: 'XIC.TO',
    currency: 'CAD',
    exchange: 'TOR',
    name: 'iShares',
    assetSubClass: 'ETF'
  }));
  let allowed = true;
  const source = {
    search,
    getListingQuote: quote
  } as unknown as YahooFinanceService;
  const config = {
    get: () => (allowed ? ['YAHOO', 'MANUAL'] : ['MANUAL'])
  } as unknown as ConfigurationService;
  const adapter = new QuestradeYahooListingProvider(source, config);
  beforeEach(() => {
    allowed = true;
    search.mockClear();
    quote.mockClear();
  });
  it('is structurally compatible without any provider cast in production', async () => {
    const provider: QuestradeListingProvider = adapter;
    expect(
      (await provider.search({ query: 'XIC', requestTimeout: 8000 })).status
    ).toBe('OK');
    expect(
      (
        await provider.getListingQuote!({
          symbol: 'XIC.TO',
          requestTimeout: 8000
        })
      )?.currency
    ).toBe('CAD');
  });
  it('passes only ticker/listing and timeout to the actual Yahoo APIs', async () => {
    await adapter.search({ query: 'XIC', requestTimeout: 120 });
    await adapter.getListingQuote({ symbol: 'XIC.TO', requestTimeout: 120 });
    expect(search).toHaveBeenCalledWith({ query: 'XIC', requestTimeout: 120 });
    expect(quote).toHaveBeenCalledWith({
      symbol: 'XIC.TO',
      requestTimeout: 120
    });
  });
  it('honors explicit Yahoo disablement without using a mapped provider', async () => {
    allowed = false;
    await expect(
      adapter.search({ query: 'XIC', requestTimeout: 10 })
    ).rejects.toThrow();
    expect(search).not.toHaveBeenCalled();
    expect(adapter.enabled()).toBe(false);
  });
  it('enforces a deadline even when a provider fails to settle', async () => {
    jest.useFakeTimers();
    try {
      search.mockImplementationOnce(() => new Promise(() => undefined));
      const pending = expect(
        adapter.search({ query: 'XIC', requestTimeout: 20 })
      ).rejects.toThrow('unavailable');
      await jest.advanceTimersByTimeAsync(21);
      await pending;
    } finally {
      jest.useRealTimers();
    }
  });
});
