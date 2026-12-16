import { IsInt, IsObject, Max, Min } from 'class-validator';

export class SaveSportStateDto {
  @IsInt() @Min(0) bestNextCount: number;
  @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER - 1)
  revision: number;

  @IsObject()
  data: Record<string, unknown>;
}
