import type { Account as AccountModel } from '@ghostfolio/prisma/browser';

export type AccountWithBalance = AccountModel & {
  balance: number;
  cashManagement?: {
    defaultUpdateCash: boolean;
    revision?: number;
    openingDate: string;
    includeCashInPortfolio?: boolean;
  };
};
