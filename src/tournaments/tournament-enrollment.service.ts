import { BillingPortalService } from '../membership-billing/billing-portal.service';
import { MembershipBillingService } from '../membership-billing/membership-billing.service';
import { Register } from '../register/entities/register.entity';
import { Category } from '../register/enums/category.enum';
import { compositionEnrollmentErrors } from './domain/team-composition';
import { PlayerCategoryPointsService } from '../player-category-points/player-category-points.service';
import { TournamentEnrollmentNotificationService } from './tournament-enrollment-notification.service';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import { TournamentEnrollment } from './entities/tournament-enrollment.entity';
import { ClientSession, Model, isObjectIdOrHexString } from 'mongoose';
import { RegisterService } from '../register/register.service';
import { CreateEnrollmentDto } from './dto/create-enrollment.dto';
import { Tournament } from './entities/tournament.entity';
import { enrollmentAmount, enrollmentErrors, registrationOpen } from './domain/enrollment-rules';

@Injectable()
export class TournamentEnrollmentService {
  constructor(
    @InjectModel(Tournament.name) private readonly tournaments: Model<Tournament>,
    @InjectModel(TournamentEnrollment.name) private readonly enrollments: Model<TournamentEnrollment>,
    private readonly members: RegisterService,
    private readonly categories: PlayerCategoryPointsService,
    private readonly notifications: TournamentEnrollmentNotificationService,
    private readonly billingPortal: BillingPortalService,
    private readonly billing: MembershipBillingService,
  ) {}

  async eligibleMembers(email: string, id: string) {
    const admin = await this.members.findOneByEmail(email);
    if (!admin?.statePlayer || admin.role !== 'admin') throw new ForbiddenException('Se requiere un administrador activo.');
    if (!isObjectIdOrHexString(id)) throw new NotFoundException('Campeonato no encontrado.');
    const tournament = await this.tournaments.findById(id).lean().exec();
    if (!tournament) throw new NotFoundException('Campeonato no encontrado.');
    const allowed = tournament.modality === 'TEAMS' ? tournament.teamComposition?.allowedCategories ?? Object.values(Category) : [tournament.category];
    const occupied = await this.enrollments.find({ tournamentId: id, status: { $in: ['ACTIVE', 'WAITLISTED'] } }).select('participants.email participants.memberId').lean().exec();
    const emails = occupied.flatMap(row => row.participants.map(p => p.email));
    const ids = occupied.flatMap(row => row.participants.flatMap(p => p.memberId ? [String(p.memberId)] : []));
    return this.tournaments.db.model<Register>(Register.name).aggregate([
      { $match: { statePlayer: true, email: { $nin: emails, $regex: /^[^\s@]+@[^\s@]+\.[^\s@]+$/ }, cellular: { $regex: /^\+?[0-9][0-9 ()-]{6,24}$/ }, namePlayer: { $regex: /\S/ } } },
      { $match: { $expr: { $not: [{ $in: [{ $toString: '$_id' }, ids] }] } } },
      { $lookup: { from: 'player_category_points', localField: 'email', foreignField: 'playerEmail', pipeline: [{ $match: { isActive: true, category: { $in: allowed } } }, { $project: { _id: 0, category: 1 } }], as: 'assignments' } },
      { $match: { 'assignments.0': { $exists: true } } },
      { $sort: { namePlayer: 1, _id: 1 } },
      { $limit: 100 },
      { $project: { namePlayer: 1, email: 1, cellular: 1, statePlayer: 1, categories: '$assignments.category' } },
    ]).collation({ locale: 'es', strength: 1 }).exec();
  }

  async createForAdmin(email: string, id: string, dto: CreateEnrollmentDto) {
    const admin = await this.members.findOneByEmail(email);
    if (!admin?.statePlayer || admin.role !== 'admin') throw new ForbiddenException('Se requiere un administrador activo.');
    return this.create(id, dto, undefined, String(admin._id));
  }

