import { describe, expect, it } from 'bun:test';
import { toCandidateProfile } from './candidate-profile';

describe('toCandidateProfile', () => {
  const baseSource = {
    id: 1,
    name: 'Ana Pérez',
    email: 'ana@mail.com',
    phone: '+56912345678',
    cvFileName: null,
    cvMimeType: null,
    cvSizeBytes: null,
    cvStatus: 'pending',
    cvUploadedAt: null,
    notifyByEmail: true,
    notifyByTelegram: false,
    telegramChatId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  it('incluye authProvider=google y hasPassword=false para cuentas creadas con Google', () => {
    const profile = toCandidateProfile({
      ...baseSource,
      authProvider: 'google',
      passwordHash: null,
    });

    expect(profile.authProvider).toBe('google');
    expect(profile.hasPassword).toBe(false);
  });

  it('incluye authProvider=local y hasPassword=true para cuentas con contraseña', () => {
    const profile = toCandidateProfile({
      ...baseSource,
      authProvider: 'local',
      passwordHash: 'salt:hash',
    });

    expect(profile.authProvider).toBe('local');
    expect(profile.hasPassword).toBe(true);
  });

  it('incluye authProvider=magic_link y hasPassword=false para cuentas con magic link', () => {
    const profile = toCandidateProfile({
      ...baseSource,
      authProvider: 'magic_link',
      passwordHash: null,
    });

    expect(profile.authProvider).toBe('magic_link');
    expect(profile.hasPassword).toBe(false);
  });
});