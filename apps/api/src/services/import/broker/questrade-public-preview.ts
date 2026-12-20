import type {
  QuestradeView,
  QuestradeExecutionView
} from '@ghostfolio/common/interfaces/questrade-preview.interface';

import type { QuestradeSelectionPreview } from './questrade-financial-planner';
import type { reconcileQuestradeDraft } from './questrade-reconciliation';
import { QUESTRADE_COLUMNS } from './questrade.adapter';

type States = Map<string, 'NOT_SEARCHED' | 'COMPLETE' | 'FAILED' | 'DEFERRED'>;
/** Every nested object is reconstructed. No spread of coordinator/ORM objects. */
export function projectQuestradePreview(
  value: QuestradeSelectionPreview,
  states?: States
): QuestradeView {
  const selection = value.selection;
  return {
    format: 'QUESTRADE_ACCOUNT_ACTIVITY',
    executionAllowed: false,
    groups: value.groups.map((group) => ({
      key: group.key,
      sourceAccount: group.sourceAccount,
      currency: group.currency,
      accountTypes: [...group.accountTypes],
      rowCount: group.rowCount,
      observedNet: group.observedNet,
      destinations: group.destinations.map((account) => ({
        id: account.id,
        name: account.name,
        currency: account.currency
      })),
      incompatibleDestinations: group.incompatibleDestinations.map(
        (account) => ({
          id: account.id,
          name: account.name,
          currency: account.currency,
          reason: account.reason
        })
      )
    })),
    report: {
      rows: value.report.rows.map((row) => ({
        line: row.line,
        groupKey: row.groupKey,
        rowHash: row.rowHash,
        sourceValues: Object.fromEntries(
          QUESTRADE_COLUMNS.map((column) => [column, row.sourceValues[column]])
        ),
        operationDate: row.operationDate,
        valueDate: row.valueDate,
        kind: row.kind,
        status: row.status,
        diagnosticCodes: [...row.diagnosticCodes],
        quantity: row.quantity,
        price: row.price,
        fee: row.fee,
        gross: row.gross,
        net: row.net
      }))
    },
    unassignedLines: [...value.unassignedLines],
    selection: selection
      ? {
          groupKey: selection.groupKey,
          account: selection.account ? { id: selection.account.id } : null,
          selectionComplete: selection.selectionComplete,
          issues: selection.issues.map((issue) => ({
            code: issue.code,
            ...(issue.lines ? { lines: [...issue.lines] } : {}),
            ...(issue.instrumentKey
              ? { instrumentKey: issue.instrumentKey }
              : {})
          })),
          instruments: selection.instruments.map((item) => ({
            key: item.key,
            ticker: item.ticker,
            currency: item.currency,
            descriptions: [...item.descriptions],
            status: item.status,
            reason: item.reason,
            ...(item.selected ? { selected: item.selected } : {}),
            ...(states?.get(item.key)
              ? { lookupState: states.get(item.key) }
              : {}),
            candidates: item.candidates.map((candidate) => ({
              key: candidate.key,
              symbol: candidate.symbol,
              currency: candidate.currency,
              exchange: candidate.exchange,
              name: candidate.name
            }))
          })),
          catalog: selection.catalog.map((entry) => ({
            key: entry.key,
            status: entry.status
          })),
          totals: {
            currency: selection.totals.currency,
            observedNet: selection.totals.observedNet,
            candidateGross: selection.totals.candidateGross,
            candidateFee: selection.totals.candidateFee,
            candidateNet: selection.totals.candidateNet,
            excludedNet: selection.totals.excludedNet,
            unresolvedNet: selection.totals.unresolvedNet
          }
        }
      : null
  };
}
export function projectQuestradeReconciliation(
  value: ReturnType<typeof reconcileQuestradeDraft>
): QuestradeExecutionView {
  return {
    executionAllowed: false,
    reconciliation: {
      currency: value.currency,
      blocked: value.blocked,
      results: value.results.map((row) => ({
        sourceLine: row.sourceLine,
        status: row.status,
        net: row.net
      })),
      totals: {
        candidateNet: value.totals.candidateNet,
        newNet: value.totals.newNet,
        duplicateNet: value.totals.duplicateNet,
        conflictNet: value.totals.conflictNet
      }
    },
    // Q05-B1 needs a same-transaction ledger/profile-generation boundary. There
    // is no qualified read-only projection adapter for that boundary here yet.
    projection: null
  };
}
