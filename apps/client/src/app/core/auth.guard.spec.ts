import { SettingsStorageService } from '@ghostfolio/client/services/settings-storage.service';
import { UserService } from '@ghostfolio/client/services/user/user.service';
import { permissions } from '@ghostfolio/common/permissions';
import { DataService } from '@ghostfolio/ui/services';

import { TestBed } from '@angular/core/testing';
import {
  ActivatedRouteSnapshot,
  Router,
  RouterStateSnapshot
} from '@angular/router';
import { EMPTY, of, throwError } from 'rxjs';

import { AuthGuard } from './auth.guard';

describe('AuthGuard language settings permissions', () => {
  let guard: AuthGuard;
  let getUser: jest.Mock;
  let resetUser: jest.Mock;
  let putUserSetting: jest.Mock;
  let navigate: jest.Mock;
  let originalLanguage: string;

  beforeEach(() => {
    originalLanguage = document.documentElement.lang;
    document.documentElement.lang = 'it';

    getUser = jest.fn();
    resetUser = jest.fn();
    // Complete without emitting so the test never schedules a browser reload.
    putUserSetting = jest.fn().mockReturnValue(EMPTY);
    navigate = jest.fn();

    TestBed.configureTestingModule({
      providers: [
        AuthGuard,
        {
          provide: UserService,
          useValue: { get: getUser, reset: resetUser }
        },
        { provide: DataService, useValue: { putUserSetting } },
        { provide: Router, useValue: { navigate } },
        {
          provide: SettingsStorageService,
          useValue: { setSetting: jest.fn() }
        }
      ]
    });
    guard = TestBed.inject(AuthGuard);
  });

  afterEach(() => {
    document.documentElement.lang = originalLanguage;
    TestBed.resetTestingModule();
  });

  function activate(url = '/account') {
    return guard.canActivate(
      { queryParams: {} } as ActivatedRouteSnapshot,
      { url } as RouterStateSnapshot
    );
  }

  it('does not persist a language change without updateUserSettings permission', async () => {
    getUser.mockReturnValue(
      of({ permissions: [], settings: { language: 'en' } })
    );

    expect(await activate()).toBe(true);
    expect(putUserSetting).not.toHaveBeenCalled();
    expect(resetUser).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('persists a language change when authorized without resetting the store', async () => {
    getUser.mockReturnValue(
      of({
        permissions: [permissions.updateUserSettings],
        settings: { language: 'en' }
      })
    );

    expect(await activate()).toBe(true);
    expect(putUserSetting).toHaveBeenCalledTimes(1);
    expect(putUserSetting).toHaveBeenCalledWith({ language: 'it' });
    expect(resetUser).not.toHaveBeenCalled();
  });

  it('does not write unchanged language settings', async () => {
    getUser.mockReturnValue(
      of({
        permissions: [permissions.updateUserSettings],
        settings: { language: 'it' }
      })
    );

    expect(await activate()).toBe(true);
    expect(putUserSetting).not.toHaveBeenCalled();
  });

  it('does not write settings when authentication fails', async () => {
    getUser.mockReturnValue(throwError(() => new Error('Unauthorized')));

    expect(await activate()).toBe(false);
    expect(putUserSetting).not.toHaveBeenCalled();
    expect(resetUser).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalled();
  });
});
