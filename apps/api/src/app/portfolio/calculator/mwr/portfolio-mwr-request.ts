import type { Filter } from '@ghostfolio/common/interfaces';

export type PortfolioMwrRequestPerimeter =
  | {
      status: 'SUPPORTED';
      accountIds?: string[];
    }
  | {
      status: 'UNSUPPORTED';
      reason: 'UNSUPPORTED_FILTER' | 'INVALID_ACCOUNT';
    };

/**
 * Translates application filters into a financial perimeter.
 *
 * Unsupported filters must never be silently discarded.
 */
export function resolvePortfolioMwrRequest(
  filters?: readonly Filter[]
): PortfolioMwrRequestPerimeter {
  const accountIds = new Set<string>();

  for (const filter of filters ?? []) {
    if (filter.type !== 'ACCOUNT') {
      return {
        status: 'UNSUPPORTED',
        reason: 'UNSUPPORTED_FILTER'
      };
    }

    if (typeof filter.id !== 'string' || filter.id.trim().length === 0) {
      return {
        status: 'UNSUPPORTED',
        reason: 'INVALID_ACCOUNT'
      };
    }

    accountIds.add(filter.id);
  }

  return accountIds.size > 0
    ? {
        status: 'SUPPORTED',
        accountIds: [...accountIds].sort()
      }
    : {
        status: 'SUPPORTED'
      };
}
