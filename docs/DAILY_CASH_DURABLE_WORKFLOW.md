# Daily Cash Durable Workflow 설계

## 안정화 검증

- `npm run check:electron-build`는 디스크의 메인 번들 식별자와 입력 파일 수정 시각을 확인한다. 로컬 Electron 시작 로그와 일보 진단 로그의 build가 다르면 현재 실행본과 디스크가 다르다. 작업을 마친 뒤 재시작한다. 수정 시각 검사는 변경된 모든 의존성의 동일성을 보증하지 않는다.
- `npm run check:cash-events`는 8~11월 캐시와 MARU 전일 자료로 동일한 날짜의 운영 분석과 ERP 중심 분석을 비교한다. 운영 분석의 첫 중단 사유별로 지주 원화 입출금 차이가 없는 일수를 집계한다. 환산액 비교·저장·실제 ERP 호출은 하지 않는다. 미분류 계좌는 제외로 간주하지 않는다.
- 입출금 차이 없음은 일보 전체 승인과 다르다. 정기예금 만기, 사업부문, 외화, 예정 거래, 최초일 이전 잔액 검증 여부를 별도로 확인한다. 지주 내부 자금대체는 양쪽 구분·적요·금액이 맞는 경우에 한 쌍으로 추출한다. 사업→지주, 지주예불과 미확인 전표 처리 기준은 담당자 확인 전까지 자동화하지 않는다.

## 목표

Daily Cash를 모델이 임의로 단계를 조합하는 프롬프트가 아니라, **하나의 공개 도구로 시작하고 pi-durable이 실행·대기·재개를 관리하는 워크플로**로 재구성한다.

입력 변화:

- 기존: KC 자금현황표 XLSX 업로드
- 변경: Caper `erp_cash_status_kc` API 조회
- 유지: 전일 일보 XLSX, 주간자금계획 XLSX, 하나은행 최초고시, 사람의 실적 확인과 최종 승인
- 출력: 승인 후 원본 Excel 한 곳에 날짜 시트 또는 비교 시트를 저장한다. PNG는 생성하지 않는다.

`private/`의 SQL·응답 픽스처·계정 설정은 로컬 참고 자료다. Git에 포함하지 않으며, SQL을 클라이언트에서 Oracle에 직접 실행하지 않는다. 실제 조회는 Caper의 조회 전용 API가 담당한다.

## 구조화된 결과와 legacy parity

계산 및 검토 계약은 `DailyCashResult`다. dev 137e061의 일보 계산·작성 로직을 현재 TypeScript runner에 통합했다.

- `result.ts`: Decimal 문자열 기반 결과 스키마, canonical JSON, full SHA-256 review hash
- `legacyParity.ts`: 완료된 legacy audit와 고정된 Caper snapshot을 비교용 결과로 변환. legacy audit에는 계좌 잔고가 없으므로 Caper snapshot 없이 금액을 추정하지 않는다
- `extract.ts`: MARU에서 받은 원본의 직전 마감 시트와 해당 주 계획을 추출하고 연결 정책과 함께 고정한다.
- `weekly.ts`, `report.ts`, `values.ts`, `selectiveWorkbook.ts`: ExcelJS, Decimal.js, JSZip으로 두 일보 양식과 거래·수식을 처리한다.
- `allocation.ts`: 계좌 단서와 입출금 합계로 거래를 배정한다. 조합이 여러 개거나 탐색 한도를 넘으면 임의로 선택하지 않는다.
- `rates.ts`: 주간 환율 이월, 하나은행 최초고시 조회, 수동 입력 검증을 담당한다. 앱과 진단 스크립트가 같은 규칙을 사용한다.
- `engine.ts`: 중복 제거된 초안으로 계좌 연결 → 거래 자동 배정 및 원화 대사 → 실적·계획·정기예금 통합 검토 순으로 진행한다. 예외는 해당 항목만 질문하고 수정 후에는 재계산한 결과를 다시 승인받는다.
- 실제 계좌 매핑은 Git에서 제외한 `private/daily-cash-policy.json`(version 1, cashTargets, businessTargets)에 둔다. 파일이 없으면 기본 규칙과 담당자 선택만 사용한다.

## 실행 호스트와 신뢰 경계

