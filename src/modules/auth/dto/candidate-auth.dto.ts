import { IsEmail, IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class GoogleAuthDto {
  @ApiProperty({
    description: 'ID token de Google Identity Services (credential)',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  idToken: string;
}

export class MagicLinkRequestDto {
  @ApiProperty({
    description: 'Correo electrónico al que se enviará el enlace de acceso',
    example: 'maria.rojas@mail.com',
  })
  @IsEmail()
  @MaxLength(255)
  email: string;
}

export class MagicLinkVerifyDto {
  @ApiProperty({
    description: 'Token recibido en el enlace de acceso por correo',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  token: string;
}

export class MagicLinkResponseDto {
  @ApiProperty({
    example: 'Si el correo es válido, recibirás un enlace de acceso en unos minutos.',
  })
  message: string;
}
