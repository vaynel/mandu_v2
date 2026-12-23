// 생성한 검증기(validate.js)의 형식. 검증기 본문은 npm run generate로 만든다.

export interface ValidationError {
  instancePath: string;
  schemaPath: string;
  keyword: string;
  params: Record<string, unknown>;
  message?: string;
}

export interface Validator {
  (value: unknown): boolean;
  errors?: ValidationError[] | null;
}

export declare const validators: {
  request: Record<string, Validator>;
  success: Record<string, Validator>;
  error: Validator;
};
