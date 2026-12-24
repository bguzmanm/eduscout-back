import { Injectable } from '@nestjs/common';
import { OAuth2Client } from 'google-auth-library';

export interface GoogleIdTokenPayload {
  sub?: string | null;
  email?: string | null;
  email_verified?: boolean;
  name?: string | null;
}

@Injectable()
export class GoogleIdTokenVerifier {
  async verify(
    idToken: string,
    audience: string,
  ): Promise<GoogleIdTokenPayload | null> {
    const client = new OAuth2Client(audience);
    const ticket = await client.verifyIdToken({ idToken, audience });
    return ticket.getPayload() ?? null;
  }
}
