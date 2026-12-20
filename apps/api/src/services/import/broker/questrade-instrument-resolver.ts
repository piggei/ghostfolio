import { createHash } from 'node:crypto';

import type { QuestradeSourceRow } from './questrade.adapter';

// Structural subset of the existing Yahoo provider. No database or writer access.
export interface QuestradeListingProvider {
  search(input: { query: string; requestTimeout: number }): Promise<{
    items: { symbol: string }[];
    status?: string;
  }>;
  getListingQuote?(input: { symbol: string; requestTimeout: number }): Promise<
    | {
        symbol: string;
        currency: string;
        exchange: string;
        name: string;
        assetSubClass?: string | null;
      }
    | undefined
  >;
}

export interface QuestradeListing {
  key: string;
  dataSource: 'YAHOO';
  symbol: string;
  currency: string;
  exchange: string;
  name: string;
  assetSubClass: 'STOCK' | 'ETF';
}

export interface QuestradeInstrumentResolution {
  key: string;
  ticker: string;
  currency: string;
  descriptions: string[];
  affectedRows: number;
  status: 'CONFIRMATION_REQUIRED' | 'CONFIRMED' | 'UNRESOLVED';
  reason:
    | 'USER_CHOICE'
    | 'NO_MATCH'
    | 'PROVIDER_UNAVAILABLE'
    | 'LOOKUP_LIMIT'
    | 'CANDIDATE_LIMIT'
    | 'INVALID_CHOICE'
    | 'DESCRIPTION_CONFLICT'
    | 'INVALID_TICKER';
  candidates: QuestradeListing[];
  selected?: string;
}

const TIMEOUT = 8000;
const MAX_GROUPS = 25;
const MAX_CANDIDATES = 12;
const MAX_QUOTES = 60;
const LOOKUP_BUDGET_MS = 30_000;
const LOOKUP_BUDGET_EXCEEDED = Symbol('Questrade lookup budget exceeded');
// Yahoo exchange codes, not inferred from currency. Canadian USD listings
// may legitimately use the same venue as their CAD counterparts.
const CANADIAN_SUFFIXES = new Map([
  ['TO', 'TOR'],
  ['V', 'VAN'],
  ['CN', 'CNQ']
]);
const US_MARKETS = new Set(['NMS', 'NGM', 'NCM', 'NYQ', 'PCX']);
const TICKER = /^[A-Z0-9][A-Z0-9.-]{0,31}$/;

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function questradeInstrumentKey(
  ticker: string,
  currency: string
): string {
  return hash(['QUESTRADE_INSTRUMENT_V1', ticker, currency]);
}

function suffix(symbol: string): string | undefined {
  const last = symbol.split('.').at(-1) ?? '';
  return symbol.includes('.') && CANADIAN_SUFFIXES.has(last) ? last : undefined;
}

function compatibleSymbol(source: string, candidate: string): boolean {
  if (source === candidate) return true;
  // Preserve all meaningful components (e.g. DLR.U), only translate the
  // provider's class separator and remove a known exchange suffix.
  const sourceSuffix = suffix(source);
  const candidateSuffix = suffix(candidate);
  if (sourceSuffix && sourceSuffix !== candidateSuffix) return false;
  const bare = (symbol: string, venue?: string) =>
    (venue ? symbol.slice(0, -venue.length - 1) : symbol).replace(/\./g, '-');
  return bare(source, sourceSuffix) === bare(candidate, candidateSuffix);
}

function compatibleMarket(symbol: string, exchange: string): boolean {
  const venue = suffix(symbol);
  return venue
    ? CANADIAN_SUFFIXES.get(venue) === exchange
    : US_MARKETS.has(exchange);
}

/** Read-only discovery. Selection is valid only against fresh verified candidates. */
export class QuestradeInstrumentResolver {
  constructor(private readonly provider: QuestradeListingProvider) {}

