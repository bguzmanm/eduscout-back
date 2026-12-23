import { describe, expect, it } from 'bun:test';
import { ForbiddenException } from '@nestjs/common';
import { AlertsService } from './alerts.service';
import type { AlertsRepository } from './alerts.repository';
import type { AlertMatchingService } from './alert-matching.service';
import type { CandidatesService } from '../candidates/candidates.service';

function buildService(
  emailVerified: boolean,
  repoOverrides: Record<string, unknown> = {},
  notifications: { telegram?: boolean; telegramLinked?: boolean } = {},
): { service: AlertsService; created: number } {
  const stats = { created: 0 };
  const repo = {
    create: () => {
      stats.created++;
      return Promise.resolve({ id: 1, isActive: true });
    },
    ...repoOverrides,
  } as unknown as AlertsRepository;
  const matching = {
    matchAlert: () => Promise.resolve(0),
  } as unknown as AlertMatchingService;
  // El repo mock necesita los métodos que usa create().
  (repo as unknown as Record<string, unknown>).markNotifiedByAlert = () =>
    Promise.resolve();
  const candidates = {
    getProfile: () =>
      Promise.resolve({
        id: 1,
        emailVerified,
        notifications: {
          email: true,
          telegram: notifications.telegram ?? false,
          telegramLinked: notifications.telegramLinked ?? false,
        },
      }),
  } as unknown as CandidatesService;
  return {
    service: new AlertsService(repo, matching, candidates),
    get created() {
      return stats.created;
    },
  };
}

describe('AlertsService — verificación de correo', () => {
  it('bloquea crear alertas si el correo no está verificado', async () => {
    const ctx = buildService(false);
    await expect(
      ctx.service.create(1, { name: 'Docencia' }),
    ).rejects.toThrow(ForbiddenException);
    expect(ctx.created).toBe(0);
  });

  it('permite crear alertas cuando el correo está verificado', async () => {
    const ctx = buildService(true);
    const result = await ctx.service.create(1, { name: 'Docencia' });
    expect(result.id).toBe(1);
    expect(ctx.created).toBe(1);
  });

  it('permite crear alertas sin correo verificado cuando Telegram está activo y vinculado', async () => {
    const ctx = buildService(false, {}, { telegram: true, telegramLinked: true });
    const result = await ctx.service.create(1, { name: 'Docencia' });
    expect(result.id).toBe(1);
    expect(ctx.created).toBe(1);
  });

  it('sigue bloqueando si el correo no está verificado y Telegram no está vinculado', async () => {
    const ctx = buildService(false, {}, { telegram: true, telegramLinked: false });
    await expect(
      ctx.service.create(1, { name: 'Docencia' }),
    ).rejects.toThrow(ForbiddenException);
    expect(ctx.created).toBe(0);
  });

  it('permite pausar una alerta aunque el correo no esté verificado', async () => {
    const updates: unknown[] = [];
    const ctx = buildService(false, {
      update: (_id: number, _candidateId: number, data: unknown) => {
        updates.push(data);
        return Promise.resolve({ id: 1, isActive: false });
      },
      findForCandidate: () =>
        Promise.resolve({ id: 1, isActive: false, matchCount: 0 }),
    });
    const result = await ctx.service.update(1, 1, { isActive: false });
    expect(result.isActive).toBe(false);
    expect(updates).toEqual([{ isActive: false }]);
  });

  it('bloquea reactivar o editar una alerta activa sin correo verificado', async () => {
    const ctx = buildService(false);
    await expect(
      ctx.service.update(1, 1, { isActive: true }),
    ).rejects.toThrow(ForbiddenException);
    await expect(ctx.service.update(1, 1, { name: 'Otra' })).rejects.toThrow(
      ForbiddenException,
    );
  });
});
