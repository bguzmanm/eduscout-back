import { Global, Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { MailerService } from './mailer.service';

@Global()
@Module({
  imports: [DatabaseModule],
  providers: [MailerService],
  exports: [MailerService],
})
export class MailerModule {}