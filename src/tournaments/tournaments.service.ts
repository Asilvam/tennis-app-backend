import { SaveSportStateDto } from './dto/save-sport-state.dto';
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

  private validateSportData(data: Record<string, unknown>) {
    const allowed = new Set(['slots', 'drawn', 'changes', 'results', 'teamFormat', 'doubles',
      'pairNamesInitialized', 'teamSeedsInitialized', 'tieOrder', 'decisions', 'series', 'suspended']);
    if (Object.keys(data).some(key => !allowed.has(key)) ||
        !Array.isArray(data.slots) || typeof data.drawn !== 'boolean' || !Array.isArray(data.changes))
      throw new BadRequestException('Estructura deportiva inválida.');
    if (Buffer.byteLength(JSON.stringify(data), 'utf8') > 512 * 1024)
      throw new BadRequestException('Estado deportivo demasiado grande.');
    const stack: { value: unknown; depth: number }[] = [{ value: data, depth: 0 }];
    while (stack.length) {
      const { value, depth } = stack.pop()!;
      if (depth > 20) throw new BadRequestException('Estructura deportiva demasiado profunda.');
      if (value && typeof value === 'object') {
        for (const [key, child] of Object.entries(value)) {
          if (key.startsWith('
    const createdBy = await this.admin(email);
    dto = { ...dto, registration: { ...dto.registration, allowExternal: dto.visibility === 'PUBLIC', externalFee: dto.visibility === 'PUBLIC' ? dto.registration.externalFee : 0 } };
    const errors = tournamentConfigurationErrors(dto);
    if (errors.length) throw new BadRequestException(errors);
    this.validateSportData(initialSportData);
    if (!Array.isArray(initialSportData.slots) || initialSportData.slots.length !== dto.capacity ||
        initialSportData.drawn !== false || !Array.isArray(initialSportData.changes) || initialSportData.changes.length !== 0 ||
        Boolean(initialSportData.teamFormat) !== (dto.modality === 'TEAMS') ||
        Boolean(initialSportData.doubles) !== (dto.modality === 'DOUBLES'))
      throw new BadRequestException('El estado inicial no coincide con la configuración.');
    return this.tournaments.create({ ...dto, createdBy, published: false,
      sportState: { revision: 1, schemaVersion: 1, data: initialSportData, updatedBy: createdBy, updatedAt: new Date() },
    });
  }

  async update(email: string, id: string, dto: CreateTournamentDto) {
    await this.admin(email);
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('Identificador inválido.');
    dto = { ...dto, registration: { ...dto.registration, allowExternal: dto.visibility === 'PUBLIC', externalFee: dto.visibility === 'PUBLIC' ? dto.registration.externalFee : 0 } };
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

  async removeDraft(email: string, id: string) {
    await this.admin(email);
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('Identificador inválido.');
    const session = await this.tournaments.db.startSession();
    try {
      await session.withTransaction(async () => {
        const current = await this.tournaments.findOneAndUpdate(
          { _id: id, published: false, 'sportState.data.drawn': { $ne: true }, posterPublicId: { $in: [null, ''] } },
          { $inc: { __v: 1 } }, { new: true, session },
        ).exec();
        if (!current) throw new ConflictException('Solo se pueden eliminar borradores sin publicar, sin sorteo y sin afiche.');
        if (await this.enrollments.exists({ tournamentId: id }).session(session) ||
            await this.programming.exists({ tournamentIds: id }).session(session))
          throw new ConflictException('El campeonato tiene inscripciones o programación.');
        await this.tournaments.deleteOne({ _id: id }, { session }).exec();
      });
      return { deleted: true };
    } finally {
      await session.endSession();
    }
  }

  async publish(email: string, id: string) {
    await this.admin(email);
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('Identificador inválido.');
    const current = await this.tournaments.findById(id).exec();
    if (!current) throw new NotFoundException('Campeonato no encontrado.');
    const errors = tournamentConfigurationErrors(current);
    if (errors.length) throw new BadRequestException(errors);
    if (current.registration.allowExternal !== (current.visibility === 'PUBLIC'))
      throw new BadRequestException('La configuración de participación no coincide con el tipo de campeonato.');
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

  async visibleList(_member: boolean) {
    const rows = await this.tournaments.find(this.visibleFilter()).select(this.publicFields()).sort({ startsAt: 1, _id: 1 }).lean().exec();
    return rows.map(({ posterPublicId, ...row }) => ({ ...row, hasPoster: Boolean(posterPublicId) }));
  }

  async visibleDetail(id: string, _member: boolean) {
    if (!isObjectIdOrHexString(id)) throw new NotFoundException('Campeonato no encontrado.');
    const current = await this.tournaments.findOne({ _id: id, ...this.visibleFilter() }).select(this.publicFields()).lean().exec();
    if (!current) throw new NotFoundException('Campeonato no encontrado.');
    const { posterPublicId, ...row } = current;
    return { ...row, hasPoster: Boolean(posterPublicId) };
  }

  private visibleFilter() {
    return { published: true };
  }

  private publicFields() {
    return 'title format modality visibility category capacity teamSize teamComposition groups qualifiers bestNext startsAt endsAt description rules prizes registration scoring posterPublicId';
  }

  async sportState(email: string, id: string) {
    const tournament = await this.detail(email, id);
    return tournament.sportState ?? { revision: 0, schemaVersion: 1, data: null };
  }

  async saveSportState(email: string, id: string, dto: SaveSportStateDto) {
    const updatedBy = await this.admin(email);
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('Identificador inválido.');
    this.validateSportData(dto.data);
    const revisionFilter = dto.revision === 0
      ? { sportState: { $exists: false } }
      : { 'sportState.revision': dto.revision };
    const updated = await this.tournaments.findOneAndUpdate({ _id: id, ...revisionFilter }, {
      $set: { sportState: { revision: dto.revision + 1, schemaVersion: 1, data: dto.data, updatedBy, updatedAt: new Date() } },
      $inc: { __v: 1 },
    }, { new: true, runValidators: true }).select('sportState').lean().exec();
    if (!updated) {
      if (!await this.tournaments.exists({ _id: id })) throw new NotFoundException('Campeonato no encontrado.');
      throw new ConflictException('El estado deportivo cambió. Recarga antes de guardar.');
    }
    return updated.sportState;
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
) || key.includes('.') || ['__proto__', 'constructor', 'prototype'].includes(key))
            throw new BadRequestException('Campo deportivo inválido.');
          stack.push({ value: child, depth: depth + 1 });
        }
      }
    }
  }

  async create(email: string, dto: CreateTournamentDto, initialSportData: Record<string, unknown>) {
    const createdBy = await this.admin(email);
    dto = { ...dto, registration: { ...dto.registration, allowExternal: dto.visibility === 'PUBLIC', externalFee: dto.visibility === 'PUBLIC' ? dto.registration.externalFee : 0 } };
    const errors = tournamentConfigurationErrors(dto);
    if (errors.length) throw new BadRequestException(errors);
    return this.tournaments.create({ ...dto, createdBy, published: false });
  }

  async update(email: string, id: string, dto: CreateTournamentDto) {
    await this.admin(email);
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('Identificador inválido.');
    dto = { ...dto, registration: { ...dto.registration, allowExternal: dto.visibility === 'PUBLIC', externalFee: dto.visibility === 'PUBLIC' ? dto.registration.externalFee : 0 } };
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

  async removeDraft(email: string, id: string) {
    await this.admin(email);
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('Identificador inválido.');
    const session = await this.tournaments.db.startSession();
    try {
      await session.withTransaction(async () => {
        const current = await this.tournaments.findOneAndUpdate(
          { _id: id, published: false, 'sportState.data.drawn': { $ne: true }, posterPublicId: { $in: [null, ''] } },
          { $inc: { __v: 1 } }, { new: true, session },
        ).exec();
        if (!current) throw new ConflictException('Solo se pueden eliminar borradores sin publicar, sin sorteo y sin afiche.');
        if (await this.enrollments.exists({ tournamentId: id }).session(session) ||
            await this.programming.exists({ tournamentIds: id }).session(session))
          throw new ConflictException('El campeonato tiene inscripciones o programación.');
        await this.tournaments.deleteOne({ _id: id }, { session }).exec();
      });
      return { deleted: true };
    } finally {
      await session.endSession();
    }
  }

  async publish(email: string, id: string) {
    await this.admin(email);
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('Identificador inválido.');
    const current = await this.tournaments.findById(id).exec();
    if (!current) throw new NotFoundException('Campeonato no encontrado.');
    const errors = tournamentConfigurationErrors(current);
    if (errors.length) throw new BadRequestException(errors);
    if (current.registration.allowExternal !== (current.visibility === 'PUBLIC'))
      throw new BadRequestException('La configuración de participación no coincide con el tipo de campeonato.');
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

  async visibleList(_member: boolean) {
    const rows = await this.tournaments.find(this.visibleFilter()).select(this.publicFields()).sort({ startsAt: 1, _id: 1 }).lean().exec();
    return rows.map(({ posterPublicId, ...row }) => ({ ...row, hasPoster: Boolean(posterPublicId) }));
  }

  async visibleDetail(id: string, _member: boolean) {
    if (!isObjectIdOrHexString(id)) throw new NotFoundException('Campeonato no encontrado.');
    const current = await this.tournaments.findOne({ _id: id, ...this.visibleFilter() }).select(this.publicFields()).lean().exec();
    if (!current) throw new NotFoundException('Campeonato no encontrado.');
    const { posterPublicId, ...row } = current;
    return { ...row, hasPoster: Boolean(posterPublicId) };
  }

  private visibleFilter() {
    return { published: true };
  }

  private publicFields() {
    return 'title format modality visibility category capacity teamSize teamComposition groups qualifiers bestNext startsAt endsAt description rules prizes registration scoring posterPublicId';
  }

  async sportState(email: string, id: string) {
    const tournament = await this.detail(email, id);
    return tournament.sportState ?? { revision: 0, schemaVersion: 1, data: null };
  }

  async saveSportState(email: string, id: string, dto: SaveSportStateDto) {
    const updatedBy = await this.admin(email);
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('Identificador inválido.');
    this.validateSportData(dto.data);
    const revisionFilter = dto.revision === 0
      ? { sportState: { $exists: false } }
      : { 'sportState.revision': dto.revision };
    const updated = await this.tournaments.findOneAndUpdate({ _id: id, ...revisionFilter }, {
      $set: { sportState: { revision: dto.revision + 1, schemaVersion: 1, data: dto.data, updatedBy, updatedAt: new Date() } },
      $inc: { __v: 1 },
    }, { new: true, runValidators: true }).select('sportState').lean().exec();
    if (!updated) {
      if (!await this.tournaments.exists({ _id: id })) throw new NotFoundException('Campeonato no encontrado.');
      throw new ConflictException('El estado deportivo cambió. Recarga antes de guardar.');
    }
    return updated.sportState;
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