목표 실행 환경은 Electron의 로컬 백엔드가 아니라 팀이 공유하는 Node.js 서버다. 서버에 연결된 사용자는 이미 허용된 사용자라고 가정하므로, 현재 단계에서 별도 사용자 역할·승인 권한 모델은 만들지 않는다. 다만 현재 run의 현재 질문에 대한 응답인지 확인하는 task ID·stop code·signal key 검사는 인증과 무관한 실행 무결성 규칙으로 유지한다.

입력 Excel은 모두 MARU에서 선택한다. 서버는 MARU가 제공하는 파일 참조·다운로드로만 자료를 읽고, 사용자 PC의 파일 대화상자나 임의 로컬 경로는 사용하지 않는다. 백엔드에서 계산하고 승인한 결과만 제한된 공유 폴더에 저장한다. Electron IPC는 서버 전환 시 HTTP API와 SSE/WebSocket으로 교체할 호스트 어댑터일 뿐, 워크플로 계약에는 포함하지 않는다.

## 공개 계약

모델에는 `daily_cash` 하나만 공개한다.

- 모델은 작업 시작, 현재 상태의 자연어 설명, 완료 결과 전달을 한다.
- 모델은 금액, 계좌 연결, 다음 단계, 환율, 확인 hash를 계산하거나 선택하지 않는다.
- Caper 조회, Excel 계산, 환율 조회, 출력 파일 생성 함수는 모델이 직접 호출할 수 없는 내부 구현이다.
- 파일 검색이 필요하면 기존 MARU 정책을 유지한다. 모델이 로컬 경로를 추측하지 않는다.

## 공통 워크플로 진입과 integration 검사

Daily Cash 이외의 워크플로도 같은 진입점을 사용한다. 폴더 책임은 다음과 같다.

```text
electron/
├─ integrations/
│  └─ caper.ts              # Caper 환경 설정과 이후 연결 상태 검사
└─ workflows/
   ├─ contracts.ts          # 공통 정의·진입 결과
   ├─ registry.ts           # 등록·preflight·실행 게이트
   ├─ index.ts              # 워크플로 등록
   └─ daily-cash/           # Daily Cash 정의와 구현
```

모든 워크플로는 `requiredIntegrations`를 명시해야 한다. Caper가 필요 없으면 빈 배열이고, Daily Cash는 `["caper", "maru"]`다.

`WorkflowRegistry.enter()`는 실행 callback보다 먼저 모든 필수 integration을 검사한다. 실패하면 task 생성, 파일 읽기, 외부 조회를 하지 않고 구조화된 `blocked` 결과를 반환한다. 이 검사는 모델의 판단이 아니라 코드에서 실행하며, integration checker는 이후 네트워크 health check도 지원할 수 있도록 비동기 계약이다.

Caper 환경 변수:

- `CAPER_BASE_URL`: 자격증명·query·fragment가 없는 HTTPS URL
- `CAPER_API_KEY`: Caper가 필요한 워크플로에만 필수

두 값은 앱 초기화나 다른 워크플로의 전제 조건이 아니다. 검사 결과와 오류에 API key를 포함하지 않는다.

## 실행 구조

`daily_cash`는 저장 모드에서 `replay: "unsafe"`, 읽기 전용 테스트에서는 `safe`다. 도구 자체가 워크플로 상태와 checkpoint를 소유하며, 사람의 입력이 필요하면 결과를 반환하는 대신 park한다.

```text
사용자 요청
  → daily_cash(workDate)
  → evidence
  → rates
  → ledger
  → review
  → produce
  → 출력 파일 참조 + 검증 결과
```

내부 순서는 고정이다. 각 stop에서는 다음을 `details`에 기록한다.

- workflow/run ID와 현재 step
- 현재 질문의 stop code
- 사용자에게 표시할 질문과 입력 필드
- 이번 대기 전용 signal key
- 수정 후 새로 계산된 확인 코드 여부

렌더러는 이 카드에 대한 답을 `harness.signal(taskId, DailyCashAnswer, signalKey, value)`로 전달한다. 모델에게 답변을 다시 생성하라고 지시하지 않는다.

입력 대기 카드에서 작성 중단을 확인하면 현재 질문의 신호로 `cancelWorkflow: true`만 전달한다. 재계산이나 Excel 저장 없이 종료하며 중단한 작업은 재개하지 않는다.

