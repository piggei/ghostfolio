export type MwrFxCertificationStatus =
  'VERIFIED' | 'CROSS_CURRENCY' | 'UNVERIFIED';

export interface MwrFxCertificationDay {
  date: string;
  status: MwrFxCertificationStatus;
}

export interface MwrFxCertificationInput {
  date: string;
  classificationVerified: boolean;
  hasForeignCurrency: boolean;
  hasInternalCurrencyConversion: boolean;
  hasUnverifiedSettlement: boolean;
}

/**
 * Certifies the supported constant-currency convention.
 *
 * A zero net FX adjustment is not evidence that no
 * internal currency conversion occurred.
 */
export function certifyMwrFxDay({
  classificationVerified,
  hasInternalCurrencyConversion,
  hasUnverifiedSettlement
}: MwrFxCertificationInput): MwrFxCertificationStatus {
  if (!classificationVerified) {
    return 'UNVERIFIED';
  }

  if (hasInternalCurrencyConversion) {
    return 'CROSS_CURRENCY';
  }

  if (hasUnverifiedSettlement) {
    return 'UNVERIFIED';
  }

  return 'VERIFIED';
}

/**
 * A cumulative return remains uncertified after an
 * unsupported event within its measurement interval.
 */
export function buildCumulativeFxCertification(
  days: readonly MwrFxCertificationInput[]
): MwrFxCertificationDay[] {
  let cumulative: MwrFxCertificationStatus = 'VERIFIED';

  return days.map((day) => {
    const status = certifyMwrFxDay(day);

    if (status === 'UNVERIFIED') {
      cumulative = 'UNVERIFIED';
    } else if (status === 'CROSS_CURRENCY' && cumulative === 'VERIFIED') {
      cumulative = 'CROSS_CURRENCY';
    }

    return {
      date: day.date,
      status: cumulative
    };
  });
}
