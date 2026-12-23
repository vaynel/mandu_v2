import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ReadStream } from 'node:fs';

/* 업무에 붙이는 그림의 저장소.
   내용은 화면 파일이나 실행 파일이 있는 곳과 떨어진 비공개 폴더에 두고, 서버가 만든 열쇠(UUID)로만 찾는다.
   요청에서 온 이름으로 경로를 만들지 않으므로 다른 폴더를 가리킬 수 없다. */

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** 내용의 앞머리로 그림 형식을 알아낸다. 요청이 말한 형식을 믿지 않고 실제 내용을 본다. */
export function sniffImage(bytes: Buffer): ImageType | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

/** 파일 이름에서 폴더 구분자와 제어 문자를 빼고 길이를 줄인다. 이름은 보여 주는 데만 쓰고 저장 경로에는 쓰지 않는다. */
export function cleanName(name: string): string {
  const cleaned = name
    .normalize('NFC')
    // eslint-disable-next-line no-control-regex -- 제어 문자를 지운다
    .replace(/[\u0000-\u001f\u007f/\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return [...cleaned].slice(0, 200).join('');
}

export interface FileStore {
  /** 내용을 넣고 열쇠와 지문을 돌려준다. 임시 파일에 다 쓴 뒤 이름을 바꿔, 쓰다 만 파일이 보이지 않게 한다. */
  put(bytes: Buffer): Promise<{ key: string; sha256: Buffer }>;
  open(key: string): Promise<{ stream: ReadStream; size: number } | null>;
  remove(key: string): Promise<void>;
}

export function createFileStore(root: string): FileStore {
  const pathOf = (key: string) => {
    if (!UUID.test(key)) throw new Error('Invalid storage key');
    return join(root, key.slice(0, 2), key);
  };
  return {
    async put(bytes) {
      const key = randomUUID();
      const path = pathOf(key);
      await mkdir(join(root, key.slice(0, 2)), { recursive: true, mode: 0o700 });
      const temp = `${path}.${randomUUID()}.tmp`;
      try {
        await writeFile(temp, bytes, { mode: 0o600, flag: 'wx' });
        await rename(temp, path);
      } catch (error) {
        // 쓰다가 실패하면(디스크가 찼을 때 등) 쓰다 만 내용을 남기지 않는다.
        await rm(temp, { force: true }).catch(() => undefined);
        throw error;
      }
      return { key, sha256: createHash('sha256').update(bytes).digest() };
    },
    async open(key) {
      const path = pathOf(key);
      try {
        const info = await stat(path);
        if (!info.isFile()) return null;
        return { stream: createReadStream(path), size: info.size };
      } catch {
        return null;
      }
    },
    async remove(key) {
      await rm(pathOf(key), { force: true });
    },
  };
}
