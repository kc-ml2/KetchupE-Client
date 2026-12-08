# Workbook edit mode

## Design and contract

`editWorkbook.ts` patches XLSX XML, not an ExcelJS save round trip. `applyEdits(bytes, edits)` returns bytes, normalized applied edits, and a preservation check, or throws without publishing a file. Only one input workbook is supported. `edit` plans contain `sheet`, `reason`, and an array of `{cell,value}`; values are finite numbers, strings, booleans, or `{formula:"=..."}`. Addresses are case-insensitive single A1 cells within Excel bounds.

Workbook relationships resolve sheet names to XML paths. Existing cell attributes/styles remain, while only value/formula/inline-string children and the value type change. New cells/rows are ordered; changed worksheets are serialized as complete namespace-aware DOM documents, while untouched ZIP entry contents remain intact. Strings use inline strings with whitespace preservation. Formulas omit caches; calcPr retains its attributes and gains fullCalcOnLoad. Editing a shared-formula member first expands its whole group to equivalent ordinary formulas, preserving dependent caches. Merged cells and array/data-table formula ranges are rejected; formatting, ranges and charts are not editable.

Independent ExcelJS loads compare every non-target cell value and resolved formula, including cached results and invalid-Date guards. Any collateral difference rejects the step. This is not a recalculation or business-correctness guarantee; unsupported XML/ExcelJS constructs fail closed. Sheet elements are located by namespace rather than textual tag spelling. Existing worksheet dimension metadata is retained; ExcelJS reads inserted cells independently of that metadata.

Limits: 200 edits per step, 12 cumulative steps, existing 5MB file limit and 24-turn budget. These bound repeated XML parsing/comparison and checkpoint growth; a conservative 800KB edit-state guard complements the existing 850KB checkpoint cap. Checkpoints retain ordered applied edit lists, never workbook bytes. Replay re-applies each step to the original fingerprint-matched source. `inspect` remains original-only; edit replies report applied cells and preservation status.

`finish` publishes the report as primary when execute/chart analysis exists, with `<input>-수정.xlsx` appended to additional files. Edit-only runs publish only the modified XLSX (no empty report or additionalFiles), regardless of selected report format. Their summary counts unique targets, lists up to ten cells, and includes “고치지 않은 셀 보존 검사 통과”. No-edit behavior is unchanged.

## Preservation gate (local arm64 diagnostic, not benchmark scores)

Official `evaluation/run.sh`, workers=4, Python 3.14 uv eval environment, pinned local image sha256:abcfc29cdf6b97b7cb0382ff3f909da3d5c7e84146212d062c9997f9fb3dc0c8. Inputs and goldens were copied into /tmp; evaluator/recalc scripts were read from the bench checkout and all outputs/caches/results went to /tmp/ssb-edit-gate. No model or harness run. Scripts `/tmp/ssb-edit-gate.cjs` and `/tmp/ssb-edit-gate/run-full.sh` reproduce generation/grading. A is JSZip unpack/repack with zero edits; B is ExcelJS load/writeBuffer with zero edits. Sample: sort IDs and select i*floor(n/10), i=0..9 in each category.

A scored 1.0 for all 30 sampled tasks. B lost preservation for Debugging 01_01 (0.9884), so A was expanded to all 247 tasks and selected as default. **A is not 1.0 universally under the official grader**: Debugging 01_02=0.9901, 06_02=0.9978, 07_02=0.9815; 244/247 scored 1.0. Debugging aggregate 0.9997; Financial_Model and Template aggregate 1.0. Independently verified all uncompressed ZIP entries are byte-identical to inputs for all 247 A outputs. Thus these three lower scores cannot be serialization loss; the evaluator compares unchanged-formula results against golden values after recalculation (e.g. Ex 1 - LBO!R18, Cover!G10, Football Field!E5), where upstream task changes can affect results. Do not claim a clean 247/247 grading gate or hide these discrepancies; isolated recalculation/control analysis remains follow-up. Scores below are the official rounded/thresholded regression_accuracy, not a raw bit-preservation ratio.

