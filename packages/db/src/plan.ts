export interface MigrationFile {
  name: string;
  checksum: string;
}

const NAME = /^([0-9]{3})_[a-z0-9_]+\.sql$/;

/**
 * 폴더의 마이그레이션 파일과 DB에 적용된 기록을 대조해 이번에 적용할 파일 이름을 순서대로 돌려준다.
 * 이력이 어긋나면(적용 후 수정, 순서 건너뜀, 빌드에 없는 파일) 아무것도 적용하지 않도록 오류를 던진다.
 */
export function planMigrations(files: readonly MigrationFile[], applied: ReadonlyMap<string, string>): string[] {
  const numbers = new Set<string>();
  for (const { name } of files) {
    const number = NAME.exec(name)?.[1];
    if (number === undefined) throw new Error(`Migration file name ${name} must look like 001_name.sql`);
    if (numbers.has(number)) throw new Error(`Migration number ${number} is used twice`);
    numbers.add(number);
  }

  const ordered = [...files].sort((a, b) => (a.name < b.name ? -1 : 1));
  const pending: string[] = [];
  for (const { name, checksum } of ordered) {
    const known = applied.get(name);
    if (known === undefined) pending.push(name);
    else if (known !== checksum) throw new Error(`Migration ${name} changed after it was applied; add a new migration instead`);
    else if (pending.length > 0) throw new Error(`Migration ${name} is already applied but an earlier one is not`);
  }
  for (const name of applied.keys()) {
    if (!files.some((file) => file.name === name)) throw new Error(`Applied migration ${name} is missing from this build`);
  }
  return pending;
}
