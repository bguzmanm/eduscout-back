import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { AuthModule } from '../auth/auth.module';
import { TelegramModule } from '../telegram/telegram.module';
import { CandidatesModule } from '../candidates/candidates.module';
import { AlertsController } from './alerts.controller';
import { AlertsService } from './alerts.service';
import { AlertsRepository } from './alerts.repository';
import { AlertMatchingService } from './alert-matching.service';
import { AlertNotifierService } from './alert-notifier.service';
import { AlertDigestScheduler } from './alert-digest.scheduler';

@Module({
  imports: [DatabaseModule, AuthModule, TelegramModule, CandidatesModule],
  controllers: [AlertsController],
  providers: [
    AlertsService,
    AlertsRepository,
    AlertMatchingService,
    AlertNotifierService,
    AlertDigestScheduler,
  ],
  exports: [AlertMatchingService, AlertNotifierService],
})
export class AlertsModule {}