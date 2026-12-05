import { ApiProperty, ApiSchema } from '@nestjs/swagger';
import { BaseDto } from '@pkg/server-core/http/dto/base';

@ApiSchema({ name: 'SocketTokenResponse' })
export class SocketTokenResponseDto extends BaseDto {
  @ApiProperty({ type: String, description: '60초 동안만 사용할 수 있는 Socket.IO 전용 티켓' })
  socketToken!: string;
}