### Stratified sample

| Category | ID | A regression | B regression |
|---|---|---:|---:|
| Debugging | 01_01 | 1.0 | 0.9884 |
| Debugging | 01_10 | 1.0 | 1.0 |
| Debugging | 02_09 | 1.0 | 1.0 |
| Debugging | 03_08 | 1.0 | 1.0 |
| Debugging | 04_07 | 1.0 | 1.0 |
| Debugging | 05_06 | 1.0 | 1.0 |
| Debugging | 06_05 | 1.0 | 1.0 |
| Debugging | 07_05 | 1.0 | 1.0 |
| Debugging | 08_04 | 1.0 | 1.0 |
| Debugging | 09_03 | 1.0 | 1.0 |
| Financial_Model | 01_01 | 1.0 | 1.0 |
| Financial_Model | 03_03 | 1.0 | 1.0 |
| Financial_Model | 04_04 | 1.0 | 1.0 |
| Financial_Model | 06_01 | 1.0 | 1.0 |
| Financial_Model | 07_04 | 1.0 | 1.0 |
| Financial_Model | 09_03 | 1.0 | 1.0 |
| Financial_Model | 10_05 | 1.0 | 1.0 |
| Financial_Model | 14_02 | 1.0 | 1.0 |
| Financial_Model | 15_03 | 1.0 | 1.0 |
| Financial_Model | 17_04 | 1.0 | 1.0 |
| Template | 01_01 | 1.0 | 1.0 |
| Template | 01_09 | 1.0 | 1.0 |
| Template | 03_02 | 1.0 | 1.0 |
| Template | 06_02 | 1.0 | 1.0 |
| Template | 06_15 | 1.0 | 1.0 |
| Template | 07_02 | 1.0 | 1.0 |
| Template | 10_02 | 1.0 | 1.0 |
| Template | 13_05 | 1.0 | 1.0 |
| Template | 14_05 | 1.0 | 1.0 |
| Template | 16_02 | 1.0 | 1.0 |

### Full A gate

