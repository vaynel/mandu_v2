#!/usr/bin/env node
// 마이그레이션 실행: PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSWORD 환경 변수로 마이그레이션 계정을 지정한다.
import { migrate } from './migrate.js';

const { applied } = await migrate();
console.log(applied.length === 0 ? '적용할 마이그레이션이 없습니다.' : `적용: ${applied.join(', ')}`);
