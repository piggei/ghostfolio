import { DEFAULT_CURRENCY } from '@ghostfolio/common/config';

import 'reflect-metadata';

import { AccountsController } from './accounts.controller';

jest.mock('@ghostfolio/api/services/fetch/fetch.service', () => ({
  FetchService: class FetchService {}
}));

const input = { accountIdFrom: 'source', accountIdTo: 'target', balance: 10 };
function setup(currency?: string, cash?: { transfer: jest.Mock }) {
  const updateAccountBalance = jest.fn().mockResolvedValue(undefined);
  const controller = new AccountsController(
    null,
    {
      getAccounts: async () => [
        { id: 'source', balance: 100, currency, cashManagement: !!cash },
        { id: 'target', balance: 0, currency, cashManagement: !!cash }
      ],
      updateAccountBalance
    } as never,
    null,
    null,
    cash as never
  );
  return { controller, updateAccountBalance };
}
describe('Account transfers across the NG/upstream integration boundary', () => {
  it('preserves NG confirmations and ledger delegation without legacy balance writes', async () => {
    const transfer = jest.fn().mockResolvedValue({ committed: true });
    const { controller, updateAccountBalance } = setup('USD', { transfer });
    const data = {
      ...input,
      confirmNegativeBalance: true,
      cashRevisions: { source: 4, target: 7 }
    };
    await expect(
      controller.transferAccountBalance(data, {
        userId: 'owner',
        userSettings: { baseCurrency: 'EUR' }
      } as never)
    ).resolves.toEqual({ committed: true });
    expect(transfer).toHaveBeenCalledWith({ ...data, userId: 'owner' });
    expect(updateAccountBalance).not.toHaveBeenCalled();
  });
  it('does not fall back to legacy writes when the NG ledger rejects a transfer', async () => {
    const transfer = jest
      .fn()
      .mockRejectedValue(Error('Confirmation required'));
    const { controller, updateAccountBalance } = setup('USD', { transfer });
    await expect(
      controller.transferAccountBalance(input, {
        userId: 'owner',
        userSettings: {}
      } as never)
    ).rejects.toThrow('Confirmation required');
    expect(updateAccountBalance).not.toHaveBeenCalled();
  });
  it.each([
    ['USD', 'EUR', 'USD'],
    [undefined, 'EUR', 'EUR'],
    [undefined, undefined, DEFAULT_CURRENCY]
  ])(
    'retains the upstream legacy currency fallback (%s, %s)',
    async (currency, baseCurrency, expected) => {
      const { controller, updateAccountBalance } = setup(currency);
      await controller.transferAccountBalance(input, {
        userId: 'owner',
        userSettings: { baseCurrency }
      } as never);
      expect(updateAccountBalance.mock.calls).toEqual([
        [
          {
            accountId: 'source',
            userId: 'owner',
            amount: -10,
            currency: expected
          }
        ],
        [
          {
            accountId: 'target',
            userId: 'owner',
            amount: 10,
            currency: expected
          }
        ]
      ]);
    }
  );
});
