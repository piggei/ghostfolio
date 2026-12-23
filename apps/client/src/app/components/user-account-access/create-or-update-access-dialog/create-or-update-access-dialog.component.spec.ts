import { UserService } from '@ghostfolio/client/services/user/user.service';
import { permissions } from '@ghostfolio/common/permissions';
import { scopes } from '@ghostfolio/common/scopes';
import { NotificationService } from '@ghostfolio/ui/notifications';
import { DataService } from '@ghostfolio/ui/services';

import { TestBed } from '@angular/core/testing';
import { MatNativeDateModule } from '@angular/material/core';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { of } from 'rxjs';

import { GfCreateOrUpdateAccessDialogComponent } from './create-or-update-access-dialog.component';

describe('GfCreateOrUpdateAccessDialogComponent', () => {
  function createComponent(access: Record<string, any>) {
    TestBed.configureTestingModule({
      imports: [GfCreateOrUpdateAccessDialogComponent, MatNativeDateModule],
      providers: [
        {
          provide: DataService,
          useValue: {
            fetchInfo: jest.fn().mockReturnValue({
              globalPermissions: [permissions.enableMcp]
            }),
            fetchPortfolioHoldings: jest
              .fn()
              .mockReturnValue(of({ holdings: [] }))
          }
        },
        {
          provide: MAT_DIALOG_DATA,
          useValue: { access }
        },
        {
          provide: MatDialogRef,
          useValue: { close: jest.fn() }
        },
        {
          provide: NotificationService,
          useValue: { alert: jest.fn() }
        },
        {
          provide: UserService,
          useValue: {
            get: jest.fn().mockReturnValue(
              of({
                accounts: [],
                settings: { isExperimentalFeatures: true },
                tags: []
              })
            )
          }
        }
      ]
    });

    const fixture = TestBed.createComponent(
      GfCreateOrUpdateAccessDialogComponent
    );
    fixture.detectChanges();

    return fixture.componentInstance;
  }

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  describe('NG scratchpad consent', () => {
    const fullAccess = {
      expiresAt: '2099-01-01T00:00:00.000Z',
      id: 'access-uuid-1',
      scopes: [scopes.portfolioRead, scopes.portfolioReadValues],
      settings: {},
      type: 'MCP'
    };

    it('does not grant scratchpad by default', () => {
      const component = createComponent(fullAccess) as any;

      expect(component.accessForm.get('allowScratchpad').value).toBe(false);

      expect(component.getScopes()).not.toContain(scopes.scratchpadRead);
    });

    it('includes scratchpad after explicit consent', () => {
      const component = createComponent(fullAccess) as any;

      component.accessForm.get('allowScratchpad').setValue(true);

      expect(component.getScopes()).toContain(scopes.scratchpadRead);
    });

    it('preserves an existing scratchpad grant', () => {
      const component = createComponent({
        ...fullAccess,
        scopes: [...fullAccess.scopes, scopes.scratchpadRead]
      }) as any;

      expect(component.accessForm.get('allowScratchpad').value).toBe(true);

      expect(component.getScopes()).toContain(scopes.scratchpadRead);
    });

    it('removes scratchpad on explicit revocation', () => {
      const component = createComponent({
        ...fullAccess,
        scopes: [...fullAccess.scopes, scopes.scratchpadRead]
      }) as any;

      component.accessForm.get('allowScratchpad').setValue(false);

      expect(component.getScopes()).not.toContain(scopes.scratchpadRead);
    });

    it('requires new consent after reducing the access level', () => {
      const component = createComponent({
        ...fullAccess,
        scopes: [...fullAccess.scopes, scopes.scratchpadRead]
      }) as any;

      component.accessForm.get('accessLevel').setValue('READ_RESTRICTED');

      component.accessForm.get('accessLevel').setValue('READ');

      expect(component.accessForm.get('allowScratchpad').value).toBe(false);

      expect(component.getScopes()).not.toContain(scopes.scratchpadRead);
    });
  });

  describe('NG OAuth non-escalation policy', () => {
    const oauthAccess = {
      expiresAt: '2099-01-01T00:00:00.000Z',
      id: 'oauth-access-id',
      scopes: [scopes.portfolioRead, scopes.portfolioReadValues],
      settings: {
        oauth: {
          clientId: 'https://client.example.com/client.json'
        }
      },
      type: 'MCP'
    };

    it('does not offer a new scratchpad grant for an OAuth access', () => {
      const component = createComponent(oauthAccess) as any;

      expect(component.isOAuthManagedAccess).toBe(true);
      expect(component.canGrantScratchpadAccess).toBe(false);

      component.accessForm.get('allowScratchpad').setValue(true);

      expect(component.getScopes()).not.toContain(scopes.scratchpadRead);
    });

    it('allows revocation of an existing OAuth scratchpad grant', () => {
      const component = createComponent({
        ...oauthAccess,
        scopes: [...oauthAccess.scopes, scopes.scratchpadRead]
      }) as any;

      expect(component.canGrantScratchpadAccess).toBe(true);

      component.accessForm.get('allowScratchpad').setValue(false);

      expect(component.getScopes()).not.toContain(scopes.scratchpadRead);
    });

    it('disables an OAuth level which adds write permissions', () => {
      const component = createComponent(oauthAccess) as any;

      expect(component.canSelectAccessLevel('CREATE_READ_UPDATE_DELETE')).toBe(
        false
      );
    });

    it('preserves the current OAuth access level', () => {
      const component = createComponent(oauthAccess) as any;

      expect(component.canSelectAccessLevel(component.accessLevel)).toBe(true);
    });

    it('does not restrict static MCP permission management', () => {
      const component = createComponent({
        ...oauthAccess,
        settings: {}
      }) as any;

      expect(component.isOAuthManagedAccess).toBe(false);
      expect(component.canGrantScratchpadAccess).toBe(true);

      expect(component.canSelectAccessLevel('CREATE_READ_UPDATE_DELETE')).toBe(
        true
      );
    });
  });

  it('shows static MCP details for non-OAuth MCP accesses', () => {
    const component = createComponent({
      alias: 'Static MCP Token',
      expiresAt: '2099-01-01T00:00:00.000Z',
      id: 'access-uuid-1',
      scopes: [],
      settings: {},
      type: 'MCP'
    });

    expect((component as any).showMcpDetails).toBe(true);
  });

  it('hides static MCP details for OAuth-created MCP accesses', () => {
    const component = createComponent({
      alias: 'OAuth MCP Client',
      expiresAt: '2099-01-01T00:00:00.000Z',
      id: 'access-uuid-2',
      scopes: [],
      settings: {
        oauth: { clientId: 'https://client.example.com/client.json' }
      },
      type: 'MCP'
    });

    expect((component as any).showMcpDetails).toBe(false);
  });
});
