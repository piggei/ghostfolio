import {
  certifyMwrPerimeter,
  MwrPerimeterInput
} from './portfolio-mwr-perimeter';

function fixture(): MwrPerimeterInput {
  return {
    accounts: [
      {
        id: 'a',
        excluded: false,
        cashState: {
          includeCashInPortfolio: true
        }
      },
      {
        id: 'b',
        excluded: false,
        cashState: {
          includeCashInPortfolio: true
        }
      }
    ],
    cashAccounts: [
      {
        accountId: 'a',
        source: 'managed',
        included: true
      },
      {
        accountId: 'b',
        source: 'managed',
        included: true
      }
    ],
    activities: [
      { id: 'order-a', accountId: 'a' },
      { id: 'order-b', accountId: 'b' }
    ],
    orders: [
      {
        id: 'order-a',
        accountId: 'a',
        cashEventId: 'event-a'
      },
      {
        id: 'order-b',
        accountId: 'b',
        cashEventId: 'event-b'
      }
    ]
  };
}

describe('Portfolio MWR perimeter certification', () => {
  it('certifies a complete managed portfolio', () => {
    expect(certifyMwrPerimeter(fixture())).toEqual({
      status: 'CERTIFIED'
    });
  });

  it('certifies a single selected managed account', () => {
    const input = fixture();

    expect(
      certifyMwrPerimeter({
        ...input,
        accountIds: ['a'],
        cashAccounts: input.cashAccounts.filter(
          ({ accountId }) => accountId === 'a'
        ),
        activities: input.activities.filter(
          ({ accountId }) => accountId === 'a'
        )
      })
    ).toEqual({ status: 'CERTIFIED' });
  });

  it('certifies multiple selected managed accounts', () => {
    expect(
      certifyMwrPerimeter({
        ...fixture(),
        accountIds: ['a', 'b']
      })
    ).toEqual({ status: 'CERTIFIED' });
  });

  it('distinguishes a completely legacy portfolio', () => {
    const input = fixture();

    expect(
      certifyMwrPerimeter({
        ...input,
        accounts: input.accounts.map((account) => ({
          ...account,
          cashState: null
        })),
        cashAccounts: input.cashAccounts.map((account) => ({
          ...account,
          source: 'legacy'
        }))
      })
    ).toEqual({ status: 'LEGACY' });
  });

  it('rejects mixed managed and legacy accounts', () => {
    const input = fixture();

    expect(
      certifyMwrPerimeter({
        ...input,
        accounts: [
          input.accounts[0],
          { ...input.accounts[1], cashState: null }
        ],
        cashAccounts: [
          input.cashAccounts[0],
          { ...input.cashAccounts[1], source: 'legacy' }
        ]
      })
    ).toEqual({
      status: 'UNSUPPORTED',
      reason: 'MIXED_CASH'
    });
  });

  it('rejects excluded cash', () => {
    const input = fixture();

    expect(
      certifyMwrPerimeter({
        ...input,
        cashAccounts: [
          input.cashAccounts[0],
          { ...input.cashAccounts[1], included: false }
        ]
      })
    ).toEqual({
      status: 'UNSUPPORTED',
      reason: 'EXCLUDED_CASH'
    });
  });

  it('rejects missing cash inventory', () => {
    const input = fixture();

    expect(
      certifyMwrPerimeter({
        ...input,
        cashAccounts: [input.cashAccounts[0]]
      })
    ).toEqual({
      status: 'UNSUPPORTED',
      reason: 'CASH_INVENTORY_MISMATCH'
    });
  });

  it('rejects unexpected included cash accounts', () => {
    const input = fixture();

    expect(
      certifyMwrPerimeter({
        ...input,
        cashAccounts: [
          ...input.cashAccounts,
          {
            accountId: 'unknown',
            source: 'managed',
            included: true
          }
        ]
      })
    ).toEqual({
      status: 'UNSUPPORTED',
      reason: 'CASH_INVENTORY_MISMATCH'
    });
  });

  it('rejects inconsistent managed account metadata', () => {
    const input = fixture();

    expect(
      certifyMwrPerimeter({
        ...input,
        cashAccounts: [
          input.cashAccounts[0],
          { ...input.cashAccounts[1], source: 'legacy' }
        ]
      })
    ).toEqual({
      status: 'UNSUPPORTED',
      reason: 'CASH_INVENTORY_MISMATCH'
    });
  });

  it('rejects activities without an assigned account', () => {
    const input = fixture();

    expect(
      certifyMwrPerimeter({
        ...input,
        activities: [...input.activities, { id: 'unassigned', accountId: null }]
      })
    ).toEqual({
      status: 'UNSUPPORTED',
      reason: 'UNASSIGNED_ACTIVITY'
    });
  });

  it('rejects activities outside the selected perimeter', () => {
    const input = fixture();

    expect(
      certifyMwrPerimeter({
        ...input,
        accountIds: ['a'],
        cashAccounts: [input.cashAccounts[0]]
      })
    ).toEqual({
      status: 'UNSUPPORTED',
      reason: 'ACTIVITY_OUTSIDE_SCOPE'
    });
  });

  it('rejects excluded activities with cash settlements', () => {
    const input = fixture();

    expect(
      certifyMwrPerimeter({
        ...input,
        activities: [input.activities[0]]
      })
    ).toEqual({
      status: 'UNSUPPORTED',
      reason: 'EXCLUDED_SETTLED_ACTIVITY'
    });
  });

  it('ignores settlement orders outside the selected scope', () => {
    const input = fixture();

    expect(
      certifyMwrPerimeter({
        ...input,
        accountIds: ['a'],
        cashAccounts: [input.cashAccounts[0]],
        activities: [input.activities[0]]
      })
    ).toEqual({ status: 'CERTIFIED' });
  });

  it('rejects unknown selected accounts', () => {
    expect(
      certifyMwrPerimeter({
        ...fixture(),
        accountIds: ['unknown']
      })
    ).toEqual({
      status: 'UNSUPPORTED',
      reason: 'UNKNOWN_ACCOUNT'
    });
  });

  it('rejects an empty selected perimeter', () => {
    expect(
      certifyMwrPerimeter({
        ...fixture(),
        accountIds: []
      })
    ).toEqual({
      status: 'UNSUPPORTED',
      reason: 'EMPTY_ACCOUNT_SCOPE'
    });
  });

  it('rejects duplicate selected accounts', () => {
    expect(
      certifyMwrPerimeter({
        ...fixture(),
        accountIds: ['a', 'a']
      })
    ).toEqual({
      status: 'UNSUPPORTED',
      reason: 'DUPLICATE_ACCOUNT'
    });
  });
});
