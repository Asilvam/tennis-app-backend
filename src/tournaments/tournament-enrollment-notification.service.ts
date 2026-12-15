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
