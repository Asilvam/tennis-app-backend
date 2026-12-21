import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { publicationStates, publicationTypes, PublicationState, PublicationType } from '../news-publication.types';

@Schema({ _id: false })
export class MonthlyPublication {
  @Prop({ required: true, min: 1, max: 28 })
  desdeDia: number;

  @Prop({ required: true, min: 1, max: 28 })
  hastaDia: number;
}

@Schema({ collection: 'news_ctq_publications', timestamps: true, optimisticConcurrency: true })
export class NewsPublication {
  @Prop({ required: true, trim: true, maxlength: 160 })
  titulo: string;

  @Prop({ type: String, default: null, maxlength: 500 })
  resumen: string | null;

  @Prop({ type: String, default: null, maxlength: 2048 })
  url: string | null;

  @Prop({ type: String, enum: publicationTypes, required: true })
  tipo: PublicationType;

  @Prop({ type: Number, enum: [0, 1, 2], required: true })
  prioridad: number;

  @Prop({ type: String, enum: publicationStates, required: true })
  estado: PublicationState;

  @Prop({ type: Date, default: null })
  publicarDesde: Date | null;

  @Prop({ type: Date, default: null })
  publicarHasta: Date | null;

  @Prop({ type: SchemaFactory.createForClass(MonthlyPublication), default: null })
  vigenciaMensual: MonthlyPublication | null;

  @Prop({ type: Date, default: null })
  fechaPublicacion: Date | null;

  createdAt: Date;
  updatedAt: Date;
}

export const NewsPublicationSchema = SchemaFactory.createForClass(NewsPublication);
NewsPublicationSchema.index({ estado: 1, prioridad: -1, fechaPublicacion: -1, _id: -1 });
NewsPublicationSchema.index({ estado: 1, vigenciaMensual: 1, publicarHasta: 1 });
NewsPublicationSchema.index({ createdAt: -1, _id: -1 });
