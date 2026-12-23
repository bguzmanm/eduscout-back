import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AlertsRepository } from './alerts.repository';
import { MailerService } from '../mailer/mailer.service';
import { TelegramService } from '../telegram/telegram.service';

interface DigestJob {
  matchId: number;
  id: number;
  title: string;
  location: string | null;
  deadline: Date | null;
  source: { name: string; slug: string } | null;
}

interface DigestAlert {
  name: string;
  jobs: DigestJob[];
}

interface DigestCandidate {
  name: string;
  email: string;
  notifyByEmail: boolean;
  notifyByTelegram: boolean;
  telegramChatId: string | null;
  emailVerifiedAt: Date | null;
  emailSuppressedAt: Date | null;
  unsubscribeToken: string | null;
  digestFrequency: string;
  alerts: DigestAlert[];
}

export interface NotifyOptions {
  mode?: 'instant' | 'weekly';
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDeadline(date: Date): string {
  return new Intl.DateTimeFormat('es-CL', {
    day: 'numeric',
    month: 'short',
  }).format(date);
}

function jobMeta(job: DigestJob): string {
  const parts: string[] = [];
  if (job.location) parts.push(job.location);
  if (job.deadline) parts.push(`cierra el ${formatDeadline(job.deadline)}`);
  if (job.source) parts.unshift(job.source.name);
  return parts.join(' · ');
}

@Injectable()
export class AlertNotifierService {
  private readonly logger = new Logger('AlertNotifierService');

  constructor(
    private readonly alertsRepository: AlertsRepository,
    private readonly mailerService: MailerService,
    private readonly telegramService: TelegramService,
    private readonly configService: ConfigService,
  ) {}

  async notifyUnnotified(options: NotifyOptions = {}): Promise<number> {
    const mode = options.mode ?? 'instant';
    if (
      this.configService.get<string>('ALERTS_NOTIFY_ENABLED', 'true') === 'false'
    ) {
      this.logger.log(
        'Notificaciones de alertas deshabilitadas por configuración',
      );
      return 0;
    }

    if (!this.mailerService.isConfigured && !this.telegramService.isConfigured) {
      this.logger.warn(
        'Sin SMTP ni Telegram configurados: no se envían notificaciones de alertas',
      );
      return 0;
    }

    const matches = await this.alertsRepository.findUnnotifiedMatches();
    if (matches.length === 0) return 0;

    const maxPerRun = Number(
      this.configService.get<string>('ALERTS_NOTIFY_MAX_PER_RUN', '500'),
    );
    const delayMs = Number(
      this.configService.get<string>('ALERTS_NOTIFY_DELAY_MS', '0'),
    );
    const frontendUrl = this.configService.get<string>(
      'FRONTEND_URL',
      'http://localhost:3000',
    );

    const digests = this.groupByCandidate(matches);
    const sentIds: number[] = [];
    let sentCount = 0;

    for (const digest of digests) {
      if (sentCount >= maxPerRun) break;

      const wantsEmail =
        digest.notifyByEmail &&
        Boolean(digest.emailVerifiedAt) &&
        !digest.emailSuppressedAt &&
        this.mailerService.isConfigured;
      const wantsTelegram =
        digest.notifyByTelegram &&
        Boolean(digest.telegramChatId) &&
        this.telegramService.isConfigured;

      // La frecuencia semanal aplica al correo. Si el postulante solo usa
      // Telegram (o el correo no es elegible), se envía al instante; si ambos
      // canales están activos con resumen semanal, se envían juntos el lunes
      // porque `alert_matches` guarda un único `notified_at`.
      const deferForWeeklyEmail =
        digest.digestFrequency === 'weekly' && wantsEmail;
      if (deferForWeeklyEmail && mode !== 'weekly') continue;
      if (!deferForWeeklyEmail && mode === 'weekly') continue;

      const totalOffers = digest.alerts.reduce(
        (acc, alert) => acc + alert.jobs.length,
        0,
      );

      if (!wantsEmail && !wantsTelegram) {
        this.logger.warn(
          `Postulante ${digest.email} sin canales de notificación disponibles; se omite`,
        );
        continue;
      }

      let delivered = false;

      if (wantsEmail) {
        const emailOk = await this.mailerService.sendMail(
          this.buildMessage(digest, totalOffers, frontendUrl),
        );
        if (emailOk) delivered = true;
        else {
          this.logger.error(
            `No se pudo notificar por correo al postulante ${digest.email}`,
          );
        }
      }

      if (wantsTelegram && digest.telegramChatId) {
        const telegramOk = await this.telegramService.sendToChat(
          digest.telegramChatId,
          this.buildTelegramMessage(digest, totalOffers, frontendUrl),
        );
        if (telegramOk) delivered = true;
        else {
          this.logger.error(
            `No se pudo notificar por Telegram al postulante ${digest.email}`,
          );
        }
      }

      if (delivered) {
        sentCount++;
        sentIds.push(
          ...digest.alerts.flatMap((alert) =>
            alert.jobs.map((j) => j.matchId),
          ),
        );
      }

      if (delayMs > 0) await sleep(delayMs);
    }

    await this.alertsRepository.markNotified(sentIds);

    this.logger.log(
      `${sentCount} notificaciones de alertas enviadas (${digests.length} postulantes con ofertas pendientes)`,
    );
    return sentCount;
  }

