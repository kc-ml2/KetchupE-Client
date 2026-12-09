import type { ServiceKeys } from "../auth/broker.ts";
import { ActivationError } from "../auth/activationError.ts";
import { serviceConfig, type ModelConfig } from "./serviceConfig.ts";
import { resolveModelRoles } from "./modelService.ts";
import { listModels } from "./openAiCompatible.ts";

/** Check exact fixed model IDs before creating workers, databases or session IPC. */
export async function validateAccountModels(keys: ServiceKeys, config: ModelConfig = serviceConfig): Promise<void> {
  const roles = resolveModelRoles(keys, config);
  const listings = new Map<string, Promise<string[]>>();
  const missing: string[] = [];
  for (const [name, role] of Object.entries(roles)) {
    const key = `${role.baseUrl}\u0000${role.apiKey}`;
    let available = listings.get(key);
    if (!available) {
      available = listModels(role.baseUrl, role.apiKey).catch(() => {
        throw new ActivationError(`${name} 모델 목록을 확인하지 못했습니다. 네트워크·주소·API key와 모델 접근 권한을 확인한 뒤 다시 시도해 주세요.`);
      });
      listings.set(key, available);
    }
    if (!(await available).includes(role.model)) missing.push(`${name}.model=${role.model}`);
  }
  if (missing.length) {
    throw new ActivationError(`services.config.yaml의 고정 모델이 설정한 서버 모델 목록에 없습니다: ${missing.join(", ")}. 대소문자를 포함한 모델명을 확인하고 앱을 다시 시작하세요. 배포 앱은 재빌드가 필요합니다.`);
  }
}
