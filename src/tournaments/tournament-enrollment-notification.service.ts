import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { EmailService } from '../email/email.service';
import { TournamentEnrollment } from './entities/tournament-enrollment.entity';

@Injectable()
export class TournamentEnrollmentNotificationService {
  private readonly logger = new Logger(TournamentEnrollmentNotificationService.name);

  constructor(
    @InjectModel(TournamentEnrollment.name) private readonly enrollments: Model<TournamentEnrollment>,
    private readonly email: EmailService,
  ) {}

  async promoted(ids: string[]): Promise<void> {
    for (const id of ids) {
      try {
        const entry = await this.enrollments.findById(id).lean().exec();
        if (!entry || entry.status !== 'ACTIVE') continue;
        const to = entry.captainEmail || entry.participants[0]?.email;
        if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) continue;
        const payment = entry.payment.amount > 0
          ? '<p>Importe: : Promise<void> {
    try {
      const entry = await this.enrollments.findById(id).lean().exec();
      if (!entry) return;
      const status = entry.status === 'WAITLISTED' ? 'Lista de espera. No realices pagos todavía.' :
        entry.payment.amount === 0 ? 'Inscripción gratuita registrada.' : 'Inscripción registrada. Pago pendiente.';
      const reference = entry.publicReference;
      for (const [index, participant] of entry.participants.entries()) {
        try {
          await this.email.sendEmail({
            to: participant.email,
            subject: 'Inscripción a campeonato - Club de Tenis Quintero',
            html: '<p>Hemos recibido una inscripción con tu correo.</p><p>' + status + '</p><p>Referencia: ' + reference + '</p><p>Si no reconoces esta inscripción, contacta al club.</p>',
          }, 'tournament-receipt-' + id + '-' + index, 5000);
        } catch {
          this.logger.warn('Enrollment receipt delivery failed: ' + id + '/' + index);
        }
      }
    } catch {
      this.logger.warn('Enrollment receipt preparation failed: ' + id);
    }
  }
}
 + entry.payment.amount + ' CLP.</p>' +
            (entry.expiresAt ? '<p>Plazo: ' + new Intl.DateTimeFormat('es-CL', { timeZone: 'America/Santiago', dateStyle: 'short', timeStyle: 'short' }).format(entry.expiresAt) + '</p>' : '')
          : '<p>Inscripción gratuita.</p>';
        await this.email.sendEmail({
          to, subject: 'Cupo disponible - Club de Tenis Quintero',
          html: '<p>Tu inscripción pasó de lista de espera a activa.</p>' + payment + '<p>Referencia: ' + entry.publicReference + '</p>',
        }, 'tournament-promoted-' + id, 5000);
      } catch {
        this.logger.warn('Enrollment promotion notification failed: ' + id);
      }
    }
  }

  async receipt(id: string): Promise<void> {
    try {
      const entry = await this.enrollments.findById(id).lean().exec();
      if (!entry) return;
      const status = entry.status === 'WAITLISTED' ? 'Lista de espera. No realices pagos todavía.' :
        entry.payment.amount === 0 ? 'Inscripción gratuita registrada.' : 'Inscripción registrada. Pago pendiente.';
      const reference = entry.publicReference;
      for (const [index, participant] of entry.participants.entries()) {
        try {
          await this.email.sendEmail({
            to: participant.email,
            subject: 'Inscripción a campeonato - Club de Tenis Quintero',
            html: '<p>Hemos recibido una inscripción con tu correo.</p><p>' + status + '</p><p>Referencia: ' + reference + '</p><p>Si no reconoces esta inscripción, contacta al club.</p>',
          }, 'tournament-receipt-' + id + '-' + index, 5000);
        } catch {
          this.logger.warn('Enrollment receipt delivery failed: ' + id + '/' + index);
        }
      }
    } catch {
      this.logger.warn('Enrollment receipt preparation failed: ' + id);
    }
  }
}
