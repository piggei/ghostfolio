import { of } from 'rxjs';

import { GfUserAccountSettingsComponent } from '../user-account-settings/user-account-settings.component';
import { GfBrokerImportDialogComponent } from './broker-import-dialog.component';
import { QuestradePreviewState } from './questrade-preview-state';
import type { QuestradeView } from './questrade-preview-state';

jest.mock('@ghostfolio/client/services/user/user.service', () => ({
  UserService: class {}
}));
jest.mock('@ghostfolio/ui/services', () => ({ DataService: class {} }));

describe('Questrade guarded menu route and original row pagination', () => {
  function subject() {
    const value = Object.create(
      GfUserAccountSettingsComponent.prototype
    ) as GfUserAccountSettingsComponent;
    const open = jest.fn().mockReturnValue({
      afterClosed: () => of(undefined)
    });
    Object.defineProperties(value, {
      isGhostfolioNg: { value: true, configurable: true },
      hasImpersonationId: { value: false, configurable: true },
      user: {
        value: {
          permissions: ['createActivity', 'updateAccount'],
          settings: { isRestrictedView: false, locale: 'it' }
        },
        configurable: true
      },
      destroyRef: {
        value: { onDestroy: () => () => undefined }
      },
      restoreDialog: { value: { open } }
    });
    return { value, open };
  }
  it('opens the actual existing broker dialog with the dedicated format', () => {
    const { value, open } = subject();
    value['onImportBroker']('QUESTRADE_ACCOUNT_ACTIVITY');
    expect(open).toHaveBeenCalledWith(
      GfBrokerImportDialogComponent,
      expect.objectContaining({
        data: { format: 'QUESTRADE_ACCOUNT_ACTIVITY', locale: 'it' },
        disableClose: true,
        maxWidth: '96vw'
      })
    );
  });
  it.each(['NG', 'impersonation', 'restricted', 'permission'])(
    'does not open for %s',
    (mode) => {
      const { value, open } = subject();
      if (mode === 'NG')
        Object.defineProperty(value, 'isGhostfolioNg', { value: false });
      if (mode === 'impersonation')
        Object.defineProperty(value, 'hasImpersonationId', { value: true });
      if (mode === 'restricted')
        Object.defineProperty(value, 'user', {
          value: {
            permissions: ['createActivity', 'updateAccount'],
            settings: { isRestrictedView: true }
          }
        });
      if (mode === 'permission')
        Object.defineProperty(value, 'user', {
          value: { permissions: ['createActivity'], settings: {} }
        });
      value['onImportBroker']('QUESTRADE_ACCOUNT_ACTIVITY');
      expect(open).not.toHaveBeenCalled();
    }
  );
  it('pages every source row without dropping or recalculating it', () => {
    const state = new QuestradePreviewState();
    const rows: QuestradeView['report']['rows'] = Array.from(
      { length: 201 },
      (_, i) => ({
        line: i + 2,
        groupKey: null,
        rowHash: null,
        sourceValues: {},
        operationDate: null,
        valueDate: null,
        kind: 'UNSUPPORTED',
        status: 'UNSUPPORTED',
        diagnosticCodes: [],
        quantity: null,
        price: null,
        fee: null,
        gross: null,
        net: null
      })
    );
    state.response = {
      preview: {
        format: 'QUESTRADE_ACCOUNT_ACTIVITY',
        executionAllowed: false,
        groups: [],
        report: { rows },
        unassignedLines: [],
        selection: null
      }
    };
    expect(state.pageCount()).toBe(3);
    const visited: QuestradeView['report']['rows'] = [];
    for (let page = 0; page < 3; page++) {
      state.setPage(page);
      visited.push(...state.visibleRows());
    }
    expect(visited).toEqual(rows);
    expect(state.visibleRows()[0].net).toBeNull();
    state.setPage(999);
    expect(state.page).toBe(2);
  });
});
