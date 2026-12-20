import type { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';

import type {
  QuestradeCatalogEntry,
  QuestradeDestination,
  QuestradePreviewReader
} from './questrade-preview';

/** The coordinator can only read accounts and candidate catalog metadata. */
export class QuestradePrismaPreviewReader implements QuestradePreviewReader {
  constructor(
    private readonly prisma: Pick<PrismaService, 'account' | 'symbolProfile'>
  ) {}

  async accounts(userId: string): Promise<QuestradeDestination[]> {
    const accounts = await this.prisma.account.findMany({
      where: { userId },
      select: {
        id: true,
        name: true,
        currency: true,
        cashState: {
          select: { currency: true, openingDate: true, revision: true }
        }
      },
      orderBy: { id: 'asc' }
    });
    return accounts.map(({ cashState, ...account }) => ({
      ...account,
      cash: cashState
        ? {
            currency: cashState.currency,
            openingDate: cashState.openingDate.toISOString().slice(0, 10),
            revision: cashState.revision
          }
        : null
    }));
  }

  async profiles(
    userId: string,
    symbols: string[]
  ): Promise<QuestradeCatalogEntry[]> {
    if (!symbols.length) return [];
    // First read only public profiles and profiles belonging to this user.
    const profiles = await this.prisma.symbolProfile.findMany({
      where: {
        dataSource: 'YAHOO',
        symbol: { in: symbols },
        OR: [{ userId: null }, { userId }]
      },
      select: {
        symbol: true,
        id: true,
        currency: true,
        assetClass: true,
        assetSubClass: true,
        isin: true,
        isActive: true,
        updatedAt: true
      },
      orderBy: { symbol: 'asc' }
    });
    const visible = new Set(profiles.map((profile) => profile.symbol));
    const result: QuestradeCatalogEntry[] = profiles.map(
      ({ updatedAt, ...profile }) => ({
        symbol: profile.symbol,
        status: 'VISIBLE',
        profile: { ...profile, updatedAt: updatedAt.toISOString() }
      })
    );
    const missing = symbols.filter((symbol) => !visible.has(symbol));
    // Provider/symbol is globally unique. Check occupancy of the remaining
    // exact keys, without reading any private metadata or owner identifiers.
    // A profile created between these reads is conservatively unavailable.
    if (missing.length) {
      const occupied = await this.prisma.symbolProfile.findMany({
        where: { dataSource: 'YAHOO', symbol: { in: missing } },
        select: { symbol: true },
        orderBy: { symbol: 'asc' }
      });
      result.push(
        ...occupied.map(({ symbol }): QuestradeCatalogEntry => ({
          symbol,
          status: 'UNAVAILABLE'
        }))
      );
    }
    return result.sort((a, b) => a.symbol.localeCompare(b.symbol));
  }
}
