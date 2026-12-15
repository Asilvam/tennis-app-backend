import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, isObjectIdOrHexString } from 'mongoose';
import { RegisterService } from '../register/register.service';
import { CreateTournamentDto } from './dto/create-tournament.dto';
import { TournamentEnrollment } from './entities/tournament-enrollment.entity';
import { TournamentProgramming } from './entities/tournament-programming.entity';
import { Tournament } from './entities/tournament.entity';
import { tournamentConfigurationErrors } from './domain/tournament-config';

@Injectable()
export class TournamentsService {
  constructor(
    @InjectModel(Tournament.name) private readonly tournaments: Model<Tournament>,
    @InjectModel(TournamentEnrollment.name) private readonly enrollments: Model<TournamentEnrollment>,
    @InjectModel(TournamentProgramming.name) private readonly programming: Model<TournamentProgramming>,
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

  async update(email: string, id: string, dto: CreateTournamentDto) {
    await this.admin(email);
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('Identificador inválido.');
    const errors = tournamentConfigurationErrors(dto);
    if (errors.length) throw new BadRequestException(errors);
    const current = await this.tournaments.findById(id).exec();
    if (!current) throw new NotFoundException('Campeonato no encontrado.');
    // Until enrollment and scheduling transitions share a concurrency contract,
    // configuration replacement is limited to unpublished, unused drafts.
    if (current.published || await this.enrollments.exists({ tournamentId: id }) ||
        await this.programming.exists({ tournamentIds: id }))
      throw new ConflictException('La configuración completa solo se puede editar en borradores sin inscripciones ni programación.');
    current.set(dto);
    try {
      return await current.save();
    } catch (error) {
      if (error?.name === 'VersionError')
        throw new ConflictException('El campeonato cambió. Actualiza los datos e inténtalo nuevamente.');
      throw error;
    }
  }

  async publish(email: string, id: string) {
    await this.admin(email);
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('Identificador inválido.');
    const current = await this.tournaments.findById(id).exec();
    if (!current) throw new NotFoundException('Campeonato no encontrado.');
    const errors = tournamentConfigurationErrors(current);
    if (errors.length) throw new BadRequestException(errors);
    if (current.registration.allowExternal && current.registration.enabled && current.visibility !== 'PUBLIC')
      throw new BadRequestException('Las inscripciones externas requieren visibilidad pública.');
    if (!current.published) {
      current.published = true;
      try {
        await current.save();
      } catch (error) {
        if (error?.name === 'VersionError') throw new ConflictException('El campeonato cambió. Actualiza los datos.');
        throw error;
      }
    }
    return current;
  }

  async visibleList(member: boolean) {
    const rows = await this.tournaments.find(this.visibleFilter(member)).select(this.publicFields()).sort({ startsAt: 1, _id: 1 }).lean().exec();
    return rows.map(({ posterPublicId, ...row }) => ({ ...row, hasPoster: Boolean(posterPublicId) }));
  }

  async visibleDetail(id: string, member: boolean) {
    if (!isObjectIdOrHexString(id)) throw new NotFoundException('Campeonato no encontrado.');
    const current = await this.tournaments.findOne({ _id: id, ...this.visibleFilter(member) }).select(this.publicFields()).lean().exec();
    if (!current) throw new NotFoundException('Campeonato no encontrado.');
    const { posterPublicId, ...row } = current;
    return { ...row, hasPoster: Boolean(posterPublicId) };
  }

  private visibleFilter(member: boolean) {
    return { published: true, visibility: { $in: member ? ['PUBLIC', 'MEMBERS'] : ['PUBLIC'] } };
  }

  private publicFields() {
    return 'title format modality visibility category capacity teamSize teamComposition groups qualifiers bestNext startsAt endsAt description rules prizes registration scoring scheduling posterPublicId';
  }

  async list(email: string) {
    await this.admin(email);
    return this.tournaments.find().sort({ createdAt: -1 }).lean().exec();
  }

  async detail(email: string, id: string) {
    await this.admin(email);
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('Identificador inválido.');
    const tournament = await this.tournaments.findById(id).lean().exec();
    if (!tournament) throw new NotFoundException('Campeonato no encontrado.');
    return tournament;
  }
}
