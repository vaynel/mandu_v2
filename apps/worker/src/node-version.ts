/* `mandu` 명령이 도는 Node의 가장 낮은 버전. 다른 모듈보다 먼저 불러, 모자라면 안내하고 끝낸다.
   묶은 단일 파일(mandu.mjs)을 20.19, 22.23, 26.15에서 등록부터 도구 호출까지 실제로 돌려 확인했다.
   코드가 쓰는 AbortSignal.any는 20.3부터 있지만, 확인한 가장 낮은 버전인 20.19를 기준으로 둔다. */

export const MIN_NODE = [20, 19] as const;

/** 버전 글(예: 20.19.6)이 기준보다 낮은지. 읽을 수 없는 글은 낮은 것으로 본다. */
export function nodeTooOld(version: string): boolean {
  const match = /^v?(\d+)\.(\d+)\./.exec(version);
  if (match === null) return true;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  return major < MIN_NODE[0] || (major === MIN_NODE[0] && minor < MIN_NODE[1]);
}

if (nodeTooOld(process.versions.node)) {
  // 훅은 도구를 쓸 때마다 불린다. 안내를 되풀이하거나 실패로 끝나 사용자의 작업을 방해하지 않는다.
  if (process.argv[2] === 'hook') process.exit(0);
  process.stderr.write(`mandu: Node ${MIN_NODE.join('.')} 이상이 필요합니다. 지금은 ${process.versions.node}입니다. Node를 올린 뒤 다시 실행해 주세요.\n`);
  process.exit(1);
}
