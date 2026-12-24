// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MovementEditor } from "./MovementEditor";

afterEach(cleanup);

it("only removes suggested payments on request and supports undo", () => {
  const change = vi.fn();
  const value = JSON.stringify(["경비", "연관리비"].map(description => ({ description, direction: "out", amount: "100", party: "" })));
  render(<MovementEditor label="실적" value={value} initialValue={value} disabled={false} onChange={change}
    reschedule={{ from: "2026-11-20", to: "2026-11-23", indices: [1] }} />);
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("11/20 실적에서만 1건 제외"));
  expect(JSON.parse(change.mock.lastCall![0])).toEqual([JSON.parse(value)[0]]);
  fireEvent.click(screen.getByText("직전 변경 되돌리기"));
  expect(change.mock.lastCall![0]).toBe(value);
});

it("shows a payout gap alongside missing income without guessing the paying account", () => {
  const value = JSON.stringify([{ direction: "out", amount: "2000", description: "지급", party: "" }]);
  render(<MovementEditor label="실적" value={value} initialValue={value} disabled={false} onChange={vi.fn()}
    options={[{ label: "보통", value: "H10" }, { label: "자동", value: "H11" }]}
    residuals={[{ account: "H10", direction: "in", amount: "100" }]}
    flowChecks={[{ direction: "out", targets: [{ account: "H10", amount: "1500" }, { account: "H11", amount: "2500" }] }]} />);
  expect(screen.getByText("지급 · 2,000원 부족")).toBeTruthy();
  expect(screen.getByDisplayValue("100")).toBeTruthy();
  expect(screen.queryByText("500원 초과")).toBeNull();
  fireEvent.change(screen.getByLabelText(/1행 계좌/), { target: { value: "H10" } });
  expect(screen.getByText("500원 초과")).toBeTruthy();
  expect(screen.getByText("2,500원 부족")).toBeTruthy();
});
const setup = () => {
  const change = vi.fn();
  render(<MovementEditor label="실적" value="[]" disabled={false} onChange={change}
    residuals={[{ account: "H10", direction: "in", amount: "440000" }]} />);
  return change;
};

it("keeps the residual out of the draft and recalculates the split remainder", () => {
  const change = setup();
  expect(screen.getByDisplayValue("440,000")).toBeTruthy();
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("여러 건으로 나누기"));
  fireEvent.change(screen.getAllByPlaceholderText("금액")[0], { target: { value: "40000" } });
  expect(screen.getByDisplayValue("400,000")).toBeTruthy();
  expect(JSON.parse(change.mock.lastCall![0])).toHaveLength(1);
  fireEvent.change(screen.getAllByPlaceholderText("적요 입력")[1], { target: { value: "두 번째" } });
  expect(JSON.parse(change.mock.lastCall![0])[1]).toMatchObject({ amount: "400000", direction: "in", account: "H10" });
});

it("pastes Excel rows without overwriting an existing entry", () => {
  const change = setup();
  const input = screen.getByPlaceholderText("적요 입력");
  fireEvent.change(input, { target: { value: "원래 거래" } });
  fireEvent.paste(input, { clipboardData: { getData: () => "첫째\t\t40,000\n둘째\t회사\t400,000" } });
  expect(JSON.parse(change.mock.lastCall![0]).map((r: { description: string }) => r.description)).toEqual(["원래 거래", "첫째", "둘째"]);
  fireEvent.click(screen.getByText("직전 변경 되돌리기"));
  expect(JSON.parse(change.mock.lastCall![0])).toHaveLength(1);
});
