import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import { Model } from 'mongoose';
import { TournamentEnrollment } from './entities/tournament-enrollment.entity';
import { TournamentEnrollmentService } from './tournament-enrollment.service';

@Injectable()
export class TournamentMaintenanceService {
  private readonly logger = new Logger(TournamentMaintenanceService.name);
  private running = false;

  constructor(
    @InjectModel(TournamentEnrollment.name) private readonly enrollments: Model<TournamentEnrollment>,
    private readonly enrollmentService: TournamentEnrollmentService,
  ) {}

  @Cron('0 0 0,12 * * *', { name: 'tournament-enrollment-maintenance', timeZone: 'America/Santiago' })
  async processExpiredEnrollments(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const tournamentIds = await this.enrollments.distinct('tournamentId', {
        status: 'ACTIVE', expiresAt: { $lte: new Date() },
        'payment.status': 'PENDING', 'payment.method': 'BANK_TRANSFER',
        'payment.bankReference': { $exists: false },
      }).exec();
      for (const id of tournamentIds) {
        try {
          const result = await this.enrollmentService.expireUnpaid(String(id));
          this.logger.log(`Tournament ${id}: expired=${result.expired}, promoted=${result.promoted.length}`);
        } catch (error) {
          this.logger.error(`Tournament maintenance failed for ${id}`, error instanceof Error ? error.stack : undefined);
        }
      }
    } catch (error) {
      this.logger.error('Tournament maintenance failed', error instanceof Error ? error.stack : undefined);
    } finally {
      this.running = false;
    }
  }
}
