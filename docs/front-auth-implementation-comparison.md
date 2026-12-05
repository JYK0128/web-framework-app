# Admin / Service 프론트 인증 구조

작성일: 2026-11-06

두 웹 앱은 같은 BFF 인증 구조를 사용한다. 브라우저 JavaScript는 API access/refresh token을 보관하지 않는다. 웹 세션 쿠키는 TanStack Start 서버가 암호화해 발급하는 HttpOnly 쿠키이며, 쿠키 안의 토큰은 서버 측 `/api/**` 프록시가 API 요청에만 사용한다.

## 구성

| 항목 | Admin | Service |
| --- | --- | --- |
| 브라우저 API 요청 | 같은 origin의 `/api/**` | 같은 origin의 `/api/**` |
| 브라우저 인증 저장소 | 암호화 HttpOnly 세션 쿠키 | 암호화 HttpOnly 세션 쿠키 |
| API access/refresh token 접근 | 웹 서버 내부만 | 웹 서버 내부만 |
| 사용자 인증 | Admin API Passport JWT | Service API Passport JWT |
| refresh token 저장 | 해당 API Redis 토큰 저장소 | 해당 API Redis 토큰 저장소 |
| refresh 동시 요청 | 웹 BFF 프로세스 안에서 회전 요청 병합 | 웹 BFF 프로세스 안에서 회전 요청 병합 |
| 권한 정책 | Admin API의 `ADMIN_AUTH_POLICY_CONFIG` | Service API의 `SERVICE_AUTH_POLICY_CONFIG` |

각 API는 자체 사용자 DB와 JWT issuer/audience를 사용한다. Passport 전략은 JWT의 서명·issuer·audience·만료를 확인한 뒤 사용자를 다시 읽어 현재 역할, 권한, 계정 상태와 인증 정책을 구성한다. 권한은 JWT 안의 복사본을 기준으로 인가하지 않는다.

## 브라우저 로그인과 API 요청

```mermaid
sequenceDiagram
    participant B as Browser
    participant W as TanStack Start BFF
    participant A as Admin/Service API
    participant R as Redis
    B->>W: POST /api/v1/auth/login
    W->>A: 로그인 요청
    A->>R: refresh token family 저장
    A-->>W: access token + refresh token
    W->>W: 토큰을 암호화 HttpOnly 세션 쿠키에 저장
    W-->>B: 로그인 응답(토큰 제거) + 세션 쿠키
    B->>W: GET /api/** (세션 쿠키 자동 전송)
    W->>W: 쿠키 복호화, Origin 검사, 허용 헤더만 선택
    W->>A: Authorization: Bearer <access token>
    A-->>W: API 응답
    W-->>B: 토큰이 없는 API 응답
```

BFF는 변경 요청에서 설정된 공개 origin을 검사하고, 브라우저의 `Authorization`, `Cookie`, 전달 헤더를 API로 넘기지 않는다. 요청 본문은 2 MiB까지 허용한다. 로그인, 2FA 로그인, OAuth callback 응답에서는 access/refresh token 필드를 브라우저 응답에서 제거한다. 로그아웃은 세션 쿠키를 지우고 현재 refresh-token family를 폐기한다.

일반 API가 401을 반환하면 BFF가 refresh endpoint를 한 번 호출해 토큰을 회전하고 원 요청을 한 번 재시도한다. 같은 BFF 프로세스 안의 요청은 하나의 Promise를 공유하며, API는 Redis 잠금으로 여러 API 인스턴스의 동시 회전을 조정한다. BFF는 서명된 익명 클라이언트 ID를 refresh 요청에 전달하고, API는 잠금 경합 중이거나 완료 후 30초 이내에 같은 클라이언트 ID로 들어온 요청에만 바로 다음 토큰을 공유한다. 서명이 없거나 ID가 다른 재사용 요청은 refresh-token reuse로 판단해 family 전체를 폐기한다.

## SSR과 SSE

SSR 및 브라우저의 `/api/**` 요청은 같은 세션 쿠키를 사용한다. access/refresh token은 React Query, Axios, Jotai 또는 브라우저 코드에 넣지 않는다.

알림 SSE는 BFF가 API로 전달한다. 스트림은 최대 60초 또는 access token 만료 직전에 종료한다. 웹 클라이언트는 지수 backoff로 다시 연결하고, 각 연결에서 API가 사용자와 현재 권한을 다시 확인한다. API가 204, 401 또는 403을 반환하면 자동 재연결하지 않는다.

## Support Socket.IO

웹 BFF는 WebSocket Upgrade를 전달하지 않으므로 Support Socket.IO는 HTTP polling transport를 사용한다. 먼저 로그인한 브라우저가 `POST /api/v1/auth/socket-token`을 호출한다. 이 API는 `support.read` 권한을 검사하고 60초 유효한 `tokenUse=socket` JWT를 발급한다. Gateway guard는 각 메시지에서 socket ticket과 현재 사용자를 검증하고, ticket 만료 시 연결을 끊는다. 클라이언트는 새 ticket으로 재연결한다.

## 구현 위치

- 웹 BFF 세션 및 API 프록시: [`packages/web-core/src/runtime/server/session.ts`](../packages/web-core/src/runtime/server/session.ts), [`session-proxy.ts`](../packages/web-core/src/runtime/server/session-proxy.ts)
- Passport JWT 인증 및 현재 사용자 확인: [`packages/server-core/src/core/auth/user/user-auth.guard.ts`](../packages/server-core/src/core/auth/user/user-auth.guard.ts), [`user-jwt.strategy.ts`](../packages/server-core/src/core/auth/user/adapters/user-jwt.strategy.ts)
- Redis refresh-token rotation: [`packages/server-core/src/core/auth/stores/redis-token.store.ts`](../packages/server-core/src/core/auth/stores/redis-token.store.ts)
- SSE 재연결: [`packages/web-core/src/hooks/use-sse.ts`](../packages/web-core/src/hooks/use-sse.ts)
- Socket ticket 발급: 각 API의 `modules/auth/session/socket-token.handler.ts`
