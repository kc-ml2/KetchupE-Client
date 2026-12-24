# KetchupE

웹과 설치형 Electron 앱이 같은 Node.js 서버에 접속한다. 서버가 Heimdall에 모델 호출을 보내고 MARU에서 문서를 검색한다.

| 접속 방식 | MARU 접근 범위 | 케찹이 기능 |
| --- | --- | --- |
| 웹 | 공용 `kc` 키 | 채팅, 문서 검색 |
| Electron `desktop` | 인증 파일에 넣은 키 | 채팅, 문서 검색 |
| Electron `finance` | 인증 파일에 넣은 키 | 위 기능 + Finance Excel 생성, 일일자금일보 |

**MARU 키는 검색 가능한 저장소를, 프로필은 실행 가능한 업무를 결정한다.** 예를 들어 재무 담당자에게는 `kc-finance` 키와 `finance` 프로필을 함께 지정한다. 키를 공유하면 MARU 감사 로그에도 같은 클라이언트로 기록된다.

## 서버 시작

1. 최초 설치 시 `config.example.json`을 `config.json`으로, `.env.sample`을 `.env`로 복사한다. 기존 설정은 덮어쓰지 않는다.
2. `config.json`에서 `llm`, `maru.baseUrl`, `server.host`를 확인한다. 다른 서버의 MARU를 사용할 때는 루프백 주소를 실제 주소로 변경한다. 원격 연결에는 HTTPS를 권장한다.
3. `maru.keyFiles.kc`에 **KC 키 한 줄만** 담은 파일 경로를 지정한다(기본 예시 `~/.ketchupe/kc.key`). 전체 키 목록은 사용하지 않는다. 웹을 사용하지 않으면 `keyFiles`를 생략한다.
4. `.env`에 `OPENAI_COMPATIBLE_API_KEY`와 자금일보용 `CAPER_API_KEY`를 설정한다. `.env`와 키 파일 권한은 `0600`으로 제한한다. 설정 우선순위는 실행 환경 → `.env` → `config.json`이다.

```bash
npm ci
npm run server:cert  # 최초 1회, 기존 CA가 있으면 생략
npm run build:web
npm run server
```

- 웹: `http://127.0.0.1:8080`. 아직 SSO가 없으므로 외부에 공개하지 않는다. 원격에서는 `ssh -L 8080:127.0.0.1:8080 사용자@서버`로 접속한다. 같은 브라우저 프로필의 탭은 대화를 공유한다.
- Electron: `https://서버주소:8443`(mTLS). 원격 접속을 받으려면 `server.host`를 서버의 사내망 주소로 지정한다.
- 자금일보: `maru.storages.finance`와 서버의 Finance 공유 폴더가 같은 저장소를 가리켜야 한다. [워크플로 상세](docs/DAILY_CASH_DURABLE_WORKFLOW.md)

## Electron 사용자 추가

**관리자**가 기존 MARU 키를 사용자별 `.ketchup` 파일에 넣어 발급한다. 이 명령은 새 MARU 키를 만들거나 키 목록을 자동 조회하지 않는다. 아래는 macOS zsh에서 `hong`에게 재무 권한을 주는 예시다.

```zsh
(
  read -rs 'KETCHUPE_ISSUE_MARU_KEY?kc-finance MARU 키: '; echo
  read -rs 'KETCHUPE_ISSUE_PASSWORD?파일 비밀번호(12자 이상): '; echo
  export KETCHUPE_ISSUE_MARU_KEY KETCHUPE_ISSUE_PASSWORD
  npm run client:issue -- hong finance
)
```

1. 관리자는 `~/.ketchupe-pki/hong.ketchup`과 비밀번호를 서로 다른 경로로 전달한다. 검색만 허용하려면 `finance` 대신 `desktop`을 사용한다.
2. **사용자**는 설치형 앱에서 파일을 열고 서버 주소와 비밀번호를 입력한다. 파일과 비밀번호를 모두 가진 사람은 다른 기기에서도 접속할 수 있다.
3. 관리자는 `npm run client:list`로 등록을 확인하고 `npm run client:revoke -- hong`으로 접속을 해제한다. MARU 키가 유출됐다면 MARU에서도 별도로 폐기한다.

발급 PC와 서버가 다르면 서버에 `server.key`, `server.crt`, `ca.crt`, `members.json`을 배포하고 발급·폐기할 때마다 `members.json`을 갱신한다. `ca.key`는 발급 PC에만 보관한다. 기본 경로는 `~/.ketchupe-pki`이며 `KETCHUPE_PKI_DIR`로 변경할 수 있다. 기존 v1 파일은 폐기 후 재발급한다.

## 개발 및 검증

React 19 · Vite 6 · TypeScript · Electron 39 · `@earendil-works/pi-durable`

```bash
npm run dev             # Electron 로컬 개발 (그룹웨어 결재 포함)
npm run dev:web         # 웹 개발 http://127.0.0.1:5173
npm run typecheck:electron
npm test -- --run
npm run build           # Electron 앱 빌드
npm run build:electron  # 설치 파일 패키징
```

개발용 Electron에서 원격 서버를 사용하려면 `KETCHUPE_CLIENT_CONFIG`와 `KETCHUPE_SERVER_URL`을 함께 설정한다. 대화와 대기 작업은 메모리에만 저장되며 서버 재시작 또는 마지막 Electron 스트림 종료 시 사라진다.

## License

MIT
