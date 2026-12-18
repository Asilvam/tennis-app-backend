import { Transform, Type } from 'class-transformer';
import { IsIn, IsISO8601, IsInt, IsObject, IsString, Length, Matches, Max, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';
import {
  publicationPriorities,
  publicationStates,
  publicationTypes,
  PublicationPriority,
  PublicationState,
  PublicationType,
} from '../news-publication.types';

const timestampWithOffset = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const trimString = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const decimalInteger = ({ value }: { value: unknown }) =>
  typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;

export class MonthlyPublicationDto {
  @IsInt()
  @Min(1)
  @Max(28)
  desdeDia: number;

  @IsInt()
  @Min(1)
  @Max(28)
  hastaDia: number;
}

export class NewsPublicationDto {
  @ValidateIf((_dto, value) => value != null)
  @IsObject()
  @ValidateNested()
  @Type(() => MonthlyPublicationDto)
  vigenciaMensual?: MonthlyPublicationDto | null;

  @ValidateIf((_dto, value) => value !== undefined)
  @Transform(trimString)
  @IsString()
  @Length(1, 160)
  titulo?: string;

  @ValidateIf((_dto, value) => value != null)
  @Transform(trimString)
  @IsString()
  @MaxLength(500)
  resumen?: string | null;

  @ValidateIf((_dto, value) => value != null)
  @Transform(trimString)
  @IsString()
  @Length(1, 2048)
  url?: string | null;

  @ValidateIf((_dto, value) => value !== undefined)
  @IsIn(publicationTypes)
  tipo?: PublicationType;

  @ValidateIf((_dto, value) => value !== undefined)
  @IsIn(publicationPriorities)
  prioridad?: PublicationPriority;

  @ValidateIf((_dto, value) => value !== undefined)
  @IsIn(publicationStates)
  estado?: PublicationState;

  @ValidateIf((_dto, value) => value != null)
  @IsISO8601({ strict: true })
  @Matches(timestampWithOffset)
  publicarDesde?: string | null;

  @ValidateIf((_dto, value) => value != null)
  @IsISO8601({ strict: true })
  @Matches(timestampWithOffset)
  publicarHasta?: string | null;
}

export class NewsTickerQueryDto {
  @Transform(decimalInteger)
  @IsInt()
  @Min(1)
  @Max(50)
  limit = 10;
}

export class NewsPublicationListQueryDto extends NewsTickerQueryDto {
  @Transform(decimalInteger)
  @IsInt()
  @Min(1)
  @Max(10000)
  page = 1;
}
