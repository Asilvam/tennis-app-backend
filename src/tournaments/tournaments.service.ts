import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { RegisterService } from '../register/register.service';
import { CreateTournamentDto } from './dto/create-tournament.dto';
import { Tournament } from './entities/tournament.entity';
import { tournamentConfigurationErrors } from './domain/tournament-config';

@Injectable()
export class TournamentsService {
  constructor(
    @InjectModel(Tournament.name) private readonly tournaments: Model<Tournament>,
    private readonly members: RegisterService,
  ) {}

  private async admin(email: string) {
    const member = await this.members.findOneByEmail(email);
    if (!member || member.role !== 'admin' || !member.statePlayer)
      throw new ForbiddenException('Se requiere un administrador activo.');
    return member._id;
  }

  async create(email: string, dto: CreateTournamentDto) {
    const createdBy = await this.admin(email);
    const errors = tournamentConfigurationErrors(dto);
    if (errors.length) throw new BadRequestException(errors);
    return this.tournaments.create({ ...dto, createdBy, published: false });
  }

  async list(email: string) {
    await this.admin(email);
    return this.tournaments.find().sort({ createdAt: -1 }).lean().exec();
  }

  async detail(email: string, id: string) {
    await this.admin(email);
    if (!Types.isObjectIdOrHexString(id)) throw new BadRequestException('Identificador inválido.');
    const tournament = await this.tournaments.findById(id).lean().exec();
    if (!tournament) throw new NotFoundException('Campeonato no encontrado.');
    return tournament;
  }
}
