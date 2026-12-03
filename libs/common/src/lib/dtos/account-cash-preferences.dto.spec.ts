import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import 'reflect-metadata';

import { CreateAccountDto } from './create-account.dto';
import { UpdateAccountDto } from './update-account.dto';

describe.each([CreateAccountDto, UpdateAccountDto])(
  'Account cash preference validation (%p)',
  (dto) => {
    const account = {
      id: 'synthetic',
      name: 'Synthetic account',
      currency: 'USD',
      platformId: null
    };
    it('accepts explicit false flags and leaves legacy requests valid', async () => {
      expect(await validate(plainToInstance(dto, account))).toHaveLength(0);
      expect(
        await validate(
          plainToInstance(dto, {
            ...account,
            cashPreferences: {
              expectedRevision: 0,
              defaultUpdateCash: false,
              includeCashInPortfolio: false
            }
          })
        )
      ).toHaveLength(0);
    });
    it.each([
      { expectedRevision: 0, defaultUpdateCash: 'false' },
      { expectedRevision: 0, includeCashInPortfolio: 0 },
      { expectedRevision: 0, defaultUpdateCash: null },
      { expectedRevision: -1, defaultUpdateCash: true },
      { expectedRevision: 1.5, defaultUpdateCash: true },
      { defaultUpdateCash: true },
      []
    ])(
      'rejects malformed or unversioned preference payloads (%p)',
      async (cashPreferences) => {
        expect(
          (
            await validate(
              plainToInstance(dto, { ...account, cashPreferences })
            )
          ).some((error) => error.property === 'cashPreferences')
        ).toBe(true);
      }
    );
  }
);
