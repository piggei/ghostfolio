import { BrokerImportInput } from '@ghostfolio/common/interfaces/broker-import.interface';

import {
  IsBoolean,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  Matches
} from 'class-validator';

export class BrokerImportDto implements BrokerImportInput {
  @IsIn(['DIRECTA']) format: 'DIRECTA';
  @IsString() @MaxLength(128) accountId: string;
  @IsString() @MaxLength(2000000) csv: string;
  @IsObject() @IsOptional() symbols?: Record<string, string>;
  @IsObject() @IsOptional() links?: Record<string, string>;
  @IsBoolean() useOperationDate: boolean;
  @IsOptional() @IsBoolean() confirmNegativeBalance?: boolean;
  @IsOptional() @Matches(/^[a-f0-9]{64}$/) digest?: string;
}
