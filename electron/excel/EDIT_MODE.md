# Workbook edit mode

## Design and contract

`editWorkbook.ts` patches XLSX XML, not an ExcelJS save round trip. `applyEdits(bytes, edits)` returns bytes, normalized applied edits, and a preservation check, or throws without publishing a file. Only one input workbook is supported. `edit` plans contain `sheet`, `reason`, and an array of `{cell,value}`; values are finite numbers, strings, booleans, or `{formula:"=..."}`. Addresses are case-insensitive single A1 cells within Excel bounds.

Workbook relationships resolve sheet names to XML paths. Existing cell attributes/styles remain, while only value/formula/inline-string children and the value type change. New cells/rows are ordered; untouched XML fragments and ZIP entry contents remain intact. Strings use inline strings with whitespace preservation. Formulas omit caches; calcPr retains its attributes and gains fullCalcOnLoad. Editing a shared-formula member first expands its whole group to equivalent ordinary formulas, preserving dependent caches. Merged cells and array/data-table formula ranges are rejected; formatting, ranges and charts are not editable.

Independent ExcelJS loads compare every non-target cell value and resolved formula, including cached results and invalid-Date guards. Any collateral difference rejects the step. This is not a recalculation or business-correctness guarantee; unsupported XML/ExcelJS constructs fail closed. Namespace-prefixed sheetData/cell elements are not supported yet. Existing worksheet dimension metadata is retained; ExcelJS reads inserted cells independently of that metadata.

Limits: 200 edits per step, 12 cumulative steps, existing 5MB file limit and 24-turn budget. These bound repeated XML parsing/comparison and checkpoint growth; a conservative 800KB edit-state guard complements the existing 850KB checkpoint cap. Checkpoints retain ordered applied edit lists, never workbook bytes. Replay re-applies each step to the original fingerprint-matched source. `inspect` remains original-only; edit replies report applied cells and preservation status.

`finish` publishes `<input>-수정.xlsx` as the primary file and requested-format reports as additional files. XLSX is automatically added even for PDF-only requests: asking another format question would prevent delivery of the actual edited workbook. Summary counts unique targets and checks include “고치지 않은 셀 보존”. No-edit behavior is unchanged. Product review should confirm this automatic extra download, primary-file naming, original-only inspection wording, and report presentation for edit-only requests.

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

Range/bulk entry, a worker-isolated edit API with cancellation, edited-input inspection, full LibreOffice recalculation validation, array/data-table editing semantics, and UI copy review remain separate work. Improve CONTRACT/runtime repair guidance and edit-only report/revision UX next. No bench code change is needed: its existing completed.file.bytes submission path consumes the modified workbook.
