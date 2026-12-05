# 이벤트 브로커 발행·소비

관리자 API와 서비스 API의 구현·계약은 동일하다. 자원 선택·연결은 각 API의 `core/core.module.ts`에서 구성한다. 두 API는 in-memory, Redis Pub/Sub, Redis Streams를 등록하며 기본 주입 브로커는 Redis Pub/Sub다. Redis Streams는 API별 로컬 스트림(`admin-events`, `service-events`)과 교차 API 스트림(`shared-events`)을 사용하고 각각 50,000개 하드 상한을 둔다. 인증 메일 이벤트는 로컬 스트림에 두고, 다른 API에서 소비해야 하는 업무 이벤트는 `shared-events`로 전달한다. DB 변경과 발행이 함께 성공해야 하는 서비스 API 업무 이벤트는 DB outbox에 저장한다. RabbitMQ·Kafka도 옵션으로 등록할 수 있다.

```ts
const stop = await broker.subscribe<MyEvent>(
  MyEvent.brokerEventName,
  async (event) => {
    await handler.handle(event); // 반드시 완료를 기다리고 실패를 throw
  },
  { group: 'message-workers', retryIdleMs: 30_000 },
);
await broker.publish(new MyEvent(/* ... */));
// 구독자 종료 시
await stop();
```

발행 완료는 브로커 전달/저장 완료다. 소비자의 업무 완료까지 기다리는 RPC가 아니다. 미등록 어댑터·연결 단절·발행 실패는 호출자에게 오류를 전달한다. `publishAll`도 실패를 반환한다. 소비자 실패를 발행자에게 되돌려주지는 않는다(in-memory 직접 구독은 예외).

| 어댑터 | 소비·완료 처리 |
| --- | --- |
| in-memory | 직접 등록한 구독 콜백의 Promise를 기다림. 기존 Nest CQRS EventBus 발행 유지; CQRS 핸들러 완료·내구성은 보장하지 않음 |
| redis-pubsub | 비동기 구독 콜백의 실패를 잡아 로깅. 보관·ACK·재전달 없음 |
| redis-streams | XREADGROUP으로 한 건씩 소비, 처리 중에는 소유자를 확인하며 pending idle 시간을 갱신, 성공 XACK, 실패는 pending으로 회수·재시도하며 10회 전달 실패 시 그룹별 dead-letter stream으로 이동 |
| rabbitmq | topic exchange, consumer group별 queue, prefetch 1, 성공 ACK, 실패는 confirm 후 1초 지연 재시도 queue로 이동, 10회 실패 시 그룹별 dead-letter queue로 격리; publisher confirm |
| kafka | 이벤트별 topic, 성공 후 offset+1 명시적 commit, 실패는 미커밋 상태로 KafkaJS 재시도·소비자 재시작 경로 사용 |

Redis Streams의 실제 그룹은 `<group>:<eventName>`, RabbitMQ queue는 `<group>.<eventName>`, Kafka group은 `<group>.<eventName>`, Kafka topic은 `<topic-prefix>.<eventName>`이다. 동일 이벤트·그룹의 소비자들은 작업을 분담하고 다른 그룹은 독립적으로 소비한다. Streams group 최초 생성은 `0`, Kafka 새 그룹은 `fromBeginning: true`라서 보관된 과거 이벤트도 처리한다. Pub/Sub는 모든 구독 서버에 전달된다.

브로커에 발행하는 이벤트 클래스는 고정된 `static readonly brokerEventName`을 선언해야 한다. 이 이름은 Redis Streams 메시지와 소비 그룹, Kafka topic/group, RabbitMQ routing key/queue, Redis Pub/Sub channel에 사용한다. 클래스 이름을 바꿀 때도 brokerEventName은 유지해 기존에 저장된 이벤트와 소비 오프셋을 이어받는다.

## CQRS 이벤트 수신

업무 처리는 `Controller → Command/Query → Handler`로 실행한다. Q&A·상담의 저장과 이벤트 발행은 해당 핸들러에서 수행하고, 스케줄러는 Command만 실행한다. 브로커·SSE·WebSocket 전송 서비스는 인프라 역할을 유지한다.

업무 이벤트 수신은 `*.handler.ts`의 `@EventsHandler(Event)`와 `IEventHandler<Event>`로 통일한다. 외부 브로커를 사용하는 핸들러에는 `@BrokerConsumer({ broker: EVENT_BROKER.REDIS_STREAMS, group: 'workers' })`처럼 연결과 소비자 옵션을 지정한다. 기본 주입 브로커를 사용하려면 `@BrokerConsumer()`를 사용한다.

`BrokerEventHandlers`가 시작 시 핸들러를 탐색해 구독하고 종료 시 해제한다. 외부 이벤트는 해당 이벤트 클래스의 프로토타입을 복원하고 `handle()` 완료를 직접 기다린다. 모든 핸들러가 성공해야 구독 콜백이 성공하며, 예외는 어댑터에 전파되어 기존 ACK·재전달 정책을 따른다. 같은 이벤트·브로커·소비자 옵션의 핸들러들은 하나의 구독에서 순서대로 실행한다. 재전달 시 이미 성공했던 핸들러도 다시 실행될 수 있으므로 부작용은 멱등성을 갖춰야 한다.