### 재생과 checkpoint

기존 구현의 중요한 의미를 유지한다.

1. 신호가 오면 누적 입력과 checkpoint로 `evidence`부터 결정론적으로 다시 실행한다.
2. 이후 단계를 임의로 건너뛰지 않는다. checkpoint의 step은 진행 상태와 외부 데이터 재사용을 위한 것이다.
3. Caper 응답과 환율은 durable memo/checkpoint에 고정한다. 일보 기준일이 속한 주의 첫 영업일(월요일 휴무 시 다음 영업일)에 하나은행 최초고시를 조회한다. 이후에는 전일 케찹이 일보에서 같은 고시일의 USD·JPY·CNY 단위당 환율을 이월한다. 기존 일별 고시 양식으로 날짜가 다르면 해당 주 첫 영업일 시트를 확인하고, 검증 가능한 값이 없으면 첫 영업일 환율을 조회한다. 조회 실패 시에만 담당자에게 확인한다.
4. 모든 stop은 새 signal key를 사용한다. 한 key를 두 번 기다리지 않는다.
5. 원천 파일, 작업일, Caper query/response hash는 최초 실행 후 고정한다. 바꾸려면 새 run을 시작한다.
6. signal에는 큰 Excel·JSON 데이터를 넣지 않고 필요한 사용자 입력만 넣는다.

## Caper 입력 계약

### 조회 창

보고 기준일 `D`에 대해:

- `from_dt = D`
- `to_dt = nextBusinessDay(D) - 1 day`
- 금요일이면 일요일까지 포함한다.
- 공휴일은 코드가 관리하는 연도별 달력을 사용하며 모델이 추정하지 않는다.

### 계좌 변환

| 공통 `KcAccount` | Caper 필드 |
| --- | --- |
| key | `FINPRODUCT_CD + ":" + EXCH_CD` |
| 계좌번호 | `FINPRODUCT_NO` |
| 계좌명 | `FINPRODUCT_NM` |
| 은행 | `PARTNER_NM` |
| 통화 | `EXCH_CD` |
| 기초·입금·출금·기말(거래) | `AM_BASICS2`, `ACNT_IAMT_AMT2`, `AM_WITHDRAW2`, `AM_FINAL2` |
| 계좌잔고 | `BLNC_AMT` |
| 기말(장부, KRW) | `AM_FINAL` |
| 상품 | `NM_TP_DEPOSIT` |
| 가입일·만기일 | `JOIN_DT`, `END_DT` |

`ACCT_CD`는 계정과목 코드이므로 계좌 key로 사용하지 않는다. `*2`가 없는 금액과 `*2` 금액을 외화 계좌에서 interchange하지 않는다.

### 오류와 재시도 정책

Caper 오류는 모델이 문장을 추론하게 두지 않고 `code`, `retryable`, `httpStatus`를 가진 `CaperError`로 분류한다.

- `CAPER_RESPONSE_INVALID`: 스키마 불일치, JSON 오류, 과도한 응답, 계좌 산술·무결성 검증 실패. 항상 `retryable: false`다. 같은 요청을 자동 재시도하지 않고 run을 중단한 뒤 API 계약이나 원천 자료를 확인한다.
- `CAPER_HTTP_ERROR`: HTTP 408·429·5xx만 재시도 가능으로 분류한다.
- `CAPER_NETWORK_ERROR`, `CAPER_TIMEOUT`: 재시도 가능으로 분류한다.

`retryable: true`도 자동 재시도 허용이 아니다. 워크플로에 명시된 횟수·backoff·사용자 확인 정책을 통과해야만 재시도한다. durable runner는 오류 code와 `retryable`을 tool diagnostics에 기록하고, `false`이면 Caper를 다시 호출하지 않는다. 원문 응답·API key·계좌 식별자는 오류 메시지에 포함하지 않는다.

### 수용 조건

- `success === true`, `truncated === false`
- `rowCount === rows.length`
- 계좌 key 중복 없음
- KRW 계좌 존재
- 계좌별 `기초 + 입금 - 출금 = 기말(거래)` 정확히 일치
- 입금·출금은 음수가 아님
- 모든 금액은 Decimal로 변환하고 유한성·범위 검증
- 조회 query와 raw response SHA-256을 audit에 보존
- 실제 계좌 목록·금액 전체를 모델 output에 넣지 않는다. UI와 후속 계산은 structured data를 사용한다.

