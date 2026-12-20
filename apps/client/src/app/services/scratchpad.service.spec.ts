import { UserService } from '@ghostfolio/client/services/user/user.service';
import { permissions } from '@ghostfolio/common/permissions';
import { DataService } from '@ghostfolio/ui/services';

import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { BehaviorSubject, of, Subject } from 'rxjs';

import { ScratchpadService } from './scratchpad.service';

interface IdentityState {
  user?: { id: string; permissions: string[] };
}

interface ScratchpadResponse {
  content: string;
}

describe('Scratchpad session isolation', () => {
  let identity: BehaviorSubject<IdentityState>;
  let fetchScratchpad: jest.Mock;
  let putScratchpad: jest.Mock;
  let service: ScratchpadService;

  beforeEach(() => {
    identity = new BehaviorSubject<IdentityState>({
      user: { id: 'user-a', permissions: [permissions.updateScratchpad] }
    });

    fetchScratchpad = jest.fn();
    putScratchpad = jest.fn().mockReturnValue(of(undefined));

    TestBed.configureTestingModule({
      providers: [
        ScratchpadService,
        {
          provide: UserService,
          useValue: { stateChanged: identity.asObservable() }
        },
        {
          provide: DataService,
          useValue: { fetchScratchpad, putScratchpad }
        }
      ]
    });

    service = TestBed.inject(ScratchpadService);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    identity.complete();
    jest.restoreAllMocks();
  });

  it('loads content belonging to the current identity', () => {
    fetchScratchpad.mockReturnValue(of({ content: 'Note A' }));

    const received: string[] = [];
    const subscription = service.getContent().subscribe((content) => {
      received.push(content);
    });

    expect(received).toEqual(['Note A']);
    expect(service.isLoaded()).toBe(true);
    expect(service.hasLoadError()).toBe(false);

    subscription.unsubscribe();
  });

  it('ignores a pending response after logout', () => {
    const response = new Subject<ScratchpadResponse>();

    fetchScratchpad.mockReturnValue(response.asObservable());

    const received: string[] = [];
    const subscription = service.getContent().subscribe((content) => {
      received.push(content);
    });

    identity.next({ user: undefined });

    response.next({ content: 'Private note A' });
    response.complete();

    expect(received).not.toContain('Private note A');
    expect(service.isLoaded()).toBe(false);
    expect(putScratchpad).not.toHaveBeenCalled();

    subscription.unsubscribe();
  });

  it('ignores a pending response belonging to a previous user', () => {
    const responseA = new Subject<ScratchpadResponse>();
    const responseB = new Subject<ScratchpadResponse>();

    fetchScratchpad
      .mockReturnValueOnce(responseA.asObservable())
      .mockReturnValue(responseB.asObservable());

    const received: string[] = [];
    const subscription = service.getContent().subscribe((content) => {
      received.push(content);
    });

    identity.next({
      user: { id: 'user-b', permissions: [permissions.updateScratchpad] }
    });

    responseA.next({ content: 'Private note A' });
    responseA.complete();

    expect(received).not.toContain('Private note A');

    responseB.next({ content: 'Private note B' });
    responseB.complete();

    expect(received).toEqual(['Private note B']);
    expect(service.isLoaded()).toBe(true);
    expect(fetchScratchpad).toHaveBeenCalledTimes(2);

    subscription.unsubscribe();
  });

  it('ignores a late error after logout', () => {
    const response = new Subject<ScratchpadResponse>();

    fetchScratchpad.mockReturnValue(response.asObservable());

    const subscription = service.getContent().subscribe();

    identity.next({ user: undefined });

    response.error(new Error('Previous session HTTP error'));

    expect(service.hasLoadError()).toBe(false);
    expect(service.isLoaded()).toBe(false);

    subscription.unsubscribe();
  });

  it('does not load private content without an authenticated user', () => {
    identity.next({ user: undefined });

    fetchScratchpad.mockReturnValue(of({ content: 'Unexpected note' }));

    const subscription = service.getContent().subscribe();

    expect(fetchScratchpad).not.toHaveBeenCalled();
    expect(service.isLoaded()).toBe(false);

    subscription.unsubscribe();
  });

  it('preserves the current session on repeated identity notifications', () => {
    fetchScratchpad.mockReturnValue(of({ content: 'Note A' }));

    const subscription = service.getContent().subscribe();

    expect(service.isLoaded()).toBe(true);

    identity.next({
      user: { id: 'user-a', permissions: [permissions.updateScratchpad] }
    });

    expect(service.isLoaded()).toBe(true);
    expect(fetchScratchpad).toHaveBeenCalledTimes(1);

    subscription.unsubscribe();
  });

  it('isolates successive sessions of the same user', () => {
    const firstA = new Subject<ScratchpadResponse>();
    const responseB = new Subject<ScratchpadResponse>();
    const secondA = new Subject<ScratchpadResponse>();

    fetchScratchpad
      .mockReturnValueOnce(firstA.asObservable())
      .mockReturnValueOnce(responseB.asObservable())
      .mockReturnValueOnce(secondA.asObservable());

    const received: string[] = [];
    const subscription = service.getContent().subscribe((content) => {
      received.push(content);
    });

    identity.next({
      user: { id: 'user-b', permissions: [permissions.updateScratchpad] }
    });
    identity.next({
      user: { id: 'user-a', permissions: [permissions.updateScratchpad] }
    });

    firstA.next({ content: 'Obsolete A' });
    responseB.next({ content: 'Obsolete B' });

    expect(received).toEqual([]);
    expect(service.isLoaded()).toBe(false);

    secondA.next({ content: 'Current A' });

    expect(received).toEqual(['Current A']);
    expect(service.isLoaded()).toBe(true);
    expect(fetchScratchpad).toHaveBeenCalledTimes(3);

    subscription.unsubscribe();
  });

  it('cancels a debounced edit when the identity changes', fakeAsync(() => {
    fetchScratchpad
      .mockReturnValueOnce(of({ content: 'Note A' }))
      .mockReturnValueOnce(of({ content: 'Note B' }));

    const subscription = service.getContent().subscribe();

    service.setContent('Unsaved private A');

    identity.next({
      user: { id: 'user-b', permissions: [permissions.updateScratchpad] }
    });

    tick(1500);

    expect(putScratchpad).not.toHaveBeenCalled();
    expect(service.isLoaded()).toBe(true);

    subscription.unsubscribe();
  }));

  it('rejects edits and saves after logout', fakeAsync(() => {
    fetchScratchpad.mockReturnValue(of({ content: 'Note A' }));

    const subscription = service.getContent().subscribe();

    identity.next({ user: undefined });

    service.setContent('Obsolete component content');
    service.save();

    tick(1500);

    expect(putScratchpad).not.toHaveBeenCalled();
    expect(service.isLoaded()).toBe(false);

    subscription.unsubscribe();
  }));

  it('preserves ordinary debounced saving', fakeAsync(() => {
    fetchScratchpad.mockReturnValue(of({ content: 'Note A' }));

    const subscription = service.getContent().subscribe();

    service.setContent('Updated A');

    tick(999);

    expect(putScratchpad).not.toHaveBeenCalled();

    tick(1);

    expect(putScratchpad).toHaveBeenCalledTimes(1);
    expect(putScratchpad).toHaveBeenCalledWith(
      { content: 'Updated A' },
      { keepalive: false }
    );

    subscription.unsubscribe();
  }));

  it('ignores a pending save error after changing identity', fakeAsync(() => {
    const pendingSave = new Subject<void>();

    fetchScratchpad
      .mockReturnValueOnce(of({ content: 'Note A' }))
      .mockReturnValueOnce(of({ content: 'Note B' }));

    putScratchpad
      .mockReturnValueOnce(pendingSave.asObservable())
      .mockReturnValue(of(undefined));

    const received: string[] = [];
    const subscription = service.getContent().subscribe((content) => {
      received.push(content);
    });

    service.setContent('Updated A');
    tick(1000);

    expect(putScratchpad).toHaveBeenCalledTimes(1);

    identity.next({
      user: { id: 'user-b', permissions: [permissions.updateScratchpad] }
    });

    pendingSave.error(new Error('Obsolete save failure'));

    expect(service.hasSaveError()).toBe(false);
    expect(service.isLoaded()).toBe(true);
    expect(received).toEqual(['Note A', 'Note B']);

    service.setContent('Updated B');
    tick(1000);

    expect(putScratchpad).toHaveBeenCalledTimes(2);
    expect(putScratchpad).toHaveBeenLastCalledWith(
      { content: 'Updated B' },
      { keepalive: false }
    );

    subscription.unsubscribe();
  }));

  it('notifies consumers before loading the next identity', () => {
    fetchScratchpad
      .mockReturnValueOnce(of({ content: 'Note A' }))
      .mockReturnValueOnce(of({ content: 'Note B' }));

    const events: string[] = [];

    const resetSubscription = service.sessionReset.subscribe(() => {
      expect(service.isLoaded()).toBe(false);
      events.push('reset');
    });

    const contentSubscription = service.getContent().subscribe((content) => {
      events.push(content);
    });

    identity.next({
      user: { id: 'user-b', permissions: [permissions.updateScratchpad] }
    });

    expect(events).toEqual(['Note A', 'reset', 'Note B']);

    identity.next({ user: undefined });

    expect(events).toEqual(['Note A', 'reset', 'Note B', 'reset']);
    expect(service.isLoaded()).toBe(false);

    resetSubscription.unsubscribe();
    contentSubscription.unsubscribe();
  });

  it('refreshes only the current identity when returning online', () => {
    jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');

    fetchScratchpad
      .mockReturnValueOnce(of({ content: 'Note A' }))
      .mockReturnValueOnce(of({ content: 'Note B' }))
      .mockReturnValueOnce(of({ content: 'Refreshed B' }));

    const received: string[] = [];

    const subscription = service.getContent().subscribe((content) => {
      received.push(content);
    });

    identity.next({
      user: { id: 'user-b', permissions: [permissions.updateScratchpad] }
    });

    window.dispatchEvent(new Event('online'));

    expect(received).toEqual(['Note A', 'Note B', 'Refreshed B']);

    identity.next({ user: undefined });

    window.dispatchEvent(new Event('online'));

    expect(fetchScratchpad).toHaveBeenCalledTimes(3);
    expect(service.isLoaded()).toBe(false);

    subscription.unsubscribe();
  });

  it('preserves keepalive saving only for the current identity', fakeAsync(() => {
    jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');

    fetchScratchpad.mockReturnValue(of({ content: 'Note A' }));

    const subscription = service.getContent().subscribe();

    service.setContent('Updated A');

    document.dispatchEvent(new Event('visibilitychange'));

    expect(putScratchpad).toHaveBeenCalledTimes(1);
    expect(putScratchpad).toHaveBeenCalledWith(
      { content: 'Updated A' },
      { keepalive: true }
    );

    identity.next({ user: undefined });

    document.dispatchEvent(new Event('visibilitychange'));

    tick(1500);

    expect(putScratchpad).toHaveBeenCalledTimes(1);

    subscription.unsubscribe();
  }));

  it('isolates concurrent keepalive saving across identity changes', fakeAsync(() => {
    const pendingSave = new Subject<void>();
    const pendingKeepalive = new Subject<void>();

    jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');

    fetchScratchpad
      .mockReturnValueOnce(of({ content: 'Note A' }))
      .mockReturnValueOnce(of({ content: 'Note B' }));

    putScratchpad
      .mockReturnValueOnce(pendingSave.asObservable())
      .mockReturnValueOnce(pendingKeepalive.asObservable())
      .mockReturnValue(of(undefined));

    const received: string[] = [];
    const subscription = service.getContent().subscribe((content) => {
      received.push(content);
    });

    service.setContent('First A');
    tick(1000);

    expect(putScratchpad).toHaveBeenCalledTimes(1);

    service.setContent('Latest A');

    document.dispatchEvent(new Event('visibilitychange'));

    expect(putScratchpad).toHaveBeenCalledTimes(2);
    expect(putScratchpad).toHaveBeenLastCalledWith(
      { content: 'Latest A' },
      { keepalive: true }
    );

    identity.next({
      user: { id: 'user-b', permissions: [permissions.updateScratchpad] }
    });

    pendingSave.next(undefined);
    pendingSave.complete();

    pendingKeepalive.error(new Error('Previous session keepalive failure'));

    expect(service.hasSaveError()).toBe(false);
    expect(service.isLoaded()).toBe(true);
    expect(received).toEqual(['Note A', 'Note B']);

    service.setContent('Updated B');
    tick(1000);

    expect(putScratchpad).toHaveBeenCalledTimes(3);
    expect(putScratchpad).toHaveBeenLastCalledWith(
      { content: 'Updated B' },
      { keepalive: false }
    );

    subscription.unsubscribe();
  }));

  it('rejects edits and saves for an initially read-only user', fakeAsync(() => {
    identity.next({
      user: { id: 'user-a', permissions: [] }
    });

    fetchScratchpad.mockReturnValue(of({ content: 'Saved A' }));

    const subscription = service.getContent().subscribe();

    service.setContent('Forbidden edit');
    service.save();

    tick(1500);

    expect(putScratchpad).not.toHaveBeenCalled();
    expect(service.isLoaded()).toBe(true);

    subscription.unsubscribe();
  }));

  it('discards revoked edits without replaying them after permission restoration', fakeAsync(() => {
    fetchScratchpad.mockReturnValue(of({ content: 'Saved A' }));

    const received: string[] = [];
    const subscription = service.getContent().subscribe((content) => {
      received.push(content);
    });

    service.setContent('Discarded edit');

    identity.next({
      user: { id: 'user-a', permissions: [] }
    });

    jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));

    service.save();
    tick(1500);

    expect(putScratchpad).not.toHaveBeenCalled();
    expect(received.at(-1)).toBe('Saved A');

    identity.next({
      user: {
        id: 'user-a',
        permissions: [permissions.updateScratchpad]
      }
    });

    service.save();
    tick(1500);

    expect(putScratchpad).not.toHaveBeenCalled();

    service.setContent('Authorized new edit');
    tick(1000);

    expect(putScratchpad).toHaveBeenCalledTimes(1);
    expect(putScratchpad).toHaveBeenLastCalledWith(
      { content: 'Authorized new edit' },
      { keepalive: false }
    );

    subscription.unsubscribe();
  }));

  it('ignores a pending write failure after permission revocation', fakeAsync(() => {
    const pending = new Subject<void>();

    fetchScratchpad.mockReturnValue(of({ content: 'Saved A' }));
    putScratchpad.mockReturnValue(pending.asObservable());

    const subscription = service.getContent().subscribe();

    service.setContent('Pending A');
    tick(1000);

    expect(putScratchpad).toHaveBeenCalledTimes(1);

    identity.next({
      user: { id: 'user-a', permissions: [] }
    });

    pending.error(new Error('Obsolete write error'));

    expect(service.hasSaveError()).toBe(false);
    expect(service.isLoaded()).toBe(true);

    service.save();
    tick(1500);

    expect(putScratchpad).toHaveBeenCalledTimes(1);

    subscription.unsubscribe();
  }));

  it('waits for authoritative content after rapid permission restoration', fakeAsync(() => {
    const refresh = new Subject<ScratchpadResponse>();

    fetchScratchpad
      .mockReturnValueOnce(of({ content: 'Saved A' }))
      .mockReturnValueOnce(refresh.asObservable());

    const received: string[] = [];
    const subscription = service.getContent().subscribe((content) => {
      received.push(content);
    });

    service.setContent('Discarded private edit');

    identity.next({
      user: { id: 'user-a', permissions: [] }
    });

    expect(service.isLoaded()).toBe(false);

    identity.next({
      user: {
        id: 'user-a',
        permissions: [permissions.updateScratchpad]
      }
    });

    service.setContent('Edit before refresh');
    service.save();

    tick(1500);

    expect(putScratchpad).not.toHaveBeenCalled();
    expect(service.isLoaded()).toBe(false);

    refresh.next({ content: 'Authoritative A' });
    refresh.complete();

    expect(service.isLoaded()).toBe(true);
    expect(received.at(-1)).toBe('Authoritative A');

    service.save();
    tick(1500);

    expect(putScratchpad).not.toHaveBeenCalled();

    service.setContent('Authorized new edit');
    tick(1000);

    expect(putScratchpad).toHaveBeenCalledTimes(1);
    expect(putScratchpad).toHaveBeenLastCalledWith(
      { content: 'Authorized new edit' },
      { keepalive: false }
    );

    subscription.unsubscribe();
  }));

  it('discards a pending permission refresh when the identity changes', fakeAsync(() => {
    const refreshA = new Subject<ScratchpadResponse>();

    fetchScratchpad
      .mockReturnValueOnce(of({ content: 'Saved A' }))
      .mockReturnValueOnce(refreshA.asObservable())
      .mockReturnValueOnce(of({ content: 'Saved B' }));

    const received: string[] = [];
    const subscription = service.getContent().subscribe((content) => {
      received.push(content);
    });

    service.setContent('Discarded A');

    identity.next({
      user: { id: 'user-a', permissions: [] }
    });

    identity.next({
      user: {
        id: 'user-b',
        permissions: [permissions.updateScratchpad]
      }
    });

    refreshA.next({ content: 'Obsolete refreshed A' });
    refreshA.complete();

    expect(received).toEqual(['Saved A', 'Saved B']);
    expect(service.isLoaded()).toBe(true);
    expect(service.hasLoadError()).toBe(false);

    service.save();
    tick(1500);

    expect(putScratchpad).not.toHaveBeenCalled();

    service.setContent('Updated B');
    tick(1000);

    expect(putScratchpad).toHaveBeenCalledTimes(1);
    expect(putScratchpad).toHaveBeenLastCalledWith(
      { content: 'Updated B' },
      { keepalive: false }
    );

    subscription.unsubscribe();
  }));
});