  async create(id: string, dto: CreateEnrollmentDto, actorEmail?: string, adminId?: string) {
    if (!isObjectIdOrHexString(id)) throw new NotFoundException('Campeonato no encontrado.');
    const session = await this.tournaments.db.startSession();
    try {
      const result = await session.withTransaction(async () => {
        const locked = await this.tournaments.findOneAndUpdate(
          { _id: id, published: true }, { $inc: { __v: 1 } }, { session, new: true },
        ).exec();
        if (!locked) throw new NotFoundException('Campeonato no encontrado.');
        const prepared = await this.prepare(id, dto, actorEmail, new Date(), session, !!adminId);
        const emails = prepared.participants.map(p => p.email);
        const memberIds = prepared.participants.flatMap(p => p.memberId ? [p.memberId] : []);
        const duplicate = await this.enrollments.exists({
          tournamentId: id, status: { $in: ['ACTIVE', 'WAITLISTED'] },
          $or: [{ 'participants.email': { $in: emails } }, { 'participants.memberId': { $in: memberIds } }],
        }).session(session);
        if (duplicate) throw new ConflictException('Ya existe una inscripción para uno de los participantes.');
        const promoted = await this.promoteWaiting(id, locked.capacity, locked.registration.paymentDeadlineMinutes, session);
        const occupied = await this.enrollments.countDocuments({ tournamentId: id, status: 'ACTIVE' }).session(session);
        const status = occupied < locked.capacity ? 'ACTIVE' : 'WAITLISTED';
        const [created] = await this.enrollments.create([{
          ...prepared, ...(adminId ? { createdByAdmin: adminId } : {}), publicReference: 'tournament-' + randomUUID(), status,
          expiresAt: status === 'ACTIVE' && prepared.payment.amount > 0 ? this.deadline(locked.registration.paymentDeadlineMinutes) : undefined,
        }], { session });
        return { promoted, id: String(created._id), publicReference: created.publicReference, status, expiresAt: created.expiresAt,
          payment: { amount: created.payment.amount, currency: created.payment.currency, status: created.payment.status } };
      });
      const { promoted, ...response } = result;
      await this.notifications.promoted(promoted);
      await this.notifications.receipt(response.id);
      return response;
    } finally {
      await session.endSession();
    }
  }

  private deadline(minutes = 1440): Date {
    return new Date(Date.now() + minutes * 60_000);
  }

  private async promoteWaiting(id: string, capacity: number, minutes: number, session: ClientSession) {
    const occupied = await this.enrollments.countDocuments({ tournamentId: id, status: 'ACTIVE' }).session(session);
    const available = capacity - occupied;
    if (available <= 0) return [];
    const waiting = await this.enrollments.find({ tournamentId: id, status: 'WAITLISTED' })
      .sort({ createdAt: 1, _id: 1 }).limit(available).session(session).exec();
    for (const entry of waiting) {
      entry.status = 'ACTIVE';
      entry.promotedAt = new Date();
      entry.expiresAt = entry.payment.amount > 0 ? this.deadline(minutes) : undefined;
      await entry.save({ session });
    }
    return waiting.map(entry => String(entry._id));
  }

  // Invoked by the future maintenance scheduler. Mercado Pago is excluded
  // until reconciliation can establish that no payment is in flight.
  async expireUnpaid(id: string) {
    if (!isObjectIdOrHexString(id)) throw new NotFoundException('Campeonato no encontrado.');
    const session = await this.tournaments.db.startSession();
    try {
      const result = await session.withTransaction(async () => {
        const tournament = await this.tournaments.findOneAndUpdate(
          { _id: id, published: true }, { $inc: { __v: 1 } }, { session, new: true },
        ).exec();
        if (!tournament) throw new NotFoundException('Campeonato no encontrado.');
        if (tournament.participantsFinalizedAt) return { expired: 0, promoted: [] };
        const now = new Date();
        const expired = await this.enrollments.updateMany({
          tournamentId: id, status: 'ACTIVE', expiresAt: { $lte: now },
          'payment.status': 'PENDING', 'payment.method': 'BANK_TRANSFER',
          'payment.bankReference': { $exists: false },
        }, { $set: { status: 'EXPIRED', expiredAt: now } }, { session });
        const promoted = !tournament.participantsFinalizedAt && (Boolean(tournament.registrationClosedAt) || registrationOpen(tournament.published, tournament.registration, now))
          ? await this.promoteWaiting(id, tournament.capacity, tournament.registration.paymentDeadlineMinutes, session)
          : [];
        return { expired: expired.modifiedCount, promoted };
      });
      await this.notifications.promoted(result.promoted);
      return result;
    } finally {
      await session.endSession();
    }
  }

  async listForAdmin(email: string, id: string) {
    const admin = await this.members.findOneByEmail(email);
    if (!admin?.statePlayer || admin.role !== 'admin') throw new ForbiddenException('Se requiere un administrador activo.');
    if (!isObjectIdOrHexString(id) || !await this.tournaments.exists({ _id: id }))
      throw new NotFoundException('Campeonato no encontrado.');
    return this.enrollments.find({ tournamentId: id }).sort({ createdAt: 1, _id: 1 }).lean().exec();
  }

