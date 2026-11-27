import { Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { EmailService } from '../email/email.service';
import { Register } from '../register/entities/register.entity';
import { MembershipPayment } from './entities/membership-payment.entity';
import { BillingPortalService } from './billing-portal.service';

const escape = (value: unknown) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (character) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[character],
  );
const money = (amount: number) =>
  new Intl.NumberFormat('es-CL', {
    style: 'currency',
    currency: 'CLP',
    maximumFractionDigits: 0,
  }).format(amount);
const paymentDate = (date?: Date) =>
  date
    ? new Intl.DateTimeFormat('es-CL', {
        timeZone: 'America/Santiago',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
      }).format(date)
    : '';
const methods = {
  MERCADO_PAGO: 'Mercado Pago',
  BANK_TRANSFER: 'Transferencia bancaria',
  BANK_DEPOSIT: 'Deposito bancario',
  CASH: 'Efectivo',
};

@Injectable()
export class BillingReceiptService {
  private readonly logger = new Logger(BillingReceiptService.name);

  constructor(
    @InjectModel(MembershipPayment.name) private readonly payments: Model<MembershipPayment>,
    @InjectModel(Register.name) private readonly members: Model<Register>,
    private readonly email: EmailService,
    private readonly modules: ModuleRef,
  ) {}

  // Claim before contacting SMTP. An uncertain response is never retried automatically.
  async deliver(reference: string) {
    const payment = await this.payments
      .findOne({ publicReference: reference, status: 'CONFIRMED' })
      .lean()
      .exec();
    if (!payment || payment.receiptNotice) return;
    const beneficiaries = await this.members
      .find({
        _id: { $in: payment.allocations.map((row) => row.beneficiaryId) },
      })
      .select('_id partnerType titularId namePlayer')
      .lean()
      .exec();
    const holders = new Set(
      beneficiaries.map((person) =>
        String(person.partnerType === 'Titular' ? person._id : person.titularId || ''),
      ),
    );
    if (
      beneficiaries.length !==
        new Set(payment.allocations.map((row) => String(row.beneficiaryId))).size ||
      holders.size !== 1 ||
      holders.has('')
    ) {
      await this.claimAndReview(reference, 'No se pudo identificar un titular unico.');
      return;
    }
    const holder = await this.members
      .findById([...holders][0])
      .select('_id email namePlayer partnerType')
      .lean()
      .exec();
    if (
      !holder ||
      holder.partnerType !== 'Titular' ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(holder.email || '')
    ) {
      await this.claimAndReview(reference, 'Titular o correo no verificable.');
      return;
    }
    let canReserve = false;
    try {
      canReserve =
        (await this.modules.get(BillingPortalService, { strict: false }).permissions(holder.email))
          .canReserve === true;
    } catch {
      // Never promise booking access if its current state cannot be verified.
    }
    const claimed = await this.payments
      .findOneAndUpdate(
        { _id: payment._id, status: 'CONFIRMED', receiptNotice: { $exists: false } },
        {
          $set: {
            receiptNotice: { status: 'CLAIMED', recipient: holder.email, claimedAt: new Date() },
          },
        },
        { new: false },
      )
      .exec();
    if (!claimed) return;
    const rows = payment.allocations
      .map((row) => {
        const beneficiary = beneficiaries.find(
          (person) => String(person._id) === String(row.beneficiaryId),
        );
        return `<li>${escape(beneficiary?.namePlayer || row.beneficiaryName)}: ${escape(row.period)} - ${money(row.amount)}</li>`;
      })
      .join('');
    const html = `<p>Hola ${escape(holder.namePlayer)},</p><p>Confirmamos tu pago de mensualidades.</p>
      <p><strong>Monto:</strong> ${money(payment.amount)}<br>
      <strong>Medio:</strong> ${escape(methods[payment.method])}<br>
      <strong>Fecha:</strong> ${escape(paymentDate(payment.paidAt))}<br>
      <strong>Comprobante:</strong> ${escape(payment.publicReference)}</p>
      <p>Meses y beneficiarios pagados:</p><ul>${rows}</ul>
      ${canReserve ? '<p>Tu cuenta esta habilitada para reservar nuevamente.</p>' : ''}
      <p>Club de Tenis Quintero</p>`;
    try {
      await this.email.sendEmail(
        {
          to: holder.email,
          subject: 'Comprobante de mensualidades - Club de Tenis Quintero',
          html,
        },
        `membership-receipt:${payment.publicReference}`,
        10000,
      );
      await this.payments
        .updateOne(
          { _id: payment._id, 'receiptNotice.status': 'CLAIMED' },
          { $set: { 'receiptNotice.status': 'SENT', 'receiptNotice.sentAt': new Date() } },
        )
        .exec();
    } catch {
      this.logger.warn(`Comprobante pendiente de revision: ${payment.publicReference}`);
      await this.payments
        .updateOne(
          { _id: payment._id, 'receiptNotice.status': 'CLAIMED' },
          { $set: { 'receiptNotice.status': 'REVIEW' } },
        )
        .exec();
    }
  }

  private async claimAndReview(reference: string, reason: string) {
    await this.payments
      .updateOne(
        { publicReference: reference, status: 'CONFIRMED', receiptNotice: { $exists: false } },
        { $set: { receiptNotice: { status: 'REVIEW', reason, claimedAt: new Date() } } },
      )
      .exec();
  }
}
