import { describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CandidateAuthService } from './candidate-auth.service';
import type { CandidateAuthRepository, CandidateAuthRow } from './candidate-auth.repository';
import type { GoogleIdTokenVerifier } from './google-id-token.verifier';
import type { AuthService } from './auth.service';
import type { MailerService } from '../mailer/mailer.service';

interface MailSnapshot {
  to: string;
  subject: string;
  html: string;
  text: string;
}

function makeCandidate(overrides: Record<string, unknown> = {}): CandidateAuthRow {
  return {
    id: 7,
    name: 'Ana Pérez',
    email: 'ana@mail.com',
    passwordHash: null,
    authProvider: 'google',
    googleSub: 'google-sub-1',
    tokenVersion: 0,
    phone: null,
    cvFileName: null,
    cvMimeType: null,
    cvSizeBytes: null,
    cvStatus: 'pending',
    cvUploadedAt: null,
    resetTokenHash: null,
    resetTokenExpiresAt: null,
    notifyByEmail: true,
    notifyByTelegram: false,
    telegramChatId: null,
    telegramLinkToken: null,
    telegramLinkTokenExpiresAt: null,
    digestFrequency: 'instant',
    emailVerifiedAt: null,
    emailVerifyTokenHash: null,
    emailVerifyTokenExpiresAt: null,
    unsubscribeToken: 'unsub-token',
    emailSuppressedAt: null,
    acquisitionSource: null,
    acquisitionMedium: null,
    acquisitionCampaign: null,
    acquisitionReferrer: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as CandidateAuthRow;
}

function hashOf(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function buildService(
  repo: Partial<CandidateAuthRepository>,
  options: {
    env?: Record<string, string>;
    verifier?: Partial<GoogleIdTokenVerifier>;
    sent?: MailSnapshot[];
    issued?: Array<[number, number]>;
  } = {},
) {
  const sent = options.sent ?? [];
  const issued = options.issued ?? [];
  const service = new CandidateAuthService(
    repo as CandidateAuthRepository,
    {
      issueCandidateToken: (id: number, tv: number) => {
        issued.push([id, tv]);
        return {
          token: 'jwt-de-candidato',
          expiresAt: new Date().toISOString(),
          expiresIn: 604800000,
        };
      },
    } as unknown as AuthService,
    new ConfigService({
      GOOGLE_CLIENT_ID: 'client-id-de-prueba',
      FRONTEND_URL: 'https://eduscout.cl',
      ...options.env,
    }),
    {
      sendMail: (message: MailSnapshot) => {
        sent.push(message);
        return Promise.resolve(true);
      },
    } as unknown as MailerService,
    (options.verifier ?? {
      verify: () =>
        Promise.resolve({
          sub: 'google-sub-1',
          email: 'ana@mail.com',
          email_verified: true,
          name: 'Ana Pérez',
        }),
    }) as unknown as GoogleIdTokenVerifier,
  );
  return { service, sent, issued };
}

describe('CandidateAuthService — Google OAuth', () => {
  it('crea un candidato sin contraseña y emite el JWT de candidato', async () => {
    const created: Record<string, unknown>[] = [];
    const { service, issued } = buildService({
      findByGoogleSub: () => Promise.resolve(undefined),
      findByEmail: () => Promise.resolve(undefined),
      create: (data) => {
        created.push(data);
        return Promise.resolve(makeCandidate(data));
      },
    });

    const result = await service.loginWithGoogle('id-token-valido');

    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      name: 'Ana Pérez',
      email: 'ana@mail.com',
      passwordHash: null,
      authProvider: 'google',
      googleSub: 'google-sub-1',
    });
    expect((created[0].emailVerifiedAt as Date)).toBeInstanceOf(Date);
    expect((created[0].unsubscribeToken as string)).toMatch(/^[0-9a-f]{48}$/);
    expect(result.token).toBe('jwt-de-candidato');
    expect(result.candidate.emailVerified).toBe(true);
    expect(issued).toEqual([[7, 0]]);
  });

  it('inicia sesión con un candidato ya vinculado por google_sub', async () => {
    const existing = makeCandidate({ emailVerifiedAt: new Date() });
    let createCalled = false;
    const { service } = buildService({
      findByGoogleSub: () => Promise.resolve(existing),
      create: () => {
        createCalled = true;
        return Promise.resolve(existing);
      },
    });

    const result = await service.loginWithGoogle('id-token-valido');
    expect(result.candidate.id).toBe(7);
    expect(createCalled).toBe(false);
  });

  it('vincula Google a una cuenta local existente sin borrar su contraseña', async () => {
    const existing = makeCandidate({
      passwordHash: 'salt:hash-scrypt',
      authProvider: 'local',
      googleSub: null,
      emailVerifiedAt: null,
    });
    const updates: Record<string, unknown>[] = [];
    const { service, issued } = buildService({
      findByGoogleSub: () => Promise.resolve(undefined),
      findByEmail: () => Promise.resolve(existing),
      update: (_id, data) => {
        updates.push(data);
        return Promise.resolve({ ...existing, ...data });
      },
    });

    const result = await service.loginWithGoogle('id-token-valido');

    expect(updates).toHaveLength(1);
    expect(updates[0].googleSub).toBe('google-sub-1');
    expect(updates[0].emailVerifiedAt).toBeInstanceOf(Date);
    expect(updates[0]).not.toHaveProperty('passwordHash');
    expect(updates[0]).not.toHaveProperty('authProvider');
    expect(result.candidate.emailVerified).toBe(true);
    expect(issued).toEqual([[7, 0]]);
  });

  it('rechaza tokens inválidos, correos no verificados y configuración ausente', async () => {
    const { service: invalidService } = buildService({}, {
      verifier: { verify: () => Promise.reject(new Error('token inválido')) },
    });
    await expect(invalidService.loginWithGoogle('malo')).rejects.toThrow(
      UnauthorizedException,
    );

    const { service: unverifiedService } = buildService({}, {
      verifier: {
        verify: () =>
          Promise.resolve({
            sub: 'sub',
            email: 'ana@mail.com',
            email_verified: false,
          }),
      },
    });
    await expect(unverifiedService.loginWithGoogle('malo')).rejects.toThrow(
      UnauthorizedException,
    );

    const { service: unconfigured } = buildService({}, {
      env: { GOOGLE_CLIENT_ID: '' },
    });
    await expect(unconfigured.loginWithGoogle('malo')).rejects.toThrow(
      'no está configurado',
    );
  });
});

