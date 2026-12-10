import { Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

export class BillingAdminQueryDto {
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  @IsOptional() @Matches(/^[2-9]\d{3}-(0[1-9]|1[0-2])$/) period?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000) page = 1;
  @IsOptional() @Type(() => Number) @IsIn([25, 50, 100]) pageSize?: number;
  @IsOptional() @IsMongoId() beneficiaryId?: string;
  @IsOptional()
  @IsEnum({
    CONFIRMED: 'CONFIRMED',
    REVERSED: 'REVERSED',
    PENDING: 'PENDING',
    REJECTED: 'REJECTED',
    REVIEW_REQUIRED: 'REVIEW_REQUIRED',
    CANCELLED: 'CANCELLED',
  })
  status?: string;
  @IsOptional()
  @IsEnum({ OPEN: 'OPEN', PAID: 'PAID', NOT_GENERATED: 'NOT_GENERATED', NOT_ENROLLED: 'NOT_ENROLLED', INACTIVE: 'INACTIVE', VOID: 'VOID', ARCHIVED: 'ARCHIVED' })
  dueStatus?: string;
  @IsOptional()
  @IsEnum({
    BANK_TRANSFER: 'BANK_TRANSFER',
    BANK_DEPOSIT: 'BANK_DEPOSIT',
    CASH: 'CASH',
    MERCADO_PAGO: 'MERCADO_PAGO',
  })
  method?: string;
}

export class PrepareAdminDuesDto {
  @IsOptional() @Matches(/^[2-9]\d{3}-(0[1-9]|1[0-2])$/) throughPeriod?: string;
  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @Matches(/^[a-f\d]{64}$/)
  approvalHash?: string;
}

export class PreviewAdminDuesDto {
  @IsString()
  @Matches(/^[2-9]\d{3}-(0[1-9]|1[0-2])$/)
  throughPeriod: string;
}
