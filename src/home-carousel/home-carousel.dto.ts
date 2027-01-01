import { BadRequestException } from '@nestjs/common';
import { plainToInstance, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsInt, IsObject, IsString, IsUUID, Matches, MaxLength, Min, ValidateIf, ValidateNested, validateSync } from 'class-validator';
import { CarouselDefaults, CarouselPhotoSettings, carouselPhotoLimit, carouselUploadLimit } from './home-carousel.policy';

export class CarouselPhotoDto implements CarouselPhotoSettings {
  @IsUUID('4') id: string;
  @IsString() @MaxLength(160) alt: string;
  @IsBoolean() published: boolean;
  @ValidateIf((_object, value) => value !== null) @Matches(/^\d{4}-\d{2}-\d{2}$/) from: string | null;
  @ValidateIf((_object, value) => value !== null) @Matches(/^\d{4}-\d{2}-\d{2}$/) until: string | null;
}

export class CarouselDefaultsDto implements CarouselDefaults {
  @IsBoolean() flag: boolean;
  @IsBoolean() logo: boolean;
}

export class SaveCarouselDto {
  @IsInt() @Min(0) revision: number;
  @IsArray() @ArrayMaxSize(carouselPhotoLimit)
  @ValidateNested({ each: true }) @Type(() => CarouselPhotoDto) photos: CarouselPhotoDto[];
  @ValidateIf((_object, value) => value !== undefined)
  @IsObject() @ValidateNested() @Type(() => CarouselDefaultsDto) defaults?: CarouselDefaultsDto;
}

export class CarouselBatchDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(carouselUploadLimit)
  @IsString({ each: true }) @MaxLength(160, { each: true }) descriptions: string[];
  @ValidateIf((_object, value) => value !== null) @Matches(/^\d{4}-\d{2}-\d{2}$/) from: string | null;
  @ValidateIf((_object, value) => value !== null) @Matches(/^\d{4}-\d{2}-\d{2}$/) until: string | null;
}

export function parseCarouselBatch(value: string) {
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { throw new BadRequestException('Datos de las fotos invalidos.'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new BadRequestException('Datos de las fotos invalidos.');
  const batch = plainToInstance(CarouselBatchDto, parsed);
  if (validateSync(batch, { whitelist: true, forbidNonWhitelisted: true }).length)
    throw new BadRequestException('Revisa las descripciones y la vigencia de las fotos.');
  return batch;
}