  async cancel(email: string, id: string, enrollmentId: string, reason: string) {
    const admin = await this.members.findOneByEmail(email);
    if (!admin?.statePlayer || admin.role !== 'admin') throw new ForbiddenException('Se requiere un administrador activo.');
    if (!isObjectIdOrHexString(id) || !isObjectIdOrHexString(enrollmentId))
      throw new NotFoundException('Inscripción no encontrada.');
    const session = await this.tournaments.db.startSession();
    try {
      const result = await session.withTransaction(async () => {
        const tournament = await this.tournaments.findOneAndUpdate(
          { _id: id }, { $inc: { __v: 1 } }, { session, new: true },
        ).exec();
        if (!tournament) throw new NotFoundException('Campeonato no encontrado.');
        if (tournament.sportState?.data?.drawn === true) throw new ConflictException('El cuadro ya fue sorteado.');
        const entry = await this.enrollments.findOne({ _id: enrollmentId, tournamentId: id }).session(session).exec();
        if (!entry) throw new NotFoundException('Inscripción no encontrada.');
        if (entry.status === 'CANCELLED') return { status: entry.status, promoted: [] };
        if (!['ACTIVE', 'WAITLISTED'].includes(entry.status)) throw new ConflictException('La inscripción no está vigente.');
        const reopened = Boolean(tournament.participantsFinalizedAt);
        if (reopened) {
          await this.tournaments.updateOne({ _id: id }, {
            $unset: { participantsFinalizedAt: 1, finalizedRoster: 1 },
            $set: { 'sportState.data.slots': [] },
            $inc: { 'sportState.revision': 1 },
          }, { session }).exec();
        }
        const now = new Date();
        entry.status = 'CANCELLED';
        entry.cancelledAt = now;
        entry.cancelledBy = admin._id;
        entry.cancellationReason = reason.trim();
        await entry.save({ session });
        const promoted = (Boolean(tournament.registrationClosedAt) || registrationOpen(tournament.published, tournament.registration, now))
          ? await this.promoteWaiting(id, tournament.capacity, tournament.registration.paymentDeadlineMinutes, session)
          : [];
        return { status: entry.status, promoted, reopened };
      });
      await this.notifications.promoted(result.promoted);
      return result;
    } finally {
      await session.endSession();
    }
  }

  private async memberEnrollmentAccess(memberId: string) {
    if (!this.billingPortal.enabled()) return { canEnroll: true, enrollmentBlockReason: null };
    const financial = await this.billing.assessHouseholdFinancialAccess(memberId);
    const blocked = financial.hasOverdueDues || financial.householdHasOverdueDues;
    return { canEnroll: !blocked, enrollmentBlockReason: blocked ? 'OVERDUE_DUES' : null };
  }

  async memberProfile(email: string) {
    const member = await this.members.findOneByEmail(email.trim().toLowerCase());
    if (!member?.statePlayer) throw new ForbiddenException('Se requiere una cuenta activa.');
    const categories = (await this.categories.getPlayerCategories(member.email)).filter(row => row.isActive).map(row => row.category);
    return { name: member.namePlayer, email: member.email, cellular: member.cellular, categories, ...await this.memberEnrollmentAccess(String(member._id)) };
  }

  // Only the authenticated participant may recover their enrollment and payment reference.
  async mine(email: string) {
    const member = await this.members.findOneByEmail(email.trim().toLowerCase());
    if (!member?.statePlayer) throw new ForbiddenException('Se requiere una cuenta activa.');
    const rows = await this.enrollments.find({ participants: { $elemMatch: { type: 'MEMBER', memberId: member._id } } })
      .select('tournamentId publicReference status expiresAt teamName captainEmail participants.name participants.email participants.category payment.amount payment.currency payment.method payment.status payment.bankReference')
      .sort({ createdAt: -1, _id: -1 }).lean().exec();
    return rows.map(row => ({
      id: String(row._id), tournamentId: String(row.tournamentId), publicReference: row.publicReference,
      status: row.status, expiresAt: row.expiresAt, teamName: row.teamName,
      participants: row.participants.map(p => ({ name: p.name, category: p.category })),
      canReportTransfer: (row.captainEmail ?? row.participants[0]?.email) === member.email.trim().toLowerCase(),
      payment: { amount: row.payment.amount, currency: row.payment.currency, method: row.payment.method,
        status: row.payment.status, transferReported: !!row.payment.bankReference },
    }));
  }

