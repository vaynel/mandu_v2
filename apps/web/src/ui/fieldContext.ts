import { createContext } from 'react';

/** 입력 묶음(Field)이 안의 입력에 넘기는 값: 설명과 오류 문구의 id. 입력은 이것을 aria-describedby로 쓴다. */
export const FieldContext = createContext<string | undefined>(undefined);
