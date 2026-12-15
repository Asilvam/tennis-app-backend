import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, isObjectIdOrHexString } from 'mongoose';
import { RegisterService } from '../register/register.service';
import { CreateEnrollmentDto } from './dto/create-enrollment.dto';
import { Tournament } from './entities/tournament.entity';
import { enrollmentAmount, enrollmentErrors, registrationOpen } from './domain/enrollment-rules';

@Injectable()
export class TournamentEnrollmentService {
  constructor(
    @InjectModel(Tournament.name) private readonly tournaments: Model<Tournament>,
    private readonly members: RegisterService,
  ) {}

  async memberProfile(email: string) {
    const member = await this.members.findOneByEmail(email.trim().toLowerCase());
    if (!member?.statePlayer) throw new ForbiddenException('Se requiere una cuenta activa.');
    return { name: member.namePlayer, email: member.email, cellular: member.cellular };
  }

  // Preparation only: persistence and capacity checks must run together in a transaction.
  async prepare(id: string, dto: CreateEnrollmentDto, actorEmail?: string, now = new Date()) {
    if (!isObjectIdOrHexString(id)) throw new NotFoundException('Campeonato no encontrado.');
    const actor = actorEmail ? await this.members.findOneByEmail(actorEmail.trim().toLowerCase()) : null;
    if (actorEmail && !actor?.statePlayer) throw new ForbiddenException('Se requiere una cuenta activa.');
    const tournament = await this.tournaments.findOne({
      _id: id, published: true, visibility: { $in: actor ? ['PUBLIC', 'MEMBERS'] : ['PUBLIC'] },
    }).exec();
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
