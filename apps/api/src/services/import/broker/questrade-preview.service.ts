import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import type {
  QuestradePreviewRequest,
  QuestradePreviewResponse
} from '@ghostfolio/common/interfaces/questrade-preview.interface';

import {
  ConflictException,
  Injectable,
  HttpException,
  ServiceUnavailableException
} from '@nestjs/common';

import { brokerOutputFingerprint } from './broker-import.service';
import { buildQuestradeFinancialDraft } from './questrade-financial-planner';
import { QuestradeInstrumentResolver } from './questrade-instrument-resolver';
import type {
  QuestradeInstrumentResolution,
  QuestradeListingProvider
} from './questrade-instrument-resolver';
import { QuestradePreviewCoordinator } from './questrade-preview';
import { QuestradePrismaPreviewReader } from './questrade-preview-reader';
import { QuestradeProgressiveResolutionService } from './questrade-progressive-resolution.service';
import {
  projectQuestradePreview,
  projectQuestradeReconciliation
} from './questrade-public-preview';
import { reconcileQuestradeDraft } from './questrade-reconciliation';
import { QuestradePrismaReconciliationReader } from './questrade-reconciliation-reader';
import { QuestradeYahooListingProvider } from './questrade-yahoo-listing-provider';
import type { QuestradeSourceRow } from './questrade.adapter';

type Resolve = (
  rows: readonly QuestradeSourceRow[],
  choices: Readonly<Record<string, string>>
) => Promise<QuestradeInstrumentResolution[]>;
class ResolutionView extends QuestradeInstrumentResolver {
  constructor(
    provider: QuestradeListingProvider,
    private readonly resolveView: Resolve
  ) {
    super(provider);
  }
  override resolve(
    rows: readonly QuestradeSourceRow[],
    choices: Readonly<Record<string, string>> = {}
  ) {
    return this.resolveView(rows, choices);
  }
}
/** Read-only REST boundary. No cash service, writer, gathering queue or emitter. */
@Injectable()
export class QuestradePreviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly provider: QuestradeYahooListingProvider,
    private readonly progressive: QuestradeProgressiveResolutionService
  ) {}
  async preview(
    input: QuestradePreviewRequest,
    userId: string
  ): Promise<QuestradePreviewResponse> {
    try {
      const reader = new QuestradePrismaPreviewReader(this.prisma);
      let resolution:
        | Awaited<ReturnType<QuestradeProgressiveResolutionService['resolve']>>
        | undefined;
      const resolver = new ResolutionView(
        this.provider,
        async (rows, choices) => {
          if (!this.provider.enabled())
            return new QuestradeInstrumentResolver(this.provider).resolve(
              rows,
              choices
            );
          resolution = await this.progressive.resolve(
            userId,
            input,
            rows,
            choices,
            this.provider
          );
          return resolution.instruments;
        }
      );
      const value = await new QuestradePreviewCoordinator(
        reader,
        resolver
      ).preview(input, userId);
      const response: QuestradePreviewResponse = {
        preview: projectQuestradePreview(value, resolution?.states),
        ...(resolution ? { resolution: resolution.progress } : {})
      };
      if (!value.selection?.selectionComplete) return response;
      const draft = buildQuestradeFinancialDraft(value);
      response.execution = await this.prisma.$transaction(
        async (transaction) => {
          await transaction.$executeRaw`SET TRANSACTION READ ONLY`;
          const account = await transaction.account.findUnique({
            where: { id_userId: { id: draft.accountId, userId } },
            select: {
              currency: true,
              cashState: {
                select: { revision: true, currency: true, openingDate: true }
              }
            }
          });
          const cash = account?.cashState;
          if (
            !account ||
            !cash ||
            account.currency !== draft.currency ||
            cash.currency !== draft.currency ||
            cash.revision !== draft.accountRevision ||
            draft.operations.some(
              (operation) =>
                operation.order.date <
                cash.openingDate.toISOString().slice(0, 10)
            )
          ) {
            throw new ConflictException(
              'Questrade destination changed. Preview again.'
            );
          }
          const selected = value.selection!.instruments.flatMap((item) =>
            item.candidates.filter(
              (candidate) => candidate.key === item.selected
            )
          );
          const profiles = await new QuestradePrismaPreviewReader(
            transaction
          ).profiles(
            userId,
            selected.map((listing) => listing.symbol)
          );
          for (const listing of selected) {
            const old = value.selection!.catalog.find(
              (entry) => entry.key === listing.key
            );
            const current = profiles.find(
              (entry) => entry.symbol === listing.symbol
            );
            if (
              old?.status === 'NEW_PROFILE'
                ? !!current
                : current?.status !== 'VISIBLE' ||
                  !old?.profile ||
                  JSON.stringify(old.profile) !==
                    JSON.stringify(current.profile)
            ) {
              throw new ConflictException(
                'Questrade instrument changed. Preview again.'
              );
            }
          }
          const snapshot = await new QuestradePrismaReconciliationReader(
            transaction
          ).read(userId, draft);
          return projectQuestradeReconciliation(
            reconcileQuestradeDraft(draft, snapshot, brokerOutputFingerprint)
          );
        },
        {
          isolationLevel: 'RepeatableRead',
          timeout: 15_000
        }
      );
      return response;
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException(
        'Questrade preview is temporarily unavailable.'
      );
    }
  }
}
