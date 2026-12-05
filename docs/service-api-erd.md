# Service API ERD

Service API의 MikroORM 엔티티를 기준으로 정리한 ER 다이어그램입니다. PK/FK와 엔티티 간 실제 관계를 표시했습니다. `BaseEntity`는 추상 클래스라 별도 테이블이 아니며, 이를 상속하는 각 테이블에 공통 컬럼이 실제로 포함됩니다.

## 공통 상속 컬럼

아래 ERD의 `BaseEntity` 상속 테이블에는 다음 컬럼이 각각 포함됩니다.

| 컬럼 | 타입 | 설명 |
| --- | --- | --- |
| `id` | string | PK, UUID |
| `createdAt` | timestamp | 생성 시각 |
| `createdBy` | string, nullable | 생성 주체 |
| `updatedAt` | timestamp | 수정 시각 |
| `updatedBy` | string, nullable | 수정 주체 |
| `deletedAt` | timestamp, nullable | 소프트 삭제 시각 |
| `deletedBy` | string, nullable | 삭제 주체 |
| `metadata` | json, nullable | 추가 메타데이터 |

이 공통 컬럼은 다이어그램에서 중복을 줄이기 위해 각 테이블 상자에 반복해서 나열하지 않았습니다. 아래 개별 속성은 추가 도메인 컬럼입니다. `EVENT_OUTBOX`는 `BaseEntity`를 상속하며, 기존 자체 `id`와 `createdAt`을 부모 컬럼으로 사용합니다.

```mermaid
erDiagram
    ROLE o|--o{ USER : assigns
    USER ||--o| PROFILE : has
    USER ||--o{ ACCOUNT : authenticates_with
    USER ||--o| TWO_FACTOR : configures

    TERM_GROUP ||--o{ TERM : groups
    USER ||--o{ USER_TERM_AGREEMENT : records
    TERM ||--o{ USER_TERM_AGREEMENT : receives

    USER ||--o{ SUPPORT_ROOM : opens
    USER o|--o{ SUPPORT_ROOM : assigned_to
    SUPPORT_ROOM ||--o{ SUPPORT_MESSAGE : contains
    USER o|--o{ SUPPORT_MESSAGE : sends

    USER ||--o{ QNA : submits
    USER o|--o{ QNA : assigned_to

    USER {
        string roleId FK "nullable"
        int authVersion
        json metadata "login metadata structure"
        bool emailVerified
        bool phoneNumberVerified
        bool twoFactorEnabled
        bool banned
        string banReason
        datetime banExpires
    }
    PROFILE {
        string userId FK, UK
        string name
        text emailEncrypted
        string emailHash UK
        string image
        text phoneNumberEncrypted
        string phoneNumberHash UK
        string ciHash UK
        string diHash UK
    }
    ACCOUNT {
        string userId FK
        string accountId
        string providerId
        text password
        json accountMetadata
    }
    ROLE {
        int authVersion
        string code UK
        string label
        string description
        bool isSystem
        string permissions_array
    }
    PERMISSION {
        string code UK
        string label
        string description
    }
    TWO_FACTOR {
        string userId FK, UK
        string secret
        bool verified
        int lastUsedStep
        int failedVerificationCount
        datetime lockedUntil
    }
    TERM_GROUP {
        string title
        bool isRequired
        int sortOrder
    }
    TERM {
        string termGroupId FK
        string version
        text content
        text reason
        text summary
        bool isNoticeRequired
        datetime publishedAt
    }
    USER_TERM_AGREEMENT {
        string userId FK
        string termId FK
        bool isAgreed
    }
    SUPPORT_ROOM {
        string userId FK
        string assigneeId FK "nullable"
        string title
        string status
        datetime lastMessageAt
    }
    SUPPORT_MESSAGE {
        string roomId FK
        string senderUserId FK "nullable"
        string senderType
        text content
        datetime readAt
    }
    QNA {
        string userId FK
        string assigneeId FK "nullable"
        string category
        string title
        text content
        string priority
        string status
        text answer
    }
    FAQ {
        string category
        string question
        text answer
        int sortOrder
        bool isPublished
    }
    NOTICE {
        string title
        text content
        string importance
        bool isPinned
        datetime publishedAt
    }
    EVENT {
        string title
        text content
        datetime startsAt
        datetime endsAt
        string imageUrl
        string linkUrl
        datetime publishedAt
    }
    UPLOAD {
        string originalName
        string storedName
        string mimeType
        int size
        string subDir
        string url
        string status
    }
    SYSTEM_CONFIG {
        string code UK
        json value
        string description
    }
    LOG_ENTRY {
        string level
        string method
        string path
        int statusCode
        int durationMs
        string requestId
        string ipAddress
        string userAgent
        string errorMessage
    }
    EVENT_OUTBOX {
        string eventName
        json payload
        int attempts
        datetime availableAt
        datetime publishedAt
        datetime lastFailedAt
        string lockToken
        datetime lockedUntil
        string lastErrorType
    }
```

## ERD 해석 메모

- `ROLE.permissions_array`는 역할에 저장된 문자열 배열입니다. `PERMISSION` 테이블과 이를 연결하는 FK나 조인 테이블은 코드에 선언되어 있지 않아 관계선을 그리지 않았습니다.
- `SUPPORT_ROOM.userId`는 방을 연 사용자, `assigneeId`는 선택된 담당자입니다. `SUPPORT_MESSAGE.senderUserId`는 nullable입니다.
- `QNA.userId`는 질문 작성자, `assigneeId`는 nullable 담당자입니다.
- `EVENT_OUTBOX`는 `BaseEntity`를 상속합니다. 이벤트의 `payload`는 JSON이며 별도 엔티티 FK가 없습니다.
- `BaseEntity`의 감사 컬럼과 `User`의 JSON 메타데이터 속성은 서로 별개입니다. `User`는 부모의 `metadata` 필드를 로그인 메타데이터 구조로 재정의합니다.

## EVENT_OUTBOX 논리 참조

아래는 FK 관계가 아니라 `eventName`에 따라 JSON `payload` 안의 ID로 이어지는 논리 참조입니다. 따라서 DB가 참조 무결성을 강제하지 않으며, 정규 ER 관계와 구분해 표시합니다.

```mermaid
flowchart LR
    eventOutbox["EVENT_OUTBOX"] -->|"qnaId: qna.created / admin.qna.created"| qna["QNA"]
    eventOutbox -->|"roomId: support.room.created / support.room.realtime"| supportRoom["SUPPORT_ROOM"]
    eventOutbox -->|"userId: user.notification.created"| user["USER"]
    eventOutbox -->|"notification.qnaId when kind is qna.answer"| qna
    eventOutbox -->|"notification.roomId when kind is support.reply"| supportRoom
    eventOutbox -->|"challengeId: email.verification.requested / password.reset.requested"| authKv["Auth challenge in KV store"]
```
