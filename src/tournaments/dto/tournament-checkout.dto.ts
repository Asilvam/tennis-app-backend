import { Matches } from 'class-validator';
export class TournamentCheckoutDto {
  @Matches(/^tournament-[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i) publicReference: string;
}
