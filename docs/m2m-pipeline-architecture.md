# Admin–Service M2M 호출 구조

이 문서는 현재 코드의 서비스 간 인증·호출 경계를 설명한다. 브라우저 로그인과 사용자 인증은 [Admin / Service 프론트 인증 구조](./front-auth-implementation-comparison.md)를 기준으로 한다.

## 구성

| 호출자 | 수신자 | 책임 |
| --- | --- | --- |
| `admin-api` | `service-api` | 관리자 요청을 인가한 뒤 `InternalClient`로 서비스 전용 `/api/v1/internal/**` 경로를 호출한다. |
| `service-api` | `admin-api` | 설정된 연결 정보와 같은 M2M 모듈을 사용한다. 현재 허용 issuer 목록은 각 앱 설정에서 제한한다. |

`admin-web`과 `service-web`은 각자 BFF를 통해 해당 API에 접근한다. 브라우저에서 `service-api` 내부 경로를 직접 호출하거나 M2M 토큰을 다루지 않는다.

## 토큰 발급과 검증

각 API의 `MachineJwtService`가 토큰 발급자와 검증자 역할을 함께 맡는다. 발급 토큰은 HS256 서명을 사용하며 현재 클레임은 다음과 같다.

| Claim | 현재 값 |
| --- | --- |
| `iss` | 발신 앱 ID (`admin-api` 또는 `service-api`) |
| `sub` | 발신 앱 ID. 최종 관리자 사용자 ID가 아니다. |
| `aud` | 호출 대상 앱 ID |
| `jti` | 발급마다 생성되는 UUID 식별자 |
| `iat`, `exp` | 발급 시각과 설정된 짧은 만료 시각 |
| `actorUserId` | 호출 원 요청에 인증된 사용자가 있을 때만 담는 서명된 감사 행위자 ID |

수신 측은 서명 알고리즘, 허용 issuer, 자신의 service ID를 대상으로 한 audience, `typ`, `sub === iss`, `iat`, `exp`, `jti`를 검증한다. `actorUserId`가 있으면 문자열인지도 검증하며, 이 값은 JWT 서명으로 보호되므로 일반 요청 헤더에서 받지 않는다. `service-api`의 감사 구독자는 이를 `createdBy`·`updatedBy`·`deletedBy` 행위자로 기록한다. 백그라운드 호출처럼 원 요청 사용자가 없으면 행위자는 비워 둔다. 허용 issuer는 `MACHINE_ALLOWED_LIST`에 해당하는 앱 설정이다. 글로벌 `AuthenticationGuard`는 `@MachineAuth()`가 선언된 경로에서만 `MachineAuthGuard`를 실행한다. 토큰은 stateless이므로 개별 `jti` 폐기 목록은 두지 않고 짧은 만료 시간으로 재사용 기간을 제한한다.

현재 알고리즘은 비대칭 서명이 아니라 **양쪽 API가 공유하는 대칭 HS256 키**다. `MACHINE_JWT_SECRET`은 `APP_SECRET`과 별도로 설정하며 두 API에서 같은 값을 사용한다. 키 교체 시 두 API를 함께 갱신해야 하며, 이 키를 가진 어느 쪽이든 토큰을 발급할 수 있다는 점이 현재 신뢰 경계다. 배포 검증은 두 `MACHINE_JWT_SECRET`이 같고, 각 API의 `USER_JWT_SECRET`은 서로 다른지 확인한다.

## 요청 흐름

```mermaid
sequenceDiagram
    actor Admin as 관리자
    participant Web as admin-web BFF
    participant AdminAPI as admin-api
    participant Internal as InternalClient
    participant ServiceAPI as service-api

    Admin->>Web: 같은 origin의 관리자 API 요청
    Web->>AdminAPI: 사용자 access token을 서버에서 전달
    AdminAPI->>AdminAPI: Passport JWT, 권한 및 업무 정책 확인
    AdminAPI->>Internal: /internal/** 요청
    Internal->>Internal: target service용 M2M JWT 발급
    Internal->>ServiceAPI: /api/v1/internal/** + Bearer M2M JWT
    ServiceAPI->>ServiceAPI: @MachineAuth 경로에서 M2M JWT 검증
    ServiceAPI-->>Internal: 업무 응답
    Internal-->>AdminAPI: 응답 본문의 data 반환
    AdminAPI-->>Web: 관리자 API 응답
    Web-->>Admin: 토큰 없는 응답
```

`InternalClient`는 `/internal/` 경로만 허용하고, 점 경로·인코딩 경로·역슬래시·fragment 및 대상 origin 이탈을 거부한다. 요청 timeout은 10초, 본문 크기 제한은 10 MiB다. `x-request-id`와 `accept-language`를 전달하고, 요청에 사용자 principal이 있으면 그 ID를 M2M JWT의 `actorUserId`에 서명해 감사 추적에 사용한다. JSON 요청 외에 내부 업로드와 다운로드 메서드도 제공한다.

## 주요 코드

- Passport 사용자 인증: [`user-jwt.strategy.ts`](../packages/server-core/src/core/auth/user/adapters/user-jwt.strategy.ts)
- 인증 모드 분기: [`authentication.guard.ts`](../packages/server-core/src/core/auth/authentication.guard.ts)
- M2M 발급·검증: [`machine-jwt.service.ts`](../packages/server-core/src/core/auth/machine/machine-jwt.service.ts)
- M2M 경로 가드: [`machine-auth.guard.ts`](../packages/server-core/src/core/auth/machine/machine-auth.guard.ts)
- 내부 HTTP 호출: [`internal-client.ts`](../packages/server-core/src/http/internal-client.ts)
- 허용 issuer 및 서비스 연결: [`admin-api app.config.ts`](../apps/admin-api/src/app.config.ts), [`service-api app.config.ts`](../apps/service-api/src/app.config.ts)
- 운영 환경의 키 공유 안내: [`admin-api env example`](../apps/deployment/env/admin-api/.env.prd.example), [`service-api env example`](../apps/deployment/env/service-api/.env.prd.example)
