import type { Filter } from '@ghostfolio/common/interfaces';

import { resolvePortfolioMwrRequest } from './portfolio-mwr-request';

describe('Portfolio MWR application perimeter', () => {
  it('supports an unfiltered portfolio', () => {
    expect(resolvePortfolioMwrRequest()).toEqual({
      status: 'SUPPORTED'
    });
  });

  it('supports an empty filter list', () => {
    expect(resolvePortfolioMwrRequest([])).toEqual({
      status: 'SUPPORTED'
    });
  });

  it('preserves a selected account', () => {
    expect(
      resolvePortfolioMwrRequest([{ type: 'ACCOUNT', id: 'account-a' }])
    ).toEqual({
      status: 'SUPPORTED',
      accountIds: ['account-a']
    });
  });

  it('canonicalizes multiple account identifiers', () => {
    expect(
      resolvePortfolioMwrRequest([
        { type: 'ACCOUNT', id: 'account-b' },
        { type: 'ACCOUNT', id: 'account-a' },
        { type: 'ACCOUNT', id: 'account-b' }
      ])
    ).toEqual({
      status: 'SUPPORTED',
      accountIds: ['account-a', 'account-b']
    });
  });

  it.each([
    'ASSET_CLASS',
    'DATA_SOURCE',
    'SYMBOL',
    'TAG',
    'SEARCH_QUERY',
    'HOLDING_TYPE'
  ])('rejects unsupported filter %s', (type) => {
    expect(
      resolvePortfolioMwrRequest([{ type, id: 'example' } as Filter])
    ).toEqual({
      status: 'UNSUPPORTED',
      reason: 'UNSUPPORTED_FILTER'
    });
  });

  it('does not silently discard a mixed filter', () => {
    expect(
      resolvePortfolioMwrRequest([
        { type: 'ACCOUNT', id: 'account-a' },
        { type: 'TAG', id: 'tag-a' }
      ])
    ).toEqual({
      status: 'UNSUPPORTED',
      reason: 'UNSUPPORTED_FILTER'
    });
  });

  it.each(['', ' ', '   '])('rejects invalid account identifier %j', (id) => {
    expect(resolvePortfolioMwrRequest([{ type: 'ACCOUNT', id }])).toEqual({
      status: 'UNSUPPORTED',
      reason: 'INVALID_ACCOUNT'
    });
  });

  it('does not mutate the supplied filters', () => {
    const filters: Filter[] = [
      { type: 'ACCOUNT', id: 'account-b' },
      { type: 'ACCOUNT', id: 'account-a' }
    ];

    const before = JSON.stringify(filters);

    resolvePortfolioMwrRequest(filters);

    expect(JSON.stringify(filters)).toBe(before);
  });
});
