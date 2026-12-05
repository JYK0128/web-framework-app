import { ApiProperty } from '@nestjs/swagger';
import { BaseDto } from '@pkg/server-core/http/dto/base';

export class SendWebhookResponseDto extends BaseDto {
  @ApiProperty({ description: '쿨다운 중복으로 거절되지 않았는지 여부. 웹훅이 비활성화된 요청은 외부 발송을 생략할 수 있음' })
  accepted!: boolean;
}
