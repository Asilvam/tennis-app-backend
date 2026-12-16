import { IsInt, IsString, Matches, MaxLength, Min } from 'class-validator';

export class ConfirmTransferDto {
  @IsString() @Matches(/\S/) @MaxLength(120) reference: string;
  @IsInt() @Min(1) amount: number;
}
