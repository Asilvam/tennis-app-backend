import { TournamentPersistenceService } from './tournament-persistence.service';
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Tournament, TournamentSchema } from './entities/tournament.entity';
import { TournamentEnrollment, TournamentEnrollmentSchema } from './entities/tournament-enrollment.entity';
import { TournamentProgramming, TournamentProgrammingSchema } from './entities/tournament-programming.entity';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Tournament.name, schema: TournamentSchema },
      { name: TournamentEnrollment.name, schema: TournamentEnrollmentSchema },
      { name: TournamentProgramming.name, schema: TournamentProgrammingSchema },
    ]),
  ],
  providers: [TournamentPersistenceService],
})
export class TournamentsModule {}
