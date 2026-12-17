import { MembershipBillingModule } from '../membership-billing/membership-billing.module';
import { TournamentInternalController } from './tournament-internal.controller';
import { InternalApiKeyGuard } from '../auth/guards/internal-api-key.guard';
import { TournamentMpService } from './integrations/tournament-mp.service';
import { TournamentPaymentService } from './tournament-payment.service';
import { PlayerCategoryPointsModule } from '../player-category-points/player-category-points.module';
import { EmailModule } from '../email/email.module';
import { TournamentEnrollmentNotificationService } from './tournament-enrollment-notification.service';
import { TournamentMaintenanceService } from './tournament-maintenance.service';
import { TournamentPersistenceService } from './tournament-persistence.service';
import { RegisterModule } from '../register/register.module';
import { TournamentsService } from './tournaments.service';
import { TournamentsAdminController } from './tournaments-admin.controller';
import { TournamentsPublicController, TournamentsMembersController } from './tournaments-public.controller';
import { CloudinaryModule } from '../cloudinary/cloudinary.module';
import { TournamentPosterService } from './tournament-poster.service';
import { TournamentEnrollmentService } from './tournament-enrollment.service';
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Tournament, TournamentSchema } from './entities/tournament.entity';
import { TournamentEnrollment, TournamentEnrollmentSchema } from './entities/tournament-enrollment.entity';
import { TournamentProgrammingDrafts, TournamentProgrammingDraftsSchema } from './entities/tournament-programming-drafts.entity';
import { TournamentProgramming, TournamentProgrammingSchema } from './entities/tournament-programming.entity';

@Module({
  imports: [
    RegisterModule,
    MembershipBillingModule,
    PlayerCategoryPointsModule,
    EmailModule,
    CloudinaryModule,
    MongooseModule.forFeature([
      { name: Tournament.name, schema: TournamentSchema },
      { name: TournamentEnrollment.name, schema: TournamentEnrollmentSchema },
      { name: TournamentProgramming.name, schema: TournamentProgrammingSchema },
      { name: TournamentProgrammingDrafts.name, schema: TournamentProgrammingDraftsSchema },
    ]),
  ],
  controllers: [TournamentInternalController, TournamentsAdminController, TournamentsMembersController, TournamentsPublicController],
  providers: [InternalApiKeyGuard, TournamentMpService, TournamentPaymentService, TournamentEnrollmentNotificationService, TournamentMaintenanceService, TournamentPersistenceService, TournamentsService, TournamentPosterService, TournamentEnrollmentService],
})
export class TournamentsModule {}
