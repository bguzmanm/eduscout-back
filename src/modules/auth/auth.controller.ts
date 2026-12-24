import {
  Controller,
  Post,
  Body,
  HttpCode,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthService } from './auth.service';
import { CandidateAuthService } from './candidate-auth.service';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { ApiWrappedResponse } from '../../common/decorators/api-wrapped-response.decorator';
import { LoginDto, LoginResponseDto } from './dto/login.dto';
import {
  GoogleAuthDto,
  MagicLinkRequestDto,
  MagicLinkResponseDto,
  MagicLinkVerifyDto,
} from './dto/candidate-auth.dto';
import { CandidateAuthResponseDto } from '../candidates/dtos/candidate.dto';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly candidateAuthService: CandidateAuthService,
  ) {}

  @Post('login')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @HttpCode(200)
  @ApiOperation({ summary: 'Autenticar administrador y obtener token' })
  @ApiWrappedResponse(LoginResponseDto, 200, 'Sesión iniciada con éxito.')
  @ApiResponse({ status: 401, description: 'Credenciales inválidas.' })
  async login(@Body() loginDto: LoginDto) {
    return this.authService.login(loginDto.username, loginDto.password);
  }

  @Post('google')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @HttpCode(200)
  @ApiOperation({
    summary: 'Autenticar o registrar un postulante con Google y obtener sesión',
  })
  @ApiWrappedResponse(
    CandidateAuthResponseDto,
    200,
    'Sesión iniciada con éxito.',
  )
  @ApiResponse({ status: 401, description: 'Token de Google inválido.' })
  @ApiResponse({ status: 503, description: 'Google OAuth no configurado.' })
  async google(@Body() dto: GoogleAuthDto) {
    return this.candidateAuthService.loginWithGoogle(dto.idToken);
  }

  @Post('magic-link')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @HttpCode(200)
  @ApiOperation({
    summary: 'Enviar un enlace de acceso por correo a un postulante',
  })
  @ApiWrappedResponse(
    MagicLinkResponseDto,
    200,
    'Si el correo es válido, se envió un enlace de acceso.',
  )
  async requestMagicLink(@Body() dto: MagicLinkRequestDto) {
    return this.candidateAuthService.requestMagicLink(dto.email);
  }

  @Post('magic-link/verify')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @HttpCode(200)
  @ApiOperation({
    summary: 'Verificar un enlace de acceso por correo y obtener sesión',
  })
  @ApiWrappedResponse(
    CandidateAuthResponseDto,
    200,
    'Sesión iniciada con éxito.',
  )
  @ApiResponse({ status: 401, description: 'Enlace inválido, usado o expirado.' })
  async verifyMagicLink(@Body() dto: MagicLinkVerifyDto) {
    return this.candidateAuthService.verifyMagicLink(dto.token);
  }
}