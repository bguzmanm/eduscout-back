import { describe, expect, it } from 'bun:test';
import { hashPassword, verifyPassword } from './password';

describe('password', () => {
  it('verifica una contraseña correctamente hasheada', async () => {
    const hashed = await hashPassword('mi-secreto');
    expect(hashed).toContain(':');
    expect(await verifyPassword('mi-secreto', hashed)).toBe(true);
  });

  it('rechaza una contraseña incorrecta', async () => {
    const hashed = await hashPassword('correcta');
    expect(await verifyPassword('incorrecta', hashed)).toBe(false);
  });

  it('genera un hash con salt distinto para el mismo password', async () => {
    const a = await hashPassword('repetida');
    const b = await hashPassword('repetida');
    expect(a).not.toBe(b);
    expect(await verifyPassword('repetida', a)).toBe(true);
    expect(await verifyPassword('repetida', b)).toBe(true);
  });

  it('rechaza un hash malformado', async () => {
    expect(await verifyPassword('cualquiera', 'sin-salt')).toBe(false);
    expect(await verifyPassword('cualquiera', '')).toBe(false);
  });
});