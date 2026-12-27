import type { MessageKey } from '../lib/messages.js';

/** 이력, 수정 요청과 알림에 나오는 항목의 이름. */
export const FIELD: Record<string, MessageKey> = {
  title: 'task.field.title',
  goal: 'task.field.goal',
  criteria: 'task.field.criteria',
  owner: 'task.field.owner',
  ownerId: 'task.field.owner',
  priority: 'task.field.priority',
  start: 'task.field.start',
  due: 'task.field.due',
  reviewRequired: 'task.field.review',
  docsRequired: 'task.field.docs',
  status: 'history.field.status',
  step: 'history.field.step',
  hold: 'history.field.hold',
  predecessor: 'history.field.predecessor',
  file: 'history.field.file',
  result: 'history.field.result',
  created: 'history.field.created',
  decisionRequested: 'history.field.decisionRequested',
  decisionAnswered: 'history.field.decisionAnswered',
  decisionClarify: 'history.field.decisionClarify',
  decisionExplained: 'history.field.decisionExplained',
  decisionWithdrawn: 'history.field.decisionWithdrawn',
  decisionClosed: 'history.field.decisionClosed',
  agentDecision: 'history.field.agentDecision',
};
