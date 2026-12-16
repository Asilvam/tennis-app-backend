import { TournamentMpService } from './integrations/tournament-mp.service';
import { TournamentEnrollmentNotificationService } from './tournament-enrollment-notification.service';
import { ServiceUnavailableException, BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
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
    private readonly mp: TournamentMpService,
  ) {}

  private async recordPaymentIssue(entryId: string, paymentId: string, reason: string) {
    const updated = await this.enrollments.findByIdAndUpdate(entryId, {
      $addToSet: { 'payment.issues': { paymentId, reason } },
    }, { new: true }).lean().exec();
    if (!updated) throw new ServiceUnavailableException('No fue posible registrar la incidencia.');
    return { status: updated.payment.status, reviewRequired: true };
  }

  async receiveProviderPayment(paymentId: string) {
    const payment = await this.mp.payment(paymentId);
    if (payment.paymentId !== paymentId || payment.purpose !== 'TOURNAMENT' ||
        !/^tournament-[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(payment.reference) ||
        payment.currency !== 'CLP' || payment.liveMode !== true ||
        !Number.isSafeInteger(payment.amount) || payment.amount <= 0)
      throw new ConflictException('Evidencia de pago inválida.');
    const entry = await this.enrollments.findOne({ publicReference: payment.reference }).lean().exec();
    if (!entry || entry.payment.method !== 'MERCADO_PAGO')
      throw new NotFoundException('Inscripción de Mercado Pago no encontrada.');
    if (payment.status !== 'approved') {
      if (payment.status === 'refunded' || payment.status === 'charged_back' || payment.refundedAmount > 0)
        return this.recordPaymentIssue(String(entry._id), paymentId, 'REVERSAL');
      return { status: entry.payment.status };
    }
    if (entry.payment.status === 'CONFIRMED' && entry.payment.paymentId === paymentId &&
        payment.amount === entry.payment.amount && payment.refundedAmount === 0)
      return { status: 'CONFIRMED' };
    const approvedAt = new Date(payment.approvedAt || '');
    if (entry.status !== 'ACTIVE' || entry.payment.status !== 'PENDING' ||
        payment.amount !== entry.payment.amount || payment.refundedAmount !== 0 ||
        !entry.payment.preferenceId || payment.preference?.id !== entry.payment.preferenceId ||
        !entry.payment.collectorId || payment.collectorId !== entry.payment.collectorId ||
        payment.preference?.collectorId !== entry.payment.collectorId || payment.preference?.liveMode !== true ||
        !Number.isFinite(approvedAt.getTime()) || !entry.expiresAt || approvedAt > entry.expiresAt)
      return this.recordPaymentIssue(String(entry._id), paymentId,
        entry.payment.paymentId && entry.payment.paymentId !== paymentId ? 'DUPLICATE_PAYMENT' :
        entry.expiresAt && approvedAt > entry.expiresAt ? 'LATE_PAYMENT' : 'PAYMENT_MISMATCH');
    const updated = await this.enrollments.findOneAndUpdate({
      _id: entry._id, status: 'ACTIVE', 'payment.method': 'MERCADO_PAGO',
      'payment.status': 'PENDING', 'payment.amount': payment.amount,
      'payment.preferenceId': entry.payment.preferenceId, 'payment.collectorId': entry.payment.collectorId,
      'payment.paymentId': { $exists: false }, expiresAt: { $gte: approvedAt },
    }, { $set: { 'payment.status': 'CONFIRMED', 'payment.paymentId': paymentId, 'payment.confirmedAt': approvedAt } },
    { new: true, runValidators: true }).lean().exec();
    if (!updated) {
      const current = await this.enrollments.findById(entry._id).lean().exec();
      if (current?.payment.status === 'CONFIRMED' && current.payment.paymentId === paymentId)
        return { status: 'CONFIRMED' };
      return this.recordPaymentIssue(String(entry._id), paymentId, 'CONCURRENT_CHANGE');
    }
    await this.notifications.paymentConfirmed(String(updated._id));
    return { status: 'CONFIRMED', confirmedAt: updated.payment.confirmedAt };
  }

  async reconcile(tournamentId: string, publicReference: string, actorEmail?: string, administrative = false) {
    if (!isObjectIdOrHexString(tournamentId)) throw new NotFoundException('Inscripción no encontrada.');
    const actor = actorEmail ? await this.members.findOneByEmail(actorEmail) : null;
    if ((actorEmail && !actor?.statePlayer) || (administrative && actor?.role !== 'admin'))
      throw new ForbiddenException('Acceso no autorizado.');
    const entry = await this.enrollments.findOne({ tournamentId, publicReference }).lean().exec();
    if (!entry || (!administrative && (actor
      ? !entry.participants.some(p => p.type === 'MEMBER' && p.email === actor.email.trim().toLowerCase())
      : entry.participants.some(p => p.type === 'MEMBER'))))
      throw new NotFoundException('Inscripción no encontrada.');
    if (entry.payment.method !== 'MERCADO_PAGO' || entry.payment.amount <= 0)
      throw new ConflictException('La inscripción no corresponde a un pago de Mercado Pago.');
    const result = await this.mp.reconcile(entry.publicReference);
    return { queued: result.queued, providerStatus: result.status, status: entry.payment.status };
  }

  async checkout(tournamentId: string, publicReference: string, actorEmail?: string) {
    if (!isObjectIdOrHexString(tournamentId)) throw new NotFoundException('Inscripción no encontrada.');
    const actor = actorEmail ? await this.members.findOneByEmail(actorEmail) : null;
    if (actorEmail && !actor?.statePlayer) throw new ForbiddenException('Se requiere una cuenta activa.');
    const entry = await this.enrollments.findOne({ tournamentId, publicReference }).lean().exec();
    if (!entry || (actor ? !entry.participants.some(p => p.type === 'MEMBER' && p.email === actor.email.trim().toLowerCase()) : entry.participants.some(p => p.type === 'MEMBER')))
      throw new NotFoundException('Inscripción no encontrada.');
    if (entry.status !== 'ACTIVE' || entry.payment.method !== 'MERCADO_PAGO' || entry.payment.status !== 'PENDING' ||
        entry.payment.amount <= 0 || !entry.expiresAt || entry.expiresAt.getTime() <= Date.now())
      throw new ConflictException('La inscripción no admite pagos en este momento.');
    if (entry.payment.preferenceId && entry.payment.checkoutUrl)
      return { preferenceId: entry.payment.preferenceId, initPoint: entry.payment.checkoutUrl };
    const filter = { _id: entry._id, status: 'ACTIVE', 'payment.status': 'PENDING', 'payment.method': 'MERCADO_PAGO', 'payment.preferenceId': { $exists: false }, 'payment.checkoutStartedAt': { $exists: false }, expiresAt: { $gt: new Date() } };
    const claimed = await this.enrollments.findOneAndUpdate(filter, { $set: { 'payment.checkoutStartedAt': new Date() } }, { new: true }).exec();
    if (!claimed) throw new ConflictException('Checkout en procesamiento o pendiente de conciliación.');
    const result = await this.mp.createPreference(entry.publicReference, entry.payment.amount, entry.expiresAt);
    if (!result.preferenceId || !result.initPoint || !result.liveMode || !result.collectorId)
      throw new ConflictException('Preferencia de pago requiere revisión.');
    const saved = await this.enrollments.findOneAndUpdate({ _id: entry._id, status: 'ACTIVE', 'payment.status': 'PENDING', 'payment.preferenceId': { $exists: false } }, { $set: { 'payment.preferenceId': result.preferenceId, 'payment.checkoutUrl': result.initPoint, 'payment.collectorId': result.collectorId } }, { new: true }).exec();
    if (!saved) throw new ConflictException('La inscripción cambió durante el checkout.');
    return { preferenceId: result.preferenceId, initPoint: result.initPoint };
  }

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

  async editPayment(email: string, tournamentId: string, enrollmentId: string, status: 'PENDING' | 'CONFIRMED', method: 'BANK_TRANSFER' | 'MERCADO_PAGO') {
    const admin = await this.members.findOneByEmail(email);
    if (!admin?.statePlayer || admin.role !== 'admin') throw new ForbiddenException('Se requiere un administrador activo.');
    if (!isObjectIdOrHexString(tournamentId) || !isObjectIdOrHexString(enrollmentId)) throw new NotFoundException('Inscripción no encontrada.');
    const filter = { _id: enrollmentId, tournamentId, status: 'ACTIVE' };
    const entry = await this.enrollments.findOne(filter).lean().exec();
    if (!entry) throw new NotFoundException('Inscripción activa no encontrada.');
    if (entry.payment.amount <= 0 || !['PENDING', 'CONFIRMED'].includes(entry.payment.status)) throw new ConflictException('El pago no admite edición.');
    if (entry.payment.status === status && entry.payment.method === method) return { status, method };
    const at = new Date();
    const updated = await this.enrollments.findOneAndUpdate({
      ...filter, 'payment.status': entry.payment.status, 'payment.method': entry.payment.method,
      updatedAt: (entry as typeof entry & { updatedAt: Date }).updatedAt,
    }, {
      $set: { 'payment.status': status, 'payment.method': method },
      $push: { 'payment.adminChanges': { at, adminId: admin._id, previousStatus: entry.payment.status, previousMethod: entry.payment.method, status, method } },
    }, { new: true, runValidators: true }).lean().exec();
    if (!updated) throw new ConflictException('El pago cambió. Actualiza el listado.');
    return { status: updated.payment.status, method: updated.payment.method };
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