| Category | ID | A regression |
|---|---|---:|
| Debugging | 01_01 | 1.0 |
| Debugging | 01_02 | 0.9901 |
| Debugging | 01_03 | 1.0 |
| Debugging | 01_04 | 1.0 |
| Debugging | 01_05 | 1.0 |
| Debugging | 01_06 | 1.0 |
| Debugging | 01_07 | 1.0 |
| Debugging | 01_08 | 1.0 |
| Debugging | 01_09 | 1.0 |
| Debugging | 01_10 | 1.0 |
| Debugging | 02_01 | 1.0 |
| Debugging | 02_02 | 1.0 |
| Debugging | 02_03 | 1.0 |
| Debugging | 02_04 | 1.0 |
| Debugging | 02_05 | 1.0 |
| Debugging | 02_06 | 1.0 |
| Debugging | 02_07 | 1.0 |
| Debugging | 02_08 | 1.0 |
| Debugging | 02_09 | 1.0 |
| Debugging | 02_10 | 1.0 |
| Debugging | 03_01 | 1.0 |
| Debugging | 03_02 | 1.0 |
| Debugging | 03_03 | 1.0 |
| Debugging | 03_04 | 1.0 |
| Debugging | 03_05 | 1.0 |
| Debugging | 03_06 | 1.0 |
| Debugging | 03_07 | 1.0 |
| Debugging | 03_08 | 1.0 |
| Debugging | 03_09 | 1.0 |
| Debugging | 03_10 | 1.0 |
| Debugging | 04_01 | 1.0 |
| Debugging | 04_02 | 1.0 |
| Debugging | 04_03 | 1.0 |
| Debugging | 04_04 | 1.0 |
| Debugging | 04_05 | 1.0 |
| Debugging | 04_06 | 1.0 |
| Debugging | 04_07 | 1.0 |
| Debugging | 04_08 | 1.0 |
| Debugging | 04_09 | 1.0 |
| Debugging | 04_10 | 1.0 |
| Debugging | 05_01 | 1.0 |
| Debugging | 05_02 | 1.0 |
| Debugging | 05_03 | 1.0 |
| Debugging | 05_04 | 1.0 |
| Debugging | 05_05 | 1.0 |
| Debugging | 05_06 | 1.0 |
| Debugging | 05_07 | 1.0 |
| Debugging | 05_08 | 1.0 |
| Debugging | 05_09 | 1.0 |
| Debugging | 05_10 | 1.0 |
| Debugging | 06_01 | 1.0 |
| Debugging | 06_02 | 0.9978 |
| Debugging | 06_03 | 1.0 |
| Debugging | 06_04 | 1.0 |
| Debugging | 06_05 | 1.0 |
| Debugging | 06_06 | 1.0 |
| Debugging | 06_08 | 1.0 |
| Debugging | 06_09 | 1.0 |
| Debugging | 06_10 | 1.0 |
| Debugging | 07_01 | 1.0 |
| Debugging | 07_02 | 0.9815 |
| Debugging | 07_03 | 1.0 |
| Debugging | 07_04 | 1.0 |
| Debugging | 07_05 | 1.0 |
| Debugging | 07_06 | 1.0 |
| Debugging | 07_07 | 1.0 |
| Debugging | 07_08 | 1.0 |
| Debugging | 07_09 | 1.0 |
| Debugging | 07_10 | 1.0 |
| Debugging | 08_01 | 1.0 |
| Debugging | 08_02 | 1.0 |
| Debugging | 08_03 | 1.0 |
| Debugging | 08_04 | 1.0 |
| Debugging | 08_05 | 1.0 |
| Debugging | 08_06 | 1.0 |
| Debugging | 08_07 | 1.0 |
| Debugging | 08_08 | 1.0 |
| Debugging | 08_09 | 1.0 |
| Debugging | 08_10 | 1.0 |
| Debugging | 09_01 | 1.0 |
| Debugging | 09_02 | 1.0 |
| Debugging | 09_03 | 1.0 |
| Debugging | 09_04 | 1.0 |
| Debugging | 09_05 | 1.0 |
| Debugging | 09_06 | 1.0 |
| Debugging | 09_07 | 1.0 |
| Debugging | 09_08 | 1.0 |
| Debugging | 09_09 | 1.0 |
| Debugging | 09_10 | 1.0 |
| Debugging | 10_01 | 1.0 |
| Debugging | 10_02 | 1.0 |
| Debugging | 10_03 | 1.0 |
| Debugging | 10_04 | 1.0 |
| Debugging | 10_05 | 1.0 |
| Debugging | 10_06 | 1.0 |
| Debugging | 10_07 | 1.0 |
| Debugging | 10_08 | 1.0 |
| Debugging | 10_09 | 1.0 |
| Debugging | 10_10 | 1.0 |
| Financial_Model | 01_01 | 1.0 |
| Financial_Model | 01_03 | 1.0 |
| Financial_Model | 01_04 | 1.0 |
| Financial_Model | 02_02 | 1.0 |
| Financial_Model | 02_03 | 1.0 |
| Financial_Model | 03_01 | 1.0 |
| Financial_Model | 03_03 | 1.0 |
| Financial_Model | 03_04 | 1.0 |
| Financial_Model | 03_05 | 1.0 |
| Financial_Model | 04_01 | 1.0 |
| Financial_Model | 04_02 | 1.0 |
| Financial_Model | 04_03 | 1.0 |
| Financial_Model | 04_04 | 1.0 |
| Financial_Model | 05_01 | 1.0 |
| Financial_Model | 05_02 | 1.0 |
| Financial_Model | 05_03 | 1.0 |
| Financial_Model | 05_04 | 1.0 |
| Financial_Model | 05_05 | 1.0 |
| Financial_Model | 06_01 | 1.0 |
| Financial_Model | 06_02 | 1.0 |
| Financial_Model | 06_03 | 1.0 |
| Financial_Model | 06_04 | 1.0 |
| Financial_Model | 07_01 | 1.0 |
| Financial_Model | 07_03 | 1.0 |
| Financial_Model | 07_04 | 1.0 |
| Financial_Model | 07_05 | 1.0 |
| Financial_Model | 08_01 | 1.0 |
| Financial_Model | 08_02 | 1.0 |
| Financial_Model | 08_05 | 1.0 |
| Financial_Model | 09_01 | 1.0 |
| Financial_Model | 09_03 | 1.0 |
| Financial_Model | 09_04 | 1.0 |
| Financial_Model | 09_05 | 1.0 |
| Financial_Model | 10_01 | 1.0 |
| Financial_Model | 10_02 | 1.0 |
| Financial_Model | 10_04 | 1.0 |
| Financial_Model | 10_05 | 1.0 |
| Financial_Model | 11_05 | 1.0 |
| Financial_Model | 12_02 | 1.0 |
| Financial_Model | 12_05 | 1.0 |
| Financial_Model | 13_05 | 1.0 |
| Financial_Model | 14_01 | 1.0 |
| Financial_Model | 14_02 | 1.0 |
| Financial_Model | 14_03 | 1.0 |
| Financial_Model | 14_04 | 1.0 |
| Financial_Model | 14_05 | 1.0 |
| Financial_Model | 15_01 | 1.0 |
| Financial_Model | 15_02 | 1.0 |
| Financial_Model | 15_03 | 1.0 |
| Financial_Model | 15_04 | 1.0 |
| Financial_Model | 15_05 | 1.0 |
| Financial_Model | 16_01 | 1.0 |
| Financial_Model | 16_02 | 1.0 |
| Financial_Model | 16_05 | 1.0 |
| Financial_Model | 17_04 | 1.0 |
| Financial_Model | 17_05 | 1.0 |
| Financial_Model | 18_01 | 1.0 |
| Financial_Model | 18_02 | 1.0 |
| Financial_Model | 18_03 | 1.0 |
| Financial_Model | 18_04 | 1.0 |
| Financial_Model | 18_05 | 1.0 |
| Financial_Model | 19_01 | 1.0 |
| Financial_Model | 19_04 | 1.0 |
| Financial_Model | 19_05 | 1.0 |
| Financial_Model | 20_01 | 1.0 |
| Financial_Model | 20_04 | 1.0 |
| Financial_Model | 20_05 | 1.0 |
| Template | 01_01 | 1.0 |
| Template | 01_02 | 1.0 |
| Template | 01_03 | 1.0 |
| Template | 01_04 | 1.0 |
| Template | 01_05 | 1.0 |
| Template | 01_06 | 1.0 |
| Template | 01_07 | 1.0 |
| Template | 01_08 | 1.0 |
| Template | 01_09 | 1.0 |
| Template | 02_01 | 1.0 |
| Template | 02_02 | 1.0 |
| Template | 02_03 | 1.0 |
| Template | 02_04 | 1.0 |
| Template | 02_05 | 1.0 |
| Template | 02_06 | 1.0 |
| Template | 03_01 | 1.0 |
| Template | 03_02 | 1.0 |
| Template | 03_03 | 1.0 |
| Template | 03_04 | 1.0 |
| Template | 04_03 | 1.0 |
| Template | 04_04 | 1.0 |
| Template | 05_01 | 1.0 |
| Template | 05_02 | 1.0 |
| Template | 06_01 | 1.0 |
| Template | 06_02 | 1.0 |
| Template | 06_03 | 1.0 |
| Template | 06_05 | 1.0 |
| Template | 06_06 | 1.0 |
| Template | 06_08 | 1.0 |
| Template | 06_11 | 1.0 |
| Template | 06_12 | 1.0 |
| Template | 06_14 | 1.0 |
| Template | 06_15 | 1.0 |
| Template | 06_19 | 1.0 |
| Template | 06_20 | 1.0 |
| Template | 06_21 | 1.0 |
| Template | 06_22 | 1.0 |
| Template | 06_23 | 1.0 |
| Template | 06_24 | 1.0 |
| Template | 06_25 | 1.0 |
| Template | 07_02 | 1.0 |
| Template | 07_03 | 1.0 |
| Template | 08_01 | 1.0 |
| Template | 08_02 | 1.0 |
| Template | 08_03 | 1.0 |
| Template | 09_01 | 1.0 |
| Template | 09_02 | 1.0 |
| Template | 09_03 | 1.0 |
| Template | 10_02 | 1.0 |
| Template | 11_02 | 1.0 |
| Template | 11_03 | 1.0 |
| Template | 11_04 | 1.0 |
| Template | 13_01 | 1.0 |
| Template | 13_02 | 1.0 |
| Template | 13_03 | 1.0 |
| Template | 13_04 | 1.0 |
| Template | 13_05 | 1.0 |
| Template | 13_06 | 1.0 |
| Template | 13_07 | 1.0 |
| Template | 13_08 | 1.0 |
| Template | 14_01 | 1.0 |
| Template | 14_02 | 1.0 |
| Template | 14_03 | 1.0 |
| Template | 14_04 | 1.0 |
| Template | 14_05 | 1.0 |
| Template | 14_06 | 1.0 |
| Template | 14_07 | 1.0 |
| Template | 14_09 | 1.0 |
| Template | 15_01 | 1.0 |
| Template | 15_02 | 1.0 |
| Template | 15_03 | 1.0 |
| Template | 16_01 | 1.0 |
| Template | 16_02 | 1.0 |
| Template | 16_03 | 1.0 |
| Template | 16_05 | 1.0 |
| Template | 16_06 | 1.0 |
| Template | 16_07 | 1.0 |
| Template | 16_09 | 1.0 |
| Template | 16_10 | 1.0 |
| Template | 16_11 | 1.0 |
| Template | 16_12 | 1.0 |