  async resolve(
    rows: readonly QuestradeSourceRow[],
    choices: Readonly<Record<string, string>> = {}
  ): Promise<QuestradeInstrumentResolution[]> {
    const groups = new Map<string, QuestradeInstrumentResolution>();
    for (const row of rows) {
      if (row.status !== 'TRADE_CANDIDATE') continue;
      const ticker = row.sourceValues.Symbol;
      const currency = row.canonicalValues.Currency!;
      const key = questradeInstrumentKey(ticker, currency);
      let group = groups.get(key);
      if (!group) {
        group = {
          key,
          ticker,
          currency,
          descriptions: [],
          affectedRows: 0,
          status: 'UNRESOLVED',
          reason: 'NO_MATCH',
          candidates: []
        };
        groups.set(key, group);
      }
      group.affectedRows++;
      const description = row.sourceValues.Description;
      if (!group.descriptions.includes(description)) {
        group.descriptions.push(description);
      }
    }
    if (Object.keys(choices).some((key) => !groups.has(key))) {
      throw new Error('Unknown Questrade instrument choice');
    }
    // Request-local caches avoid repeated provider calls, without reusing stale
    // listing evidence between preview and a subsequent confirmation.
    const searches = new Map<
      string,
      Awaited<ReturnType<QuestradeListingProvider['search']>>
    >();
    const quotes = new Map<
      string,
      Awaited<
        ReturnType<NonNullable<QuestradeListingProvider['getListingQuote']>>
      >
    >();
    let quoteRequests = 0;
    let lookedUp = 0;
    const deadline = Date.now() + LOOKUP_BUDGET_MS;
    const requestTimeout = () => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw LOOKUP_BUDGET_EXCEEDED;
      return Math.min(TIMEOUT, remaining);
    };
    const ordered = [...groups.values()].sort((a, b) =>
      a.key.localeCompare(b.key)
    );
    for (const group of ordered) {
      group.descriptions.sort();
      // A leading dot has been observed in Questrade exports (e.g. .CASH).
      // Treat it only as a lookup hint; never change the source identity.
      const ticker = group.ticker.toUpperCase().replace(/^\./, '');
      if (!TICKER.test(ticker)) {
        group.reason = 'INVALID_TICKER';
        continue;
      }
      if (group.descriptions.length !== 1) {
        group.reason = 'DESCRIPTION_CONFLICT';
        continue;
      }
      if (lookedUp >= MAX_GROUPS || Date.now() >= deadline) {
        group.reason = 'LOOKUP_LIMIT';
        continue;
      }
      lookedUp++;
      try {
        if (!this.provider.getListingQuote) {
          throw new Error('Missing listing provider');
        }
        // Only the instrument ticker leaves the application, never the source
        // description, account number, transaction amounts or dates.
        if (!searches.has(ticker)) {
          searches.set(
            ticker,
            await this.provider.search({
              query: ticker,
              requestTimeout: requestTimeout()
            })
          );
        }
        const search = searches.get(ticker)!;
        if (search.status !== 'OK') throw new Error('Incomplete search');
        const symbols = [
          ...new Set(
            search.items
              .map((item) => item.symbol.toUpperCase())
              .filter(
                (symbol) =>
                  TICKER.test(symbol) && compatibleSymbol(ticker, symbol)
              )
          )
        ].sort();
        if (symbols.length > MAX_CANDIDATES) {
          group.reason = 'CANDIDATE_LIMIT';
          continue;
        }
        if (
          quoteRequests +
            symbols.filter((symbol) => !quotes.has(symbol)).length >
          MAX_QUOTES
        ) {
          group.reason = 'LOOKUP_LIMIT';
          continue;
        }
        for (const symbol of symbols) {
          if (!quotes.has(symbol)) {
            quoteRequests++;
            try {
              quotes.set(
                symbol,
                await this.provider.getListingQuote({
                  symbol,
                  requestTimeout: requestTimeout()
                })
              );
            } catch (error) {
              if ((error as Error)?.name !== 'NotFoundError') throw error;
              quotes.set(symbol, undefined);
            }
          }
          const quote = quotes.get(symbol);
          if (
            quote?.symbol !== symbol ||
            quote.currency !== group.currency ||
            !compatibleMarket(symbol, quote.exchange) ||
            !quote.name?.trim() ||
            (quote.assetSubClass !== 'STOCK' && quote.assetSubClass !== 'ETF')
          ) {
            continue;
          }
          group.candidates.push({
            key: hash([
              'QUESTRADE_LISTING_V1',
              'YAHOO',
              symbol,
              quote.currency,
              quote.exchange,
              quote.assetSubClass,
              quote.name
            ]),
            dataSource: 'YAHOO',
            symbol,
            currency: quote.currency,
            exchange: quote.exchange,
            name: quote.name,
            assetSubClass: quote.assetSubClass
          });
        }
        const choice = choices[group.key];
        if (choice !== undefined) {
          if (!group.candidates.some((candidate) => candidate.key === choice)) {
            group.reason = 'INVALID_CHOICE';
            continue;
          }
          group.selected = choice;
          group.status = 'CONFIRMED';
          group.reason = 'USER_CHOICE';
        } else if (group.candidates.length) {
          group.status = 'CONFIRMATION_REQUIRED';
          group.reason = 'USER_CHOICE';
        }
      } catch (error) {
        group.reason =
          error === LOOKUP_BUDGET_EXCEEDED
            ? 'LOOKUP_LIMIT'
            : 'PROVIDER_UNAVAILABLE';
        group.candidates = [];
      }
    }
    return ordered;
  }
}
