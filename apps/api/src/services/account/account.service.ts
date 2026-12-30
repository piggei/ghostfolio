import { CashManagementService } from '@ghostfolio/api/app/account-balance/cash-management.service';
import { publishPortfolioChangeAfterCommit } from '@ghostfolio/api/events/publish-portfolio-change-after-commit';
import {
  getWhereAccountBalanceNotInFuture,
  WHERE_ACCOUNT_NOT_EXCLUDED
} from '@ghostfolio/api/helper/account.helper';
import { AccountBalanceService } from '@ghostfolio/api/services/account-balance/account-balance.service';
import { ExchangeRateDataService } from '@ghostfolio/api/services/exchange-rate-data/exchange-rate-data.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { TagService } from '@ghostfolio/api/services/tag/tag.service';
import type { AccountCashPreferencesDto } from '@ghostfolio/common/dtos/account-cash-preferences.dto';
import {
  DATE_FORMAT,
  getStartOfUtcDateOfTomorrow,
  isAccountBalanceInFuture
} from '@ghostfolio/common/helper';
import { Filter } from '@ghostfolio/common/interfaces';
import { AccountWithBalance } from '@ghostfolio/common/types';

import {
  BadRequestException,
  ConflictException,
  Injectable
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  Account,
  AccountBalance,
  Order,
  Platform,
  Prisma,
  SymbolProfile,
  Tag
} from '@prisma/client';
import { Big } from 'big.js';
import { format } from 'date-fns';
import { groupBy, isNil, omit } from 'lodash-es';

import { CashDetails } from './interfaces/cash-details.interface';

@Injectable()
export class AccountService {
  public constructor(
    private readonly accountBalanceService: AccountBalanceService,
    private readonly eventEmitter: EventEmitter2,
    private readonly exchangeRateDataService: ExchangeRateDataService,
    private readonly prismaService: PrismaService,
    private readonly tagService: TagService,
    private readonly cashManagementService?: CashManagementService
  ) {}

  public async account({
    id_userId
  }: Prisma.AccountWhereUniqueInput): Promise<AccountWithBalance | null> {
    const account = await this.prismaService.account.findUnique({
      include: {
        cashState: {
          select: {
            defaultUpdateCash: true,
            revision: true,
            openingDate: true,
            includeCashInPortfolio: true
          }
        },
        balances: {
          orderBy: { date: 'desc' },
          take: 1,
          // Ignore account balances in the future
          where: getWhereAccountBalanceNotInFuture()
        }
      },
      where: { id_userId }
    });

    if (!account) {
      return null;
    }

    const { balances, cashState, ...accountData } = account;

    return {
      ...accountData,
      cashManagement: cashState
        ? {
            defaultUpdateCash: cashState.defaultUpdateCash,
            revision: cashState.revision,
            includeCashInPortfolio: cashState.includeCashInPortfolio,
            openingDate: cashState.openingDate.toISOString().slice(0, 10)
          }
        : undefined,
      balance: balances[0]?.value ?? 0
    };
  }

  public async accountWithActivities(
    accountWhereUniqueInput: Prisma.AccountWhereUniqueInput,
    accountInclude: Prisma.AccountInclude
  ): Promise<
    | (Account & {
        activities?: Order[];
      })
    | null
  > {
    return this.prismaService.account.findUnique({
      include: accountInclude,
      where: accountWhereUniqueInput
    });
  }

  public async accounts(params: {
    include?: Prisma.AccountInclude;
    skip?: number;
    take?: number;
    cursor?: Prisma.AccountWhereUniqueInput;
    where?: Prisma.AccountWhereInput;
    orderBy?: Prisma.AccountOrderByWithRelationInput;
  }): Promise<
    (AccountWithBalance & {
      activities?: (Order & {
        SymbolProfile?: SymbolProfile;
        tags?: Pick<Tag, 'id'>[];
      })[];
      balances?: AccountBalance[];
      platform?: Platform | null;
      tags?: Tag[];
    })[]
  > {
    const { include = {}, skip, take, cursor, where, orderBy } = params;

    include.cashState = {
      select: {
        defaultUpdateCash: true,
        revision: true,
        openingDate: true,
        includeCashInPortfolio: true
      }
    };
    const isBalancesIncluded = !!include.balances;
    const isTagsIncluded = !!include.tags;

    include.balances = {
      orderBy: { date: 'desc' },
      // If the balances are included, they are returned as-is (including the
      // ones in the future) because the client renders the full history. The
      // balance is derived below and skips the account balances in the future.
      ...(isBalancesIncluded
        ? {}
        : {
            take: 1,
            // Ignore account balances in the future
            where: getWhereAccountBalanceNotInFuture()
          })
    };

    if (isTagsIncluded) {
      include.tags = {
        include: {
          tag: true
        }
      };
    }

    const accounts = await this.prismaService.account.findMany({
      cursor,
      include,
      orderBy,
      skip,
      take,
      where
    });

    const startOfUtcDateOfTomorrow = getStartOfUtcDateOfTomorrow();

    return accounts.map((account) => {
      const result: AccountWithBalance & {
        activities?: (Order & {
          SymbolProfile?: SymbolProfile;
          tags?: Pick<Tag, 'id'>[];
        })[];
        balances?: AccountBalance[];
        platform?: Platform | null;
        tags?: Tag[];
      } = {
        ...omit(account, ['cashState']),
        cashManagement: account.cashState
          ? {
              defaultUpdateCash: account.cashState.defaultUpdateCash,
              revision: account.cashState.revision,
              includeCashInPortfolio: account.cashState.includeCashInPortfolio,
              openingDate: account.cashState.openingDate
                .toISOString()
                .slice(0, 10)
            }
          : undefined,
        balance:
          // The balances are ordered by date descending, hence the first account
          // balance which is not in the future reflects the current balance
          account.balances.find(({ date }) => {
            return !isAccountBalanceInFuture({
              date,
              startOfUtcDateOfTomorrow
            });
          })?.value ?? 0,
        tags: isTagsIncluded
          ? (account.tags as unknown as { tag: Tag }[]).map(({ tag }) => {
              return tag;
            })
          : undefined
      };

      if (!isBalancesIncluded) {
        delete result.balances;
      }

      if (!isTagsIncluded) {
        delete result.tags;
      }

      return result;
    });
  }

