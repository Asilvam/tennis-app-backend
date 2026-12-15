import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongoSchema, Types } from 'mongoose';

@Schema({ _id: false })
export class TournamentAssignment {
  @Prop({ required: true }) matchId: string;
  @Prop({ required: true }) startsAt: Date;
  @Prop({ required: true }) endsAt: Date;
  @Prop({ required: true }) court: string;
  @Prop({ type: [String], default: [] }) reservationIds: string[];
}
const AssignmentSchema = SchemaFactory.createForClass(TournamentAssignment);

@Schema({ _id: false })
export class TournamentScheduleChange {
  @Prop({ type: AssignmentSchema, required: true }) previous: TournamentAssignment;
  @Prop({ type: AssignmentSchema }) next?: TournamentAssignment;
  @Prop({ required: true }) reason: string;
  @Prop({ type: MongoSchema.Types.ObjectId, required: true }) changedBy: Types.ObjectId;
  @Prop({ required: true }) changedAt: Date;
}
const ChangeSchema = SchemaFactory.createForClass(TournamentScheduleChange);

@Schema({ collection: 'tournament_programming', timestamps: true, autoCreate: false, autoIndex: false })
export class TournamentProgramming {
  @Prop({ required: true }) name: string;
  @Prop({ type: [MongoSchema.Types.ObjectId], required: true, validate: (ids: Types.ObjectId[]) => ids.length > 0 }) tournamentIds: Types.ObjectId[];
  @Prop({ required: true }) from: Date;
  @Prop({ required: true }) to: Date;
  @Prop({ type: [String], required: true }) courts: string[];
  @Prop({ default: false }) confirmed: boolean;
  @Prop({ type: [AssignmentSchema], default: [] }) assignments: TournamentAssignment[];
  @Prop({ type: [ChangeSchema], default: [] }) changes: TournamentScheduleChange[];
}
export const TournamentProgrammingSchema = SchemaFactory.createForClass(TournamentProgramming);
TournamentProgrammingSchema.index({ tournamentIds: 1, confirmed: 1 });
