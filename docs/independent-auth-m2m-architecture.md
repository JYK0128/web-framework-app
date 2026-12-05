# 독립 사용자 인증과 Admin–Service 통신

`admin-api`와 `service-api`는 각자 사용자 DB, 서로 다른 직접 주입 `USER_JWT_SECRET`, JWT issuer/audience, Passport JWT 전략 및 Redis refresh-token 저장소를 가진다. 공통 `APP_SECRET`에서는 사용자 JWT 서명 키를 파생하지 않는다. 웹 브라우저의 access/refresh token은 각 앱의 BFF가 암호화 HttpOnly 세션 쿠키에 보관하며, 브라우저 JavaScript는 API 토큰을 직접 다루지 않는다.

관리자 API가 서비스 데이터 작업을 위임할 때는 `InternalClient`가 짧은 수명의 M2M JWT를 발급해 `service-api` 내부 경로를 호출한다. 사용자 JWT와 M2M JWT는 서로 다른 키·인증 모드·목적을 가진다. M2M 키는 별도 `MACHINE_JWT_SECRET`으로 명시적으로 공유한다. 기존 저장 암호문을 보호하는 `APP_SECRET`은 이 두 서명 키와 분리되어 있다.

이전 문서에 있던 Direct SPA, 브라우저 메모리 access token, 관리자 사용자 ID를 M2M `sub`에 넣는 흐름은 현재 구현이 아니므로 이 문서의 기준으로 사용하지 않는다.

## 상세 흐름

- 브라우저 로그인, 토큰 갱신, 로그아웃, SSE 및 Socket.IO: [Admin / Service 프론트 인증 구조](./front-auth-implementation-comparison.md)
- Admin–Service M2M 토큰, `InternalClient`, `@MachineAuth()` 경계: [Admin–Service M2M 호출 구조](./m2m-pipeline-architecture.md)
- 공통 인증·서버 모듈 책임: [공통 서버 모듈 구조](./common-services-architecture.md)