## Validation

`npm run test:electron`: 61 suites passed, 3 skipped; 617 tests passed, 6 skipped (including 11 new edit tests). `npm run typecheck:electron` and eslint on all five changed TypeScript files passed. Local Electron installation lacked path.txt; restored its standard executable pointer in ignored node_modules after running its installer. No lockfile change was staged.

## Follow-up

Range/bulk entry, edited-input inspection, full LibreOffice recalculation validation, array/data-table editing semantics, and GUI review remain separate work. Improve CONTRACT/runtime repair guidance next. The bench driver now selects an additional file ending in `-수정.xlsx` before falling back to completed.file and records output.source/name.

## P4-2 worker isolation and workflow validation

The utility process accepts `{kind:"edit", bytes, edits}` and returns `{bytes, applied, check}`; errors retain ExcelError codes or CONTRACT. Runtime jobs and per-submission sessions provide optional `ExcelJobs.edit`. Tool application, cumulative replay, and final publication use it when present; Node adapters and old tests fall back to applyEdits. Abort/timeout kills the worker. Inspection/analyze remain caller-deadline bounded; export and edit use the existing 60-second workerMs timeout (previously export only). No evidence from these small fixtures justifies increasing it; large-workbook latency remains unmeasured. Trace schema now accepts phase `edit`, emitted once per applied model edit step, not replay. UI types do not duplicate this enum.

