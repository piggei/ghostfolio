export interface MwrPerimeterInput {
  accountIds?: readonly string[];

  accounts: readonly {
    id: string;
    excluded: boolean;
    cashState: {
      includeCashInPortfolio: boolean;
    } | null;
  }[];

  cashAccounts: readonly {
    accountId: string;
    source: 'managed' | 'legacy';
    included: boolean;
  }[];

  activities: readonly {
    id: string;
    accountId: string | null;
  }[];

  orders: readonly {
    id: string;
    accountId: string | null;
    cashEventId: string | null;
  }[];
}

export type MwrPerimeterResult =
  | { status: 'CERTIFIED' }
  | { status: 'LEGACY' }
  | {
      status: 'UNSUPPORTED';
      reason:
        | 'EMPTY_ACCOUNT_SCOPE'
        | 'UNKNOWN_ACCOUNT'
        | 'DUPLICATE_ACCOUNT'
        | 'MIXED_CASH'
        | 'EXCLUDED_CASH'
        | 'CASH_INVENTORY_MISMATCH'
        | 'UNASSIGNED_ACTIVITY'
        | 'ACTIVITY_OUTSIDE_SCOPE'
        | 'EXCLUDED_SETTLED_ACTIVITY';
    };

export function certifyMwrPerimeter({
  accountIds,
  accounts,
  cashAccounts,
  activities,
  orders
}: MwrPerimeterInput): MwrPerimeterResult {
  const inventory = new Map(accounts.map((account) => [account.id, account]));

  if (
    inventory.size !== accounts.length ||
    (accountIds !== undefined && new Set(accountIds).size !== accountIds.length)
  ) {
    return {
      status: 'UNSUPPORTED',
      reason: 'DUPLICATE_ACCOUNT'
    };
  }

  if (
    accountIds?.some((id) => !inventory.has(id) || inventory.get(id)?.excluded)
  ) {
    return {
      status: 'UNSUPPORTED',
      reason: 'UNKNOWN_ACCOUNT'
    };
  }

  const selected = accounts.filter(
    ({ id, excluded }) =>
      !excluded && (accountIds === undefined || accountIds.includes(id))
  );

  if (selected.length === 0) {
    return {
      status: 'UNSUPPORTED',
      reason: 'EMPTY_ACCOUNT_SCOPE'
    };
  }

  const selectedIds = new Set(selected.map(({ id }) => id));

  const cashInventory = new Map(
    cashAccounts.map((account) => [account.accountId, account])
  );

  if (
    cashInventory.size !== cashAccounts.length ||
    selected.some(({ id }) => !cashInventory.has(id)) ||
    cashAccounts.some(
      ({ accountId, included }) => included && !selectedIds.has(accountId)
    ) ||
    selected.some(
      ({ id, cashState }) =>
        cashInventory.get(id)?.source !==
        (cashState === null ? 'legacy' : 'managed')
    )
  ) {
    return {
      status: 'UNSUPPORTED',
      reason: 'CASH_INVENTORY_MISMATCH'
    };
  }

  if (selected.every(({ cashState }) => cashState === null)) {
    return { status: 'LEGACY' };
  }

  if (selected.some(({ cashState }) => cashState === null)) {
    return {
      status: 'UNSUPPORTED',
      reason: 'MIXED_CASH'
    };
  }

  if (
    selected.some(
      ({ id, cashState }) =>
        !cashState?.includeCashInPortfolio || !cashInventory.get(id)?.included
    )
  ) {
    return {
      status: 'UNSUPPORTED',
      reason: 'EXCLUDED_CASH'
    };
  }

  for (const activity of activities) {
    if (activity.accountId === null) {
      return {
        status: 'UNSUPPORTED',
        reason: 'UNASSIGNED_ACTIVITY'
      };
    }

    if (!selectedIds.has(activity.accountId)) {
      return {
        status: 'UNSUPPORTED',
        reason: 'ACTIVITY_OUTSIDE_SCOPE'
      };
    }
  }

  const activityIds = new Set(activities.map(({ id }) => id));

  if (
    orders.some(
      ({ id, accountId, cashEventId }) =>
        accountId !== null &&
        selectedIds.has(accountId) &&
        cashEventId !== null &&
        !activityIds.has(id)
    )
  ) {
    return {
      status: 'UNSUPPORTED',
      reason: 'EXCLUDED_SETTLED_ACTIVITY'
    };
  }

  return { status: 'CERTIFIED' };
}
