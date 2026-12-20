import type { QuestradePreviewRequest } from '@ghostfolio/common/interfaces/questrade-preview.interface';

import { BadRequestException } from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
  Validate,
  ValidateIf,
  ValidateNested,
  ValidatorConstraint,
  type ValidatorConstraintInterface
} from 'class-validator';

const HASH = /^[a-f0-9]{64}$/;
const present = (_object: unknown, value: unknown) => value !== undefined;
@ValidatorConstraint({ name: 'questradeCsv', async: false })
export class QuestradeCsvValidator implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return (
      typeof value === 'string' &&
      value.trim().length > 0 &&
      Buffer.byteLength(value, 'utf8') <= 2_000_000 &&
      Buffer.from(value, 'utf8').toString('utf8') === value
    );
  }
  defaultMessage() {
    return 'csv must be valid UTF-8 and at most 2000000 bytes';
  }
}
@ValidatorConstraint({ name: 'questradeChoices', async: false })
export class QuestradeChoicesValidator implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (!isPlain(value)) return false;
    return (
      Object.keys(value).length <= 5000 &&
      Reflect.ownKeys(value).every(
        (key) =>
          typeof key === 'string' &&
          HASH.test(key) &&
          typeof Object.getOwnPropertyDescriptor(value, key)?.value ===
            'string' &&
          HASH.test(
            Object.getOwnPropertyDescriptor(value, key)?.value as string
          )
      )
    );
  }
  defaultMessage() {
    return 'symbols must contain at most 5000 instrument/listing keys';
  }
}
function isPlain(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  );
}
export class QuestradeResolutionDto {
  @ValidateIf(present) @IsUUID('4') token?: string;
  @ValidateIf(present) @IsIn(['NEXT', 'RETRY']) action?: 'NEXT' | 'RETRY';
}
export class QuestradePreviewDto implements QuestradePreviewRequest {
  @IsString()
  @MinLength(1)
  @MaxLength(2_000_000)
  @Validate(QuestradeCsvValidator)
  csv: string;
  @ValidateIf(present) @IsString() @Matches(HASH) groupKey?: string;
  @ValidateIf(present) @IsUUID() accountId?: string;
  @ValidateIf(present) @Validate(QuestradeChoicesValidator) symbols?: Record<
    string,
    string
  >;
  @ValidateIf(present)
  @IsArray()
  @ArrayMaxSize(5000)
  @ArrayUnique()
  @IsString({ each: true })
  @Matches(HASH, { each: true })
  excluded?: string[];
  @ValidateIf(present) @IsBoolean() useOperationDate?: boolean;
  @ValidateIf(present)
  @ValidateNested()
  @Type(() => QuestradeResolutionDto)
  resolution?: QuestradeResolutionDto;
}
/** Inspect the original JSON body too: class-transformer deliberately ignores
 * special keys, which must be rejected rather than silently accepted here. */
export function assertQuestradeRawInput(value: unknown): void {
  const allowed = new Set([
    'csv',
    'groupKey',
    'accountId',
    'symbols',
    'excluded',
    'useOperationDate',
    'resolution'
  ]);
  const fail = (): never => {
    throw new BadRequestException('Invalid Questrade preview request.');
  };
  if (!isPlain(value)) fail();
  const body = value as Record<string, unknown>;
  if (
    Reflect.ownKeys(body).some(
      (key) => typeof key !== 'string' || !allowed.has(key)
    )
  )
    fail();
  for (const [key, descriptor] of Object.entries(
    Object.getOwnPropertyDescriptors(body)
  )) {
    if (descriptor.get || descriptor.set) fail();
    if (descriptor.value === null) fail();
    if (
      key === 'symbols' &&
      !new QuestradeChoicesValidator().validate(descriptor.value)
    )
      fail();
    if (key === 'resolution') {
      if (!isPlain(descriptor.value)) fail();
      if (
        Reflect.ownKeys(descriptor.value).some(
          (k) => typeof k !== 'string' || !['token', 'action'].includes(k)
        )
      )
        fail();
      if (
        Object.values(Object.getOwnPropertyDescriptors(descriptor.value)).some(
          (d) =>
            typeof d.get === 'function' ||
            typeof d.set === 'function' ||
            d.value === null
        )
      )
        fail();
    }
  }
  const hasSymbols =
    isPlain(body.symbols) && Object.keys(body.symbols).length > 0;
  const hasExcluded = Array.isArray(body.excluded) && body.excluded.length > 0;
  if (
    (!body.groupKey &&
      (body.accountId || hasSymbols || hasExcluded || body.resolution)) ||
    (!body.accountId && (hasSymbols || body.resolution))
  )
    fail();
}

export class QuestradeExecuteDto extends QuestradePreviewDto {
  @IsString() @Matches(HASH) digest: string;
  @IsBoolean() confirmNegativeBalance: boolean;
}
export function assertQuestradeExecuteRawInput(value: unknown): void {
  if (!isPlain(value))
    throw new BadRequestException('Invalid Questrade execution request.');
  const { digest, confirmNegativeBalance, ...preview } = value;
  if (
    typeof digest !== 'string' ||
    !HASH.test(digest) ||
    typeof confirmNegativeBalance !== 'boolean'
  )
    throw new BadRequestException('Invalid Questrade confirmation.');
  assertQuestradeRawInput(preview);
}