  public async createAccount({
    balance,
    cashPreferences,
    data,
    tagIds,
    userId
  }: {
    balance?: number;
    cashPreferences?: AccountCashPreferencesDto;
    data: Prisma.AccountCreateInput;
    tagIds?: string[];
    userId: string;
  }): Promise<Account> {
    if (tagIds?.length) {
      await this.tagService.validateTagIdsWithoutDraftTag({ tagIds, userId });
    }

    const create = (transaction: Pick<Prisma.TransactionClient, 'account'>) =>
      transaction.account.create({
        data: {
          ...data,
          tags: tagIds
            ? {
                create: tagIds.map((tagId) => {
                  return {
                    tag: { connect: { id: tagId } }
                  };
                })
              }
            : undefined
        }
      });

    let account: Account;
    if (this.hasCashPreferenceChanges(cashPreferences)) {
      if (!this.cashManagementService)
        throw new BadRequestException('Cash Management is unavailable');
      account = await this.prismaService.$transaction(async (transaction) => {
        const created = await create(transaction);
        if (!isNil(balance)) {
          await transaction.accountBalance.create({
            data: {
              accountId: created.id,
              userId,
              value: balance,
              date: new Date(`${format(new Date(), DATE_FORMAT)}T00:00:00.000Z`)
            }
          });
        }
        await this.cashManagementService!.updatePreferencesInTransaction(
          transaction,
          created,
          {
            ...cashPreferences,
            accountId: created.id,
            userId
          }
        );
        return created;
      });
    } else {
      account = await create(this.prismaService);

      if (!isNil(balance)) {
        await this.accountBalanceService.createOrUpdateAccountBalance({
          balance,
          userId,
          accountId: account.id,
          date: format(new Date(), DATE_FORMAT)
        });
      }
    }

    await publishPortfolioChangeAfterCommit(this.eventEmitter, account.userId);

    return account;
  }

