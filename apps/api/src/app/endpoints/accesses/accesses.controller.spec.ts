import { AccessService } from '@ghostfolio/api/services/access/access.service';
import { ConfigurationService } from '@ghostfolio/api/services/configuration/configuration.service';
import { PrismaService } from '@ghostfolio/api/services/prisma/prisma.service';
import { scopes } from '@ghostfolio/common/scopes';
import type { RequestWithUser } from '@ghostfolio/common/types';

import { Prisma } from '@prisma/client';

import { AccessController } from './access.controller';
import { AccessesController } from './accesses.controller';

describe.each([AccessController, AccessesController])('%p', (Controller) => {
  describe('NG explicit scratchpad consent', () => {
    const fullScopes = [scopes.portfolioRead, scopes.portfolioReadValues];

    const scratchpadScopes = [...fullScopes, scopes.scratchpadRead];

    function createController(existingScopes: string[] = fullScopes) {
      const access = {
        id: 'access-uuid-1',
        scopes: existingScopes,
        updatedAt: new Date('2026-12-21T12:00:00.000Z'),
        settings: {},
        type: 'MCP',
        userId: 'user-123'
      };

      const create = jest.fn().mockResolvedValue(access);
      const update = jest.fn().mockResolvedValue(access);

      const controller = new Controller(
        new AccessService({
          access: {
            create,
            update,
            findFirst: jest.fn().mockResolvedValue(access)
          }
        } as unknown as PrismaService),
        {
          get: (key: string) => key === 'ENABLE_FEATURE_MCP'
        } as unknown as ConfigurationService,
        { user: { id: 'user-123' } } as RequestWithUser
      );

      return { controller, create, update, access };
    }

    it('does not implicitly grant scratchpad on creation', async () => {
      const { controller, create } = createController();

      await controller.createAccess({
        expiresAt: '2099-01-01',
        scopes: fullScopes,
        type: 'MCP'
      });

      expect(create.mock.calls[0][0].data.scopes).not.toContain(
        scopes.scratchpadRead
      );
    });

    it('rejects scratchpad creation without explicit consent', async () => {
      const { controller, create } = createController();

      await expect(
        controller.createAccess({
          expiresAt: '2099-01-01',
          scopes: scratchpadScopes,
          type: 'MCP'
        })
      ).rejects.toMatchObject({ status: 400 });

      expect(create).not.toHaveBeenCalled();
    });

    it('accepts explicit full read scratchpad consent', async () => {
      const { controller, create } = createController();

      await controller.createAccess({
        allowScratchpad: true,
        expiresAt: '2099-01-01',
        scopes: scratchpadScopes,
        type: 'MCP'
      });

      expect(create.mock.calls[0][0].data.scopes).toContain(
        scopes.scratchpadRead
      );
    });

    it('rejects scratchpad consent without monetary access', async () => {
      const { controller, create } = createController();

      await expect(
        controller.createAccess({
          allowScratchpad: true,
          expiresAt: '2099-01-01',
          scopes: [scopes.portfolioRead, scopes.scratchpadRead],
          type: 'MCP'
        })
      ).rejects.toMatchObject({ status: 400 });

      expect(create).not.toHaveBeenCalled();
    });

    it.each(['PRIVATE', 'PUBLIC'] as const)(
      'rejects scratchpad consent for %s access',
      async (type) => {
        const { controller, create } = createController();

        await expect(
          controller.createAccess({
            allowScratchpad: true,
            expiresAt: '2099-01-01',
            granteeUserId: type === 'PRIVATE' ? 'another-user' : undefined,
            scopes: scratchpadScopes,
            type
          })
        ).rejects.toMatchObject({ status: 400 });

        expect(create).not.toHaveBeenCalled();
      }
    );

    it('preserves scratchpad during metadata-only updates', async () => {
      const { controller, update, access } = createController(scratchpadScopes);

      await controller.updateAccess(
        {
          alias: 'Renamed access',
          expiresAt: '2099-01-01',
          id: access.id
        },
        access.id
      );

      expect(update.mock.calls[0][0].data.scopes).toContain(
        scopes.scratchpadRead
      );
    });

    it('revokes scratchpad on explicit denial', async () => {
      const { controller, update, access } = createController(scratchpadScopes);

      await controller.updateAccess(
        {
          allowScratchpad: false,
          expiresAt: '2099-01-01',
          id: access.id
        },
        access.id
      );

      expect(update.mock.calls[0][0].data.scopes).not.toContain(
        scopes.scratchpadRead
      );
    });

    it('removes scratchpad when monetary access is removed', async () => {
      const { controller, update, access } = createController(scratchpadScopes);

      await controller.updateAccess(
        {
          expiresAt: '2099-01-01',
          id: access.id,
          scopes: [scopes.portfolioRead, scopes.scratchpadRead]
        },
        access.id
      );

      expect(update.mock.calls[0][0].data.scopes).not.toContain(
        scopes.scratchpadRead
      );
    });

    it('rejects new scratchpad permissions on an existing OAuth access', async () => {
      const { controller, update, access } = createController();

      Object.assign(access, {
        settings: {
          oauth: { clientId: 'https://client.example.com/client.json' }
        }
      });

      await expect(
        controller.updateAccess(
          {
            allowScratchpad: true,
            expiresAt: '2099-01-01',
            id: access.id,
            scopes: scratchpadScopes
          },
          access.id
        )
      ).rejects.toMatchObject({ status: 403 });

      expect(update).not.toHaveBeenCalled();
    });

    it('allows scratchpad revocation on an existing OAuth access', async () => {
      const { controller, update, access } = createController(scratchpadScopes);

      Object.assign(access, {
        settings: {
          oauth: { clientId: 'https://client.example.com/client.json' }
        }
      });

      await controller.updateAccess(
        {
          allowScratchpad: false,
          expiresAt: '2099-01-01',
          id: access.id
        },
        access.id
      );

      expect(update.mock.calls[0][0].data.scopes).not.toContain(
        scopes.scratchpadRead
      );
    });

    it('allows explicit scratchpad grants on static MCP accesses', async () => {
      const { controller, update, access } = createController();

      await controller.updateAccess(
        {
          allowScratchpad: true,
          expiresAt: '2099-01-01',
          id: access.id,
          scopes: scratchpadScopes
        },
        access.id
      );

      expect(update.mock.calls[0][0].data.scopes).toContain(
        scopes.scratchpadRead
      );
    });

    it('uses the original scopes and owner in the atomic update predicate', async () => {
      const { controller, update, access } = createController(scratchpadScopes);

      await controller.updateAccess(
        {
          alias: 'Updated alias',
          expiresAt: '2099-01-01',
          id: access.id
        },
        access.id
      );

      expect(update.mock.calls[0][0].where).toEqual({
        id: access.id,
        scopes: { equals: scratchpadScopes },
        updatedAt: access.updatedAt,
        userId: access.userId
      });
    });

    it('rejects a stale update after a concurrent authorization change', async () => {
      const { controller, update, access } = createController(scratchpadScopes);

      update.mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError(
          'Record no longer matches the update predicate',
          {
            code: 'P2025',
            clientVersion: '7.10.1'
          }
        )
      );

      await expect(
        controller.updateAccess(
          {
            alias: 'Stale update',
            expiresAt: '2099-01-01',
            id: access.id
          },
          access.id
        )
      ).rejects.toMatchObject({ status: 409 });

      expect(update).toHaveBeenCalledTimes(1);
    });

    it('rejects an implicit new scratchpad grant on update', async () => {
      const { controller, update, access } = createController();

      await expect(
        controller.updateAccess(
          {
            expiresAt: '2099-01-01',
            id: access.id,
            scopes: scratchpadScopes
          },
          access.id
        )
      ).rejects.toMatchObject({ status: 400 });

      expect(update).not.toHaveBeenCalled();
    });
  });

  it('does not overwrite the settings of an access which OAuth created', async () => {
    const access = {
      id: 'access-uuid-1',
      oauthRefreshTokenHash: 'secret-refresh-token-hash',
      scopes: [],
      settings: {
        oauth: { clientId: 'https://client.example.com/client.json' }
      },
      type: 'MCP',
      userId: 'user-123'
    };

    const update = jest.fn().mockResolvedValue(access);

    const controller = new Controller(
      new AccessService({
        access: { findFirst: jest.fn().mockResolvedValue(access), update }
      } as unknown as PrismaService),
      {
        get: (key: string) => key === 'ENABLE_FEATURE_MCP'
      } as unknown as ConfigurationService,
      { user: { id: 'user-123' } } as RequestWithUser
    );

    const response = await controller.updateAccess(
      { alias: 'New name', expiresAt: '2099-01-01', id: access.id },
      access.id
    );

    const [{ data }] = update.mock.calls[0];

    expect(data.settings).toBeUndefined();
    expect(response).not.toHaveProperty('oauthRefreshTokenHash');
    expect(response.settings).toEqual(
      expect.objectContaining({
        oauth: { clientId: 'https://client.example.com/client.json' }
      })
    );
  });
});
