import { captureManualQuoteRevisions } from './manual-quote-revision';

describe('Manual quote revision validation', () => {
  const revision = 'a'.repeat(64);
  it('does not query PostgreSQL when no manual symbols are requested', async () => {
    const query = jest.fn();
    expect(
      await captureManualQuoteRevisions({ $queryRaw: query } as never, [])
    ).toEqual(new Map());
    expect(query).not.toHaveBeenCalled();
  });

  it('deduplicates symbols and reads all tokens in one statement', async () => {
    const query = jest
      .fn()
      .mockResolvedValue([{ symbol: 'A', revision, hasGlobal: true }]);
    expect(
      await captureManualQuoteRevisions({ $queryRaw: query } as never, [
        'A',
        'A'
      ])
    ).toEqual(new Map([['A', revision]]));
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][1]).toBe('["A"]');
  });

  it.each(
    [
      [],
      [{ symbol: 'A', revision, hasGlobal: false }],
      [{ symbol: 'A', revision: 'invalid', hasGlobal: true }],
      [{ symbol: 'B', revision, hasGlobal: true }],
      [
        { symbol: 'A', revision, hasGlobal: true },
        { symbol: 'A', revision, hasGlobal: true }
      ]
    ].map((rows) => ({ rows }))
  )('fails closed on invalid revision evidence: %j', async ({ rows }) => {
    const query = jest.fn().mockResolvedValue(rows);
    await expect(
      captureManualQuoteRevisions({ $queryRaw: query } as never, ['A'])
    ).rejects.toThrow('Persistent manual quote revision unavailable');
  });

  it('propagates a database error instead of reusing an unversioned quote', async () => {
    const query = jest
      .fn()
      .mockRejectedValue(new Error('database unavailable'));
    await expect(
      captureManualQuoteRevisions({ $queryRaw: query } as never, ['A'])
    ).rejects.toThrow('database unavailable');
  });
});
