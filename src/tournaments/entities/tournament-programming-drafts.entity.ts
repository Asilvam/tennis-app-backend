import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongoSchema, Types } from 'mongoose';
import type { ProgrammingDraft } from '../domain/programming-drafts';

// A small, versioned catalog for the club's unpublished plans.
// Published reservations remain in TournamentProgramming.
@Schema({ collection: 'tournament_programming_drafts', timestamps: true, autoCreate: false, autoIndex: false })
export class TournamentProgrammingDrafts {
  @Prop({ type: String, required: true }) _id: string;
  @Prop({ required: true, min: 1 }) revision: number;
  @Prop({ type: [MongoSchema.Types.Mixed], required: true, default: [] }) plans: ProgrammingDraft[];
  @Prop({ type: MongoSchema.Types.ObjectId, required: true }) updatedBy: Types.ObjectId;
}
export const TournamentProgrammingDraftsSchema = SchemaFactory.createForClass(TournamentProgrammingDrafts);
