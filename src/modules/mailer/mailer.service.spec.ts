import { describe, expect, it } from 'bun:test';
import { isPermanentRecipientFailure } from './mailer.service';

describe('isPermanentRecipientFailure', () => {
  it('detecta rechazos permanentes 550/551 del destinatario', () => {
    expect(
      isPermanentRecipientFailure(550, '550 5.1.1 User unknown'),
    ).toBe(true);
    expect(
      isPermanentRecipientFailure(551, '551 mailbox not found for user'),
    ).toBe(true);
    expect(
      isPermanentRecipientFailure(550, '550 address rejected: does not exist'),
    ).toBe(true);
  });

  it('no suprime por códigos 552, 553 o 554 (cuota, sintaxis o política)', () => {
    expect(
      isPermanentRecipientFailure(552, '552 5.2.2 Mailbox full / over quota'),
    ).toBe(false);
    expect(
      isPermanentRecipientFailure(553, '553 Invalid recipient syntax'),
    ).toBe(false);
    expect(
      isPermanentRecipientFailure(554, '554 Message rejected: invalid policy'),
    ).toBe(false);
  });

  it('no suprime errores de remitente, autenticación o spam aunque sean 550', () => {
    expect(
      isPermanentRecipientFailure(550, '550 sender address rejected'),
    ).toBe(false);
    expect(
      isPermanentRecipientFailure(550, '550 authentication required'),
    ).toBe(false);
    expect(
      isPermanentRecipientFailure(550, '550 user unknown due to spam policy'),
    ).toBe(false);
  });

  it('ignora códigos no permanentes o ausentes', () => {
    expect(isPermanentRecipientFailure(450, 'User unknown')).toBe(false);
    expect(isPermanentRecipientFailure(undefined, 'User unknown')).toBe(false);
  });
});
