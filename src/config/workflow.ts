// Keep the renderer and Electron in sync during the Clef model change.
export const CLEF_ENABLED = false;

export const SWITCH_WORKFLOW_HINT = CLEF_ENABLED
  ? "다른 작업으로 바꾸려면 입력창 위의 **작업 변경**을 눌러 주세요."
  : "다른 작업은 **새 질문**에서 시작해 주세요. 이 대화로 돌아오면 현재 작업을 이어갈 수 있습니다.";