### Real model, real BusinessFlow, no GUI

Executed two submissions once each with `gpt-6.1-terra`, `createLiteLLMClient({thinking:"model"})`, in-memory SQLite and real Excel tool/Node jobs. No retries, three total model calls; no bench runs or Docker builds. Credentials were read directly from the bench .env and never copied or printed. Temporary script: `/tmp/p42-workflow.mjs`; output/response evidence: `/tmp/p42-workflow-So0dPF/results.json`. These local temporary artifacts are not committed. SSF used a narrowly scoped resolve hook; PDF throws, PNG absent. BusinessFlow validated and persisted each output. Both inputs were the same small 매출 sheet with D4 formula `SUM(D10:D9)` and cached result zero.

| Request | Status / primary file | Size | Checks | Summary | Edit steps | Time | Model calls |
|---|---|---:|---|---|---:|---:|---:|
| 시트 내용을 표로 정리해 HTML 보고서로 만들어줘 | completed / 매출 시트 내용.html | 3,084 B | 결과 형식·원본 행 범위·누락 검사 passed | Three source rows retained; original sum cache 0 versus item sum 500 explained | 0 | 8,675 ms | 1 |
| D열 합계 수식이 틀렸으니 고쳐줘 | completed / 매출-수정.xlsx | 6,583 B | 고치지 않은 셀 보존 passed | 1셀 수정 · 고치지 않은 셀 보존 검사 통과; 매출!D4 | 1 | 4,795 ms | 2 |

