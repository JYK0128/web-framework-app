import { ApiProperty } from '@nestjs/swagger';
import { BaseDto } from '@pkg/server-core/http/dto/base';
import { IsBoolean, IsDateString, IsOptional, IsString, Validate, type ValidationArguments, ValidatorConstraint, type ValidatorConstraintInterface } from 'class-validator';

@ValidatorConstraint({ name: 'temporaryMaintenanceEndAfterStart', async: false })
class TemporaryMaintenanceEndAfterStart implements ValidatorConstraintInterface {
  validate(endAt: string | null, args: ValidationArguments): boolean {
    const startAt = (args.object as TemporaryMaintenanceDto).startAt;
    return !startAt || !endAt || Date.parse(endAt) > Date.parse(startAt);
  }

  defaultMessage(): string {
    return 'validation.temporaryMaintenanceEndAfterStart';
  }
}

export class TemporaryMaintenanceDto extends BaseDto {
  @ApiProperty({ example: false, description: '임시 점검 활성화 여부' })
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({ example: '현재 시스템 점검 중입니다. 점검 완료 후 정상 이용 가능합니다.', description: '임시 점검 안내 문구' })
  @IsString()
  message!: string;

  @ApiProperty({
    type: String,
    example: '2026-03-01T00:00:00.000Z',
    description: '임시 점검 시작 일시 (ISO 8601, 미지정 시 즉시 시작)',
    required: false,
    nullable: true,
  })
  @IsOptional()
  @IsDateString()
  startAt!: string | null;

  @ApiProperty({
    type: String,
    example: '2026-03-01T06:00:00.000Z',
    description: '임시 점검 종료 일시 (ISO 8601, 미지정 시 수동 해제 전까지 유지)',
    required: false,
    nullable: true,
  })
  @IsOptional()
  @IsDateString()
  @Validate(TemporaryMaintenanceEndAfterStart)
  endAt!: string | null;
}
