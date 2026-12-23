import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ConfigService } from '@nestjs/config';
import { AlertNotifierService } from './alert-notifier.service';

@Injectable()
export class AlertDigestScheduler {
  private readonly logger = new Logger('AlertDigestScheduler');

  constructor(
    private readonly alertNotifierService: AlertNotifierService,
    private readonly configService: ConfigService,
  ) {}

  /** Resumen semanal: lunes 08:00 de Chile para quienes eligieron 'weekly'. */
  @Cron('0 8 * * 1', { timeZone: 'America/Santiago' })
  async sendWeeklyDigest() {
    if (
      this.configService.get<string>('ALERTS_NOTIFY_ENABLED', 'true') === 'false'
    ) {
      this.logger.log('Resumen semanal deshabilitado por configuración');
      return;
    }
    try {
      const sent = await this.alertNotifierService.notifyUnnotified({
        mode: 'weekly',
      });
      this.logger.log(`Resumen semanal: ${sent} notificaciones enviadas`);
    } catch (error) {
      this.logger.error(
        `Error en resumen semanal: ${(error as Error).message}`,
      );
    }
  }
}
