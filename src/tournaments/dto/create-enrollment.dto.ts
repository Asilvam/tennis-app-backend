import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, Equals, IsArray, IsEmail, IsIn, IsObject, IsOptional, IsString, Matches, MaxLength, ValidateNested } from 'class-validator';

import { Category } from '../../register/enums/category.enum';

export class EnrollmentParticipantDto {
  @IsIn(Object.values(Category)) category: Category;
  @IsString() @Matches(/\S/) @MaxLength(160) name: string;
  @IsEmail() @MaxLength(254) email: string;
  @IsString() @Matches(/^\+?[0-9][0-9 ()-]{6,24}$/) cellular: string;
  @IsOptional() @IsString() @MaxLength(160) club?: string;
  @IsOptional() @IsString() @MaxLength(500) availabilityNotes?: string;
}

export class CreateEnrollmentDto {
  @IsOptional() @IsString() @Matches(/\S/) @MaxLength(160) teamName?: string;
  @IsOptional() @IsEmail() captainEmail?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(8) @IsObject({ each: true })
  @ValidateNested({ each: true }) @Type(() => EnrollmentParticipantDto)
  participants: EnrollmentParticipantDto[];

  @Equals(true) rulesAccepted: boolean;

  @IsOptional() @IsIn(['MERCADO_PAGO', 'BANK_TRANSFER'])
  paymentMethod?: 'MERCADO_PAGO' | 'BANK_TRANSFER';
}
