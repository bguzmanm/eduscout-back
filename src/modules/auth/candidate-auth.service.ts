import {
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'node:crypto';
import { toCandidateProfile } from '../../common/utils/candidate-profile';
import { MailerService } from '../mailer/mailer.service';
import { AuthService } from './auth.service';
import { CandidateAuthRepository, type CandidateAuthRow } from './candidate-auth.repository';
import { GoogleIdTokenVerifier } from './google-id-token.verifier';

const MAGIC_LINK_TTL_MS = 15 * 60 * 1000;
const GENERIC_MAGIC_LINK_MESSAGE =
  'Si el correo es válido, recibirás un enlace de acceso en unos minutos.';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function nameFromEmail(email: string): string {
  return email.split('@')[0].slice(0, 255) || 'Postulante';
}

@Injectable()
export class CandidateAuthService {
  private readonly logger = new Logger(CandidateAuthService.name);

  constructor(
    private readonly repository: CandidateAuthRepository,
    private readonly authService: AuthService,
    private readonly configService: ConfigService,
    private readonly mailerService: MailerService,
    private readonly googleVerifier: GoogleIdTokenVerifier,
  ) {}

  async loginWithGoogle(idToken: string) {
    const clientId = this.configService.get<string>('GOOGLE_CLIENT_ID');
    if (!clientId) {
      throw new ServiceUnavailableException(
        'El acceso con Google no está configurado',
      );
    }

    let payload;
    try {
      payload = await this.googleVerifier.verify(idToken, clientId);
    } catch (error) {
      this.logger.warn(
        `Validación de idToken de Google falló: ${(error as Error).message}`,
      );
      throw new UnauthorizedException(
        'No se pudo verificar tu cuenta de Google',
      );
    }

    if (!payload?.sub || !payload.email || !payload.email_verified) {
      throw new UnauthorizedException(
        'No se pudo verificar tu cuenta de Google',
      );
    }

    const email = payload.email.trim().toLowerCase();
    const now = new Date();
    let candidate = await this.repository.findByGoogleSub(payload.sub);

    if (!candidate) {
      const existing = await this.repository.findByEmail(email);
      if (existing) {
        // Vincula Google a la cuenta existente sin borrar su contraseña ni
        // cambiar su proveedor original.
        candidate = await this.repository.update(existing.id, {
          googleSub: payload.sub,
          ...(existing.emailVerifiedAt ? {} : { emailVerifiedAt: now }),
        });
      } else {
        const name = (payload.name?.trim() || nameFromEmail(email)).slice(
          0,
          255,
        );
        candidate = await this.repository.create({
          name,
          email,
          passwordHash: null,
          authProvider: 'google',
          googleSub: payload.sub,
          emailVerifiedAt: now,
          unsubscribeToken: randomBytes(24).toString('hex'),
        });
      }
    }

    return this.sessionFor(candidate);
  }

  async requestMagicLink(rawEmail: string) {
    const email = rawEmail.trim().toLowerCase();
    const rawToken = randomBytes(32).toString('hex');
    const tokenHash = this.hashToken(rawToken);
    const expiresAt = new Date(Date.now() + MAGIC_LINK_TTL_MS);

    await this.repository.createMagicLink({ email, tokenHash, expiresAt });

    const frontendUrl = this.configService
      .get<string>('FRONTEND_URL', 'http://localhost:3000')
      .replace(/\/$/, '');
    const verifyUrl = `${frontendUrl}/auth/verify?token=${rawToken}`;
    const existing = await this.repository.findByEmail(email);
    const greetingHtml = existing
      ? `Hola ${escapeHtml(existing.name)},`
      : 'Hola,';
    const greetingText = existing ? `Hola ${existing.name},` : 'Hola,';

    const html = `<p>${greetingHtml}</p>
<p>Recibimos una solicitud para ingresar a <strong>EduScout</strong>, el buscador chileno de cargos docentes y concursos académicos.</p>
<p>Usa este enlace para acceder a tu perfil y a tus alertas <strong>(válido por 15 minutos, de un solo uso)</strong>:</p>
<p><a href="${verifyUrl}">Ingresar a EduScout</a></p>
<p>Si el botón no funciona, copia y pega esta dirección en tu navegador:</p>
<p>${verifyUrl}</p>
<p>Si no solicitaste este acceso, ignora este mensaje.</p>
<p>— Equipo EduScout · eduscout.cl</p>`;
    const text = `${greetingText}\n\nRecibimos una solicitud para ingresar a EduScout.\n\nUsa este enlace para acceder a tu perfil y a tus alertas (válido por 15 minutos, de un solo uso):\n\n${verifyUrl}\n\nSi no solicitaste este acceso, ignora este mensaje.\n\n— Equipo EduScout · eduscout.cl`;

    const sent = await this.mailerService.sendMail({
      to: email,
      subject: 'Tu enlace de acceso a EduScout',
      html,
      text,
    });
    if (!sent) {
      this.logger.warn(`No se pudo enviar el enlace de acceso a ${email}`);
    }

    // Respuesta idéntica para correos registrados y no registrados: no revela
    // si la cuenta existe.
    return { message: GENERIC_MAGIC_LINK_MESSAGE };
  }

  async verifyMagicLink(token: string) {
    const now = new Date();
    const link = await this.repository.consumeMagicLink(
      this.hashToken(token),
      now,
    );
    if (!link) {
      throw new UnauthorizedException(
        'El enlace de acceso es inválido, ya fue utilizado o ha expirado',
      );
    }

    const email = link.email.trim().toLowerCase();
    let candidate = await this.repository.findByEmail(email);
    if (!candidate) {
      candidate = await this.repository.create({
        name: nameFromEmail(email),
        email,
        passwordHash: null,
        authProvider: 'magic_link',
        emailVerifiedAt: now,
        unsubscribeToken: randomBytes(24).toString('hex'),
      });
    } else if (!candidate.emailVerifiedAt) {
      // El enlace fue enviado al buzón: acredita la posesión del correo.
      candidate = await this.repository.update(candidate.id, {
        emailVerifiedAt: now,
      });
    }

    return this.sessionFor(candidate);
  }

  private sessionFor(candidate: CandidateAuthRow) {
    const session = this.authService.issueCandidateToken(
      candidate.id,
      candidate.tokenVersion,
    );
    return {
      token: session.token,
      candidate: toCandidateProfile(candidate),
    };
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}
