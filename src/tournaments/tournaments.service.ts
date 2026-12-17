import { SaveSportStateDto } from './dto/save-sport-state.dto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, isObjectIdOrHexString } from 'mongoose';
import { RegisterService } from '../register/register.service';
import { CreateTournamentDto } from './dto/create-tournament.dto';
import { TournamentEnrollment } from './entities/tournament-enrollment.entity';
import { TournamentProgrammingDrafts } from './entities/tournament-programming-drafts.entity';
import { validateProgrammingDrafts, type OfficialPeriod } from './domain/programming-drafts';
import { TournamentProgramming } from './entities/tournament-programming.entity';
import { Tournament } from './entities/tournament.entity';
import { publicRegistration } from './domain/public-registration';
import { validateDateChange } from './domain/tournament-dates';
import { tournamentConfigurationErrors } from './domain/tournament-config';

@Injectable()
export class TournamentsService {
  constructor(
    @InjectModel(Tournament.name) private readonly tournaments: Model<Tournament>,
    @InjectModel(TournamentEnrollment.name) private readonly enrollments: Model<TournamentEnrollment>,
    @InjectModel(TournamentProgramming.name) private readonly programming: Model<TournamentProgramming>,
    @InjectModel(TournamentProgrammingDrafts.name) private readonly programmingDrafts: Model<TournamentProgrammingDrafts>,
    private readonly members: RegisterService,
  ) {}

  private async admin(email: string) {
    const member = await this.members.findOneByEmail(email);
    if (!member || member.role !== 'admin' || !member.statePlayer)
      throw new ForbiddenException('Se requiere un administrador activo.');
    return member._id;
  }

