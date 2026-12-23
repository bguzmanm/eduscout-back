import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'node:crypto';
import { AuthService } from '../auth/auth.service';
import { hashPassword, verifyPassword } from '../../common/utils/password';
import { MailerService } from '../mailer/mailer.service';
import { CandidatesRepository, type CvFile } from './candidates.repository';

const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;
const EMAIL_VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
const TELEGRAM_LINK_TTL_MS = 30 * 60 * 1000;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Sanea un valor de atribución: recorta, normaliza a minúsculas, quita
// caracteres de control y limita el largo. Null cuando no aporta información.
function normalizeAttributionValue(
  value: string | undefined,
  maxLength: number,
): string | null {
  if (!value) return null;
  const clean = Array.from(value)
    .filter((char) => {
      const code = char.charCodeAt(0);
      return code > 0x1f && code !== 0x7f;
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  if (!clean) return null;
  return clean.slice(0, maxLength);
}

// El referrer puede llegar como URL completa; sólo interesa el dominio, que es
// lo que permite agrupar registros por canal.
function normalizeReferrer(value: string | undefined): string | null {
  const clean = normalizeAttributionValue(value, 255);
  if (!clean) return null;
  try {
    return new URL(clean.includes('://') ? clean : `https://${clean}`).host;
  } catch {
    return clean;
  }
}

export interface RegistrationAttribution {
  acquisitionSource?: string;
  acquisitionMedium?: string;
  acquisitionCampaign?: string;
  acquisitionReferrer?: string;
}

@Injectable()
export class CandidatesService {
  private readonly logger = new Logger(CandidatesService.name);

  constructor(
    private readonly candidatesRepository: CandidatesRepository,
    private readonly authService: AuthService,
    private readonly configService: ConfigService,
    private readonly mailerService: MailerService,
  ) {}

  async register(data: {
    name: string;
    email: string;
    password: string;
  } & RegistrationAttribution) {
    const email = data.email.trim().toLowerCase();
    const existing = await this.candidatesRepository.findByEmail(email);
    if (existing) {
      throw new ConflictException(
        'No se pudo completar el registro. Verifica tus datos e inténtalo nuevamente.',
      );
    }

    const passwordHash = await hashPassword(data.password);
    const verifyToken = randomBytes(32).toString('hex');
    const candidate = await this.candidatesRepository.create({
      name: data.name.trim(),
      email,
      passwordHash,
      emailVerifyTokenHash: this.hashToken(verifyToken),
      emailVerifyTokenExpiresAt: new Date(Date.now() + EMAIL_VERIFY_TTL_MS),
      unsubscribeToken: randomBytes(24).toString('hex'),
      ...this.normalizeAttribution(data),
    });
    await this.sendVerificationEmail(candidate, verifyToken);

    const session = this.authService.issueCandidateToken(
      candidate.id,
      candidate.tokenVersion,
    );
    return { token: session.token, candidate: this.toProfile(candidate) };
  }

  async login(data: { email: string; password: string }) {
    const email = data.email.trim().toLowerCase();
    const candidate = await this.candidatesRepository.findByEmail(email);
    if (
      !candidate ||
      !(await verifyPassword(data.password, candidate.passwordHash))
    ) {
      throw new UnauthorizedException('Correo o contraseña incorrectos');
    }

    const session = this.authService.issueCandidateToken(
      candidate.id,
      candidate.tokenVersion,
    );
    return { token: session.token, candidate: this.toProfile(candidate) };
  }

  async getProfile(id: number) {
    const candidate = await this.findOrThrow(id);
    return this.toProfile(candidate);
  }

  async updateProfile(
    id: number,
    data: {
      name?: string;
      phone?: string | null;
      notifyByEmail?: boolean;
      notifyByTelegram?: boolean;
      digestFrequency?: 'instant' | 'weekly';
    },
  ) {
    const candidate = await this.findOrThrow(id);
    const updated = await this.candidatesRepository.update(id, {
      name: data.name?.trim() || candidate.name,
      phone: data.phone === undefined ? candidate.phone : data.phone,
      notifyByEmail: data.notifyByEmail ?? candidate.notifyByEmail,
      notifyByTelegram: data.notifyByTelegram ?? candidate.notifyByTelegram,
      digestFrequency: data.digestFrequency ?? candidate.digestFrequency,
      ...(data.notifyByEmail === true ? { emailSuppressedAt: null } : {}),
    });
    return this.toProfile(updated);
  }

  async verifyEmail(token: string) {
    const candidate =
      await this.candidatesRepository.findByEmailVerifyTokenHash(
        this.hashToken(token),
      );
    if (
      !candidate ||
      !candidate.emailVerifyTokenExpiresAt ||
      candidate.emailVerifyTokenExpiresAt.getTime() < Date.now()
    ) {
      throw new UnauthorizedException(
        'El enlace de verificación es inválido o ha expirado',
      );
    }

    await this.candidatesRepository.update(candidate.id, {
      emailVerifiedAt: new Date(),
      emailVerifyTokenHash: null,
      emailVerifyTokenExpiresAt: null,
      emailSuppressedAt: null,
    });
    return {
      message: 'Correo verificado con éxito. Ya puedes activar tus alertas.',
    };
  }

  async resendVerification(id: number) {
    const candidate = await this.findOrThrow(id);
    if (candidate.emailVerifiedAt) {
      return { message: 'Tu correo ya está verificado.' };
    }

    const verifyToken = randomBytes(32).toString('hex');
    const updated = await this.candidatesRepository.update(id, {
      emailVerifyTokenHash: this.hashToken(verifyToken),
      emailVerifyTokenExpiresAt: new Date(Date.now() + EMAIL_VERIFY_TTL_MS),
    });
    await this.sendVerificationEmail(updated, verifyToken);
    return {
      message:
        'Te enviamos un nuevo enlace de verificación. Revisa tu bandeja de entrada y spam.',
    };
  }

  async unsubscribe(token: string) {
    const candidate =
      await this.candidatesRepository.findByUnsubscribeToken(token);
    if (!candidate) {
      throw new NotFoundException('Enlace de baja inválido');
    }
    await this.candidatesRepository.update(candidate.id, {
      notifyByEmail: false,
    });
    return {
      message:
        'Te dimos de baja de los correos de alertas. Puedes reactivarlos cuando quieras desde tu perfil.',
    };
  }

  private async sendVerificationEmail(
    candidate: { name: string; email: string },
    token: string,
  ) {
    const frontendUrl = this.configService
      .get<string>('FRONTEND_URL', 'http://localhost:3000')
      .replace(/\/$/, '');
    const verifyUrl = `${frontendUrl}/verificar?token=${token}`;
    const safeName = escapeHtml(candidate.name);
    const html = `<p>Hola ${safeName},</p>
<p>Gracias por crear tu cuenta en <strong>EduScout</strong>, el buscador chileno de cargos docentes y concursos académicos.</p>
<p>Confirma tu correo electrónico para poder activar alertas y recibir avisos de nuevas ofertas <strong>(enlace válido por 24 horas)</strong>:</p>
<p><a href="${verifyUrl}">Verificar mi correo</a></p>
<p>Si el botón no funciona, copia y pega esta dirección en tu navegador:</p>
<p>${verifyUrl}</p>
<p>Si no creaste esta cuenta, ignora este mensaje.</p>
<p>— Equipo EduScout · eduscout.cl</p>`;
    const text = `Hola ${candidate.name},\n\nGracias por crear tu cuenta en EduScout.\n\nConfirma tu correo electrónico para activar alertas y recibir avisos de nuevas ofertas (enlace válido por 24 horas):\n\n${verifyUrl}\n\nSi no creaste esta cuenta, ignora este mensaje.\n\n— Equipo EduScout · eduscout.cl`;
    const sent = await this.mailerService.sendMail({
      to: candidate.email,
      subject: 'Verifica tu correo — EduScout',
      html,
      text,
    });
    if (!sent) {
      this.logger.warn(
        `No se pudo enviar el correo de verificación a ${candidate.email}`,
      );
    }
  }

  async createTelegramLink(id: number) {
    const candidate = await this.findOrThrow(id);
    const token = randomBytes(24).toString('hex');
    await this.candidatesRepository.setTelegramLinkToken(
      id,
      token,
      new Date(Date.now() + TELEGRAM_LINK_TTL_MS),
    );
    const botUsername = this.configService.get<string>('TELEGRAM_BOT_USERNAME');
    const url = botUsername
      ? `https://t.me/${botUsername}?start=${token}`
      : '';
    return { url, code: token, linked: Boolean(candidate.telegramChatId) };
  }

  async completeTelegramLink(token: string, chatId: string) {
    const candidate =
      await this.candidatesRepository.findByTelegramLinkToken(token);
    if (
      !candidate ||
      !candidate.telegramLinkTokenExpiresAt ||
      candidate.telegramLinkTokenExpiresAt.getTime() < Date.now()
    ) {
      throw new NotFoundException('Token de vinculación inválido o expirado');
    }

    const previous =
      await this.candidatesRepository.findByTelegramChatId(chatId);
    if (previous && previous.id !== candidate.id) {
      await this.candidatesRepository.unlinkTelegram(previous.id);
    }

    const updated = await this.candidatesRepository.linkTelegram(
      candidate.id,
      chatId,
    );
    return { name: updated.name };
  }

  async unlinkTelegram(id: number) {
    await this.findOrThrow(id);
    await this.candidatesRepository.unlinkTelegram(id);
    return { message: 'Telegram desvinculado con éxito' };
  }

  async unlinkTelegramByChatId(chatId: string) {
    const candidate =
      await this.candidatesRepository.findByTelegramChatId(chatId);
    if (!candidate) return false;
    await this.candidatesRepository.unlinkTelegram(candidate.id);
    return true;
  }

  async changePassword(id: number, data: {
    currentPassword: string;
    newPassword: string;
  }) {
    const candidate = await this.findOrThrow(id);
    if (!(await verifyPassword(data.currentPassword, candidate.passwordHash))) {
      throw new UnauthorizedException('La contraseña actual es incorrecta');
    }

    const updated = await this.candidatesRepository.setPassword(
      id,
      await hashPassword(data.newPassword),
    );
    // La versión cambió: se emite un token nuevo para que la sesión actual
    // siga funcionando y las demás queden invalidadas.
    const session = this.authService.issueCandidateToken(
      id,
      updated.tokenVersion,
    );
    return {
      message: 'Contraseña actualizada con éxito',
      token: session.token,
    };
  }

  async requestPasswordReset(email: string) {
    const normalized = email.trim().toLowerCase();
    const candidate = await this.candidatesRepository.findByEmail(normalized);
    if (!candidate) {
      this.logger.warn(
        `Solicitud de reset para correo no registrado: ${normalized}`,
      );
      return {
        message:
          'Si el correo está registrado, recibirás un enlace para restablecer tu contraseña.',
      };
    }

    const resetToken = randomBytes(32).toString('hex');
    const resetTokenHash = this.hashResetToken(resetToken);
    await this.candidatesRepository.update(candidate.id, {
      resetTokenHash,
      resetTokenExpiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS),
    });

    const frontendUrl = this.configService.get<string>(
      'FRONTEND_URL',
      'http://localhost:3000',
    );
    const resetUrl = `${frontendUrl.replace(/\/$/, '')}/recuperar?token=${resetToken}`;
    const safeName = escapeHtml(candidate.name);
    const html = `<p>Hola ${safeName},</p>
<p>Recibimos una solicitud para restablecer la contraseña de tu cuenta en <strong>EduScout</strong>, el buscador chileno de cargos docentes y concursos académicos.</p>
<p>Este enlace permite crear una contraseña nueva <strong>(válido por 60 minutos)</strong>:</p>
<p><a href="${resetUrl}">Restablecer mi contraseña</a></p>
<p>Si el botón no funciona, copia y pega esta dirección en tu navegador:</p>
<p>${resetUrl}</p>
<p>Si no has solicitado este cambio, no es necesario hacer nada: tu contraseña seguirá siendo la misma.</p>
<p>¿Dudas? Escríbenos a <a href="mailto:no-reply@eduscout.cl">no-reply@eduscout.cl</a>.</p>
<p>— Equipo EduScout · eduscout.cl</p>`;
    const text = `Hola ${candidate.name},

Recibimos una solicitud para restablecer la contraseña de tu cuenta en EduScout, el buscador chileno de cargos docentes y concursos académicos.

Este enlace permite crear una contraseña nueva (válido por 60 minutos):

${resetUrl}

Si no has solicitado este cambio, no es necesario hacer nada: tu contraseña seguirá siendo la misma.

¿Dudas? Escríbenos a no-reply@eduscout.cl.

— Equipo EduScout · eduscout.cl`;
    await this.mailerService.sendMail({
      to: candidate.email,
      subject: 'Recuperación de contraseña — EduScout',
      html,
      text,
    });

    return {
      message:
        'Si el correo está registrado, recibirás un enlace para restablecer tu contraseña.',
    };
  }

  async resetPassword(token: string, newPassword: string) {
    const resetTokenHash = this.hashResetToken(token);
    const candidate =
      await this.candidatesRepository.findByResetTokenHash(resetTokenHash);
    if (
      !candidate ||
      !candidate.resetTokenExpiresAt ||
      candidate.resetTokenExpiresAt.getTime() < Date.now()
    ) {
      throw new UnauthorizedException(
        'El enlace de recuperación es inválido o ha expirado',
      );
    }

    await this.candidatesRepository.setPassword(
      candidate.id,
      await hashPassword(newPassword),
      { clearResetToken: true },
    );
    return {
      message: 'Contraseña actualizada con éxito. Ya puedes iniciar sesión.',
    };
  }

  private hashResetToken(token: string): string {
    return this.hashToken(token);
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private normalizeAttribution(data: RegistrationAttribution) {
    return {
      acquisitionSource: normalizeAttributionValue(data.acquisitionSource, 100),
      acquisitionMedium: normalizeAttributionValue(data.acquisitionMedium, 100),
      acquisitionCampaign: normalizeAttributionValue(
        data.acquisitionCampaign,
        150,
      ),
      acquisitionReferrer: normalizeReferrer(data.acquisitionReferrer),
    };
  }

  async uploadCv(id: number, file: CvFile) {
    await this.findOrThrow(id);
    const updated = await this.candidatesRepository.saveCv(id, file);
    return {
      profile: this.toProfile(updated),
      message: 'CV subido con éxito',
    };
  }

  async getCv(id: number): Promise<CvFile | null> {
    const cv = await this.candidatesRepository.findCvById(id);
    if (!cv) {
      throw new NotFoundException('Postulante no encontrado');
    }
    if (!cv.cvData || !cv.cvFileName || !cv.cvMimeType) {
      return null;
    }
    return {
      fileName: cv.cvFileName,
      mimeType: cv.cvMimeType,
      sizeBytes: cv.cvSizeBytes ?? cv.cvData.length,
      data: Buffer.from(cv.cvData),
    };
  }

  private async findOrThrow(id: number) {
    const candidate = await this.candidatesRepository.findById(id);
    if (!candidate) {
      throw new NotFoundException('Postulante no encontrado');
    }
    return candidate;
  }

  private toProfile(candidate: {
    id: number;
    name: string;
    email: string;
    phone: string | null;
    cvFileName: string | null;
    cvMimeType: string | null;
    cvSizeBytes: number | null;
    cvStatus: string;
    cvUploadedAt: Date | null;
    notifyByEmail: boolean;
    notifyByTelegram: boolean;
    telegramChatId: string | null;
    emailVerifiedAt?: Date | null;
    emailSuppressedAt?: Date | null;
    digestFrequency?: string | null;
    createdAt: Date;
    updatedAt: Date;
  }) {
    return {
      id: candidate.id,
      name: candidate.name,
      email: candidate.email,
      phone: candidate.phone,
      emailVerified: Boolean(candidate.emailVerifiedAt),
      emailSuppressed: Boolean(candidate.emailSuppressedAt),
      digestFrequency:
        candidate.digestFrequency === 'weekly' ? 'weekly' : 'instant',
      cv: {
        fileName: candidate.cvFileName,
        mimeType: candidate.cvMimeType,
        sizeBytes: candidate.cvSizeBytes,
        status: candidate.cvStatus,
        uploadedAt: candidate.cvUploadedAt,
      },
      notifications: {
        email: candidate.notifyByEmail,
        telegram: candidate.notifyByTelegram,
        telegramLinked: Boolean(candidate.telegramChatId),
      },
      createdAt: candidate.createdAt,
      updatedAt: candidate.updatedAt,
    };
  }
}