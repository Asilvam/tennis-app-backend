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
  ) {}

  async create(id: string, dto: CreateEnrollmentDto, actorEmail?: string) {
    if (!isObjectIdOrHexString(id)) throw new NotFoundException('Campeonato no encontrado.');
    const session = await this.tournaments.db.startSession();
    try {
      return await session.withTransaction(async () => {
        const locked = await this.tournaments.findOneAndUpdate(
          { _id: id, published: true }, { $inc: { __v: 1 } }, { session, new: true },
        ).exec();
        if (!locked) throw new NotFoundException('Campeonato no encontrado.');
        const prepared = await this.prepare(id, dto, actorEmail, new Date(), session);
        const emails = prepared.participants.map(p => p.email);
        const memberIds = prepared.participants.flatMap(p => p.memberId ? [p.memberId] : []);
        const duplicate = await this.enrollments.exists({
          tournamentId: id, status: { $in: ['ACTIVE', 'WAITLISTED'] },
          $or: [{ 'participants.email': { $in: emails } }, { 'participants.memberId': { $in: memberIds } }],
        }).session(session);
        if (duplicate) throw new ConflictException('Ya existe una inscripción para uno de los participantes.');
        const occupied = await this.enrollments.countDocuments({ tournamentId: id, status: 'ACTIVE' }).session(session);
        const status = occupied < locked.capacity ? 'ACTIVE' : 'WAITLISTED';
        const [created] = await this.enrollments.create([{
          ...prepared, publicReference: 'tournament-' + randomUUID(), status,
        }], { session });
        return { id: String(created._id), publicReference: created.publicReference, status,
          payment: { amount: created.payment.amount, currency: created.payment.currency, status: created.payment.status } };
      });
    } finally {
      await session.endSession();
    }
  }

  async memberProfile(email: string) {
    const member = await this.members.findOneByEmail(email.trim().toLowerCase());
    if (!member?.statePlayer) throw new ForbiddenException('Se requiere una cuenta activa.');
    return { name: member.namePlayer, email: member.email, cellular: member.cellular };
  }

  // The tournament version is updated first to serialize enrollment writers.
  async prepare(id: string, dto: CreateEnrollmentDto, actorEmail?: string, now = new Date(), session?: ClientSession) {
    if (!isObjectIdOrHexString(id)) throw new NotFoundException('Campeonato no encontrado.');
    const actor = actorEmail ? await this.members.findOneByEmail(actorEmail.trim().toLowerCase()) : null;
    if (actorEmail && !actor?.statePlayer) throw new ForbiddenException('Se requiere una cuenta activa.');
    const tournament = await this.tournaments.findOne({
      _id: id, published: true, visibility: { $in: actor ? ['PUBLIC', 'MEMBERS'] : ['PUBLIC'] },
    }).session(session || null).exec();
    if (!tournament) throw new NotFoundException('Campeonato no encontrado.');
    if (!registrationOpen(tournament.published, tournament.registration, now))
      throw new BadRequestException('Las inscripciones no están abiertas.');
    if (dto.rulesAccepted !== true) throw new BadRequestException('Debes aceptar el reglamento.');
    if (tournament.modality === 'TEAMS')
      throw new BadRequestException('La configuración de equipos aún no está habilitada.');
    const expected = tournament.modality === 'SINGLES' ? 1 : 2;
    if (dto.participants.length !== expected) throw new BadRequestException('Cantidad de participantes incorrecta.');
    const participants = await Promise.all(dto.participants.map(async input => {
      const email = input.email.trim().toLowerCase();
      const member = await this.members.findOneByEmail(email);
      if (member && (!actor || String(member._id) !== String(actor._id)))
        throw new BadRequestException('La inscripción de otro socio requiere autorización.');
      if (member && !member.statePlayer) throw new BadRequestException('Participante no habilitado.');
      return {
        type: member ? 'MEMBER' as const : 'EXTERNAL' as const,
        memberId: member ? String(member._id) : undefined,
        name: member ? member.namePlayer : input.name.trim(),
        email, cellular: input.cellular.trim(),
        club: input.club?.trim(), availabilityNotes: input.availabilityNotes?.trim(),
      };
    }));
    if (actor && !participants.some(p => p.memberId === String(actor._id)))
      throw new BadRequestException('El socio autenticado debe formar parte de la inscripción.');
    const errors = enrollmentErrors(tournament.modality, tournament.registration, participants, dto.paymentMethod);
    if (errors.length) throw new BadRequestException(errors);
    const amount = enrollmentAmount(tournament.registration, participants);
    return {
      tournamentId: tournament._id, participants, rulesAcceptedAt: now,
      payment: { amount, currency: 'CLP' as const, method: amount ? dto.paymentMethod : undefined,
        status: amount ? 'PENDING' : 'CONFIRMED' },
    };
  }
}