Report response was execute with summary; it preserved the original values and did not edit. Modification response was edit then finish; independently reopened output D4 was `SUM(D2:D3)` with no cached result, A2 remained A and D3 remained 300. Recalculation is still Excel's responsibility. No observed blocking prompt defect or prompt tuning based on these runs. Before the runs, the documented primary-file rule in SYSTEM was aligned with P4-2 and explicitly excludes report-only requests from edit. The model's report summary included a numeric comparison before execution despite the existing advice not to do that; it was correct for this fixture but should not be taken as a correctness guarantee.

Validation: product test:electron 61 passed / 3 skipped suites, 620 passed / 6 skipped tests; typecheck:electron and eslint on all changed TypeScript files passed. Bench Node 22.19.0 typecheck passed; npm test 21/21 passed. Tests cover IPC serialization/results, edit/export timeout, fallback edit-only replay, optional worker application/final replay, report-primary ordering, and bench attachment selection with workbook cell verification. package-lock.json was not staged.

### 수동 GUI 확인 체크리스트

- [ ] 앱에서 보고서 요청 1회: HTML 보고서가 주 파일인지 확인.
- [ ] 수정 요청 1회: 수정본만 있고 빈 보고서가 없는지, 셀 목록·보존 검사가 보이는지 확인.
- [ ] 수정본 다운로드·Excel 열기: 원본 유지, 수식 재계산·표시 확인.
- [ ] 후속 수정 요청 1회("D12도 고쳐줘"): 이전 편집 재생 및 추가 수정 확인.
- [ ] 두 파일 첨부 후 수정 요청: 입력 파일 하나만 지원한다는 오류 안내 확인.
- [ ] 큰 워크북 편집 중 UI 반응·취소 및 60초 타임아웃 안내 확인.

## P4-3 XML patch smoke (247 real SSB2 inputs)

Replaced regex fragment parsing with whole-document DOM cell/row editing and workbook calcPr updates. LibreOffice self-closing cells no longer consume adjacent rows. debugging-01-01, Ex 1 - LBO!A1=1 passes (3,846 non-target cells compared). Styles, shared-formula expansion, merged/array/data-table refusal, DOCTYPE refusal and untouched ZIP entry contents retain their contracts.

Read-only input transfer: one tar from ml2-gamma, 247 files in /tmp/ssb2-inputs; no dataset committed. Script /tmp/p43-smoke.mjs and results /tmp/p43-smoke.json remain temporary. Each attempt starts from original bytes, applies one edit, runs independent preservation checking, then reopens with ExcelJS. Numeric target: first non-merged empty cell on first sheet. Formula target (=1+1): first populated cell of another populated sheet, falling back to the same sheet for 68 inputs without another populated sheet; those 68 do not establish cross-sheet coverage. No model calls or recalculation.

| Attempt (247 each) | Success | Expected merged rejection | LIMIT (>5MB) | Other failures |
|---|---:|---:|---:|---:|
| Blank cell numeric edit | 237 | 0 | 10 | 0 |
| Existing cell formula edit | 223 | 14 | 10 | 0 |
| Total (494 attempts) | 460 | 14 | 20 | 0 |

Per workbook: 223 pass both edits; 14 pass numeric and correctly refuse merged formula targets; 10 exceed the existing size contract on both attempts. No XML errors, array/data-table rejections or preservation failures remain. Initial smoke exposed 33 false preservation failures even for identical bytes: formula results can contain Invalid Date, which deep equality treats as unequal. Cached formula dates now use the existing ordinary-value date normalization, with a regression test. Formula/value comparisons are otherwise unchanged; size limits and merged-cell policy are unchanged.

