// 자동 생성 파일. 직접 고치지 않는다.
// 원본: docs/contracts/mandu-v1.schema.json · 생성: npm run generate

export type ManduMessage = ManduRequest | ManduSuccess | ManduError;
export type ManduRequest =
  | {
      kind: 'request';
      action: 'tasks';
      params: {
        projectId: Id;
        cursor?: Text;
      };
    }
  | {
      kind: 'request';
      action: 'create_task';
      update: {
        operationId: Id;
        expectedVersion: 0;
      };
      params: {
        projectId: Id;
        title: Text;
      };
    }
  | {
      kind: 'request';
      action: 'update_task';
      update: Update;
      params: {
        taskId: Id;
        status?: 'todo' | 'active' | 'review' | 'done';
        start?: string | null;
        due?: string | null;
      };
    }
  | {
      kind: 'request';
      action: 'answer';
      update: Update;
      params: {
        decisionId: Id;
        answer: Text;
      };
    }
  | {
      kind: 'request';
      action: 'hello';
      params: {
        /**
         * @minItems 1
         */
        versions: [Protocol, ...Protocol[]];
        capabilities: Text[];
      };
    }
  | {
      kind: 'request';
      action: 'changes';
      params: {
        after: number;
        waitSeconds: number;
      };
    }
  | {
      kind: 'request';
      action: 'state';
      params: {};
    }
  | {
      kind: 'request';
      action: 'claim';
      update: Update;
      execution: Execution;
      contextVersion: Version;
      params: {
        stepId: Id;
      };
    }
  | {
      kind: 'request';
      action: 'renew';
      update: Update;
      execution: Execution;
      contextVersion: Version;
      params: {
        leaseId: Id;
      };
    }
  | {
      kind: 'request';
      action: 'event';
      update: Update;
      execution: Execution;
      contextVersion: Version;
      params: {
        sequence: Version;
        category: 'progress' | 'result';
        summary: Text;
        artifactId?: Id;
      };
    }
  | {
      kind: 'request';
      action: 'report_termination';
      operationId: Id;
      execution: Execution;
      params: {
        status: 'confirmed' | 'failed' | 'unknown';
        terminatedAt?: string;
        observedAt?: string;
        childrenTerminated: 'confirmed' | 'remaining' | 'unknown';
        evidence: TerminationEvidence;
      };
    }
  | ({
      [k: string]: unknown;
    } & {
      kind: 'request';
      action: 'upload';
      update: Update;
      contextVersion: Version;
      params: {
        size: number;
        digest: Text;
        mediaType: Text;
      };
      scope?: Scope;
      execution?: Execution;
    })
  | {
      kind: 'request';
      action: 'upload_complete';
      params: {
        uploadId: Id;
        size: number;
        digest: Text;
      };
    }
  | {
      kind: 'request';
      action: 'list_tasks';
      params: {
        projectId?: Id;
        query?: Text;
        status?: TaskStatus;
        assigneeId?: Id;
        cursor?: Text;
      };
    }
  | {
      kind: 'request';
      action: 'connect_task';
      update: Update;
      params: {
        taskId: Id;
        stepId: Id;
      };
    }
  | {
      kind: 'request';
      action: 'get_context';
      scope: Scope;
      params: {
        topic?: Text;
        inputBudget?: Version;
      };
    }
  | {
      kind: 'request';
      action: 'check_context';
      update: Update;
      scope: Scope;
      contextVersion: Version;
      params: {
        goal: Text;
        decisions: Decision[];
        prohibitions: Text[];
        remaining: Text[];
        action: 'edit' | 'test' | 'progress' | 'review' | 'pr' | 'wiki';
        nextAction: Text;
        target: CheckTarget;
      };
    }
  | {
      kind: 'request';
      action: 'report_progress';
      update: Update;
      scope: Scope;
      contextVersion: Version;
      params: {
        checkpoint: Checkpoint;
      };
    }
  | {
      kind: 'request';
      action: 'request_decision';
      update: Update;
      scope: Scope;
      contextVersion: Version;
      params: {
        question: Text;
        options: Text[];
        impact: Text;
        evidence: Id[];
      };
    }
  | {
      kind: 'request';
      action: 'get_decision';
      scope: Scope;
      params: {
        decisionId: Id;
      };
    }
  | {
      kind: 'request';
      action: 'submit_review';
      update: Update;
      scope: Scope;
      contextVersion: Version;
      params: {
        checkId: Id;
        artifactId: Id;
        artifactVersion: Version;
        summary: Text;
        tests: Text;
        risks: Text[];
      };
    }
  | {
      kind: 'request';
      action: 'disconnect_task';
      update: Update;
      scope: Scope;
      params: {
        summary: Text;
        unfinished: Flag;
      };
    };
