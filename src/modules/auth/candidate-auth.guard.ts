import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { eq } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DRIZZLE_PROVIDER } from '../database/database.module';
import * as schema from '../../db/schema';
import { AuthService } from './auth.service';

export interface AuthenticatedRequest extends Request {
  candidateId: number;
}

export function getCandidateId(request: Request): number {
  return (request as AuthenticatedRequest).candidateId;
}

@Injectable()
export class CandidateAuthGuard implements CanActivate {
  constructor(
    private readonly authService: AuthService,
    @Inject(DRIZZLE_PROVIDER)
    private readonly db: PostgresJsDatabase<typeof schema>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const header = request.headers['authorization'] as string | undefined;
    if (!header?.startsWith('Bearer ')) {
      throw new UnauthorizedException('Se requiere autenticación');
    }

    const payload = this.authService.verifyCandidateToken(
      header.slice('Bearer '.length),
    );

    const candidateId = Number(payload.sub.replace('candidate:', ''));
    if (!Number.isInteger(candidateId) || candidateId <= 0) {
      throw new UnauthorizedException('Token inválido');
    }

    // El token debe corresponder a la versión vigente del postulante: al
    // cambiar o restablecer la contraseña se incrementa y las sesiones
    // anteriores dejan de ser válidas.
    const [row] = await this.db
      .select({ tokenVersion: schema.candidates.tokenVersion })
      .from(schema.candidates)
      .where(eq(schema.candidates.id, candidateId))
      .limit(1);

    if (!row || row.tokenVersion !== payload.tv) {
      throw new UnauthorizedException(
        'Tu sesión ya no es válida. Inicia sesión nuevamente.',
      );
    }

    (request as AuthenticatedRequest).candidateId = candidateId;
    return true;
  }
}
