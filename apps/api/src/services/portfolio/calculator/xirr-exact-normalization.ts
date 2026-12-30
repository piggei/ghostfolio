import { Big } from 'big.js';

interface Decimal {
  coefficient: bigint;
  exponent: number;
}

function parseDecimal(value: Big): Decimal {
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(
    value.toString()
  );

  if (!match) {
    throw new Error('Unsupported decimal');
  }

  const [, sign, integer, fraction = '', exponent = '0'] = match;

  return {
    coefficient: BigInt(sign + integer + fraction),
    exponent: Number(exponent) - fraction.length
  };
}

function divideExact(
  numerator: Decimal,
  denominator: Decimal,
  precision: number,
  rounding: number
): number {
  let n = numerator.coefficient;
  let d = denominator.coefficient;

  if (d === 0n) {
    throw new Error('Division by zero');
  }

  const negative = n < 0n !== d < 0n;

  if (n < 0n) n = -n;
  if (d < 0n) d = -d;

  const shift = numerator.exponent - denominator.exponent + precision;

  if (shift >= 0) {
    n *= 10n ** BigInt(shift);
  } else {
    d *= 10n ** BigInt(-shift);
  }

  let quotient = n / d;
  const remainder = n % d;
  const twice = remainder * 2n;

  const roundUp =
    remainder !== 0n &&
    (rounding === 3 ||
      (rounding === 1 && twice >= d) ||
      (rounding === 2 && (twice > d || (twice === d && quotient % 2n !== 0n))));

  if (roundUp) {
    quotient++;
  }

  return Number(`${negative ? '-' : ''}${quotient}e-${precision}`);
}

/**
 * Accelerates ordinary decimal normalization while
 * preserving the original Big division semantics.
 *
 * Unsupported configurations use the reference path.
 */
export function prepareXirrNormalization(scale: Big): (value: Big) => number {
  const fallback = (value: Big) => value.div(scale).toNumber();

  const precision = Big.DP;
  const rounding = Big.RM;

  if (
    Big.strict ||
    scale.constructor !== Big ||
    !Number.isInteger(precision) ||
    precision < 0 ||
    precision > 40 ||
    ![0, 1, 2, 3].includes(rounding) ||
    scale.eq(0)
  ) {
    return fallback;
  }

  let denominator: Decimal;

  try {
    denominator = parseDecimal(scale);

    if (
      denominator.coefficient.toString().length > 128 ||
      Math.abs(denominator.exponent) > 128
    ) {
      return fallback;
    }
  } catch {
    return fallback;
  }

  return (value: Big): number => {
    if (
      Big.strict ||
      Big.DP !== precision ||
      Big.RM !== rounding ||
      value.constructor !== Big ||
      value.eq(0)
    ) {
      return fallback(value);
    }

    try {
      const numerator = parseDecimal(value);

      const shift = numerator.exponent - denominator.exponent + precision;

      if (
        numerator.coefficient.toString().length > 128 ||
        Math.abs(numerator.exponent) > 128 ||
        Math.abs(shift) > 256
      ) {
        return fallback(value);
      }

      return divideExact(numerator, denominator, precision, rounding);
    } catch {
      return fallback(value);
    }
  };
}

export function normalizeXirrValue(value: Big, scale: Big): number {
  return prepareXirrNormalization(scale)(value);
}
