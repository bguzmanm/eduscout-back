import { describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import {
  BadRequestException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { CandidatesService } from './candidates.service';
import { hashPassword, verifyPassword } from '../../common/utils/password';
import type { CandidatesRepository } from './candidates.repository';
import type { AuthService } from '../auth/auth.service';
import type { MailerService } from '../mailer/mailer.service';

type RepoUpdateData = Parameters<CandidatesRepository['update']>[1];

interface MailSnapshot {
  to: string;
  subject: string;
  html: string;
}

function makeCandidate(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    name: 'Roberto Díaz',
    email: 'roberto@mail.com',
    passwordHash: 'salt:derived',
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
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function hashOf(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

function buildService(
  repo: Record<string, unknown>,
  mailer?: { sendMail: (message: MailSnapshot) => Promise<boolean> },
  env: Record<string, string> = {},
) {
  return new CandidatesService(
    repo as unknown as CandidatesRepository,
    {} as unknown as AuthService,
    new ConfigService({ FRONTEND_URL: 'https://eduscout.cl', ...env }),
    (mailer ?? { sendMail: () => Promise.resolve(false) }) as unknown as MailerService,
  );
}

describe('CandidatesService — recuperación de contraseña', () => {
  it('solicita el reset, guarda el hash del token y envía el correo con el enlace', async () => {
    const candidate = makeCandidate();
    const updates: RepoUpdateData[] = [];
    const sent: MailSnapshot[] = [];

    const service = buildService(
      {
        findByEmail: () => Promise.resolve(candidate),
        update: (_id: number, data: RepoUpdateData) => {
          updates.push(data);
          return Promise.resolve({ ...candidate, ...data });
        },
      },
      {
        sendMail: (message) => {
          sent.push(message);
          return Promise.resolve(false);
        },
      },
    );

    const result = await service.requestPasswordReset('  Roberto@Mail.com ');

    expect(result.message).toContain('Si el correo está registrado');
    expect(updates).toHaveLength(1);
    expect(String(updates[0].resetTokenHash)).toMatch(/^[0-9a-f]{64}$/);
    expect(
      new Date(String(updates[0].resetTokenExpiresAt)).getTime(),
    ).toBeGreaterThan(Date.now());
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('roberto@mail.com');
    expect(sent[0].html).toContain('https://eduscout.cl/recuperar?token=');
  });

  it('no revela si el correo no está registrado y no emite token', async () => {
    let updateCalled = false;
    const service = buildService({
      findByEmail: () => Promise.resolve(undefined),
      update: () => {
        updateCalled = true;
        return Promise.resolve(makeCandidate());
      },
    });

    const result = await service.requestPasswordReset('nadie@mail.com');

    expect(result.message).toContain('Si el correo está registrado');
    expect(updateCalled).toBe(false);
  });

  it('restablece la contraseña con un token válido y consume el token', async () => {
    const token = 'token-valido-secreto';
    const candidate = makeCandidate({
      resetTokenHash: hashOf(token),
      resetTokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    const captured: {
      passwordHash: string | null;
      clearResetToken: boolean;
    } = { passwordHash: null, clearResetToken: false };

    const service = buildService({
      findByResetTokenHash: () => Promise.resolve(candidate),
      setPassword: (
        _id: number,
        passwordHash: string,
        options?: { clearResetToken?: boolean },
      ) => {
        captured.passwordHash = passwordHash;
        captured.clearResetToken = Boolean(options?.clearResetToken);
        return Promise.resolve({ ...candidate, passwordHash });
      },
    });

    const result = await service.resetPassword(token, 'nueva-clave-9');

    expect(result.message).toContain('Contraseña actualizada');
    const passwordHash = String(captured.passwordHash);
    expect(passwordHash).toBeTruthy();
    expect(await verifyPassword('nueva-clave-9', passwordHash)).toBe(true);
    expect(captured.clearResetToken).toBe(true);
  });

  it('cambiar la contraseña emite un token nuevo con la versión actualizada', async () => {
    const candidate = makeCandidate({
      passwordHash: await hashPassword('clave-actual'),
    });
    const issued: Array<[number, number]> = [];

    const service = new CandidatesService(
      {
        findById: () => Promise.resolve(candidate),
        setPassword: (id: number, passwordHash: string) =>
          Promise.resolve({ ...candidate, id, passwordHash, tokenVersion: 1 }),
      } as unknown as CandidatesRepository,
      {
        issueCandidateToken: (id: number, tv: number) => {
          issued.push([id, tv]);
          return {
            token: 'token-nuevo',
            expiresAt: new Date().toISOString(),
            expiresIn: 604800000,
          };
        },
      } as unknown as AuthService,
      new ConfigService({}),
      { sendMail: () => Promise.resolve(false) } as unknown as MailerService,
    );

    const result = await service.changePassword(1, {
      currentPassword: 'clave-actual',
      newPassword: 'nueva-clave-9',
    });

    expect(result.token).toBe('token-nuevo');
    expect(issued).toEqual([[1, 1]]);
  });

  it('rechaza tokens inválidos o expirados', async () => {
    const token = 'token-valido-secreto';
    const candidate = makeCandidate({
      resetTokenHash: hashOf(token),
      resetTokenExpiresAt: new Date(Date.now() - 1000),
    });

    const service = buildService({
      findByResetTokenHash: () => Promise.resolve(candidate),
    });

    await expect(service.resetPassword(token, 'nueva-clave-9')).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(
      service.resetPassword('token-fake', 'nueva-clave-9'),
    ).rejects.toThrow(UnauthorizedException);
  });
});

describe('CandidatesService — descarga de CV', () => {
  it('devuelve el archivo cuando el postulante tiene CV', async () => {
    const data = Buffer.from('%PDF-1.7 contenido');
    const service = buildService({
      findCvById: () =>
        Promise.resolve({
          cvFileName: 'cv.pdf',
          cvMimeType: 'application/pdf',
          cvSizeBytes: data.length,
          cvData: new Uint8Array(data),
        }),
    });

    const cv = await service.getCv(1);

    expect(cv?.fileName).toBe('cv.pdf');
    expect(cv?.mimeType).toBe('application/pdf');
    expect(cv?.sizeBytes).toBe(data.length);
    expect(cv?.data.equals(data)).toBe(true);
  });

  it('devuelve null si el postulante no tiene CV', async () => {
    const service = buildService({
      findCvById: () =>
        Promise.resolve({
          cvFileName: null,
          cvMimeType: null,
          cvSizeBytes: null,
          cvData: null,
        }),
    });

    expect(await service.getCv(1)).toBeNull();
  });

  it('lanza NotFound si el postulante no existe', async () => {
    const service = buildService({
      findCvById: () => Promise.resolve(undefined),
    });

    await expect(service.getCv(99)).rejects.toThrow(NotFoundException);
  });
});

describe('CandidatesService — atribución del registro', () => {
  type CreateData = Parameters<CandidatesRepository['create']>[0];

  function buildRegistrationService(
    created: CreateData[],
    sent: MailSnapshot[] = [],
  ): CandidatesService {
    return new CandidatesService(
      {
        findByEmail: () => Promise.resolve(undefined),
        create: (data: CreateData) => {
          created.push(data);
          return Promise.resolve(makeCandidate(data));
        },
      } as unknown as CandidatesRepository,
      {
        issueCandidateToken: () => ({ token: 'token-sesion' }),
      } as unknown as AuthService,
      new ConfigService({ FRONTEND_URL: 'https://eduscout.cl' }),
      {
        sendMail: (message: MailSnapshot) => {
          sent.push(message);
          return Promise.resolve(true);
        },
      } as unknown as MailerService,
    );
  }

  it('normaliza el canal de adquisición antes de persistirlo', async () => {
    const created: CreateData[] = [];
    const service = buildRegistrationService(created);

    await service.register({
      name: '  Ana Pérez  ',
      email: '  Ana@Mail.com ',
      password: 'clave-segura-1',
      acquisitionSource: '  Google ',
      acquisitionMedium: ' Organic ',
      acquisitionCampaign: 'Lanzamiento Alertas 2026',
      acquisitionReferrer: 'https://www.google.com/search?q=concurso+docente',
    });

    expect(created[0]).toMatchObject({
      name: 'Ana Pérez',
      email: 'ana@mail.com',
      acquisitionSource: 'google',
      acquisitionMedium: 'organic',
      acquisitionCampaign: 'lanzamiento alertas 2026',
      acquisitionReferrer: 'www.google.com',
    });
  });

  it('guarda null cuando no hay datos y respeta el largo máximo', async () => {
    const created: CreateData[] = [];
    const service = buildRegistrationService(created);

    await service.register({
      name: 'Ana Pérez',
      email: 'ana@mail.com',
      password: 'clave-segura-1',
      acquisitionSource: '   ',
      acquisitionMedium: '',
      acquisitionReferrer: undefined,
    });
    await service.register({
      name: 'Beto Silva',
      email: 'beto@mail.com',
      password: 'clave-segura-1',
      acquisitionSource: 'x'.repeat(150),
      acquisitionReferrer: 'facebook',
    });

    expect(created[0].acquisitionSource).toBeNull();
    expect(created[0].acquisitionMedium).toBeNull();
    expect(created[0].acquisitionReferrer).toBeNull();
    expect(created[1].acquisitionSource).toHaveLength(100);
    expect(created[1].acquisitionReferrer).toBe('facebook');
  });

  it('crea los tokens de verificación y baja, y envía el correo de verificación', async () => {
    const created: CreateData[] = [];
    const sent: MailSnapshot[] = [];
    const service = buildRegistrationService(created, sent);

    const result = await service.register({
      name: 'Ana Pérez',
      email: 'ana@mail.com',
      password: 'clave-segura-1',
    });

    expect(created[0].emailVerifyTokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(created[0].unsubscribeToken).toMatch(/^[0-9a-f]{48}$/);
    expect(
      new Date(String(created[0].emailVerifyTokenExpiresAt)).getTime(),
    ).toBeGreaterThan(Date.now());
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toContain('Verifica tu correo');
    expect(sent[0].html).toContain('https://eduscout.cl/verificar?token=');
    expect(result.candidate.emailVerified).toBe(false);
  });
});

describe('CandidatesService — verificación de correo y baja', () => {
  it('verifica el correo con un token válido y lo consume', async () => {
    const token = 'token-verificacion';
    const candidate = makeCandidate({
      emailVerifyTokenHash: hashOf(token),
      emailVerifyTokenExpiresAt: new Date(Date.now() + 60_000),
    });
    const updates: RepoUpdateData[] = [];

    const service = buildService({
      findByEmailVerifyTokenHash: (hash: string) =>
        Promise.resolve(hash === hashOf(token) ? candidate : undefined),
      update: (_id: number, data: RepoUpdateData) => {
        updates.push(data);
        return Promise.resolve({ ...candidate, ...data });
      },
    });

    const result = await service.verifyEmail(token);
    expect(result.message).toContain('verificado');
    expect(updates[0].emailVerifiedAt).toBeInstanceOf(Date);
    expect(updates[0].emailVerifyTokenHash).toBeNull();
    expect(updates[0].emailSuppressedAt).toBeNull();
  });

  it('escapa el nombre del postulante en el HTML del correo de verificación', async () => {
    const sent: MailSnapshot[] = [];
    const unverified = makeCandidate({ name: '<script>alert("x")</script> Ana' });
    const service = buildService(
      {
        findById: () => Promise.resolve(unverified),
        update: (_id: number, data: RepoUpdateData) =>
          Promise.resolve({ ...unverified, ...data }),
      },
      {
        sendMail: (message) => {
          sent.push(message);
          return Promise.resolve(true);
        },
      },
      { FRONTEND_URL: 'https://eduscout.cl' },
    );

    await service.resendVerification(1);
    expect(sent[0].html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; Ana');
    expect(sent[0].html).not.toContain('<script>');
  });

  it('rechaza tokens de verificación inválidos o expirados', async () => {
    const token = 'token-vencido';
    const candidate = makeCandidate({
      emailVerifyTokenHash: hashOf(token),
      emailVerifyTokenExpiresAt: new Date(Date.now() - 1000),
    });
    const service = buildService({
      findByEmailVerifyTokenHash: () => Promise.resolve(candidate),
    });

    await expect(service.verifyEmail(token)).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(service.verifyEmail('otro')).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('reenvía la verificación solo si el correo sigue pendiente', async () => {
    const updates: RepoUpdateData[] = [];
    const sent: MailSnapshot[] = [];
    const unverified = makeCandidate();
    const service = buildService(
      {
        findById: () => Promise.resolve(unverified),
        update: (_id: number, data: RepoUpdateData) => {
          updates.push(data);
          return Promise.resolve({ ...unverified, ...data });
        },
      },
      {
        sendMail: (message) => {
          sent.push(message);
          return Promise.resolve(true);
        },
      },
      { FRONTEND_URL: 'https://eduscout.cl' },
    );

    const result = await service.resendVerification(1);
    expect(result.message).toContain('nuevo enlace');
    expect(updates[0].emailVerifyTokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(sent).toHaveLength(1);

    const verified = makeCandidate({ emailVerifiedAt: new Date() });
    const verifiedService = buildService(
      { findById: () => Promise.resolve(verified) },
      {
        sendMail: () => {
          throw new Error('no debe enviar');
        },
      },
    );
    expect((await verifiedService.resendVerification(1)).message).toContain(
      'ya está verificado',
    );
  });

  it('da de baja los correos con el token y rechaza tokens desconocidos', async () => {
    const candidate = makeCandidate({ unsubscribeToken: 'baja-ok' });
    const updates: RepoUpdateData[] = [];
    const service = buildService({
      findByUnsubscribeToken: (token: string) =>
        Promise.resolve(token === 'baja-ok' ? candidate : undefined),
      update: (_id: number, data: RepoUpdateData) => {
        updates.push(data);
        return Promise.resolve({ ...candidate, ...data });
      },
    });

    const result = await service.unsubscribe('baja-ok');
    expect(result.message).toContain('baja');
    expect(updates[0].notifyByEmail).toBe(false);
    await expect(service.unsubscribe('otro')).rejects.toThrow(NotFoundException);
  });
});

describe('CandidatesService — preferencias y vinculación de Telegram', () => {
  it('actualiza las preferencias de notificación y las refleja en el perfil', async () => {
    const candidate = makeCandidate();
    const captured: RepoUpdateData[] = [];

    const service = buildService({
      findById: () => Promise.resolve(candidate),
      update: (_id: number, data: RepoUpdateData) => {
        captured.push(data);
        return Promise.resolve({ ...candidate, ...data });
      },
    });

    const profile = await service.updateProfile(1, {
      notifyByEmail: false,
      notifyByTelegram: true,
    });

    expect(captured[0].notifyByEmail).toBe(false);
    expect(captured[0].notifyByTelegram).toBe(true);
    expect(profile.notifications).toEqual({
      email: false,
      telegram: true,
      telegramLinked: false,
    });
  });

  it('limpia emailSuppressedAt al reactivar correos desde el perfil', async () => {
    const suppressed = makeCandidate({
      notifyByEmail: false,
      emailSuppressedAt: new Date('2026-12-01T00:00:00Z'),
    });
    const captured: RepoUpdateData[] = [];

    const service = buildService({
      findById: () => Promise.resolve(suppressed),
      update: (_id: number, data: RepoUpdateData) => {
        captured.push(data);
        return Promise.resolve({ ...suppressed, ...data });
      },
    });

    const profile = await service.updateProfile(1, { notifyByEmail: true });

    expect(captured[0].emailSuppressedAt).toBeNull();
    expect(profile.emailSuppressed).toBe(false);
  });

  it('genera un enlace de vinculación con el usuario del bot', async () => {
    const candidate = makeCandidate();
    const stored: string[] = [];
    const expirations: Date[] = [];

    const service = buildService(
      {
        findById: () => Promise.resolve(candidate),
        setTelegramLinkToken: (_id: number, token: string, expiresAt: Date) => {
          stored.push(token);
          expirations.push(expiresAt);
          return Promise.resolve({
            ...candidate,
            telegramLinkToken: token,
            telegramLinkTokenExpiresAt: expiresAt,
          });
        },
      },
      undefined,
      { TELEGRAM_BOT_USERNAME: 'EduScoutBot' },
    );

    const link = await service.createTelegramLink(1);

    expect(link.code).toMatch(/^[0-9a-f]{48}$/);
    expect(link.url).toBe(`https://t.me/EduScoutBot?start=${link.code}`);
    expect(link.linked).toBe(false);
    expect(stored).toEqual([link.code]);
    expect(expirations[0].getTime()).toBeGreaterThan(Date.now());
  });

  it('vincula el chat al postulante y desvincula al dueño anterior del chat', async () => {
    const candidate = makeCandidate({
      id: 1,
      name: 'Roberto Díaz',
      telegramLinkTokenExpiresAt: new Date(Date.now() + 60 * 1000),
    });
    const previous = makeCandidate({ id: 2, telegramChatId: '555' });
    const unlinked: number[] = [];
    const linked: Array<[number, string]> = [];

    const service = buildService({
      findByTelegramLinkToken: (token: string) =>
        Promise.resolve(token === 'tok-valido' ? candidate : undefined),
      findByTelegramChatId: () => Promise.resolve(previous),
      unlinkTelegram: (id: number) => {
        unlinked.push(id);
        return Promise.resolve({ ...previous, telegramChatId: null });
      },
      linkTelegram: (id: number, chatId: string) => {
        linked.push([id, chatId]);
        return Promise.resolve({ ...candidate, telegramChatId: chatId });
      },
    });

    const result = await service.completeTelegramLink('tok-valido', '555');

    expect(result).toEqual({ name: 'Roberto Díaz' });
    expect(unlinked).toEqual([2]);
    expect(linked).toEqual([[1, '555']]);
  });

  it('rechaza un token de vinculación inválido', async () => {
    const service = buildService({
      findByTelegramLinkToken: () => Promise.resolve(undefined),
    });

    await expect(
      service.completeTelegramLink('token-malo', '555'),
    ).rejects.toThrow(NotFoundException);
  });

  it('rechaza un token de vinculación expirado', async () => {
    const candidate = makeCandidate({
      id: 1,
      telegramLinkToken: 'tok-expirado',
      telegramLinkTokenExpiresAt: new Date(Date.now() - 1000),
    });
    let linkCalled = false;

    const service = buildService({
      findByTelegramLinkToken: () => Promise.resolve(candidate),
      linkTelegram: () => {
        linkCalled = true;
        return Promise.resolve(candidate);
      },
    });

    await expect(
      service.completeTelegramLink('tok-expirado', '555'),
    ).rejects.toThrow(NotFoundException);
    expect(linkCalled).toBe(false);
  });

  it('desvincula por chat y retorna false si no hay coincidencia', async () => {
    const candidate = makeCandidate({ id: 1, telegramChatId: '555' });
    const unlinked: number[] = [];

    const service = buildService({
      findByTelegramChatId: (chatId: string) =>
        Promise.resolve(chatId === '555' ? candidate : undefined),
      unlinkTelegram: (id: number) => {
        unlinked.push(id);
        return Promise.resolve({ ...candidate, telegramChatId: null });
      },
    });

    expect(await service.unlinkTelegramByChatId('555')).toBe(true);
    expect(await service.unlinkTelegramByChatId('000')).toBe(false);
    expect(unlinked).toEqual([1]);
  });

  it('desvincula desde el perfil y confirma el mensaje', async () => {
    const candidate = makeCandidate({ id: 1, telegramChatId: '555' });
    const unlinked: number[] = [];

    const service = buildService({
      findById: () => Promise.resolve(candidate),
      unlinkTelegram: (id: number) => {
        unlinked.push(id);
        return Promise.resolve({ ...candidate, telegramChatId: null });
      },
    });

    const result = await service.unlinkTelegram(1);

    expect(result.message).toContain('desvinculado');
    expect(unlinked).toEqual([1]);
  });
});

describe('CandidatesService — cuentas sin contraseña (Google / Magic Link)', () => {
  it('rechaza login con contraseña en cuentas sin passwordHash', async () => {
    const service = buildService({
      findByEmail: () =>
        Promise.resolve(makeCandidate({ passwordHash: null, authProvider: 'google' })),
    });

    await expect(
      service.login({ email: 'roberto@mail.com', password: 'cualquiera' }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rechaza el cambio de contraseña en cuentas sin passwordHash', async () => {
    const service = buildService({
      findById: () =>
        Promise.resolve(makeCandidate({ passwordHash: null, authProvider: 'magic_link' })),
    });

    await expect(
      service.changePassword(1, {
        currentPassword: 'actual',
        newPassword: 'nueva-clave-9',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('permite crear una contraseña mediante el flujo de recuperación', async () => {
    const token = 'token-reset';
    const candidate = makeCandidate({
      passwordHash: null,
      authProvider: 'google',
      resetTokenHash: hashOf(token),
      resetTokenExpiresAt: new Date(Date.now() + 60_000),
    });
    let savedHash: string | null = null;
    const service = buildService({
      findByResetTokenHash: () => Promise.resolve(candidate),
      setPassword: (_id: number, passwordHash: string) => {
        savedHash = passwordHash;
        return Promise.resolve({ ...candidate, passwordHash });
      },
    });

    await service.resetPassword(token, 'nueva-clave-9');
    expect(savedHash).toBeTruthy();
    expect(await verifyPassword('nueva-clave-9', savedHash)).toBe(true);
  });
});