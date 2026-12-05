import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipPasswordExpiry, SkipPhoneVerification, SkipTwoFactorSetup, SwaggerApiResponse, UserAuth } from '@pkg/server-core/http/decorators';

import { GetAgreementHistoryQuery } from '~/modules/term/agreement/get-agreement-history.query';
import { GetAgreementHistoryRequestDto } from '~/modules/term/agreement/get-agreement-history.request.dto';
import { GetAgreementHistoryResponseDto } from '~/modules/term/agreement/get-agreement-history.response.dto';
import { GetAgreementsQuery } from '~/modules/term/agreement/get-agreements.query';
import { GetAgreementsRequestDto } from '~/modules/term/agreement/get-agreements.request.dto';
import { GetAgreementsResponseDto } from '~/modules/term/agreement/get-agreements.response.dto';
import { SetAgreementsCommand } from '~/modules/term/agreement/set-agreements.command';
import { SetAgreementsRequestDto } from '~/modules/term/agreement/set-agreements.request.dto';
import { SetAgreementsResponseDto } from '~/modules/term/agreement/set-agreements.response.dto';

@ApiTags('terms')
@UserAuth()
@Controller('terms')
export class TermAgreementsController {
  constructor(private readonly queryBus: QueryBus, private readonly commandBus: CommandBus) {}

  @SkipPasswordExpiry()
  @SkipPhoneVerification()
  @SkipTwoFactorSetup()
  @Get('agreements')
  @ApiOperation({ summary: '약관 동의 목록 조회', operationId: 'TermsController_getAgreements_v1' })
  @SwaggerApiResponse(GetAgreementsResponseDto)
  async getAgreements(@Query() query: GetAgreementsRequestDto): Promise<GetAgreementsResponseDto> {
    return this.queryBus.execute(new GetAgreementsQuery(query));
  }

  @Get('agreements/history')
  @ApiOperation({ summary: '약관 동의 이력 조회', operationId: 'TermsController_getAgreementHistory_v1' })
  @SwaggerApiResponse(GetAgreementHistoryResponseDto)
  async getAgreementHistory(@Query() query: GetAgreementHistoryRequestDto): Promise<GetAgreementHistoryResponseDto> {
    return this.queryBus.execute(new GetAgreementHistoryQuery(query));
  }

  @SkipPasswordExpiry()
  @SkipPhoneVerification()
  @SkipTwoFactorSetup()
  @Post('agreements')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '약관 동의 저장', operationId: 'TermsController_setAgreements_v1' })
  @SwaggerApiResponse(SetAgreementsResponseDto)
  async setAgreements(@Body() input: SetAgreementsRequestDto): Promise<SetAgreementsResponseDto> {
    return this.commandBus.execute(new SetAgreementsCommand(input));
  }
}
