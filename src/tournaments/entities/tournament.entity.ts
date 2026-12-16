import { Category } from '../../register/enums/category.enum';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongoSchema, Types } from 'mongoose';
import { TOURNAMENT_FORMATS, TOURNAMENT_MODALITIES, TOURNAMENT_VISIBILITIES, TournamentFormat, TournamentModality, TournamentVisibility } from '../tournament.types';

const integer = (min: number) => ({ type: Number, required: true, validate: (value: number) => Number.isSafeInteger(value) && value >= min });

@Schema({ _id: false })
export class TournamentRegistrationConfig {
  @Prop({ default: false }) enabled: boolean;
  @Prop({ default: false }) allowExternal: boolean;
  @Prop() opensAt?: Date;
  @Prop() closesAt?: Date;
  @Prop({ ...integer(1), default: 1440, max: 43200 }) paymentDeadlineMinutes: number;
  @Prop(integer(0)) memberFee: number;
  @Prop(integer(0)) externalFee: number;
  @Prop({ type: [String], enum: ['MERCADO_PAGO', 'BANK_TRANSFER'], default: [] }) paymentMethods: string[];
}
const RegistrationSchema = SchemaFactory.createForClass(TournamentRegistrationConfig);

@Schema({ _id: false })
export class TournamentScoringConfig {
  @Prop({ type: Number, enum: [4, 6, 9], required: true }) gamesPerSet: number;
  @Prop({ type: Number, enum: [1, 3, 5], required: true }) bestOf: number;
  @Prop({ type: Number, enum: [7, 10], default: 7 }) tieBreakPoints: number;
  @Prop({ type: String, enum: ['FULL_SET', 'SUPER_TIEBREAK'], default: 'SUPER_TIEBREAK' }) decidingSet: string;
  @Prop({ default: false }) noAd: boolean;
}
const ScoringSchema = SchemaFactory.createForClass(TournamentScoringConfig);

@Schema({ _id: false })
export class TournamentSportState {
  @Prop({ type: Number, required: true, min: 1, validate: Number.isSafeInteger }) revision: number;
  @Prop({ type: Number, required: true, enum: [1], default: 1 }) schemaVersion: number;
  @Prop({ type: MongoSchema.Types.Mixed, required: true }) data: Record<string, unknown>;
  @Prop({ type: MongoSchema.Types.ObjectId, required: true }) updatedBy: Types.ObjectId;
  @Prop({ type: Date, required: true }) updatedAt: Date;
}
const SportStateSchema = SchemaFactory.createForClass(TournamentSportState);

@Schema({ collection: 'tournaments', timestamps: true, optimisticConcurrency: true, autoCreate: false, autoIndex: false })
export class Tournament {
  @Prop({ type: { _id: false, mode: { type: String, enum: ['SINGLE', 'MIXED', 'QUOTA'], required: true }, allowedCategories: { type: [String], enum: Object.values(Category), required: true }, quotas: [{ _id: false, category: { type: String, enum: Object.values(Category) }, count: Number }] }, default: undefined })
  teamComposition?: { mode: 'SINGLE' | 'MIXED' | 'QUOTA'; allowedCategories: Category[]; quotas?: { category: Category; count: number }[] };
  @Prop({ required: true, trim: true }) title: string;
  @Prop({ type: String, enum: TOURNAMENT_FORMATS, required: true }) format: TournamentFormat;
  @Prop({ type: String, enum: TOURNAMENT_MODALITIES, required: true }) modality: TournamentModality;
  @Prop({ type: String, enum: TOURNAMENT_VISIBILITIES, default: 'MEMBERS' }) visibility: TournamentVisibility;
  @Prop({ required: true, trim: true }) category: string;
  @Prop({ type: Number, min: 2, max: 8, validate: Number.isSafeInteger }) teamSize?: number;
  @Prop(integer(2)) capacity: number;
  @Prop({ ...integer(1), default: 1 }) groups: number;
  @Prop({ ...integer(0), default: 0 }) qualifiers: number;
  @Prop({ ...integer(0), default: 0 }) bestNext: number;
  @Prop() startsAt?: Date;
  @Prop() endsAt?: Date;
  @Prop() description?: string;
  @Prop() rules?: string;
  @Prop() prizes?: string;
  @Prop() posterPublicId?: string;
  @Prop() posterFormat?: string;
  @Prop({ default: false }) published: boolean;
  @Prop({ type: Date }) registrationClosedAt?: Date;
  @Prop({ type: Date }) participantsFinalizedAt?: Date;
  @Prop({ type: [{ _id: false, enrollmentId: { type: String, required: true }, teamName: String, participants: [{ _id: false, name: { type: String, required: true }, category: { type: String, required: true } }] }], default: undefined })
  finalizedRoster?: { enrollmentId: string; teamName?: string; participants: { name: string; category: string }[] }[];
  @Prop({ type: SportStateSchema, default: undefined }) sportState?: TournamentSportState;
  @Prop({ type: RegistrationSchema, required: true }) registration: TournamentRegistrationConfig;
  @Prop({ type: ScoringSchema, required: true }) scoring: TournamentScoringConfig;
  @Prop({ type: MongoSchema.Types.ObjectId, required: true }) createdBy: Types.ObjectId;
}
export const TournamentSchema = SchemaFactory.createForClass(Tournament);
TournamentSchema.index({ published: 1, visibility: 1, startsAt: 1 });