Validation: 623 tests passed / 6 skipped, 61 suites passed / 3 skipped; typecheck:electron and eslint on both changed TypeScript files passed. Three regression tests added: dense self-closing LibreOffice-style rows with replacement/insertion, invalid formula-date caches, and DOCTYPE refusal.

| Input | Attempt | Target | Non-success reason |
|---|---|---|---|
| debugging-01-01 | formula | Ex 2 - Valuation Bridge!B2 | Expected merged rejection |
| debugging-01-02 | formula | Ex 2 - Valuation Bridge!B2 | Expected merged rejection |
| debugging-01-03 | formula | Ex 2 - Valuation Bridge!B2 | Expected merged rejection |
| debugging-01-04 | formula | Ex 2 - Valuation Bridge!B2 | Expected merged rejection |
| debugging-01-05 | formula | Ex 2 - Valuation Bridge!B2 | Expected merged rejection |
| debugging-01-06 | formula | Ex 2 - Valuation Bridge!B2 | Expected merged rejection |
| debugging-01-07 | formula | Ex 2 - Valuation Bridge!B2 | Expected merged rejection |
| debugging-01-08 | formula | Ex 2 - Valuation Bridge!B2 | Expected merged rejection |
| debugging-01-09 | formula | Ex 2 - Valuation Bridge!B2 | Expected merged rejection |
| debugging-01-10 | formula | Ex 2 - Valuation Bridge!B2 | Expected merged rejection |
| debugging-10-01 | blank | ANALYSIS -->!A1 | LIMIT: input exceeds 5MB |
| debugging-10-01 | formula | Model!B2 | LIMIT: input exceeds 5MB |
| debugging-10-02 | blank | ANALYSIS -->!A1 | LIMIT: input exceeds 5MB |
| debugging-10-02 | formula | Model!B2 | LIMIT: input exceeds 5MB |
| debugging-10-03 | blank | ANALYSIS -->!A1 | LIMIT: input exceeds 5MB |
| debugging-10-03 | formula | Model!B2 | LIMIT: input exceeds 5MB |
| debugging-10-04 | blank | ANALYSIS -->!A1 | LIMIT: input exceeds 5MB |
| debugging-10-04 | formula | Model!B2 | LIMIT: input exceeds 5MB |
| debugging-10-05 | blank | ANALYSIS -->!A1 | LIMIT: input exceeds 5MB |
| debugging-10-05 | formula | Model!B2 | LIMIT: input exceeds 5MB |
| debugging-10-06 | blank | ANALYSIS -->!A1 | LIMIT: input exceeds 5MB |
| debugging-10-06 | formula | Model!B2 | LIMIT: input exceeds 5MB |
| debugging-10-07 | blank | ANALYSIS -->!A1 | LIMIT: input exceeds 5MB |
| debugging-10-07 | formula | Model!B2 | LIMIT: input exceeds 5MB |
| debugging-10-08 | blank | ANALYSIS -->!A1 | LIMIT: input exceeds 5MB |
| debugging-10-08 | formula | Model!B2 | LIMIT: input exceeds 5MB |
| debugging-10-09 | blank | ANALYSIS -->!A1 | LIMIT: input exceeds 5MB |
| debugging-10-09 | formula | Model!B2 | LIMIT: input exceeds 5MB |
| debugging-10-10 | blank | ANALYSIS -->!A1 | LIMIT: input exceeds 5MB |
| debugging-10-10 | formula | Model!B2 | LIMIT: input exceeds 5MB |
| financial-model-04-01 | formula | Final Output!G5 | Expected merged rejection |
| financial-model-04-02 | formula | Final Output!G5 | Expected merged rejection |
| financial-model-04-03 | formula | Final Output!G5 | Expected merged rejection |
| financial-model-04-04 | formula | Final Output!G5 | Expected merged rejection |
