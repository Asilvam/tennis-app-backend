import { TournamentEnrollmentNotificationService } from './tournament-enrollment-notification.service';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, isObjectIdOrHexString } from 'mongoose';
import { RegisterService } from '../register/register.service';
import { TournamentEnrollment } from './entities/tournament-enrollment.entity';

@Injectable()
export class TournamentPaymentService {
  constructor(
    @InjectModel(TournamentEnrollment.name) private readonly enrollments: Model<TournamentEnrollment>,
    private readonly members: RegisterService,
    private readonly notifications: TournamentEnrollmentNotificationService,
  ) {}

  async summary(email: string, tournamentId: string) {
    const admin = await this.members.findOneByEmail(email);
    if (!admin?.statePlayer || admin.role !== 'admin') throw new ForbiddenException('Se requiere un administrador activo.');
    if (!isObjectIdOrHexString(tournamentId)) throw new NotFoundException('Campeonato no encontrado.');
    const rows = await this.enrollments.find({ tournamentId }).sort({ createdAt: 1, _id: 1 }).lean().exec();
    const totals = { confirmed: 0, pending: 0, bankTransfer: 0, mercadoPago: 0, free: 0, reviewRequired: 0, reversed: 0 };
    for (const row of rows) {
      const p = row.payment;
      if (p.status === 'CONFIRMED' && p.amount > 0) {
        totals.confirmed += p.amount;
        if (p.method === 'BANK_TRANSFER') totals.bankTransfer += p.amount;
        if (p.method === 'MERCADO_PAGO') totals.mercadoPago += p.amount;
      }
      if (row.status === 'ACTIVE' && p.status === 'PENDING') totals.pending += p.amount;
      if (row.status === 'ACTIVE' && p.amount === 0 && p.status === 'CONFIRMED') totals.free++;
      if (p.status === 'REVIEW_REQUIRED') totals.reviewRequired += p.amount;
      if (p.status === 'REVERSED') totals.reversed += p.amount;
    }
    return { currency: 'CLP', totals, entries: rows.map(row => ({
      id: String(row._id), publicReference: row.publicReference, teamName: row.teamName,
      participants: row.participants.map(p => p.name), status: row.status, payment: row.payment,
    })) };
  }

  async reportTransfer(tournamentId: string, publicReference: string, reference: string, actorEmail?: string) {
    if (!isObjectIdOrHexString(tournamentId)) throw new NotFoundException('Inscripción no encontrada.');
    const bankReference = reference.trim().toUpperCase();
    if (!bankReference) throw new BadRequestException('Referencia inválida.');
    const actor = actorEmail ? await this.members.findOneByEmail(actorEmail) : null;
    if (actorEmail && !actor?.statePlayer) throw new ForbiddenException('Se requiere una cuenta activa.');
    const entry = await this.enrollments.findOne({ tournamentId, publicReference }).lean().exec();
    const responsible = entry?.captainEmail || entry?.participants[0]?.email;
    if (!entry || (actor ? responsible !== actor.email.trim().toLowerCase() : entry.participants.some(p => p.type === 'MEMBER')))
      throw new NotFoundException('Inscripción no encontrada.');
    const updated = await this.enrollments.findOneAndUpdate({
      _id: entry._id, status: 'ACTIVE', 'payment.method': 'BANK_TRANSFER', 'payment.status': 'PENDING',
      $or: [{ 'payment.bankReference': { $exists: false } }, { 'payment.bankReference': bankReference }],
    }, { $set: { 'payment.bankReference': bankReference } }, { new: true, runValidators: true }).lean().exec();
    if (!updated) throw new ConflictException('La inscripción o referencia requiere revisión administrativa.');
    return { status: updated.payment.status, reported: true };
  }

  async confirmTransfer(email: string, tournamentId: string, enrollmentId: string, reference: string, amount: number) {
    const admin = await this.members.findOneByEmail(email);
    if (!admin?.statePlayer || admin.role !== 'admin') throw new ForbiddenException('Se requiere un administrador activo.');
    if (!isObjectIdOrHexString(tournamentId) || !isObjectIdOrHexString(enrollmentId))
      throw new NotFoundException('Inscripción no encontrada.');
    const bankReference = reference.trim().toUpperCase();
    if (!bankReference || !Number.isSafeInteger(amount) || amount <= 0)
      throw new BadRequestException('Referencia o importe inválido.');
    const filter = { _id: enrollmentId, tournamentId };
    const entry = await this.enrollments.findOne(filter).lean().exec();
    if (!entry) throw new NotFoundException('Inscripción no encontrada.');
    if (entry.payment.method !== 'BANK_TRANSFER' || entry.payment.amount !== amount)
      throw new ConflictException('El método o importe no coincide con la inscripción.');
    if (entry.status !== 'ACTIVE') throw new ConflictException('La inscripción no está activa. Requiere revisión manual.');
    if (entry.payment.status === 'CONFIRMED' && entry.payment.bankReference === bankReference)
      return { status: 'CONFIRMED', confirmedAt: entry.payment.confirmedAt };
    try {
      const updated = await this.enrollments.findOneAndUpdate({
        ...filter, status: 'ACTIVE', 'payment.method': 'BANK_TRANSFER', 'payment.status': 'PENDING',
        'payment.amount': amount,
        $or: [{ 'payment.bankReference': { $exists: false } }, { 'payment.bankReference': bankReference }],
      }, { $set: {
        'payment.status': 'CONFIRMED', 'payment.bankReference': bankReference,
        'payment.confirmedAt': new Date(), 'payment.confirmedBy': admin._id,
      } }, { new: true, runValidators: true }).lean().exec();
      if (!updated) throw new ConflictException('El pago cambió o requiere revisión.');
      await this.notifications.paymentConfirmed(String(updated._id));
      return { status: updated.payment.status, confirmedAt: updated.payment.confirmedAt };
    } catch (error) {
      if ((error as { code?: number }).code === 11000)
        throw new ConflictException('La referencia bancaria ya fue utilizada.');
      throw error;
    }
  }
}
