import type {
  QuestradeStoredRecord,
  QuestradeStoredOrder,
  QuestradeStoredCash
} from '../questrade-reconciliation';
import { CAD, USD, FOREIGN, OWNER, OTHER } from './questrade.synthetic';

/** In-memory fixture DAO. Only reads and the exact read-only SQL mode exist. */
export class QuestradeFixtureStore {
  readonly calls: { model: string; args: unknown }[] = [];
  readonly records: QuestradeStoredRecord[] = [];
  readonly orders: QuestradeStoredOrder[] = [];
  readonly events: QuestradeStoredCash[] = [];
  readonly profiles: {
    symbol: string;
    id: string;
    userId: string | null;
    currency: string;
    assetClass: string;
    assetSubClass: string;
    isin: string | null;
    isActive: boolean;
    updatedAt: Date;
  }[] = [];
  readonly accounts = [
    {
      id: CAD,
      userId: OWNER,
      name: 'CAD account',
      currency: 'CAD',
      cashState: {
        currency: 'CAD',
        openingDate: new Date('2026-01-01T00:00:00Z'),
        revision: 1
      }
    },
    {
      id: USD,
      userId: OWNER,
      name: 'USD account',
      currency: 'USD',
      cashState: {
        currency: 'USD',
        openingDate: new Date('2026-01-01T00:00:00Z'),
        revision: 1
      }
    },
    {
      id: FOREIGN,
      userId: OTHER,
      name: 'UNSHARED_OWNER_NAME',
      currency: 'CAD',
      cashState: {
        currency: 'CAD',
        openingDate: new Date('2026-01-01T00:00:00Z'),
        revision: 1
      }
    }
  ];
  readonly account = {
    findMany: async (args: { where: { userId: string } }) => {
      this.calls.push({ model: 'account.findMany', args });
      return this.accounts.filter((a) => a.userId === args.where.userId);
    },
    findUnique: async (args: {
      where: { id_userId: { id: string; userId: string } };
    }) => {
      this.calls.push({ model: 'account.findUnique', args });
      return (
        this.accounts.find(
          (a) =>
            a.id === args.where.id_userId.id &&
            a.userId === args.where.id_userId.userId
        ) ?? null
      );
    }
  };
  readonly symbolProfile = {
    findMany: async (args: {
      where: { symbol: { in: string[] }; OR?: { userId: string | null }[] };
    }) => {
      this.calls.push({ model: 'symbolProfile.findMany', args });
      return this.profiles.filter(
        (p) =>
          args.where.symbol.in.includes(p.symbol) &&
          (!args.where.OR || args.where.OR.some((s) => s.userId === p.userId))
      );
    }
  };
  readonly brokerImportRecord = {
    findMany: async (args: { where: { userId: string } }) => {
      this.calls.push({ model: 'brokerImportRecord.findMany', args });
      return this.records.filter((x) => x.userId === args.where.userId);
    }
  };
  readonly order = {
    findMany: async (args: {
      where: { userId: string; accountId: string };
    }) => {
      this.calls.push({ model: 'order.findMany', args });
      return this.orders.filter(
        (x) =>
          x.userId === args.where.userId && x.accountId === args.where.accountId
      );
    }
  };
  readonly cashEvent = {
    findMany: async (args: { where: { userId: string } }) => {
      this.calls.push({ model: 'cashEvent.findMany', args });
      return this.events.filter((x) => x.userId === args.where.userId);
    }
  };
  async $executeRaw(sql: TemplateStringsArray) {
    if (sql.join('') !== 'SET TRANSACTION READ ONLY')
      throw Error('Write forbidden');
    this.calls.push({ model: 'READ_ONLY', args: [] });
    return 0;
  }
  async $transaction<T>(callback: (tx: QuestradeFixtureStore) => Promise<T>) {
    this.calls.push({ model: 'transaction', args: [] });
    return callback(this);
  }
}
