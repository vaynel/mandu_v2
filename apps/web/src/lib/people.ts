import type { Kind } from './api.js';
import { useI18n } from './i18n.js';

/** 아바타의 모양. 사람은 원, AI 팀원은 둥근 사각형이다. */
export function shapeOf(kind: Kind | null | undefined): 'person' | 'ai' {
  return kind === 'agent' ? 'ai' : 'person';
}

/**
 * 글로만 이름을 적는 자리(문장, 고르는 목록, 알림)에서 쓰는 이름. AI 팀원이면 이름 뒤에 AI임을 적는다.
 * 아바타를 함께 그릴 수 있는 자리에서는 Who와 Entry의 kind를 쓴다.
 */
export function usePersonName(): (name: string, kind: Kind | null | undefined) => string {
  const { t } = useI18n();
  return (name, kind) => (kind === 'agent' ? t('person.ai', { name }) : name);
}
