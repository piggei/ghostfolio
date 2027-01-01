import { ImpersonationStorageService } from '@ghostfolio/client/services/impersonation-storage.service';
import { ScratchpadService } from '@ghostfolio/client/services/scratchpad.service';
import { WebAuthnService } from '@ghostfolio/client/services/web-authn.service';
import { permissions } from '@ghostfolio/common/permissions';
import { DataService } from '@ghostfolio/ui/services';

import { HttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { DeviceDetectorService } from 'ngx-device-detector';
import { firstValueFrom, of, Subject } from 'rxjs';

import { UserService } from './user.service';

describe('UserService session lifecycle', () => {
  let service: UserService;
  let impersonation: ImpersonationStorageService;
  let httpGet: jest.Mock;
  let fetchScratchpad: jest.Mock;
  let putScratchpad: jest.Mock;

  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();

    httpGet = jest.fn().mockReturnValue(
      of({
        id: 'user-a',
        permissions: [permissions.updateScratchpad],
        settings: {}
      })
    );
    fetchScratchpad = jest.fn();
    putScratchpad = jest.fn().mockReturnValue(of(undefined));

    TestBed.configureTestingModule({
      providers: [
        UserService,
        ImpersonationStorageService,
        ScratchpadService,
        { provide: HttpClient, useValue: { get: httpGet } },
        { provide: MatDialog, useValue: { open: jest.fn() } },
        {
          provide: DeviceDetectorService,
          useValue: { deviceInfo: () => ({ deviceType: 'desktop' }) }
        },
        {
          provide: WebAuthnService,
          useValue: { isEnabled: () => false }
        },
        {
          provide: DataService,
          useValue: { fetchScratchpad, putScratchpad }
        }
      ]
    });

    service = TestBed.inject(UserService);
    impersonation = TestBed.inject(ImpersonationStorageService);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it('clears the cached identity and fetches the next user after reset', async () => {
    expect((await firstValueFrom(service.get())).id).toBe('user-a');
    expect((await firstValueFrom(service.get())).id).toBe('user-a');
    expect(httpGet).toHaveBeenCalledTimes(1);

    const states: (string | undefined)[] = [];
    const subscription = service.stateChanged.subscribe((state) => {
      states.push(state?.user?.id);
    });

    try {
      service.reset();

      expect(states.length).toBeGreaterThan(0);
      expect(states[states.length - 1]).toBeUndefined();

      httpGet.mockReturnValue(
        of({ id: 'user-b', permissions: [], settings: {} })
      );
      expect((await firstValueFrom(service.get())).id).toBe('user-b');
      expect(httpGet).toHaveBeenCalledTimes(2);
      expect(httpGet).toHaveBeenLastCalledWith('/api/v1/user');
    } finally {
      subscription.unsubscribe();
    }
  });

  it('clears impersonation and notifies subscribers on logout', async () => {
    await firstValueFrom(service.get());
    impersonation.setId('access-a');
    window.localStorage.setItem('utm_source', 'ios');
    window.localStorage.setItem('session-test', 'private');
    window.sessionStorage.setItem('session-test', 'private');

    const states: (string | undefined)[] = [];
    const stateSubscription = service.stateChanged.subscribe((state) => {
      states.push(state?.user?.id);
    });

    const identities: (string | null)[] = [];
    const subscription = impersonation
      .onChangeHasImpersonation()
      .subscribe((id) => identities.push(id));

    try {
      service.signOut();

      expect(states.length).toBeGreaterThan(0);
      expect(states[states.length - 1]).toBeUndefined();
      expect(impersonation.getId()).toBeNull();
      expect(identities).toEqual(['access-a', null]);
      expect(window.localStorage.getItem('session-test')).toBeNull();
      expect(window.sessionStorage.getItem('session-test')).toBeNull();
      expect(window.localStorage.getItem('utm_source')).toBe('ios');
    } finally {
      subscription.unsubscribe();
      stateSubscription.unsubscribe();
    }
  });

  it('invalidates an in-flight Scratchpad load through the real user store', async () => {
    const scratchpad = TestBed.inject(ScratchpadService);
    const response = new Subject<{ content: string }>();
    fetchScratchpad.mockReturnValue(response.asObservable());

    const received: string[] = [];
    const subscription = scratchpad
      .getContent()
      .subscribe((content) => received.push(content));

    try {
      await firstValueFrom(service.get());
      expect(fetchScratchpad).toHaveBeenCalledTimes(1);

      service.signOut();
      response.next({ content: 'Private note from user-a' });
      response.complete();

      expect(received).toEqual([]);
      expect(scratchpad.isLoaded()).toBe(false);
      scratchpad.setContent('Stale edit');
      scratchpad.save();
      expect(putScratchpad).not.toHaveBeenCalled();
    } finally {
      subscription.unsubscribe();
      response.complete();
    }
  });
});
