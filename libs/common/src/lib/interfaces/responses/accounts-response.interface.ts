import { AccountWithValue } from '@ghostfolio/common/types';

export interface AccountsResponse {
  accounts: AccountWithValue[];
  activitiesCount: number;
  hasMissingExchangeRate?: boolean;
  totalBalanceInBaseCurrency?: number;
  totalDividendInBaseCurrency: number;
  totalInterestInBaseCurrency: number;
  totalValueInBaseCurrency?: number;
}
