import { Injectable, Logger } from '@nestjs/common';
import { AlertsRepository, type AlertMatchCriteria } from './alerts.repository';

type AlertForMatch = AlertMatchCriteria & { id: number };

@Injectable()
export class AlertMatchingService {
  private readonly logger = new Logger('AlertMatchingService');

  constructor(private readonly alertsRepository: AlertsRepository) {}

  async matchNewJobs(): Promise<number> {
    const alerts = await this.alertsRepository.findActiveAlerts();
    if (alerts.length === 0) return 0;

    let totalMatches = 0;

    for (const alert of alerts) {
      const jobIds = await this.alertsRepository.findMatchingJobIds(alert, {
        excludeAlertId: alert.id,
      });
      if (jobIds.length === 0) continue;

      totalMatches += await this.alertsRepository.insertMatches(
        alert.id,
        jobIds,
      );
    }

    this.logger.log(
      `${alerts.length} alertas activas evaluadas, ${totalMatches} matches nuevos`,
    );
    return totalMatches;
  }

  async matchAlert(alert: AlertForMatch): Promise<number> {
    const jobIds = await this.alertsRepository.findMatchingJobIds(alert);
    if (jobIds.length === 0) return 0;

    return this.alertsRepository.insertMatches(alert.id, jobIds);
  }

  async replaceAlertMatches(alert: AlertForMatch): Promise<number> {
    const jobIds = await this.alertsRepository.findMatchingJobIds(alert);
    return this.alertsRepository.replaceMatches(alert.id, jobIds);
  }
}
