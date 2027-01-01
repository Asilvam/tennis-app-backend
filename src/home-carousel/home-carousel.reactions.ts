import { IsIn } from 'class-validator';
import { Schema } from 'mongoose';

export const carouselReactions = ['like', 'love', 'applause', 'fire', 'tennis'] as const;
export type CarouselReaction = (typeof carouselReactions)[number];
export type ReactionCounts = Record<CarouselReaction, number>;
export const emptyReactionCounts = (): ReactionCounts => ({ like: 0, love: 0, applause: 0, fire: 0, tennis: 0 });

export class CarouselReactionDto {
  @IsIn(carouselReactions)
  reaction: CarouselReaction;
}

export const HOME_CAROUSEL_REACTION = 'HomeCarouselReaction';
export interface CarouselReactionRow {
  _id: string;
  photoId: string;
  userId: string;
  reaction: CarouselReaction;
}

export const HomeCarouselReactionSchema = new Schema<CarouselReactionRow>({
  _id: String,
  photoId: { type: String, required: true, index: true },
  userId: { type: String, required: true },
  reaction: { type: String, required: true, enum: carouselReactions },
});