describe('CandidateAuthService — Magic Link', () => {
  it('guarda solo el hash del token, envía el enlace y responde de forma genérica', async () => {
    const links: Array<{ email: string; tokenHash: string; expiresAt: Date }> = [];
    const { service, sent } = buildService({
      findByEmail: () => Promise.resolve(makeCandidate()),
      createMagicLink: (data) => {
        links.push(data);
        return Promise.resolve();
      },
    });

    const result = await service.requestMagicLink('  ANA@Mail.com ');

    expect(result.message).toContain('Si el correo es válido');
    expect(links).toHaveLength(1);
    expect(links[0].email).toBe('ana@mail.com');
    expect(links[0].tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(links[0].expiresAt.getTime()).toBeGreaterThan(
      Date.now() + 14 * 60 * 1000,
    );
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('ana@mail.com');
    expect(sent[0].html).toContain('Hola Ana Pérez');
    const match = sent[0].html.match(
      /https:\/\/eduscout\.cl\/auth\/verify\?token=([0-9a-f]{64})/,
    );
    expect(match).not.toBeNull();
    expect(hashOf(String(match?.[1]))).toBe(links[0].tokenHash);
  });

  it('responde igual para un correo desconocido', async () => {
    const links: Array<{ email: string; tokenHash: string }> = [];
    const { service, sent } = buildService({
      findByEmail: () => Promise.resolve(undefined),
      createMagicLink: (data) => {
        links.push(data);
        return Promise.resolve();
      },
    });

    const result = await service.requestMagicLink('nuevo@mail.com');

    expect(result.message).toContain('Si el correo es válido');
    expect(links[0].email).toBe('nuevo@mail.com');
    expect(sent[0].html).toContain('Hola,');
  });

  it('crea la cuenta al verificar un enlace válido y emite el JWT', async () => {
    const created: Record<string, unknown>[] = [];
    const { service, issued } = buildService({
      consumeMagicLink: (tokenHash) =>
        Promise.resolve({
          id: 1,
          email: 'nuevo@mail.com',
          tokenHash,
          expiresAt: new Date(Date.now() + 60_000),
          usedAt: new Date(),
          createdAt: new Date(),
        }),
      findByEmail: () => Promise.resolve(undefined),
      create: (data) => {
        created.push(data);
        return Promise.resolve(makeCandidate({ ...data, id: 9 }));
      },
    });

    const result = await service.verifyMagicLink('token-valido');

    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      name: 'nuevo',
      email: 'nuevo@mail.com',
      passwordHash: null,
      authProvider: 'magic_link',
    });
    expect(result.token).toBe('jwt-de-candidato');
    expect(result.candidate.emailVerified).toBe(true);
    expect(issued).toEqual([[9, 0]]);
  });

  it('conserva la contraseña de una cuenta local al entrar con Magic Link', async () => {
    const existing = makeCandidate({
      passwordHash: 'salt:hash-scrypt',
      authProvider: 'local',
      emailVerifiedAt: null,
      tokenVersion: 3,
    });
    const updates: Record<string, unknown>[] = [];
    const { service, issued } = buildService({
      consumeMagicLink: (tokenHash) =>
        Promise.resolve({
          id: 1,
          email: 'ana@mail.com',
          tokenHash,
          expiresAt: new Date(Date.now() + 60_000),
          usedAt: new Date(),
          createdAt: new Date(),
        }),
      findByEmail: () => Promise.resolve(existing),
      update: (_id, data) => {
        updates.push(data);
        return Promise.resolve({ ...existing, ...data });
      },
    });

    await service.verifyMagicLink('token-valido');

    expect(updates).toHaveLength(1);
    expect(updates[0].emailVerifiedAt).toBeInstanceOf(Date);
    expect(updates[0]).not.toHaveProperty('passwordHash');
    expect(issued).toEqual([[7, 3]]);
  });

  it('rechaza enlaces no encontrados, ya usados o expirados', async () => {
    const { service } = buildService({
      consumeMagicLink: () => Promise.resolve(undefined),
    });

    await expect(service.verifyMagicLink('token-invalido')).rejects.toThrow(
      UnauthorizedException,
    );
  });
});
