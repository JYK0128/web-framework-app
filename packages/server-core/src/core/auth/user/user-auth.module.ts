import { type DynamicModule, Module, type Provider, type Type } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';

import { UserJwtService } from '#core/auth/user/adapters/user-jwt.service';
import { UserJwtStrategy } from '#core/auth/user/adapters/user-jwt.strategy';
import { TokenStore } from '#core/auth/user/token/stores/token.store';
import { UserAuthGuard } from '#core/auth/user/user-auth.guard';
import { AUTH_READER, type AuthReader, USER_AUTH_POLICY_OPTIONS, USER_AUTH_SERVICE, USER_JWT_OPTIONS, type UserAuthModuleOptions } from '#core/auth/user/user-auth.interface';

export interface UserAuthModuleAdapters {
  reader: Type<AuthReader>
  tokenStore: Type<TokenStore>
  providers?: Provider[]
}

@Module({})
export class UserAuthModule {
  static forRoot(options: UserAuthModuleOptions, adapters: UserAuthModuleAdapters): DynamicModule {
    const providers: Provider[] = [
      { provide: USER_AUTH_POLICY_OPTIONS, useValue: options.policy },
      { provide: USER_JWT_OPTIONS, useValue: options.jwt },
      { provide: AUTH_READER, useClass: adapters.reader },
      { provide: USER_AUTH_SERVICE, useClass: UserJwtService },
      { provide: TokenStore, useClass: adapters.tokenStore },
      ...(adapters.providers ?? []),
      UserJwtStrategy,
      UserAuthGuard,
    ];
    return {
      module: UserAuthModule,
      global: true,
      imports: [PassportModule.register({ session: false })],
      providers,
      exports: [AUTH_READER, UserAuthGuard, USER_AUTH_SERVICE],
    };
  }
}
