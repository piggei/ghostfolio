import { BrokerImportDto } from '@ghostfolio/api/services/import/broker/broker-import.dto';
import { permissions } from '@ghostfolio/common/permissions';

import { BrokerImportController } from './broker-import.controller';

jest.mock(
  '@ghostfolio/api/services/import/broker/broker-import.service',
  () => ({ BrokerImportService: class BrokerImportService {} })
);

describe('Broker import authorization', () => {
  const input = {
    format: 'DIRECTA',
    csv: 'synthetic',
    accountId: 'account',
    useOperationDate: true
  } as BrokerImportDto;
  function fixture(
    ng = true,
    impersonated = false,
    restricted = false,
    allowUpdate = true
  ) {
    const run = jest.fn();
    const controller = new BrokerImportController(
      { run } as never,
      { get: () => ng } as never,
      {
        user: {
          id: 'owner',
          permissions: [
            permissions.createActivity,
            ...(allowUpdate ? [permissions.updateAccount] : [])
          ],
          settings: { settings: { isRestrictedView: restricted } }
        },
        impersonation: { isActive: impersonated }
      } as never
    );
    return { controller, run };
  }
  it.each([
    [false, false, false, true],
    [true, true, false, true],
    [true, false, true, true],
    [true, false, false, false]
  ])(
    'blocks unauthorized imports (%s,%s,%s,%s)',
    (ng, impersonated, restricted, allowUpdate) => {
      const { controller, run } = fixture(
        ng,
        impersonated,
        restricted,
        allowUpdate
      );
      expect(() => controller.preview(input)).toThrow();
      expect(() => controller.import(input)).toThrow();
      expect(run).not.toHaveBeenCalled();
    }
  );
  it('binds preview and commit to the authenticated owner', () => {
    const { controller, run } = fixture();
    controller.preview(input);
    controller.import(input);
    expect(run.mock.calls).toEqual([
      [input, 'owner', true],
      [input, 'owner', false]
    ]);
  });
  it('accepts IBKR preview but rejects execution independently of the UI and service', () => {
    const { controller, run } = fixture();
    const ibkr = { ...input, format: 'IBKR_ACTIVITY_FLEX' } as BrokerImportDto;
    controller.preview(ibkr);
    expect(run.mock.calls).toEqual([[ibkr, 'owner', true]]);
    expect(() => controller.import(ibkr)).toThrow('preview-only');
    expect(run).toHaveBeenCalledTimes(1);
  });
});
