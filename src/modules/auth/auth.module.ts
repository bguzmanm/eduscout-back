import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { CandidateAuthService } from './candidate-auth.service';
import { CandidateAuthRepository } from './candidate-auth.repository';
import { GoogleIdTokenVerifier } from './google-id-token.verifier';

@Module({
  controllers: [AuthController],
  providers: [
    AuthService,
    CandidateAuthService,
    CandidateAuthRepository,
    GoogleIdTokenVerifier,
  ],
  exports: [AuthService],
})
export class AuthModule {}
