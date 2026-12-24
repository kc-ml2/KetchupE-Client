# Daily Cash synthetic golden fixture

실제 계정·거래·금액이 아닌 합성 데이터다.

- `legacy-audit.json`: legacy commit `137e06123629984bc1b16c90ae697c63bd5e17ad`의 `dailyCashTool.execute()`를 `fixtureBooks()`로 실행하고, 최종 review를 확인한 뒤 얻은 completed `externalData`다. 환율과 네이티브 이미지 출력만 mock했다.
- `caper-response.json`: 같은 legacy KC workbook의 두 계좌와 동일한 상태를 표현하는 Caper 응답이다. 실제 Caper를 호출해 얻은 응답이 아니다.
- `previous-report.xlsx`, `weekly-plan.xlsx`: 같은 `fixtureBooks()`에서 생성한 합성 workbook이다. production ExcelJS 추출·분석에 사용한다.

실행:

```bash
npm run parity:daily-cash
npm run check:daily-cash-production
npm run test -- --run electron/workflows/daily-cash/runner.integration.test.ts
```

기본 출력은 Git에서 제외된 `private/results/daily-cash-parity.json`이다. `--audit`, `--caper`, `--output`으로 명시적 파일을 교체할 수 있다. private 자료를 사용해도 계정·금액·원천 응답을 콘솔에 출력하지 않는다.