export type Id = string;
export type Text = string;
export type Version = number;
export type Protocol = string;
export type TaskStatus = 'todo' | 'active' | 'review' | 'done' | 'canceled';
export type Flag = boolean;
export type ManduSuccess =
  | {
      kind: 'success';
      action: 'tasks';
      result: List;
    }
  | {
      kind: 'success';
      action: 'create_task';
      result: Task;
    }
  | {
      kind: 'success';
      action: 'update_task';
      result: Task;
    }
  | {
      kind: 'success';
      action: 'answer';
      result: {
        version: Version;
        resume: 'queued' | 'manual' | 'blocked';
      };
    }
  | {
      kind: 'success';
      action: 'hello';
      result: {
        selectedVersion: ProtocolV1;
        capabilities: Text[];
        generation: Version;
      };
    }
  | {
      kind: 'success';
      action: 'changes';
      result: State;
    }
  | {
      kind: 'success';
      action: 'state';
      result: State;
    }
  | {
      kind: 'success';
      action: 'claim';
      result: Lease;
    }
  | {
      kind: 'success';
      action: 'renew';
      result: Lease;
    }
  | {
      kind: 'success';
      action: 'event';
      result: {
        savedThrough: number;
        version: Version;
      };
    }
  | {
      kind: 'success';
      action: 'report_termination';
      result: {
        accepted: Flag;
        reassignable: Flag;
        auditEventId: Id;
      };
    }
  | {
      kind: 'success';
      action: 'upload';
      result: {
        uploadId: Id;
        maxBytes: Version;
        expiresAt: string;
      };
    }
  | {
      kind: 'success';
      action: 'upload_complete';
      result: {
        artifactId: Id;
        version: Version;
      };
    }
  | {
      kind: 'success';
      action: 'list_tasks';
      result: McpTaskList;
    }
  | {
      kind: 'success';
      action: 'connect_task';
      result: {
        scope: Scope;
        access: 'read' | 'write';
        version: Version;
      };
    }
  | {
      kind: 'success';
      action: 'get_context';
      result: {
        stepVersion: Version;
        contextVersion: Version;
        goal: Text;
        criteria: Text[];
        decisions: Decision[];
        prohibitions: Text[];
        sources: Reference[];
        checkpoint?: Checkpoint;
        wiki: Reference[];
        omitted: Flag;
        complete: Flag;
      };
    }
  | {
      kind: 'success';
      action: 'check_context';
      result: {
        verdict: 'pass' | 'reread' | 'handoff' | 'human';
        checkId?: Id;
        differences: Text[];
        nextAction: Text;
        version: Version;
      };
    }
  | {
      kind: 'success';
      action: 'report_progress';
      result: Receipt;
    }
  | {
      kind: 'success';
      action: 'request_decision';
      result: Receipt;
    }
  | {
      kind: 'success';
      action: 'get_decision';
      result: {
        status: 'open' | 'held' | 'answered';
        answer?: Decision;
        canResume: Flag;
      };
    }
  | {
      kind: 'success';
      action: 'submit_review';
      result: {
        reviewId: Id;
        missing: Text[];
        version: Version;
      };
    }
  | {
      kind: 'success';
      action: 'disconnect_task';
      result: {
        needsTerminationCheck: Flag;
        version: Version;
      };
    };
export type ProtocolV1 = string;
export type Change = {
  taskId: Id;
  stepId: Id;
  stepVersion: Version;
  attemptId?: Id;
  attemptVersion?: Version;
  sessionId?: Id;
  state: 'assigned' | 'stopped' | 'revoked' | 'check_required';
  contextVersion: Version;
};
export type StepState =
  'preparing' | 'decision_wait' | 'queued' | 'running' | 'review_wait' | 'recovery' | 'stopped' | 'done';

export interface Update {
  operationId: Id;
  expectedVersion: Version;
}
export interface Execution {
  attemptId: Id;
  generation: Version;
}
export interface TerminationEvidence {
  method: 'exit_code' | 'signal' | 'cgroup' | 'container' | 'watcher';
  exitCode?: number;
  detail: Text;
}
export interface Scope {
  taskId: Id;
  stepId: Id;
  sessionId: Id;
}
export interface Decision {
  id: Id;
  version: Version;
  value: Text;
}
export interface CheckTarget {
  kind: 'file' | 'branch' | 'commit' | 'artifact' | 'wiki' | 'diagram';
  ref: Text;
  version: Text | Version;
}
export interface Checkpoint {
  summary: Text;
  remaining: Text[];
  discarded: {
    idea: Text;
    reason: Text;
    revisitIf: Text;
  }[];
  locations: {
    path: Text;
    symbol: Text;
    commit: Text;
  }[];
  snapshot?: Snapshot;
}
export interface Snapshot {
  baseCommit: Text;
  patchDigest: Text;
  files: {
    path: Text;
    digest: Text;
  }[];
  artifactId?: Id;
  complete: Flag;
  tests: Text[];
}
export interface List {
  tasks: Task[];
  nextCursor?: Text;
}
export interface Task {
  taskId: Id;
  title: Text;
  status: TaskStatus;
  version: Version;
  reason?: Text;
  start?: string | null;
  due?: string | null;
}
export interface State {
  stateVersion: Version;
  changes: Change[];
}
export interface Lease {
  leaseId: Id;
  version: Version;
  generation: Version;
  ttlSeconds: Version;
}
export interface McpTaskList {
  tasks: McpTask[];
  nextCursor?: Text;
}
export interface McpTask {
  taskId: Id;
  projectName: Text;
  title: Text;
  status: TaskStatus;
  version: Version;
  reason?: Text;
  start?: string | null;
  due?: string | null;
  steps: StepSummary[];
}
export interface StepSummary {
  stepId: Id;
  title: Text;
  state: StepState;
  stepVersion: Version;
  waitingReason?: Text;
}
export interface Reference {
  id: Id;
  version: Version;
  title: Text;
  content: Text;
}
export interface Receipt {
  id: Id;
  version: Version;
}
export interface ManduError {
  kind: 'error';
  code:
    | 'invalid_request'
    | 'too_large'
    | 'unauthenticated'
    | 'forbidden'
    | 'version_conflict'
    | 'operation_conflict'
    | 'context_version_changed'
    | 'context_check_required'
    | 'stopped'
    | 'lease_lost'
    | 'incompatible_version'
    | 'evidence_missing'
    | 'rate_limited'
    | 'unavailable';
  message: Text;
  retryAfterSeconds?: number;
  currentVersion?: Version;
  supportedVersions?: Protocol[];
}
