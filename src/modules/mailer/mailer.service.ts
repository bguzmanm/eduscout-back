import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import nodemailer, { Transporter } from 'nodemailer';
import { sql } from 'drizzle-orm';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DRIZZLE_PROVIDER } from '../database/database.module';
import * as schema from '../../db/schema';

export interface MailMessage {
  to: string;
  subject: string;
  text?: string;
  html: string;
  headers?: Record<string, string>;
}

/**
 * Detecta rechazos SMTP permanentes inequívocamente ligados al buzón del
 * destinatario (550/551). Excluye 552 (cuota/tamaño, suele ser temporal),
 * 553/554 (sintaxis, política o spam) y errores de autenticación o remitente.
 */
export function isPermanentRecipientFailure(
  responseCode: unknown,
  errorMessage: string,
): boolean {
  if (responseCode !== 550 && responseCode !== 551) return false;
  if (
    /sender|from address|relay|authenticat|credential|login|spam|policy|reputation|quota|size/i.test(
      errorMessage,
    )
  ) {
    return false;
  }
  return /user unknown|no such user|unknown user|does not exist|mailbox not found|recipient rejected|invalid recipient|address rejected/i.test(
    errorMessage,
  );
}

@Injectable()
export class MailerService {
  private readonly logger = new Logger(MailerService.name);
  private readonly transporter: Transporter | null;

  constructor(
    private readonly configService: ConfigService,
    @Inject(DRIZZLE_PROVIDER)
    private readonly db: PostgresJsDatabase<typeof schema>,
  ) {
    const host = this.configService.get<string>('SMTP_HOST');
    if (host) {
      this.transporter = nodemailer.createTransport({
        host,
        port: Number(this.configService.get<string>('SMTP_PORT', '587')),
        secure: this.configService.get<string>('SMTP_SECURE') === 'true',
        auth: {
          user: this.configService.get<string>('SMTP_USER', ''),
          pass: this.configService.get<string>('SMTP_PASS', ''),
        },
      });
      this.logger.log('SMTP configurado para el envío de correos');
    } else {
      this.transporter = null;
      this.logger.warn(
        'SMTP no configurado: los correos se loguearán en consola en vez de enviarse',
      );
    }
  }

  get isConfigured(): boolean {
    return this.transporter !== null;
  }

  async sendMail(message: MailMessage): Promise<boolean> {
    if (!this.transporter) {
      const plainText =
        message.text ??
        message.html
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
      this.logger.log(
        `[DEV] Correo para ${message.to}: "${message.subject}"\n${plainText}`,
      );
      return false;
    }

    try {
      await this.transporter.sendMail({
        from: this.configService.get<string>(
          'SMTP_FROM',
          'EduScout <no-reply@eduscout.cl>',
        ),
        to: message.to,
        subject: message.subject,
        text: message.text,
        html: message.html,
        ...(message.headers ? { headers: message.headers } : {}),
      });
      return true;
    } catch (error) {
      const responseCode = (error as { responseCode?: number }).responseCode;
      const errorMessage = (error as Error).message;
      this.logger.error(
        `No se pudo enviar el correo a ${message.to}: ${errorMessage}`,
      );
      // Solo se suprime ante un rechazo permanente 550/551 que apunte al
      // destinatario. Errores 552 (cuota), 553/554 (política/spam), de
      // autenticación o remitente no marcan cuentas como rebotadas.
      if (isPermanentRecipientFailure(responseCode, errorMessage)) {
        await this.suppressEmail(message.to);
      }
      return false;
    }
  }

  private async suppressEmail(email: string): Promise<void> {
    try {
      const now = new Date();
      await this.db
        .update(schema.candidates)
        .set({ notifyByEmail: false, emailSuppressedAt: now, updatedAt: now })
        .where(sql`lower(${schema.candidates.email}) = ${email.toLowerCase()}`);
      this.logger.warn(
        `Correo suprimido por rebote permanente: ${email}`,
      );
    } catch (error) {
      this.logger.error(
        `No se pudo suprimir el correo ${email}: ${(error as Error).message}`,
      );
    }
  }
}