  private validateSportData(data: Record<string, unknown>) {
    const allowed = new Set(['slots', 'drawn', 'changes', 'results', 'groups', 'qualifiers', 'bestNext', 'teamFormat', 'doubles',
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
          if (key.startsWith('$') || key.includes('.') || ['__proto__', 'constructor', 'prototype'].includes(key))
            throw new BadRequestException('Campo deportivo inválido.');
          stack.push({ value: child, depth: depth + 1 });
        }
      }
    }
  }

  async create(email: string, dto: CreateTournamentDto) {
    const createdBy = await this.admin(email);
    dto = { ...dto, registration: { ...dto.registration, allowExternal: dto.visibility === 'PUBLIC', externalFee: dto.visibility === 'PUBLIC' ? dto.registration.externalFee : 0 } };
    const errors = tournamentConfigurationErrors(dto);
    if (errors.length) throw new BadRequestException(errors);
    const { teamFormat, ...configuration } = dto;
    if (dto.modality === 'TEAMS' && (!teamFormat || teamFormat.rosterSize !== dto.teamSize))
      throw new BadRequestException('Falta la configuración de series del equipo.');
    const initialSportData = { slots: [], drawn: false, changes: [], groups: 1, qualifiers: 0, bestNext: false,
      doubles: dto.modality === 'DOUBLES', ...(dto.modality === 'TEAMS' ? { teamFormat } : {}) };
    dto = { ...configuration, groups: 1, qualifiers: 0, bestNext: 0 };
    return this.tournaments.create({ ...dto, createdBy, published: false,
      sportState: { revision: 1, schemaVersion: 1, data: initialSportData, updatedBy: createdBy, updatedAt: new Date() },
    });
  }

  async rename(email: string, id: string, title: string) {
    await this.admin(email);
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('Identificador inválido.');
    const name = title.trim();
    if (!name || name.length > 160) throw new BadRequestException('Nombre inválido.');
    const current = await this.tournaments.findOneAndUpdate(
      { _id: id }, { $set: { title: name }, $inc: { __v: 1 } },
      { new: true, runValidators: true },
    ).select('title').lean().exec();
    if (!current) throw new NotFoundException('Campeonato no encontrado.');
    return { title: current.title };
  }

  async listProgrammingDrafts(email: string) {
    await this.admin(email);
    const current = await this.programmingDrafts.findById('ctq').lean().exec();
    return { revision: current?.revision ?? 0, plans: current?.plans ?? [] };
  }

  async saveProgrammingDrafts(email: string, revision: number, input: unknown[]) {
    const updatedBy = await this.admin(email);
    const current = await this.programmingDrafts.findById('ctq').lean().exec();
    if ((current?.revision ?? 0) !== revision)
      throw new ConflictException('La programación cambió en otro equipo. Recarga antes de guardar.');
    const championships = await this.tournaments.find({ 'sportState.data.drawn': true }).select('startsAt endsAt').lean().exec();
    const periods = new Map<string, OfficialPeriod>(championships.map((row): [string, OfficialPeriod] => {
      const from = row.startsAt?.toISOString().slice(0,10);
      const to = row.endsAt?.toISOString().slice(0,10);
      return [String(row._id), from && to && from <= to ? { from,to } : null];
    }));
    let plans: ReturnType<typeof validateProgrammingDrafts>;
    try { plans = validateProgrammingDrafts(input, periods, current?.plans); }
    catch (error) { throw new BadRequestException(error instanceof Error ? error.message : 'Programación inválida.'); }
    try {
      const saved = await this.programmingDrafts.findOneAndUpdate(
        { _id: 'ctq', revision },
        { $set: { plans, updatedBy }, $inc: { revision: 1 } },
        { new: true, upsert: revision === 0, runValidators: true, setDefaultsOnInsert: false },
      ).lean().exec();
      if (!saved) throw new ConflictException('La programación cambió en otro equipo. Recarga antes de guardar.');
      return { revision: saved.revision, plans: saved.plans };
    } catch (error) {
      if (error?.code === 11000) throw new ConflictException('La programación cambió en otro equipo. Recarga antes de guardar.');
      throw error;
    }
  }

  async changeDates(email: string, id: string, dto: { startsAt: string; endsAt: string; expectedStart: string; expectedEnd: string }) {
    await this.admin(email);
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('Identificador inválido.');
    const current = await this.tournaments.findById(id).exec();
    if (!current) throw new NotFoundException('Campeonato no encontrado.');
    const oldStart = current.startsAt?.toISOString().slice(0, 10) ?? '';
    const oldEnd = current.endsAt?.toISOString().slice(0, 10) ?? '';
    if (oldStart !== dto.expectedStart || oldEnd !== dto.expectedEnd)
      throw new ConflictException('Las fechas oficiales cambiaron. Recarga el campeonato.');
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const error = validateDateChange(dto, oldStart, oldEnd, today, current.sportState?.data);
    if (error) throw new BadRequestException(error);
    if (dto.startsAt === oldStart && dto.endsAt === oldEnd)
      return { startsAt: oldStart, endsAt: oldEnd };
    if (await this.programming.exists({ tournamentIds: id }))
      throw new ConflictException('Existe una programación en el servidor. Debe reprogramarse junto con sus reservas.');
    const draftCatalog = await this.programmingDrafts.findById('ctq').lean().exec();
    if (draftCatalog?.plans.some(plan => plan.drawIds.includes(id) && plan.fixedMatchIds?.some(key => {
      const turn = plan.assignments[key];
      return key.startsWith(id + ':') && turn && (turn.date < dto.startsAt || turn.date > dto.endsAt);
    }))) throw new ConflictException('Las nuevas fechas excluyen un turno aceptado. Quita la aceptación antes de cambiar el período.');
    current.startsAt = new Date(dto.startsAt + 'T00:00:00Z');
    current.endsAt = new Date(dto.endsAt + 'T00:00:00Z');
    try {
      await current.save();
      return { startsAt: dto.startsAt, endsAt: dto.endsAt };
    } catch (error) {
      if (error?.name === 'VersionError')
        throw new ConflictException('El campeonato cambió. Recarga los datos antes de editar las fechas.');
      throw error;
    }
  }

  async changeCategory(email: string, id: string, category: string) {
    await this.admin(email);
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('Identificador inválido.');
    if (!['1', '2', '3', '4', 'Damas', 'Menores', 'Todo competidor'].includes(category))
      throw new BadRequestException('Categoría de campeonato inválida.');
    const session = await this.tournaments.db.startSession();
    try {
      await session.withTransaction(async () => {
        const current = await this.tournaments.findOneAndUpdate(
          { _id: id, published: false, 'sportState.data.drawn': false },
          { $set: { category }, $inc: { __v: 1 } },
          { new: true, session, runValidators: true },
        ).exec();
        if (!current) throw new ConflictException('Solo se puede cambiar la categoría de un borrador sin sorteo ni publicación.');
        if (await this.enrollments.exists({ tournamentId: id }).session(session) ||
            await this.programming.exists({ tournamentIds: id }).session(session))
          throw new ConflictException('El campeonato tiene inscripciones o programación.');
      });
      return { category };
    } finally {
      await session.endSession();
    }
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
    if (current.published || current.sportState?.data?.drawn === true || await this.enrollments.exists({ tournamentId: id }) ||
        await this.programming.exists({ tournamentIds: id }))
      throw new ConflictException('La configuración completa solo se puede editar en borradores sin inscripciones ni programación.');
    const { teamFormat, ...configuration } = dto;
    if (dto.modality === 'TEAMS' && (!teamFormat || teamFormat.rosterSize !== dto.teamSize))
      throw new BadRequestException('Falta la configuración de series del equipo.');
    current.set({ ...configuration, groups: 1, qualifiers: 0, bestNext: 0,
      sportState: { revision: (current.sportState?.revision ?? 0) + 1, schemaVersion: 1,
        data: { slots: [], drawn: false, changes: [], groups: 1, qualifiers: 0, bestNext: false,
          doubles: dto.modality === 'DOUBLES', ...(dto.modality === 'TEAMS' ? { teamFormat } : {}) },
        updatedBy: current.createdBy, updatedAt: new Date() } });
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
          { _id: id, 'sportState.data.drawn': { $ne: true }, participantsFinalizedAt: { $exists: false }, posterPublicId: { $in: [null, ''] } },
          { $inc: { __v: 1 } }, { new: true, session },
        ).exec();
        if (!current) throw new ConflictException('Solo se pueden eliminar campeonatos sin nómina definitiva, sorteo ni afiche.');
        if (await this.programming.exists({ tournamentIds: id }).session(session))
          throw new ConflictException('El campeonato tiene programación.');
        const safe = {
          tournamentId: id, status: 'CANCELLED',
          $or: [
            { 'payment.amount': 0, 'payment.status': 'CONFIRMED' },
            { 'payment.amount': { $gt: 0 }, 'payment.status': 'PENDING', 'payment.method': 'BANK_TRANSFER' },
          ],
          'payment.preferenceId': { $exists: false }, 'payment.checkoutUrl': { $exists: false },
          'payment.checkoutStartedAt': { $exists: false }, 'payment.collectorId': { $exists: false },
          'payment.paymentId': { $exists: false }, 'payment.bankReference': { $exists: false },
          'payment.confirmedAt': { $exists: false }, 'payment.confirmedBy': { $exists: false },
          'payment.issues.0': { $exists: false },
        };
        if (await this.enrollments.exists({ tournamentId: id, $nor: [safe] }).session(session))
          throw new ConflictException('Existen inscripciones no canceladas o con historial financiero.');
        await this.enrollments.deleteMany(safe, { session }).exec();
        await this.tournaments.deleteOne({ _id: id }, { session }).exec();
      });
      return { deleted: true };
    } finally {
      await session.endSession();
    }
  }

  async closeRegistration(email: string, id: string) {
    await this.admin(email);
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('Identificador inválido.');
    const session = await this.tournaments.db.startSession();
    try {
      return await session.withTransaction(async () => {
        const current = await this.tournaments.findOneAndUpdate(
          { _id: id, published: true, 'sportState.data.drawn': false, registrationClosedAt: { $exists: false } },
          { $set: { 'registration.enabled': false, registrationClosedAt: new Date() }, $inc: { __v: 1 } },
          { new: true, session },
        ).exec();
        const closed = current ?? await this.tournaments.findById(id).session(session).exec();
        if (!closed) throw new NotFoundException('Campeonato no encontrado.');
        if (!closed.registrationClosedAt) throw new ConflictException('El campeonato no admite el cierre de inscripciones.');
        const confirmed = await this.enrollments.countDocuments({ tournamentId: id, status: 'ACTIVE', 'payment.status': 'CONFIRMED' }).session(session);
        const pending = await this.enrollments.countDocuments({ tournamentId: id, status: 'ACTIVE', 'payment.status': { $ne: 'CONFIRMED' } }).session(session);
        const waiting = await this.enrollments.countDocuments({ tournamentId: id, status: 'WAITLISTED' }).session(session);
        return { closedAt: closed.registrationClosedAt, confirmed, pending, waiting, available: Math.max(0, closed.capacity - confirmed - pending) };
      });
    } finally { await session.endSession(); }
  }

  async finalizeParticipants(email: string, id: string) {
    await this.admin(email);
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('Identificador inválido.');
    const session = await this.tournaments.db.startSession();
    try {
      return await session.withTransaction(async () => {
        const current = await this.tournaments.findOneAndUpdate(
          { _id: id, registrationClosedAt: { $exists: true }, 'registration.enabled': false },
          { $inc: { __v: 1 } }, { new: true, session },
        ).exec();
        if (!current) throw new ConflictException('Primero debes cerrar las inscripciones.');
        if (current.participantsFinalizedAt) {
          if (!current.finalizedRoster) throw new ConflictException('La nómina cerrada no tiene una copia definitiva.');
          return { finalizedAt: current.participantsFinalizedAt, confirmed: current.finalizedRoster.length };
        }
        const entries = await this.enrollments.find({ tournamentId: id, status: 'ACTIVE', 'payment.status': 'CONFIRMED' })
          .sort({ createdAt: 1, _id: 1 }).session(session).lean().exec();
        const confirmed = entries.length;
        if (current.sportState?.data?.drawn === true) throw new ConflictException('El campeonato ya fue sorteado.');
        if (await this.enrollments.exists({ tournamentId: id, status: 'ACTIVE', 'payment.status': { $ne: 'CONFIRMED' } }).session(session))
          throw new ConflictException('Existen inscripciones activas con pagos pendientes de resolución.');
        if (confirmed < 2 || confirmed > current.capacity) throw new ConflictException('Cantidad de participantes confirmados inválida.');
        if (confirmed < current.capacity && await this.enrollments.exists({ tournamentId: id, status: 'WAITLISTED' }).session(session))
          throw new ConflictException('Existen cupos disponibles y participantes en lista de espera.');
        const expected = current.modality === 'SINGLES' ? 1 : current.modality === 'DOUBLES' ? 2 : current.teamSize;
        const identities = new Set<string>();
        const finalizedRoster = entries.map(entry => {
          if (!expected || entry.participants.length !== expected || (current.modality === 'TEAMS' && !entry.teamName?.trim()))
            throw new ConflictException('Existe una inscripción con composición inválida.');
          return {
            enrollmentId: String(entry._id),
            teamName: entry.teamName,
            participants: entry.participants.map(player => {
              const email = player.email.trim().toLowerCase();
              const keys = ['email:' + email, ...(player.memberId ? ['member:' + String(player.memberId)] : [])];
              if (!email || !player.name.trim() || keys.some(key => identities.has(key)))
                throw new ConflictException('La nómina contiene participantes inválidos o duplicados.');
              keys.forEach(key => identities.add(key));
              return { name: player.name, category: player.category ?? current.category };
            }),
          };
        });
        const finalizedAt = new Date();
        await this.tournaments.updateOne({ _id: id }, { $set: { participantsFinalizedAt: finalizedAt, finalizedRoster } }, { session }).exec();
        return { finalizedAt, confirmed };
      });
    } finally { await session.endSession(); }
  }

  async finalizedParticipants(email: string, id: string) {
    const current = await this.detail(email, id);
    if (!current.participantsFinalizedAt || !current.finalizedRoster)
      throw new ConflictException('La nómina definitiva todavía no está disponible.');
    return { finalizedAt: current.participantsFinalizedAt, roster: current.finalizedRoster };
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

  private async publicCounts(ids: unknown[]) {
    if (!ids.length) return new Map<string, { active: number; confirmed: number; waiting: number }>();
    const counts = await this.enrollments.aggregate<{ _id: unknown; active: number; confirmed: number; waiting: number }>([
      { $match: { tournamentId: { $in: ids }, status: { $in: ['ACTIVE', 'WAITLISTED'] } } },
      { $group: { _id: '$tournamentId',
        active: { $sum: { $cond: [{ $eq: ['$status','ACTIVE'] }, 1, 0] } },
        confirmed: { $sum: { $cond: [{ $and: [{ $eq: ['$status','ACTIVE'] }, { $eq: ['$payment.status','CONFIRMED'] }] }, 1, 0] } },
        waiting: { $sum: { $cond: [{ $eq: ['$status','WAITLISTED'] }, 1, 0] } },
      } },
    ]).exec();
    return new Map<string, { active: number; confirmed: number; waiting: number }>(counts.map(row => [String(row._id), { active: row.active, confirmed: row.confirmed, waiting: row.waiting }]));
  }

  async visibleList(_member: boolean) {
    const rows = await this.tournaments.find(this.visibleFilter()).select(this.publicFields()).sort({ startsAt: 1, _id: 1 }).lean().exec();
    const counts = await this.publicCounts(rows.map(row => row._id));
    const now = new Date();
    return rows.map(({ posterPublicId, ...row }) => ({
      ...row, hasPoster: Boolean(posterPublicId),
      ...publicRegistration(row, counts.get(String(row._id)), now),
    }));
  }

  async visibleDetail(id: string, _member: boolean) {
    if (!isObjectIdOrHexString(id)) throw new NotFoundException('Campeonato no encontrado.');
    const current = await this.tournaments.findOne({ _id: id, ...this.visibleFilter() }).select(this.publicFields()).lean().exec();
    if (!current) throw new NotFoundException('Campeonato no encontrado.');
    const counts = await this.publicCounts([current._id]);
    const { posterPublicId, ...row } = current;
    return { ...row, hasPoster: Boolean(posterPublicId), ...publicRegistration(row, counts.get(String(current._id)), new Date()) };
  }

  private visibleFilter() {
    return { published: true };
  }

  private publicFields() {
    return 'title format modality visibility category capacity teamSize teamComposition groups qualifiers bestNext startsAt endsAt description rules prizes registration scoring posterPublicId registrationClosedAt participantsFinalizedAt';
  }

  async sportState(email: string, id: string) {
    const tournament = await this.detail(email, id);
    return tournament.sportState ?? { revision: 0, schemaVersion: 1, data: null };
  }

  async saveSportState(email: string, id: string, dto: SaveSportStateDto) {
    const updatedBy = await this.admin(email);
    if (!isObjectIdOrHexString(id)) throw new BadRequestException('Identificador inválido.');
    this.validateSportData(dto.data);
    const current = await this.detail(email, id);
    if (!current.participantsFinalizedAt || !current.finalizedRoster)
      throw new ConflictException('Primero debes finalizar la nómina.');
    const { groups, qualifiers, bestNext } = dto.data;
    if (typeof groups !== 'number' || !Number.isSafeInteger(groups) || groups < 1 ||
        typeof qualifiers !== 'number' || !Number.isSafeInteger(qualifiers) || qualifiers < 0 ||
        typeof bestNext !== 'boolean')
      throw new BadRequestException('Configuración deportiva inválida.');
    if (current.sportState?.revision !== dto.revision)
      throw new ConflictException('El estado deportivo cambió. Recarga antes de guardar.');
    if (current.sportState?.data?.drawn) {
      if (dto.data.drawn !== true)
        throw new ConflictException('No se puede revertir un sorteo confirmado.');
      const previous = current.sportState.data;
      if (groups !== previous.groups || qualifiers !== previous.qualifiers || bestNext !== previous.bestNext || dto.bestNextCount !== current.bestNext)
        throw new ConflictException('No se puede cambiar la configuración de un cuadro sorteado.');
      const oldSlots = previous.slots as { enrollmentId?: string; seed?: number }[];
      const newSlots = dto.data.slots as { enrollmentId?: string; seed?: number }[];
      if (oldSlots.length !== newSlots.length || oldSlots.some((slot, index) =>
        slot.enrollmentId !== newSlots[index]?.enrollmentId || slot.seed !== newSlots[index]?.seed))
        throw new ConflictException('No se puede modificar el orden de un sorteo confirmado.');
    }
    const storedTeam = current.sportState?.data?.teamFormat as { rosterSize: number; singles: number; doubles: number } | undefined;
    const submittedTeam = dto.data.teamFormat as typeof storedTeam;
    if (current.modality === 'TEAMS' && (!storedTeam || !submittedTeam ||
      storedTeam.rosterSize !== submittedTeam.rosterSize || storedTeam.singles !== submittedTeam.singles || storedTeam.doubles !== submittedTeam.doubles))
      throw new ConflictException('La configuración de series no puede cambiar.');
    if (Boolean(dto.data.doubles) !== (current.modality === 'DOUBLES') || (current.modality !== 'TEAMS' && submittedTeam))
      throw new ConflictException('La modalidad no puede cambiar.');
    const slots = dto.data.slots as { enrollmentId?: string; name?: string }[];
    if (!current.sportState?.data?.drawn) {
      const expected = new Set(current.finalizedRoster.map(entry => entry.enrollmentId));
      const occupied = slots.filter(slot => slot?.name?.trim());
      if (occupied.length !== expected.size || occupied.some(slot => !slot.enrollmentId || !expected.delete(slot.enrollmentId)))
        throw new ConflictException('Las posiciones no corresponden a la nómina definitiva.');
    }
    const revisionFilter = dto.revision === 0
      ? { sportState: { $exists: false } }
      : { 'sportState.revision': dto.revision };
    const updated = await this.tournaments.findOneAndUpdate({ _id: id, participantsFinalizedAt: { $exists: true }, ...revisionFilter }, {
      $set: { groups, qualifiers, bestNext: dto.bestNextCount, sportState: { revision: dto.revision + 1, schemaVersion: 1, data: dto.data, updatedBy, updatedAt: new Date() } },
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
