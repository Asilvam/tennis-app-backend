import { Category } from '../../register/enums/category.enum';
import { Type } from 'class-transformer';
import { ArrayUnique, IsArray, IsBoolean, IsDefined, IsIn, IsInt, IsISO8601, IsNotEmpty, IsObject, IsOptional, IsString, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { TOURNAMENT_FORMATS, TOURNAMENT_MODALITIES, TOURNAMENT_VISIBILITIES, TournamentFormat, TournamentModality, TournamentVisibility } from '../tournament.types';

export class TournamentRegistrationDto {
  @IsBoolean() enabled: boolean;
  @IsBoolean() allowExternal: boolean;
  @IsOptional() @IsISO8601({ strict: true }) opensAt?: string;
  @IsOptional() @IsISO8601({ strict: true }) closesAt?: string;
  @IsOptional() @IsInt() @Min(1) @Max(43200) paymentDeadlineMinutes?: number;
  @IsInt() @Min(0) memberFee: number;
  @IsInt() @Min(0) externalFee: number;
  @IsArray() @ArrayUnique() @IsIn(['MERCADO_PAGO', 'BANK_TRANSFER'], { each: true })
  paymentMethods: ('MERCADO_PAGO' | 'BANK_TRANSFER')[];
}

export class TournamentScoringDto {
  @IsIn([4, 6, 9]) gamesPerSet: number;
  @IsIn([1, 3, 5]) bestOf: number;
  @IsIn([7, 10]) tieBreakPoints: number;
  @IsIn(['FULL_SET', 'SUPER_TIEBREAK']) decidingSet: 'FULL_SET' | 'SUPER_TIEBREAK';
  @IsBoolean() noAd: boolean;
}

export class CategoryQuotaDto {
  @IsIn(Object.values(Category)) category: Category;
  @IsInt() @Min(1) @Max(8) count: number;
}

export class TeamCompositionDto {
  @IsIn(['SINGLE', 'MIXED', 'QUOTA']) mode: 'SINGLE' | 'MIXED' | 'QUOTA';
  @IsArray() @ArrayUnique() @IsIn(Object.values(Category), { each: true }) allowedCategories: Category[];
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => CategoryQuotaDto) quotas?: CategoryQuotaDto[];
}

export class TeamSeriesDto {
  @IsInt() @Min(2) @Max(8) rosterSize: number;
  @IsInt() @Min(0) @Max(9) singles: number;
  @IsInt() @Min(0) @Max(9) doubles: number;
}

export class CreateTournamentDto {
  @IsOptional() @IsObject() @ValidateNested() @Type(() => TeamSeriesDto) teamFormat?: TeamSeriesDto;
  @IsOptional() @IsObject() @ValidateNested() @Type(() => TeamCompositionDto) teamComposition?: TeamCompositionDto;
  @IsString() @IsNotEmpty() @MaxLength(160) title: string;
  @IsIn([...TOURNAMENT_FORMATS]) format: TournamentFormat;
  @IsIn([...TOURNAMENT_MODALITIES]) modality: TournamentModality;
  @IsIn([...TOURNAMENT_VISIBILITIES]) visibility: TournamentVisibility;
  @IsString() @IsNotEmpty() @MaxLength(100) category: string;
  @IsOptional() @IsInt() @Min(2) @Max(8) teamSize?: number;
  @IsInt() @Min(2) capacity: number;
  @IsInt() @Min(1) groups: number;
  @IsInt() @Min(0) qualifiers: number;
  @IsInt() @Min(0) bestNext: number;
  @IsOptional() @IsISO8601({ strict: true }) startsAt?: string;
  @IsOptional() @IsISO8601({ strict: true }) endsAt?: string;
  @IsOptional() @IsString() @MaxLength(5000) description?: string;
  @IsOptional() @IsString() @MaxLength(20000) rules?: string;
  @IsOptional() @IsString() @MaxLength(5000) prizes?: string;
  @IsDefined() @IsObject() @ValidateNested() @Type(() => TournamentRegistrationDto) registration: TournamentRegistrationDto;
  @IsDefined() @IsObject() @ValidateNested() @Type(() => TournamentScoringDto) scoring: TournamentScoringDto;

}
