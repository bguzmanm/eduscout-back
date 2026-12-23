import { describe, expect, it } from 'bun:test';
import { UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { CandidateAuthGuard } from './candidate-auth.guard';
import type { AuthService, TokenPayload } from './auth.service';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import type * as schema from '../../db/schema';

function contextWithToken(token: string | null): ExecutionContext {
  const headers: Record<string, string> = token
    ? { authorization: `Bearer ${token}` }
    : {};
  return {
    switchToHttp: () => ({ getRequest: () => ({ headers }) }),
  } as unknown as ExecutionContext;
}

function buildGuard(
  payload: TokenPayload | null,
  row: { tokenVersion: number } | undefined,
) {
  const authService = {
    verifyCandidateToken: () => {
      if (!payload) throw new UnauthorizedException('Token inválido');
      return payload;
    },
  } as unknown as AuthService;

  const db = {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: () => Promise.resolve(row ? [row] : []),
        }),
      }),
    }),
  } as unknown as PostgresJsDatabase<typeof schema>;

  return new CandidateAuthGuard(authService, db);
}

describe('CandidateAuthGuard — versión del token', () => {
  it('acepta un token cuya versión coincide con la del postulante', async () => {
    const guard = buildGuard(
      { sub: 'candidate:7', exp: Date.now() + 1000, role: 'candidate', tv: 2 },
      { tokenVersion: 2 },
    );
    const request = { headers: { authorization: 'Bearer token-valido' } };
    const context = {
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;

    expect(await guard.canActivate(context)).toBe(true);
    expect((request as { candidateId?: number }).candidateId).toBe(7);
  });

  it('rechaza un token emitido antes de un cambio de contraseña', async () => {
    const guard = buildGuard(
      { sub: 'candidate:7', exp: Date.now() + 1000, role: 'candidate', tv: 1 },
      { tokenVersion: 2 },
    );

    await expect(
      guard.canActivate(contextWithToken('token-viejo')),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rechaza tokens sin versión (emitidos antes de la invalidación)', async () => {
    const guard = buildGuard(
      { sub: 'candidate:7', exp: Date.now() + 1000, role: 'candidate' },
      { tokenVersion: 0 },
    );

    await expect(
      guard.canActivate(contextWithToken('token-legacy')),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rechaza si el postulante ya no existe', async () => {
    const guard = buildGuard(
      { sub: 'candidate:7', exp: Date.now() + 1000, role: 'candidate', tv: 0 },
      undefined,
    );

    await expect(
      guard.canActivate(contextWithToken('token-huerfano')),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rechaza requests sin header Bearer', async () => {
    const guard = buildGuard(
      { sub: 'candidate:7', exp: Date.now() + 1000, role: 'candidate', tv: 0 },
      { tokenVersion: 0 },
    );

    await expect(guard.canActivate(contextWithToken(null))).rejects.toThrow(
      UnauthorizedException,
    );
  });
});