인메모리 브로커는 이미 Nest EventBus로 이벤트를 발행하므로 별도 구독을 추가하지 않아 중복 실행을 방지한다. 인메모리 CQRS 핸들러의 완료 보장은 기존과 동일하다. 외부 수신에서는 `EventBus.publish()`로 재발행하지 않으며, ACK를 위해 선택된 핸들러의 완료를 기다린다. `@BrokerConsumer`는 `@EventsHandler`와 함께 사용해야 하고, 필요한 브로커가 등록되지 않으면 시작에 실패한다. SSE 스트림 서비스는 스트림 제공과 토픽 라우팅을 맡는다.

## 운영 시 필요한 계약

- Redis Streams는 XAUTOCLAIM을 지원하는 Redis 6.2 이상이 필요하다. 활성 소비자는 `retryIdleMs / 3` 간격으로 pending 소유권을 원자적으로 확인하고 idle 시간을 갱신하므로, 정상 처리 시간이 길어도 다른 소비자가 작업을 가져가지 않는다. `retryIdleMs`는 소비자 프로세스가 종료되거나 갱신이 실패한 작업의 회수 대기 시간이다. 짧게 설정하면 장애 복구는 빨라지지만 일시적인 Redis 지연으로 작업이 재전달될 가능성이 커진다. 회수 중에도 신규 작업을 소비한다.
- Kafka topic은 배포에서 미리 생성한다. 파티션·복제·보관 정책은 브로커 운영 설정이다. 긴 작업은 Kafka 세션·heartbeat 제약을 고려해야 한다.
- RabbitMQ는 queue를 최초 구독할 때 생성·바인딩한다. 최초 구독 이전에 발행된 이벤트는 보관되지 않을 수 있다. 배포 준비 단계에서 queue/binding을 구성한다. `durable` 기본값은 true이고 메시지도 persistent로 발행한다. publisher confirm은 소비 완료나 라우팅 성공을 보장하지 않는다.
- 재전달되는 작업은 중복 실행될 수 있다. 부작용이 있는 업무는 멱등성을 갖춰야 한다. 이 어댑터들은 exactly-once를 보장하지 않는다.
- 브로커 소비의 재시도 상한·격리 정책은 어댑터별로 다르며, 업무 실패 이력 저장이나 운영자 재처리 UI는 제공하지 않는다. Redis Streams는 한 이벤트 그룹에서 10회 전달이 실패하면 해당 그룹의 `<stream>:dead-letter:<group-hash>` stream에 원본 이벤트와 오류 유형을 기록한 뒤 원본 pending 항목을 ACK한다. dead-letter stream은 설정된 stream `maxLen`으로 근사 상한을 적용하며 별도 만료 시간이나 재처리 기능은 없다. RabbitMQ는 그룹별 `<queue>.retry` queue에서 1초 지연 후 원래 queue로 되돌리고, 10회 전달 실패 시 `<queue>.dead-letter` queue에 원본 이벤트와 오류 유형을 기록한 뒤 원본을 ACK한다. 이 queue들은 수동 점검·재처리를 위해 유지하며 자동 만료·재처리 기능은 없다. Kafka는 실패 offset을 커밋하지 않아 영구 실패가 반복되거나 해당 파티션 처리가 막힐 수 있다. 서비스 API outbox publisher의 지수형 재시도는 별도 정책이며 소비 실패 재시도와는 구분된다.
- RabbitMQ 연결 복원은 자동 재구독까지 제공하지 않는다. 연결 장애 후 프로세스 재시작 등 운영 복구가 필요하다. 구독 종료·모듈 종료에서 소비 연결을 해제한다.
- Redis Streams는 Redis 서버 시각 기준 14일 보관 창과 모든 등록 소비 그룹의 ACK 진행 상태를 함께 적용해 근사 trim한다. 미처리 항목과 아직 읽지 않은 항목은 14일이 지나도 보존하지만, 나중에 새로 만든 소비 그룹은 이미 정리된 과거 항목을 받을 수 없다. 50,000개 상한에 도달하면 보관 기간이 지난 뒤 모든 활성 그룹이 ACK한 항목만 정리한다. 이 정리 후에도 상한이면 발행을 `503`으로 거절한다. 상한 확인과 `XADD`는 Lua로 원자 처리하므로 Redis ACL에서 `EVAL` 명령도 허용해야 한다. Redis 7의 `XAUTOCLAIM`에서 제거된 pending ID를 정리하고, Redis 6.2에서는 trim 중 실제 항목이 없는 PEL 참조를 찾아 ACK한다. Redis 6.2 이상이 필요하다. 운영 Redis의 메모리 한도와 퇴거 정책은 별도로 확인해야 한다.
- 서비스 API의 Q&A 생성·답변과 상담 생성·답변 이벤트는 원본 DB 변경과 같은 flush/transaction에서 `event_outbox`에 기록된다. 5초마다 최대 20개씩 `FOR UPDATE SKIP LOCKED`로 분배해 발행하고 실패하면 최대 1시간 간격까지 지수형 대기 후 재시도한다. Redis가 가득 차면 outbox 이벤트는 Redis 발행 완료로 표시하지 않고 재시도한다. 발행 완료 레코드는 14일 후 정리하고 실패 레코드는 유지한다. 발행 성공 후 DB 완료 표시 전에 프로세스가 종료되면 중복 발행될 수 있으므로 소비자는 멱등하게 처리해야 한다.
- 내부 웹훅 요청은 관리자 API의 `webhook_cooldown` 예약과 `webhook_delivery_outbox` 저장을 같은 DB 트랜잭션에서 처리한 뒤 접수 성공을 반환한다. 미응답 상담은 이 요청에 SSE 알림 데이터도 포함하므로 서비스 API가 별도 DB에 알림 이벤트를 저장하지 않는다. 관리자 API 작업자가 5초마다 최대 20건을 처리하며 실패하면 최대 1시간 간격까지 지수형 대기 후 재시도한다. 최대 12회 실패하면 `failedAt`을 기록하고 자동 재시도를 중단한다. 실패 작업은 14일 동안 보관한 뒤 정리하며 DLQ나 운영자 재처리 기능은 없다. 웹훅 발송 완료와 SSE 발행 완료를 각각 기록하고, 완료 작업도 14일 후 정리한다. 처리 시점의 웹훅 설정을 사용한다.
- Q&A 생성·상담 생성 웹훅은 `qna-created:<id>`·`support-room-created:<id>` 키로 14일 동안 중복 접수를 제한한다. 미응답 상담은 `support-unanswered:<roomId>` 키로 설정된 쿨다운 동안 재접수를 제한한다. 작업이 접수된 뒤 관리자 프로세스가 종료되어도 DB 작업자가 재시도한다. 외부 제공자가 메시지를 수락한 뒤 DB 완료 기록 전에 프로세스가 종료되면 웹훅이 중복 발송될 수 있으므로 exactly-once 보장은 아니다.