  private groupByCandidate(
    matches: Array<{
      id: number;
      alert: {
        id: number;
        name: string;
        candidate: {
          id: number;
          name: string;
          email: string;
          notifyByEmail: boolean;
          notifyByTelegram: boolean;
          telegramChatId: string | null;
          emailVerifiedAt: Date | null;
          emailSuppressedAt: Date | null;
          unsubscribeToken: string | null;
          digestFrequency: string;
        };
      };
      job: {
        id: number;
        title: string;
        location: string | null;
        deadline: Date | null;
        source: { name: string; slug: string } | null;
      };
    }>,
  ): DigestCandidate[] {
    const byCandidate = new Map<number, DigestCandidate>();
    const alertIndex = new Map<string, DigestAlert>();

    for (const match of matches) {
      let digest = byCandidate.get(match.alert.candidate.id);
      if (!digest) {
        digest = {
          name: match.alert.candidate.name,
          email: match.alert.candidate.email,
          notifyByEmail: match.alert.candidate.notifyByEmail,
          notifyByTelegram: match.alert.candidate.notifyByTelegram,
          telegramChatId: match.alert.candidate.telegramChatId,
          emailVerifiedAt: match.alert.candidate.emailVerifiedAt,
          emailSuppressedAt: match.alert.candidate.emailSuppressedAt,
          unsubscribeToken: match.alert.candidate.unsubscribeToken,
          digestFrequency: match.alert.candidate.digestFrequency ?? 'instant',
          alerts: [],
        };
        byCandidate.set(match.alert.candidate.id, digest);
      }

      const alertKey = `${match.alert.id}`;
      let alertDigest = alertIndex.get(alertKey);
      if (!alertDigest) {
        alertDigest = { name: match.alert.name, jobs: [] };
        alertIndex.set(alertKey, alertDigest);
        digest.alerts.push(alertDigest);
      }

      alertDigest.jobs.push({
        matchId: match.id,
        id: match.job.id,
        title: match.job.title,
        location: match.job.location,
        deadline: match.job.deadline,
        source: match.job.source,
      });
    }

    return [...byCandidate.values()];
  }