  // The tournament version is updated first to serialize enrollment writers.
  async prepare(id: string, dto: CreateEnrollmentDto, actorEmail?: string, now = new Date(), session?: ClientSession, administrative = false) {
    if (!isObjectIdOrHexString(id)) throw new NotFoundException('Campeonato no encontrado.');
    const actor = actorEmail ? await this.members.findOneByEmail(actorEmail.trim().toLowerCase()) : null;
    if (actorEmail && !actor?.statePlayer) throw new ForbiddenException('Se requiere una cuenta activa.');
    const tournament = await this.tournaments.findOne({
      _id: id, published: true, visibility: { $in: actor || administrative ? ['PUBLIC', 'MEMBERS'] : ['PUBLIC'] },
    }).session(session || null).exec();
    if (!tournament) throw new NotFoundException('Campeonato no encontrado.');
    if (tournament.registrationClosedAt || tournament.participantsFinalizedAt || !registrationOpen(tournament.published, tournament.registration, now))
      throw new BadRequestException('Las inscripciones no están abiertas.');
    if (dto.rulesAccepted !== true) throw new BadRequestException('Debes aceptar el reglamento.');
    const expected = tournament.modality === 'SINGLES' ? 1 : tournament.modality === 'DOUBLES' ? 2 : tournament.teamSize;
    if (dto.participants.length !== expected) throw new BadRequestException('Cantidad de participantes incorrecta.');
    if (actor && tournament.modality === 'SINGLES' && (tournament.category === 'Todo competidor' ? dto.participants[0]?.category === Category.DOBLES : dto.participants[0]?.category !== tournament.category))
      throw new BadRequestException('Categoría de inscripción incorrecta.');
    const teamName = dto.teamName?.trim();
    const captainEmail = dto.captainEmail?.trim().toLowerCase();
    if (tournament.modality === 'TEAMS' && (!teamName || !captainEmail || !dto.participants.some(p => p.email.trim().toLowerCase() === captainEmail)))
      throw new BadRequestException('Indica el nombre del equipo y un capitán integrante.');
    if (tournament.modality === 'TEAMS' && actor && captainEmail !== actor.email.trim().toLowerCase())
      throw new BadRequestException('El capitán debe ser el socio autenticado.');
    const participants = await Promise.all(dto.participants.map(async input => {
      const email = input.email.trim().toLowerCase();
      const member = await this.members.findOneByEmail(email);
      if (member && !administrative && (!actor || (String(member._id) !== String(actor._id) && tournament.modality !== 'TEAMS')))
        throw new BadRequestException('La inscripción de otro socio requiere autorización.');
      if (member && !member.statePlayer) throw new BadRequestException('Participante no habilitado.');
      if (member && !administrative && !(await this.memberEnrollmentAccess(String(member._id))).canEnroll)
        throw new ForbiddenException({ code: 'OVERDUE_DUES', message: 'El participante tiene mensualidades vencidas pendientes de pago.' });
      if (member && !(await this.categories.getPlayerCategories(email)).some(row => row.isActive && row.category === input.category))
        throw new BadRequestException('Categoría no activa para el socio.');
      return {
        category: input.category,
        type: member ? 'MEMBER' as const : 'EXTERNAL' as const,
        memberId: member ? String(member._id) : undefined,
        name: member ? member.namePlayer : input.name.trim(),
        email, cellular: input.cellular.trim(),
        club: input.club?.trim(), availabilityNotes: input.availabilityNotes?.trim(),
      };
    }));
    if (actor && !participants.some(p => p.memberId === String(actor._id)))
      throw new BadRequestException('El socio autenticado debe formar parte de la inscripción.');
    const compositionErrors = tournament.modality === 'TEAMS' ? compositionEnrollmentErrors(tournament.teamComposition, participants.map(p => p.category)) : [];
    if (compositionErrors.length) throw new BadRequestException(compositionErrors);
    const errors = enrollmentErrors(tournament.modality, tournament.registration, participants, dto.paymentMethod, tournament.teamSize);
    if (errors.length) throw new BadRequestException(errors);
    const amount = enrollmentAmount(tournament.registration, participants);
    return {
      tournamentId: tournament._id, participants, rulesAcceptedAt: now,
      ...(tournament.modality === 'TEAMS' ? { teamName, captainEmail } : {}),
      payment: { amount, currency: 'CLP' as const, method: amount ? dto.paymentMethod : undefined,
        status: amount ? 'PENDING' : 'CONFIRMED' },
    };
  }
}