## 통합 검증

외부 발송 없이 전용 테스트 브로커에서 실행한다. 테스트는 Redis `localhost:16389`, RabbitMQ `localhost:15679`, Kafka `localhost:19092`를 사용한다. 고유 stream/exchange/topic을 생성하며 운영 브로커에서 실행하지 않는다. Kafka 테스트 계정에는 topic 생성 권한이 필요하다. 테스트용 컨테이너를 종료·삭제하면 테스트 자원도 함께 제거된다.

```sh
pnpm --filter admin-api test:event-broker
pnpm --filter service-api test:event-broker
```

검증 범위: 비동기 콜백 완료, 발행 오류 전파, 실패 재전달, Redis pending ACK 확인, 구독 중단 중 보관된 작업 재소비, 구독·연결 종료. 테스트 빌드 산출물은 실행 후 제거한다.

`EventBrokerModule.forRoot()`는 인메모리를 기본으로 제공한다. 옵션에는 `redisPubSub`, `redisStreams`, `rabbitmq`, `kafka` 연결 설정과 선택적인 `defaultAdapter`를 지정한다. `defaultAdapter`를 생략하면 인메모리이고, 지정하면 `EventBroker` 기본 주입 대상만 변경한다. 등록하지 않은 기본 어댑터는 모듈 등록 시 오류다. 발행·구독 시 `adapter` 옵션은 없다.

```ts
// infra.module.ts
EventBrokerModule.forRoot({
  defaultAdapter: 'redis-pubsub',
  redisPubSub: { url: env.REDIS_URL, topic: 'events' },
});

// 기본 인메모리 사용처
constructor(private readonly broker: EventBroker) {}

// Redis Pub/Sub 사용처
constructor(@Inject(EVENT_BROKER.REDIS_PUBSUB) private readonly broker: EventBroker) {}
```

각 등록된 브로커는 `EVENT_BROKER.IN_MEMORY`, `REDIS_PUBSUB`, `REDIS_STREAMS`, `REDIS_SHARED_STREAMS`, `RABBITMQ`, `KAFKA` 토큰으로 선택한다. 연결 설정이 없는 외부 브로커의 토큰은 등록하지 않으므로, 사용처에서 이를 요구하면 Nest 의존성 주입이 실패한다. 두 API의 `redisSharedStreams`는 같은 Redis URL과 `shared-events` 스트림을 사용해야 한다. 구독의 `group`, `consumer`, `retryIdleMs`는 소비 동작 옵션으로 유지한다.
외부 자원 없이 기본 주입과 인메모리 동작을 검증하려면 `pnpm --filter <api> test:event-broker --memory-only`를 실행한다.

```ts
EventBrokerModule.forRoot({
  defaultAdapter: 'redis-pubsub',
  redisPubSub: { url: env.REDIS_URL, topic: 'events' },
});
// EventBroker 기본 주입: Redis Pub/Sub
// EVENT_BROKER.IN_MEMORY 명시적 주입: 인메모리
```
