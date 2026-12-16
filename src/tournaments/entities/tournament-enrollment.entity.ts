import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongoSchema, Types } from 'mongoose';

import { Category } from '../../register/enums/category.enum';

@Schema({ _id: false })
export class EnrollmentParticipant {
  @Prop({ type: String, enum: ['MEMBER', 'EXTERNAL'], required: true }) type: 'MEMBER' | 'EXTERNAL';
  @Prop({ type: MongoSchema.Types.ObjectId }) memberId?: Types.ObjectId;
  @Prop({ required: true, trim: true }) name: string;
  @Prop({ required: true, trim: true, lowercase: true }) email: string;
  @Prop({ required: true, trim: true }) cellular: string;
  @Prop({ type: String, enum: Object.values(Category) }) category?: Category;
  @Prop() club?: string;
  @Prop() availabilityNotes?: string;
}
const ParticipantSchema = SchemaFactory.createForClass(EnrollmentParticipant);

@Schema({ _id: false })
export class EnrollmentPayment {
  @Prop({ type: String, enum: ['MERCADO_PAGO', 'BANK_TRANSFER'] }) method?: 'MERCADO_PAGO' | 'BANK_TRANSFER';
  @Prop({ type: String, enum: ['PENDING', 'CONFIRMED', 'REVIEW_REQUIRED', 'REVERSED'], default: 'PENDING' }) status: string;
  @Prop({ type: Number, required: true, immutable: true, validate: (n: number) => Number.isSafeInteger(n) && n >= 0 }) amount: number;
  @Prop({ type: String, enum: ['CLP'], default: 'CLP' }) currency: 'CLP';
  @Prop({ type: [{ _id: false, paymentId: { type: String, required: true }, reason: { type: String, required: true } }], default: [] })
  issues?: { paymentId: string; reason: string }[];
  @Prop({ type: [{ _id: false, at: Date, adminId: MongoSchema.Types.ObjectId, previousStatus: String, previousMethod: String, status: String, method: String }], default: [] })
  adminChanges?: { at: Date; adminId: Types.ObjectId; previousStatus: string; previousMethod?: string; status: string; method: string }[];
  @Prop() preferenceId?: string;
  @Prop() checkoutUrl?: string;
  @Prop() checkoutStartedAt?: Date;
  @Prop() collectorId?: string;
  @Prop() paymentId?: string;
  @Prop() bankReference?: string;
  @Prop() confirmedAt?: Date;
  @Prop({ type: MongoSchema.Types.ObjectId }) confirmedBy?: Types.ObjectId;
}
const PaymentSchema = SchemaFactory.createForClass(EnrollmentPayment);

@Schema({ collection: 'tournament_enrollments', timestamps: true, autoCreate: false, autoIndex: false })
export class TournamentEnrollment {
  @Prop({ trim: true }) teamName?: string;
  @Prop({ trim: true, lowercase: true }) captainEmail?: string;
  @Prop({ type: MongoSchema.Types.ObjectId, required: true, immutable: true }) tournamentId: Types.ObjectId;
  @Prop({ required: true, immutable: true }) publicReference: string;
  @Prop({ type: [ParticipantSchema], required: true, validate: (rows: EnrollmentParticipant[]) => rows.length > 0 }) participants: EnrollmentParticipant[];
  @Prop({ type: String, enum: ['ACTIVE', 'WAITLISTED', 'CANCELLED', 'EXPIRED'], default: 'ACTIVE' }) status: string;
  @Prop({ type: PaymentSchema, required: true }) payment: EnrollmentPayment;
  @Prop({ type: MongoSchema.Types.ObjectId }) createdByAdmin?: Types.ObjectId;
  @Prop({ required: true }) rulesAcceptedAt: Date;
  @Prop() expiresAt?: Date;
  @Prop() promotedAt?: Date;
  @Prop() expiredAt?: Date;
  @Prop() cancelledAt?: Date;
  @Prop({ type: MongoSchema.Types.ObjectId }) cancelledBy?: Types.ObjectId;
  @Prop() cancellationReason?: string;
}
export const TournamentEnrollmentSchema = SchemaFactory.createForClass(TournamentEnrollment);
TournamentEnrollmentSchema.index({ tournamentId: 1, status: 1, expiresAt: 1 });
TournamentEnrollmentSchema.index({ publicReference: 1 }, { unique: true });
TournamentEnrollmentSchema.index({ tournamentId: 1, status: 1, createdAt: 1 });
TournamentEnrollmentSchema.index({ 'payment.paymentId': 1 }, { unique: true, partialFilterExpression: { 'payment.paymentId': { $type: 'string', $gt: '' } } });

TournamentEnrollmentSchema.index({ 'payment.bankReference': 1 }, { unique: true, partialFilterExpression: { 'payment.bankReference': { $type: 'string', $gt: '' }, 'payment.status': 'CONFIRMED' } });
