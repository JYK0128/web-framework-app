# Core 공통화 조사 기록

이 문서는 2026-10-13 당시의 조사 기록을 대체한다. 당시 기록은 이후 인증 및 공통 패키지 구조 변경 전의 상태를 기준으로 작성되어 현재 설계 근거로 사용할 수 없다.

현재 구조와 구현 기준은 다음 문서를 확인한다.

- [인증 흐름](./front-auth-implementation-comparison.md): Passport JWT, Redis refresh-token family, BFF 세션 처리
- [공통 서비스 구조](./common-services-architecture.md): `packages/server-core`의 공통 책임과 앱 조립 경계
- [독립 인증 및 M2M 구조](./independent-auth-m2m-architecture.md): 앱 인증과 서비스 간 인증

이전 조사에서 제안한 DB 세션·refresh-token 저장소 유지, 앱별 `InternalClient`, 선택적 DB 인증 저장소 구성은 현재 구조와 일치하지 않아 이 문서에서 제거했다. 과거 상태를 설명하는 마이그레이션 이력은 각 앱의 migration 파일에만 남긴다.