## 검토와 저장

작업 ID와 신호 키를 대조한다. 거래 초안은 편집표로, 계좌 연결은 선택지로 보여준다. 신호가 도착하면 고정된 입력과 누적 답변으로 재계산한다.

MARU에서 담당자 원본의 직전 영업일 `YYMMDD` 시트만 사용한다. 시트가 없거나 검색이 불완전하면 중단한다. 최종 검토에 원본 파일명과 대상 시트를 표시한다. 해당 날짜가 없으면 `YYMMDD`를 추가하고, 이미 있으면 `YYMMDD_케찹이` 비교 시트만 추가한다. 비교 시트 교체는 동일한 이름의 생성 표시가 확인되고 사용자가 교체를 승인한 경우에만 허용한다. 기초잔액은 값으로 고정하고 시트 내 수식만 유지한다.

publish.ts는 파일 잠금과 검토 시점 버전을 확인하며 임시 XLSX의 저장된 원화 합계 및 계좌 잔액을 다시 읽어 확인한다. Excel 자체의 전체 수식 재계산 검증은 아니다.

## 현재 production 구현

- 수동 검증 중에는 Electron이 `MemoryStorage`를 사용한다. 앱 종료 시 대화와 대기 중인 작업은 사라진다. 기존 SQLite 파일은 열거나 삭제하지 않으며 SQLite 복구는 통합 테스트에서만 검증한다.
- `daily-cash/runner.ts`는 preflight, Caper·workbook evidence·환율 memo, 누적 응답 재검증, park/signal, 최종 review hash를 구현한다. production agent에 `daily_cash`가 등록된다.
- `maruSource.ts`는 `storage_id + path` exact lookup과 읽기 전용 다운로드만 수행한다. 임시 사본은 추출 후 삭제하며 MARU와 원본은 변경하지 않는다.
- `runner.integration.test.ts`는 SQLite 재시작, `CARRY_GAP → REVIEW → 수정 후 REVIEW`, Caper·추출 단일 호출, structured output, 중복 signal, non-retryable 오류와 preflight 차단을 검증한다.
- `workflow:respond` IPC와 `WorkflowQuestionCard`는 확인·숫자·텍스트·JSON 입력을 지원한다. 현재 task ID·code·signal key를 대조하며 복구된 run은 busy 상태와 동기화된다.
- `ActivityPanel`은 `daily_cash`의 `details.step`을 Caper 자금현황 조회 → 전일 일보 조회 → 주간자금계획 조회 → 환율 확인 → 거래 검산 → 최종 검토 → Excel 저장 단계로 표시한다. 대기 중인 단계는 응답 대기(주황), 진행 중은 primary(점멸), 완료는 초록으로 구분하며, 재계산 시 저장된 자료와 환율을 재사용하면 해당 조회 단계는 다시 실행 중으로 표시하지 않는다. 요청 처리 중에는 펼쳐서 표시한다. 종료 후에는 성공·실패·사용자 중단 기록을 해당 사용자 메시지 아래에 접어 두며, 실행 조건·도구 원문·입력 필드는 기록하지 않는다. 기록은 대화와 같은 메모리 수명을 갖는다.
- 라이브 Caper 연결은 네트워크/VPN이 필요하다. 합성 production fixture와 TypeScript durable 경로는 검증했지만, 라이브 Caper 완료 실행으로 간주하지 않는다.

## 테스트 기준

- 날짜: 평일, 금요일~월요일, 공휴일·대체공휴일
- 매핑: `FINPRODUCT_CD`와 `ACCT_CD` 혼동 방지, 외화 거래금액과 KRW 장부금액 구분
- 무결성: 누락·truncation·중복·음수·산술 불일치 거부
- 픽스처: 2026-10-14 및 2026-12-04 응답의 계좌 수, 통화별 수, KRW 합계
- 워크플로: 모든 stop, 잘못된 입력, 수정 후 review hash 변경, 조기/중복/지연 signal
- 재시작: Caper·환율 재조회 없는 replay, source 변경 거부
- 출력: 잔액 불일치와 버전 충돌 시 출력 파일 미발행, 같은 run의 중복 저장 방지
