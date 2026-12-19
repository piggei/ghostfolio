import type { SplitWriteBasis } from '@ghostfolio/api/services/market-data/market-data.service';
import { AssetProfileIdentifier } from '@ghostfolio/common/interfaces';

export interface DataGatheringItem extends AssetProfileIdentifier {
  writeFence?: SplitWriteBasis[];
  expectedProfileId?: string;
  date?: Date;
  force?: boolean;
  splitAdjustment?: { generation: string; symbolProfileId: string };
}
