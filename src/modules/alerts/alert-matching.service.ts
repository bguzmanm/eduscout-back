import { Injectable, Logger } from '@nestjs/common';
import { normalizeSearchText, splitSearchKeywords } from '../../common/utils/text';
import { AlertsRepository } from './alerts.repository';

type JobForMatch = {
  id: number;
  title: string;
  company: string | null;
  department: string | null;
  description: string | null;
  requirements: string | null;
  region: string | null;
  jobType: string | null;
  source: { name: string; category: string } | null;
};

type AlertForMatch = {
  id: number;
  keywords: string[];
  regions: string[];
  jobTypes: string[];
  categories: string[];
};

export function normalizeMatchText(value: string): string {
  return normalizeSearchText(value);
}

@Injectable()
export class AlertMatchingService {
  private readonly logger = new Logger('AlertMatchingService');

  constructor(private readonly alertsRepository: AlertsRepository) {}

  async matchNewJobs(since: Date): Promise<number> {
    const jobs = await this.alertsRepository.findNewJobs(since);
    if (jobs.length === 0) return 0;

    const alerts = await this.alertsRepository.findActiveAlerts();
    if (alerts.length === 0) return 0;

    let totalMatches = 0;

    for (const alert of alerts) {
      const jobIds = jobs
        .filter((job) => this.matches(alert, job))
        .map((job) => job.id);

      if (jobIds.length > 0) {
        const inserted = await this.alertsRepository.insertMatches(
          alert.id,
          jobIds,
        );
        totalMatches += inserted;
      }
    }

    this.logger.log(
      `${jobs.length} ofertas nuevas evaluadas, ${totalMatches} matches nuevos para ${alerts.length} alertas activas`,
    );
    return totalMatches;
  }

  async matchAlert(alert: AlertForMatch): Promise<number> {
    const jobs = await this.alertsRepository.findAllActiveJobs();
    if (jobs.length === 0) return 0;

    const jobIds = jobs
      .filter((job) => this.matches(alert, job))
      .map((job) => job.id);

    if (jobIds.length === 0) return 0;

    return this.alertsRepository.insertMatches(alert.id, jobIds);
  }

  async replaceAlertMatches(alert: AlertForMatch): Promise<number> {
    const jobs = await this.alertsRepository.findAllActiveJobs();
    const jobIds = jobs
      .filter((job) => this.matches(alert, job))
      .map((job) => job.id);

    return this.alertsRepository.replaceMatches(alert.id, jobIds);
  }

  private matches(alert: AlertForMatch, job: JobForMatch): boolean {
    if (alert.keywords.length > 0) {
      const haystack = normalizeMatchText(
        [
          job.title,
          job.company,
          job.department,
          job.description,
          job.requirements,
          job.source?.name,
        ]
          .filter(Boolean)
          .join(' '),
      );
      const keywordFound = alert.keywords.some((keyword) => {
        const terms = splitSearchKeywords(keyword);
        return terms.length > 0 && terms.some((term) => haystack.includes(term));
      });
      if (!keywordFound) return false;
    }

    if (alert.regions.length > 0) {
      const region = normalizeMatchText(job.region ?? '');
      const regionFound = alert.regions.some((r) =>
        region.includes(normalizeMatchText(r)),
      );
      if (!regionFound) return false;
    }

    if (alert.jobTypes.length > 0) {
      const jobType = normalizeMatchText(job.jobType ?? '');
      const jobTypeFound = alert.jobTypes.some((t) =>
        jobType.includes(normalizeMatchText(t)),
      );
      if (!jobTypeFound) return false;
    }

    if (alert.categories.length > 0) {
      const category = job.source?.category ?? '';
      const categoryFound = alert.categories.includes(category);
      if (!categoryFound) return false;
    }

    return true;
  }
}