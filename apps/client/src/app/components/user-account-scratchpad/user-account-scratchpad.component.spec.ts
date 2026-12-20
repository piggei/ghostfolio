import { ScratchpadService } from '@ghostfolio/client/services/scratchpad.service';
import { UserService } from '@ghostfolio/client/services/user/user.service';
import { permissions } from '@ghostfolio/common/permissions';
import { DataService } from '@ghostfolio/ui/services';

import {
  ComponentFixture,
  fakeAsync,
  TestBed,
  tick
} from '@angular/core/testing';
import { BehaviorSubject, of, Subject } from 'rxjs';

import { GfUserAccountScratchpadComponent } from './user-account-scratchpad.component';

interface TestIdentity {
  user?: {
    id: string;
    permissions: string[];
  };
}

interface ScratchpadResponse {
  content: string;
}

describe('Scratchpad component session isolation', () => {
  let identity: BehaviorSubject<TestIdentity>;
  let fetchScratchpad: jest.Mock;
  let putScratchpad: jest.Mock;
  let fixture: ComponentFixture<GfUserAccountScratchpadComponent>;

  function user(id: string, writable = true): TestIdentity {
    return {
      user: {
        id,
        permissions: writable
          ? [permissions.readScratchpad, permissions.updateScratchpad]
          : [permissions.readScratchpad]
      }
    };
  }

  function render() {
    fixture = TestBed.createComponent(GfUserAccountScratchpadComponent);
    fixture.detectChanges();
  }

  function textarea(): HTMLTextAreaElement {
    const host = fixture.nativeElement as HTMLElement;
    const element = host.querySelector<HTMLTextAreaElement>('textarea');

    if (!element) {
      throw new Error('Scratchpad textarea not found');
    }

    return element;
  }

  function enterContent(content: string) {
    const element = textarea();

    element.value = content;
    element.dispatchEvent(new Event('input'));

    fixture.detectChanges();
  }

  beforeEach(async () => {
    identity = new BehaviorSubject<TestIdentity>(user('user-a'));

    fetchScratchpad = jest.fn();
    putScratchpad = jest.fn().mockReturnValue(of(undefined));

    await TestBed.configureTestingModule({
      imports: [GfUserAccountScratchpadComponent],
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
    }).compileComponents();
  });

  afterEach(() => {
    fixture?.destroy();
    TestBed.resetTestingModule();
    identity.complete();
    jest.restoreAllMocks();
  });

  it('displays the authenticated user note', () => {
    fetchScratchpad.mockReturnValue(of({ content: 'Private A' }));

    render();

    expect(textarea().value).toBe('Private A');
    expect(textarea().disabled).toBe(false);
    expect(textarea().readOnly).toBe(false);
  });

  it('clears and disables the textarea on logout', () => {
    fetchScratchpad.mockReturnValue(of({ content: 'Private A' }));

    render();

    identity.next({});
    fixture.detectChanges();

    expect(textarea().value).toBe('');
    expect(textarea().disabled).toBe(true);
    expect(textarea().readOnly).toBe(true);
    expect(putScratchpad).not.toHaveBeenCalled();
  });

  it('clears the previous note while the new note is loading', () => {
    const responseB = new Subject<ScratchpadResponse>();

    fetchScratchpad
      .mockReturnValueOnce(of({ content: 'Private A' }))
      .mockReturnValueOnce(responseB.asObservable());

    render();

    identity.next(user('user-b'));
    fixture.detectChanges();

    expect(textarea().value).toBe('');
    expect(textarea().disabled).toBe(true);

    responseB.next({ content: 'Private B' });
    fixture.detectChanges();

    expect(textarea().value).toBe('Private B');
    expect(textarea().disabled).toBe(false);
    expect(textarea().readOnly).toBe(false);
  });

  it('preserves the new note when the HTTP response is synchronous', () => {
    fetchScratchpad
      .mockReturnValueOnce(of({ content: 'Private A' }))
      .mockReturnValueOnce(of({ content: 'Private B' }));

    render();

    identity.next(user('user-b'));
    fixture.detectChanges();

    expect(textarea().value).toBe('Private B');
    expect(textarea().disabled).toBe(false);
    expect(textarea().readOnly).toBe(false);
  });

  it('never displays a late response from the previous identity', () => {
    const responseA = new Subject<ScratchpadResponse>();
    const responseB = new Subject<ScratchpadResponse>();

    fetchScratchpad
      .mockReturnValueOnce(responseA.asObservable())
      .mockReturnValueOnce(responseB.asObservable());

    render();

    identity.next(user('user-b'));

    responseA.next({ content: 'Obsolete A' });
    fixture.detectChanges();

    expect(textarea().value).toBe('');
    expect(textarea().disabled).toBe(true);

    responseB.next({ content: 'Current B' });
    fixture.detectChanges();

    expect(textarea().value).toBe('Current B');
  });

  it('does not expose the previous note when the new note is empty', () => {
    fetchScratchpad
      .mockReturnValueOnce(of({ content: 'Private A' }))
      .mockReturnValueOnce(of({ content: '' }));

    render();

    identity.next(user('user-b', false));
    fixture.detectChanges();

    expect(textarea().value).toBe('');
    expect(textarea().disabled).toBe(true);
    expect(textarea().readOnly).toBe(true);
  });

  it('preserves read-only access for a non-writable note', () => {
    identity.next(user('user-a', false));

    fetchScratchpad.mockReturnValue(of({ content: 'Read-only note' }));

    render();

    expect(textarea().value).toBe('Read-only note');
    expect(textarea().readOnly).toBe(true);
  });

  it('makes the field read-only when writing permission is revoked', () => {
    fetchScratchpad.mockReturnValue(of({ content: 'Private A' }));

    render();

    identity.next(user('user-a', false));
    fixture.detectChanges();

    expect(textarea().value).toBe('Private A');
    expect(textarea().readOnly).toBe(true);

    // Revocation refreshes the authoritative persisted note.
    expect(fetchScratchpad).toHaveBeenCalledTimes(2);
    expect(putScratchpad).not.toHaveBeenCalled();
  });

  it('preserves the note on repeated notifications of the same identity', () => {
    fetchScratchpad.mockReturnValue(of({ content: 'Private A' }));

    render();

    identity.next(user('user-a'));
    fixture.detectChanges();

    expect(textarea().value).toBe('Private A');
    expect(fetchScratchpad).toHaveBeenCalledTimes(1);
  });

  it('cancels a pending textarea edit on identity change', fakeAsync(() => {
    fetchScratchpad
      .mockReturnValueOnce(of({ content: 'Private A' }))
      .mockReturnValueOnce(of({ content: 'Private B' }));

    render();

    enterContent('Unsaved A');

    identity.next(user('user-b'));
    fixture.detectChanges();

    tick(1500);

    expect(textarea().value).toBe('Private B');
    expect(putScratchpad).not.toHaveBeenCalled();
  }));

  it('preserves ordinary textarea editing and autosave', fakeAsync(() => {
    fetchScratchpad.mockReturnValue(of({ content: 'Private A' }));

    render();

    enterContent('Updated A');

    tick(1000);

    expect(putScratchpad).toHaveBeenCalledTimes(1);
    expect(putScratchpad).toHaveBeenCalledWith(
      { content: 'Updated A' },
      { keepalive: false }
    );
  }));

  it('cancels a queued edit when writing permission is revoked', fakeAsync(() => {
    fetchScratchpad.mockReturnValue(of({ content: 'Private A' }));

    render();

    enterContent('Pending private edit');

    identity.next(user('user-a', false));
    fixture.detectChanges();

    expect(textarea().readOnly).toBe(true);

    tick(1500);

    expect(putScratchpad).not.toHaveBeenCalled();
  }));
});
