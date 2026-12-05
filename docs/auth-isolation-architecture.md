# 인증 격리 아키텍처 및 통신 명세서

웹 브라우저 로그인·갱신의 구현 상세는 [Admin / Service 프론트 인증 구조](./front-auth-implementation-comparison.md), 서비스 간 호출은 [Admin–Service M2M 호출 구조](./m2m-pipeline-architecture.md)를 기준으로 한다.

본 문서는 **1) 도메인별 분산 독립 인증**, **2) Control Plane 경유 방식의 서비스 데이터 열람(/api/v1/internal/*)**, **3) 초단기 M2M 서명 토큰 기반 S2S 통신**, 그리고 **4) Access JWT + Refresh Token 클라이언트 인증 흐름**을 시각화하여 기술합니다.

---

## 1. 전체 시스템 아키텍처 다이어그램 (4개 체제)

중앙 `auth-service` 없이 관리자 계정과 고객 계정은 별도 API·DB·사용자 JWT로 관리한다. 각 API는 별도 `USER_JWT_SECRET`을 직접 주입하며, 배포 검증에서 두 값이 같은 경우를 거부한다. 사용자 JWT 서명 키는 공통 `APP_SECRET`에서 파생되지 않는다. M2M JWT는 별도 `MACHINE_JWT_SECRET`을 양 API가 명시적으로 공유한다. 현재 `APP_SECRET`은 저장된 DB 암호문 복호화 호환을 위해 같게 유지하지만, 이 값만으로 사용자 JWT나 M2M 토큰을 서명할 수 없다.

```mermaid
flowchart TB
    subgraph AdminSystem["[관리자 시스템 (Admin Plane)]"]
        AdminBrowser["관리자 브라우저\n• 암호화 HttpOnly admin 세션 쿠키"]
        AdminWeb["admin-web BFF\n• 세션에서 토큰을 꺼내 API 프록시"]
        AdminAPI["admin-api (Control Plane)\n• 🔐 사내 관리자 자체 인증 (사내 DB)\n• 관리자 권한(RBAC) / 정책 / 구조화 감사로그\n• Refresh Token 저장: Redis (admin-api:auth_token:refresh:<sha256>)\n• S2S 호출자 (초단기 M2M JWT 발급 및 서명)"]
        AdminDB[(Admin DB\n사내 관리자 원장)]

        AdminBrowser -- "1. same-origin /api/* + 세션 쿠키" --> AdminWeb
        AdminWeb -- "Authorization: Bearer <Admin JWT>" --> AdminAPI
        AdminAPI <--> AdminDB
    end

    subgraph ServiceSystem["[대고객 서비스 시스템 (Service & Resource Plane)]"]
        UserClients["고객 브라우저 및 모바일 앱\n• 브라우저: 암호화 HttpOnly service 세션 쿠키\n• 모바일: access/refresh token 안전 저장"]
        ServiceWeb["service-web BFF\n• 세션에서 토큰을 꺼내 API 프록시"]
        ServiceAPI["service-api (Resource & Data Plane)\n• 🔐 고객 회원 자체 인증 (고객 DB)\n• 고객 멤버십(Role = Membership Tier, SUPER_USER 탑재)\n• Refresh Token 저장: Redis (service-api:auth_token:refresh:<sha256>)\n• /api/v1/internal/* 내부 엔드포인트 제공\n• M2M 토큰 서명 및 aud 검증"]
        ServiceDB[(Service DB\n고객 회원원장 + 비즈니스 데이터)]

        UserClients -- "1. 브라우저 요청: same-origin /api/*" --> ServiceWeb
        UserClients -- "모바일 Authorization: Bearer <Customer JWT>" --> ServiceAPI
        ServiceWeb -- "Authorization: Bearer <Customer JWT>" --> ServiceAPI
        ServiceAPI <--> ServiceDB
    end

    %% 내부 S2S 연결선
    AdminAPI ==> |"2. S2S M2M 초단기 JWT (30초~1분)\nGET /api/v1/internal/orders/123\nAuthorization: Bearer <M2M_JWT>\n(iss: admin-api, aud: service-api, sub: admin-api)"| ServiceAPI

    classDef admin fill:#e3f2fd,stroke:#1565c0,stroke-width:2px;
    classDef user fill:#e8f5e9,stroke:#2e7d32,stroke-width:2px;
    class AdminBrowser,AdminAPI,AdminDB admin;
    class UserClients,ServiceAPI,ServiceDB user;
```

---

## 2. 관리자의 서비스 리소스 접근 흐름 (Control Plane 경유 S2S M2M)

관리자 화면은 `service-api`의 내부 주소를 전혀 알 필요가 없으며, 모든 요청은 **`admin-api`를 단일 진입점**으로 통과합니다.

```mermaid
sequenceDiagram
    autonumber
    actor Admin as 관리자 브라우저
    participant AdminWeb as admin-web BFF
    participant AdminAPI as admin-api (Control Plane)
    participant ServiceAPI as service-api (Resource Plane)

    %% 1. 관리자 요청
    Note over Admin, AdminAPI: [1. 관리자 화면에서 고객 주문 123번 조회]
    Admin->>AdminWeb: GET /api/v1/orders/123<br/>암호화 HttpOnly 세션 쿠키
    AdminWeb->>AdminAPI: GET /api/v1/orders/123<br/>Authorization: Bearer <Admin JWT>

    %% 2. Control Plane 감사 및 인가
    rect rgb(240, 248, 255)
    Note over AdminAPI: [2. Control Plane 감사 및 통제]<br/>1. Admin JWT 서명 및 관리자 권한(@Permission) 검증<br/>2. RequestLoggingMiddleware로 구조화 감사 로그 출력<br/>3. 초단기(30초~1분) M2M JWT 서명 생성
    end

    %% 3. S2S 내부 위임 호출
    rect rgb(255, 245, 240)
    Note over AdminAPI: [3. 사설망 내부 M2M 호출]<br/>위·변조 불가능한 서명 토큰 페이로드 주입
    AdminAPI->>ServiceAPI: GET /api/v1/internal/orders/123<br/>• Authorization: Bearer <M2M JWT><br/>  (iss: admin-api, aud: service-api, sub: admin-api, exp: 60s)
    end

    %% 4. Data Plane 처리
    rect rgb(245, 255, 245)
    Note over ServiceAPI: [4. Resource Plane 내부 처리]<br/>1. M2M JWT 서명 및 aud 검증 (M2mAuthGuard)<br/>2. 허용된 호출 머신 sub(admin-api) 확인 후 소유권 필터 해제<br/>3. 주문 123번 DB 조회
    ServiceAPI-->>AdminAPI: 200 OK (주문 원본 데이터)
    end

    %% 5. 마스킹 및 반환
    Note over AdminAPI: 5. 필요 시 개인정보 마스킹 처리 후 최종 응답 반환
    AdminAPI-->>Admin: 200 OK { success: true, data: { orderId: 123, ... } }
```

---

## 3. Access JWT + Refresh Token 인증 라이프사이클

AccessToken(JWT)은 10분 동안 유효합니다. API는 JWT 서명뿐 아니라 매 요청마다 현재 계정·역할 버전, Redis family 활성 상태, DB family 폐기 상태를 확인합니다. 브라우저 토큰은 앱별 BFF의 암호화 세션 쿠키에 저장되고, 모바일은 토큰을 안전한 저장소에 보관합니다.

```mermaid
sequenceDiagram
    autonumber
    actor User as 사용자 (React SPA / Mobile)
    participant Client as API 클라이언트 (Axios / Fetch)
    participant API as 백엔드 API (admin-api / service-api)
    participant Redis as Refresh Token 저장소 (Redis)

    %% 1. 로그인
    Note over User, Redis: [1. 로그인 시점]
    User->>API: POST /api/v1/auth/login (ID/PW 또는 사내SSO/소셜)
    API->>Redis: SET refresh:<sha256> { user, family, expiry } + family:<id> 포인터
    API-->>Client: 200 OK { accessToken, refreshToken }
    Note over Client: BFF는 토큰을 암호화된 앱별 세션 쿠키에 저장하고 브라우저 응답에서 제거. 모바일은 안전한 저장소에 보관

    %% 2. API 호출
    Note over User, API: [2. 일상적인 API 호출]
    Client->>API: GET /api/v1/auth/me (Authorization: Bearer <accessToken>)
    Note over API: JWT 서명·iss·aud·exp + 현재 사용자·역할 버전 + Redis family + DB 폐기 상태 확인
    API-->>Client: 200 OK

    %% 3. 토큰 만료 시 세션 기반 갱신
    Note over User, Redis: [3. 토큰 만료 시 Refresh Token 기반 갱신]
    Client->>API: GET /api/v1/auth/me (만료된 토큰)
    API-->>Client: 401 Unauthorized
    Note over Client: BFF 프로세스 내 요청 병합. 웹은 세션에서, 모바일은 안전한 저장소에서 refresh token을 전달
    Client->>API: POST /api/v1/auth/refresh ({ refreshToken })
    API->>Redis: SETNX refresh_lock:<sha256> (인스턴스 간 회전 잠금)
    API->>Redis: Lua로 새 refresh 키 저장 + family 포인터 비교·교체 + 회전 잠금 완료 처리
    Redis-->>API: 회전 원자 처리 완료
    API->>Redis: 사용한 refresh 기록을 refresh_used:<sha256>로 이동 (후속 정리)
    API-->>Client: 200 OK { accessToken, refreshToken }
    Note over Client: BFF는 새 pair를 세션 쿠키에 저장. 모바일은 안전한 저장소를 갱신

    %% 4. 원격 강제 로그아웃
    Note over User, Redis: [4. 즉시 차단 및 원격 로그아웃 (Instant Revocation)]
    User->>API: POST /api/v1/auth/logout (또는 관리자의 계정 정지)
    API->>DB: family 폐기 기록 저장
    API->>Redis: 현재 refresh 키 + family 포인터 삭제
    Note over Redis: 잠금 경합 요청은 30초 동안 바로 다음 토큰을 공유. 경합 없이 사용된 토큰을 재사용하면 family 폐기
```

---

## 4. 최종 결정 아키텍처 요약표

| 구분 | 최종 결정 내용 |
| :--- | :--- |
| **인증 원장 구조** | **도메인별 분산**: `auth-service` 제거 ➔ `admin-api` & `service-api` 각자 독립 인증 원장 및 물리 DB 분리 |
| **토큰 & 쿠키 격리** | • **Admin**: JWT `iss/aud: admin-api`, BFF 쿠키 `${APP_NAME}_session` (`APP_NAME=admin`), Redis `admin-api:auth_token:refresh:*` / `refresh_used:*` / `family:*` / `refresh_lock:*`<br>• **Service**: JWT `iss/aud: service-api`, BFF 쿠키 `${APP_NAME}_session` (`APP_NAME=service`), Redis `service-api:auth_token:refresh:*` / `refresh_used:*` / `family:*` / `refresh_lock:*` |
| **사용자 역할 모델** | • **Admin**: 사내 관리자 권한 통제 (RBAC: `role`, `resource`, `user_role`, `SUPER_ADMIN`)<br>• **Service**: 고객 **멤버십(Membership Tier)** 관점의 `role` (`SUPER_USER` 기본 탑재, 향후 등급 확장 대응) |
| **서비스 데이터 열람** | **Control Plane 경유**: `admin-api` 감사로그 영구 기록 ➔ `service-api`의 `/api/v1/internal/*` 라우팅 |
| **S2S 통신 인증** | **초단기 M2M 서명 토큰 (JWT)**: `admin-api`가 서명 발급 (`iss: admin-api`, `aud: service-api`, TTL 30초~1분), 위·변조 방지 |
| **클라이언트 인증** | **DB/Redis 상태 확인 Access JWT + Stateful Refresh Token**: JWT 검증 후 현재 계정·역할·family 상태를 확인. Refresh Token 원문은 Redis에 저장하지 않음 (웹: 암호화된 BFF 세션, 모바일: 안전한 저장소) |
| **동시성 및 안정성** | Redis 토큰별 잠금으로 인스턴스 간 회전을 직렬화한다. 잠금 경합 요청만 30초 동안 다음 refresh token을 공유하고, 경합 없는 재사용은 해당 family를 폐기한다. |
| **JWT 검증 경계** | Admin은 `iss/aud=admin-api`, Service는 `iss/aud=service-api`를 각각 검증하며 HS256만 허용한다. |
| **모바일 앱 연동** | **동일 REST 규격 공유**: 웹과 모바일 앱(Capacitor/Native)이 100% 동일한 REST 엔드포인트 공유 |
