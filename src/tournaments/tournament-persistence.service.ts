import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Tournament } from './entities/tournament.entity';
import { TournamentEnrollment } from './entities/tournament-enrollment.entity';
import { TournamentProgramming } from './entities/tournament-programming.entity';

@Injectable()
export class TournamentPersistenceService {
  constructor(
    @InjectModel(Tournament.name) private readonly tournaments: Model<Tournament>,
    @InjectModel(TournamentEnrollment.name) private readonly enrollments: Model<TournamentEnrollment>,
    @InjectModel(TournamentProgramming.name) private readonly programming: Model<TournamentProgramming>,
  ) {}

  // Explicit provisioning only; never run automatically on application startup.
  async provision(): Promise<void> {
    for (const model of [this.tournaments, this.enrollments, this.programming]) {
      await model.createCollection();
      await model.createIndexes();
    }
  }
}