  private buildMessage(
    digest: DigestCandidate,
    totalOffers: number,
    frontendUrl: string,
  ): {
    to: string;
    subject: string;
    html: string;
    text: string;
    headers: Record<string, string>;
  } {
    const offersWord = totalOffers === 1 ? 'oferta nueva' : `${totalOffers} ofertas nuevas`;
    const subject = `EduScout: ${offersWord} que calzan con tus alertas`;
    const baseUrl = frontendUrl.replace(/\/$/, '');
    const unsubscribeUrl = digest.unsubscribeToken
      ? `${baseUrl}/baja?token=${encodeURIComponent(digest.unsubscribeToken)}`
      : `${baseUrl}/perfil?tab=alertas`;
    const oneClickUnsubscribeUrl = digest.unsubscribeToken
      ? `${baseUrl}/api/candidates/unsubscribe/${encodeURIComponent(digest.unsubscribeToken)}`
      : unsubscribeUrl;

    const alertBlocks = digest.alerts
      .map((alert) => {
        const itemsHtml = alert.jobs
          .map((job) => {
            const title = escapeHtml(job.title);
            const meta = escapeHtml(jobMeta(job));
            return `<li><a href="${baseUrl}/ofertas/${job.id}">${title}</a><span style="color:#666"> — ${meta}</span></li>`;
          })
          .join('');

        const itemsText = alert.jobs
          .map((job) => `  - ${job.title} (${jobMeta(job)})\n    ${baseUrl}/ofertas/${job.id}`)
          .join('\n');

        return {
          hasJobs: alert.jobs.length > 0,
          html: `<p style="font-weight:600;margin:12px 0 4px">${escapeHtml(alert.name)}</p><ul style="margin:0 0 8px;padding-left:20px">${itemsHtml}</ul>`,
          text: `${alert.name}:\n${itemsText}\n`,
        };
      })
      .filter((block) => block.hasJobs);

    const html = `<p>Hola ${escapeHtml(digest.name)},</p>
<p>En <strong>EduScout</strong> encontramos <strong>${offersWord}</strong> que calzan con tus alertas:</p>
${alertBlocks.map((b) => b.html).join('\n')}
<p><a href="${baseUrl}/alertas">Revisar mis alertas en EduScout</a></p>
<p>Para dejar de recibir estos correos, puedes <a href="${unsubscribeUrl}">darte de baja de las alertas por correo</a> o pausar tus alertas en EduScout.</p>
<p>— Equipo EduScout · eduscout.cl</p>`;

    const text = `Hola ${digest.name},

En EduScout encontramos ${offersWord} que calzan con tus alertas:

${alertBlocks.map((b) => b.text).join('\n')}
Revisa tus alertas en: ${baseUrl}/alertas

Para dejar de recibir estos correos, date de baja aquí: ${unsubscribeUrl}

— Equipo EduScout · eduscout.cl`;

    return {
      to: digest.email,
      subject,
      html,
      text,
      headers: {
        'List-Unsubscribe': `<${oneClickUnsubscribeUrl}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
    };
  }

  private buildTelegramMessage(
    digest: DigestCandidate,
    totalOffers: number,
    frontendUrl: string,
  ): string {
    const offersWord =
      totalOffers === 1 ? '1 oferta nueva' : `${totalOffers} ofertas nuevas`;

    const lines: string[] = [];
    lines.push('🔔 <b>EduScout — Nuevas ofertas</b>');
    lines.push(
      `Hola <b>${escapeHtml(digest.name)}</b>, encontramos ${offersWord} que calzan con tus alertas:`,
    );

    for (const alert of digest.alerts) {
      if (alert.jobs.length === 0) continue;
      lines.push('');
      lines.push(`📌 <b>${escapeHtml(alert.name)}</b>`);
      for (const job of alert.jobs) {
        const meta = jobMeta(job);
        lines.push(
          `• <a href="${frontendUrl}/ofertas/${job.id}">${escapeHtml(job.title)}</a>`,
        );
        if (meta) lines.push(`   <i>${escapeHtml(meta)}</i>`);
      }
    }

    lines.push('');
    lines.push(
      `<a href="${frontendUrl}/alertas">Revisar mis alertas en EduScout</a>`,
    );
    lines.push(
      'Para dejar de recibirlas, administra tus alertas o tu preferencia en eduscout.cl → Mi perfil.',
    );

    const full = lines.join('\n');
    return full.length > 4096 ? `${full.slice(0, 4095)}…` : full;
  }
}