  public async deleteAccount(
    where: Prisma.AccountWhereUniqueInput
  ): Promise<Account> {
    let account: Account;

    try {
      account = await this.prismaService.account.delete({
        where
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2003'
      ) {
        throw new ConflictException(
          'This account is still referenced by a cash transfer or another record and cannot be deleted.'
        );
      }

      throw error;
    }

    await publishPortfolioChangeAfterCommit(this.eventEmitter, account.userId);

    return account;
  }

  public async getAccounts(aUserId: string): Promise<AccountWithBalance[]> {
    const accounts = await this.accounts({
      include: {
        activities: true,
        platform: true,
        tags: true
      },
      orderBy: { name: 'asc' },
      where: { userId: aUserId }
    });

    return accounts.map((account) => {
      const result = {
        ...account,
        activitiesCount: account.activities?.length ?? 0
      };

      delete result.activities;

      return result;
    });
  }

  public async getCashDetails({
    allowMissingRate = false,
    currency,
    filters = [],
    userId,
    withExcludedAccounts = false,
    withHiddenCash = false
  }: {
    allowMissingRate?: boolean;
    currency: string;
    filters?: Filter[];
    userId: string;
    withExcludedAccounts?: boolean;
    withHiddenCash?: boolean;
  }): Promise<CashDetails> {
    let hasErrors = false;
    let totalCashBalanceInBaseCurrency = new Big(0);

    const where: Prisma.AccountWhereInput = {
      userId
    };

    if (withExcludedAccounts === false) {
      where.AND = [WHERE_ACCOUNT_NOT_EXCLUDED];
    }

    if (!withHiddenCash)
      where.AND = [
        ...(Array.isArray(where.AND) ? where.AND : []),
        {
          OR: [
            { cashState: { is: null } },
            { cashState: { is: { includeCashInPortfolio: true } } }
          ]
        }
      ];

    const { ACCOUNT: filtersByAccount = [] } = groupBy(filters, ({ type }) => {
      return type;
    });

    if (filtersByAccount.length > 0) {
      where.id = {
        in: filtersByAccount.map(({ id }) => {
          return id;
        })
      };
    }

    const accounts = await this.accounts({ where });

    for (const account of accounts) {
      const convertedBalance = this.exchangeRateDataService.toFinancialCurrency(
        account.balance,
        account.currency ?? currency,
        currency,
        { allowMissingRate }
      );

      if (convertedBalance === undefined) {
        hasErrors = true;
      } else {
        totalCashBalanceInBaseCurrency =
          totalCashBalanceInBaseCurrency.plus(convertedBalance);
      }
    }

    return {
      accounts,
      hasErrors,
      balanceInBaseCurrency: totalCashBalanceInBaseCurrency.toNumber()
    };
  }

  public async updateAccount({
    balance,
    cashPreferences,
    data,
    tagIds,
    userId,
    where
  }: {
    balance?: number;
    cashPreferences?: AccountCashPreferencesDto;
    data: Prisma.AccountUpdateInput;
    tagIds?: string[];
    userId: string;
    where: Prisma.AccountWhereUniqueInput;
  }): Promise<Account> {
    if (tagIds?.length) {
      await this.tagService.validateTagIdsWithoutDraftTag({ tagIds, userId });
    }

    if (
      this.hasCashPreferenceChanges(cashPreferences) &&
      !this.cashManagementService
    ) {
      throw new BadRequestException('Cash Management is unavailable');
    }
    const write = async (transaction: Prisma.TransactionClient) => {
      const id = where.id_userId?.id;
      if (!id) throw new BadRequestException('An account id is required');
      const state = this.cashManagementService
        ? await transaction.accountCashState.findUnique({
            where: { accountId_userId: { accountId: id, userId } }
          })
        : null;
      if (state && data.currency && data.currency !== state.currency) {
        throw new ConflictException(
          'The currency of a managed cash account cannot be changed'
        );
      }
      if (state && !isNil(balance)) {
        const latest = await transaction.accountBalance.findFirst({
          where: {
            accountId: id,
            userId,
            ...getWhereAccountBalanceNotInFuture()
          },
          orderBy: { date: 'desc' }
        });
        if (balance !== (latest?.value ?? 0)) {
          throw new ConflictException(
            'Use a cash reconciliation to change the balance'
          );
        }
      }
      const account = await transaction.account.update({
        data: {
          ...data,
          tags: tagIds
            ? {
                create: tagIds.map((tagId) => {
                  return {
                    tag: { connect: { id: tagId } }
                  };
                }),
                deleteMany: {}
              }
            : undefined
        },
        where
      });
      if (!isNil(balance) && !state) {
        const date = new Date(
          `${format(new Date(), DATE_FORMAT)}T00:00:00.000Z`
        );
        await transaction.accountBalance.upsert({
          where: {
            accountId_userId_date: { accountId: account.id, userId, date }
          },
          create: { accountId: account.id, userId, date, value: balance },
          update: { value: balance }
        });
      }
      if (this.hasCashPreferenceChanges(cashPreferences)) {
        await this.cashManagementService!.updatePreferencesInTransaction(
          transaction,
          account,
          {
            ...cashPreferences,
            accountId: account.id,
            userId
          }
        );
      }
      return account;
    };
    const account = this.cashManagementService
      ? await this.cashManagementService.runInAccounts(
          { accountIds: [where.id_userId!.id], userId },
          write
        )
      : await write(this.prismaService);

    await publishPortfolioChangeAfterCommit(this.eventEmitter, account.userId);

    return account;
  }

  public async updateAccountBalance({
    accountId,
    amount,
    currency,
    date = new Date(),
    userId
  }: {
    accountId: string;
    amount: number;
    currency: string;
    date?: Date;
    userId: string;
  }) {
    const account = await this.account({
      id_userId: {
        userId,
        id: accountId
      }
    });

    if (!account) {
      throw new Error(`Account '${accountId}' has not been found`);
    }

    const { balance, currency: currencyOfAccount } = account;

    const amountInCurrencyOfAccount =
      await this.exchangeRateDataService.toCurrencyAtDate(
        amount,
        currency,
        currencyOfAccount ?? currency,
        date
      );

    if (
      amountInCurrencyOfAccount === undefined ||
      !Number.isFinite(amountInCurrencyOfAccount)
    ) {
      throw new BadRequestException('Exchange rate is unavailable');
    }

    if (amountInCurrencyOfAccount !== 0) {
      await this.accountBalanceService.createOrUpdateAccountBalance({
        accountId,
        userId,
        balance: new Big(balance).plus(amountInCurrencyOfAccount).toNumber(),
        date: date.toISOString()
      });
    }
  }
  private hasCashPreferenceChanges(
    preferences?: AccountCashPreferencesDto
  ): preferences is AccountCashPreferencesDto {
    return (
      preferences != null &&
      (preferences.defaultUpdateCash !== undefined ||
        preferences.includeCashInPortfolio !== undefined)
    );
  }
}
