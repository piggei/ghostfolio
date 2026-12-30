import { AccountsResponse } from '@ghostfolio/common/interfaces';

import { GfAccountsPageComponent } from './accounts-page.component';

describe('Account valuations', () => {
  it('omits partial totals in the table while keeping the account and its native balance', () => {
    const response = {
      accounts: [{ id: 'foreign', balance: 100, hasMissingExchangeRate: true }],
      activitiesCount: 0,
      hasMissingExchangeRate: true,
      totalValueInBaseCurrency: 30
    } as AccountsResponse;
    const page = Object.assign(
      Object.create(GfAccountsPageComponent.prototype),
      {
        changeDetectorRef: { markForCheck: jest.fn() }
      }
    ) as {
      updateAccounts: (accounts: AccountsResponse) => void;
      accounts: AccountsResponse['accounts'];
      totalBalanceInBaseCurrency?: number;
      totalValueInBaseCurrency?: number;
    };

    page.updateAccounts(response);
    expect(page.accounts).toEqual(response.accounts);
    expect(page.totalBalanceInBaseCurrency).toBeUndefined();
    expect(page.totalValueInBaseCurrency).toBeUndefined();

    page.updateAccounts({
      ...response,
      hasMissingExchangeRate: undefined,
      totalBalanceInBaseCurrency: 0,
      totalValueInBaseCurrency: 0
    });
    expect(page.totalBalanceInBaseCurrency).toBe(0);
    expect(page.totalValueInBaseCurrency).toBe(0);
  });
});
