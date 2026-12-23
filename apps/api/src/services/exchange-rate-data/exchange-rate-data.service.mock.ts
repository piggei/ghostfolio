import { addDays, format, isAfter, parseISO, startOfDay } from 'date-fns';

import { ExchangeRateDataService } from './exchange-rate-data.service';

// Synthetic step series: preserve observations and never borrow future rates.
export function completeSyntheticFxSeries(
  observations: Record<string, number>,
  startDate: Date,
  endDate: Date
): Record<string, number> {
  const result = { ...observations };
  if (!startDate) {
    return result;
  }
  const dates = Object.keys(observations).sort();
  if (!dates.length) {
    return result;
  }

  const first = parseISO(dates[0]);
  let date = isAfter(startDate, first) ? startOfDay(startDate) : first;
  let index = 0;
  let rate: number | undefined;

  for (; !isAfter(date, endDate); date = addDays(date, 1)) {
    const key = format(date, 'yyyy-MM-dd');
    while (index < dates.length && dates[index] <= key) {
      rate = observations[dates[index++]];
    }
    if (
      rate !== undefined &&
      !Object.prototype.hasOwnProperty.call(result, key)
    ) {
      result[key] = rate;
    }
  }
  return result;
}

export const DenseExchangeRateDataServiceMock: Partial<ExchangeRateDataService> =
  {
    getExchangeRatesByCurrency: ({
      targetCurrency,
      startDate,
      endDate = new Date()
    }) => {
      const complete = (series: Record<string, Record<string, number>>) =>
        Object.fromEntries(
          Object.entries(series).map(([pair, observations]) => [
            pair,
            completeSyntheticFxSeries(observations, startDate, endDate)
          ])
        );
      if (targetCurrency === 'CHF') {
        return Promise.resolve(
          complete({
            CHFCHF: {
              '2015-01-01': 1,
              '2017-12-31': 1,
              '2018-01-01': 1,
              '2023-01-03': 1,
              '2023-07-10': 1
            },
            USDCHF: {
              '2015-01-01': 0.9941099999999999,
              '2017-12-31': 0.9787,
              '2018-01-01': 0.97373,
              '2023-01-03': 0.9238,
              '2023-07-10': 0.8854,
              '2023-12-31': 0.85,
              '2024-01-01': 0.86,
              '2024-12-31': 0.9,
              '2025-01-01': 0.91
            }
          })
        );
      } else if (targetCurrency === 'EUR') {
        return Promise.resolve(
          complete({
            EUREUR: {
              '2021-12-12': 1
            },
            USDEUR: {
              '2021-12-12': 0.8855
            }
          })
        );
      } else if (targetCurrency === 'USD') {
        return Promise.resolve(
          complete({
            USDUSD: {
              '2018-01-01': 1,
              '2021-11-16': 1,
              '2021-12-12': 1,
              '2023-07-10': 1
            }
          })
        );
      }

      return Promise.resolve({});
    }
  };

export const ExchangeRateDataServiceMock: Partial<ExchangeRateDataService> = {
  getExchangeRatesByCurrency: ({ targetCurrency }) => {
    if (targetCurrency === 'CHF') {
      return Promise.resolve({
        CHFCHF: {
          '2015-01-01': 1,
          '2017-12-31': 1,
          '2018-01-01': 1,
          '2023-01-03': 1,
          '2023-07-10': 1
        },
        USDCHF: {
          '2015-01-01': 0.9941099999999999,
          '2017-12-31': 0.9787,
          '2018-01-01': 0.97373,
          '2023-01-03': 0.9238,
          '2023-07-10': 0.8854,
          '2023-12-31': 0.85,
          '2024-01-01': 0.86,
          '2024-12-31': 0.9,
          '2025-01-01': 0.91
        }
      });
    } else if (targetCurrency === 'EUR') {
      return Promise.resolve({
        EUREUR: {
          '2021-12-12': 1
        },
        USDEUR: {
          '2021-12-12': 0.8855
        }
      });
    } else if (targetCurrency === 'USD') {
      return Promise.resolve({
        USDUSD: {
          '2018-01-01': 1,
          '2021-11-16': 1,
          '2021-12-12': 1,
          '2023-07-10': 1
        }
      });
    }

    return Promise.resolve({});
  }
};
