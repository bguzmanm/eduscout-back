import {
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { hashPassword, verifyPassword } from '../../common/utils/password';

export interface TokenPayload {
  sub: string;
  exp: number;
  role?: 'admin' | 'candidate';
  /** Versión del token del candidato; se compara con `candidates.token_version`. */
  tv?: number;
}

export interface LoginResult {
  token: string;
  expiresAt: string;
  expiresIn: number;
}

const REQUIRED_PROD_SECRETS = [
  'ADMIN_PASSWORD',
  'ADMIN_TOKEN_SECRET',
  'CANDIDATE_TOKEN_SECRET',
];

@Injectable()
export class AuthService {
  private readonly username: string;
  private readonly passwordHash: Promise<string>;
  private readonly ttlMs: number;
  private readonly candidateTtlMs: number;
  private readonly adminJwt: JwtService;
  private readonly candidateJwt: JwtService;

  constructor(private readonly configService: ConfigService) {
    const nodeEnv = this.configService.get<string>('NODE_ENV', 'development');

    if (nodeEnv === 'production') {
      const missingSecrets = REQUIRED_PROD_SECRETS.filter(
        (key) => !this.configService.get<string>(key),
      );
      if (missingSecrets.length > 0) {
        throw new Error(
          `Faltan variables de entorno obligatorias en producción: ${missingSecrets.join(', ')}`,
        );
      }
    }

    this.username = this.configService.get<string>(
      'ADMIN_USERNAME',
      'admin',
    );
    const password = this.configService.get<string>(
      'ADMIN_PASSWORD',
      'cambia-esta-password',
    );
    this.passwordHash = hashPassword(password);
    this.ttlMs = Number(
      this.configService.get('ADMIN_TOKEN_TTL_MS', '7200000'),
    );
    this.candidateTtlMs = Number(
      this.configService.get('CANDIDATE_TOKEN_TTL_MS', '604800000'),
    );

    const adminSecret = this.configService.get<string>(
      'ADMIN_TOKEN_SECRET',
      'dev-token-secret-eduscout-cambiar-en-produccion',
    );
    const candidateSecret = this.configService.get<string>(
      'CANDIDATE_TOKEN_SECRET',
      'dev-candidate-secret-eduscout-cambiar-en-produccion',
    );

    this.adminJwt = new JwtService({
      secret: adminSecret,
      signOptions: { expiresIn: Math.floor(this.ttlMs / 1000) },
    });
    this.candidateJwt = new JwtService({
      secret: candidateSecret,
      signOptions: { expiresIn: Math.floor(this.candidateTtlMs / 1000) },
    });
  }

  async login(username: string, password: string): Promise<LoginResult> {
    const usernameMatches = timingSafeEqual(
      createHmac('sha256', username).digest(),
      createHmac('sha256', this.username).digest(),
    );
    const passwordMatches = await verifyPassword(
      password,
      await this.passwordHash,
    );

    if (!usernameMatches || !passwordMatches) {
      throw new UnauthorizedException('Credenciales inválidas');
    }

    const now = Date.now();
    const token = this.adminJwt.sign({ sub: this.username, role: 'admin' });

    return {
      token,
      expiresAt: new Date(now + this.ttlMs).toISOString(),
      expiresIn: this.ttlMs,
    };
  }

  issueCandidateToken(candidateId: number, tokenVersion: number): LoginResult {
    const now = Date.now();
    const token = this.candidateJwt.sign({
      sub: `candidate:${candidateId}`,
      role: 'candidate',
      tv: tokenVersion,
    });

    return {
      token,
      expiresAt: new Date(now + this.candidateTtlMs).toISOString(),
      expiresIn: this.candidateTtlMs,
    };
  }

  verifyAdminToken(token: string): TokenPayload {
    try {
      const verified = this.adminJwt.verify<TokenPayload>(token);
      if (verified.role !== 'admin') {
        throw new UnauthorizedException('Token no autorizado para admin');
      }
      return { ...verified, exp: verified.exp * 1000 };
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error;
      throw new UnauthorizedException('Token admin inválido');
    }
  }

  verifyCandidateToken(token: string): TokenPayload {
    try {
      const verified = this.candidateJwt.verify<TokenPayload>(token);
      if (verified.role !== 'candidate') {
        throw new UnauthorizedException('Token no autorizado para candidato');
      }
      return { ...verified, exp: verified.exp * 1000 };
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error;
      throw new UnauthorizedException('Token de candidato inválido');
    }
  }
}