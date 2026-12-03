import { IsBoolean, IsInt, Max, Min, ValidateIf } from 'class-validator';

/** Optional account-form changes use the same optimistic revision as the cash journal. */
export class AccountCashPreferencesDto {
  @IsInt()
  @Min(0)
  @Max(2147483647)
  expectedRevision: number;

  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  defaultUpdateCash?: boolean;

  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  includeCashInPortfolio?: boolean;
}
