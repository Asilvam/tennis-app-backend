import { IsString, Matches, MaxLength } from 'class-validator';

export class ReportTransferDto {
  @IsString() @Matches(/^tournament-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/) publicReference: string;
  @IsString() @Matches(/\S/) @MaxLength(120) reference: string;
}
