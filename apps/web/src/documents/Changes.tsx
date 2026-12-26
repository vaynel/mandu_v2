import type { DocumentContent } from '../lib/api.js';
import { diffLines } from '../lib/diff.js';
import { useI18n } from '../lib/i18n.js';
import { looksSame } from '../lib/visible.js';
import { Diff, DiffPart } from '../ui/Diff.js';
import { Note } from '../ui/Note.js';
import { Text } from '../ui/Text.js';

/** 제목과 내용의 바뀐 곳. before가 null이면 새 문서, after가 null이면 폐지라 전체를 보인다. 적은 글을 꾸미지 않고 그대로 보여, 승인하는 사람이 AI에게 전달될 글을 모두 본다. */
export function ContentChanges({ before, after }: { before: DocumentContent | null; after: DocumentContent | null }) {
  const { t } = useI18n();
  const labels = { fromLabel: t(after === null ? 'wiki.diff.retire' : 'wiki.diff.before'), toLabel: t(before === null ? 'wiki.diff.create' : 'wiki.diff.after'), blank: t('wiki.diff.blank') };
  const whole = before === null || after === null;
  const hunks = diffLines(before?.body ?? '', after?.body ?? '');
  const retitled = !whole && before.title !== after.title;
  if (!retitled && hunks.length === 0) return <Text>{t('wiki.diff.same')}</Text>;
  // 바뀐 앞뒤가 눈에 같아 보이면, 어디에 보이지 않는 차이가 있는지 글로 알린다.
  const same = whole ? [] : [...(retitled && looksSame(before.title, after.title) ? [t('wiki.field.title')] : []), ...hunks.filter((hunk) => hunk.from.some((line) => hunk.to.some((other) => looksSame(line, other)))).map((hunk) => t('wiki.diff.line', { line: hunk.line }))];
  return (
    <div className="flex flex-col gap-4">
      {same.length === 0 ? null : <Note>{t('wiki.diff.look', { where: same.join(', ') })}</Note>}
      <Diff>
      {retitled ? <DiffPart where={t('wiki.field.title')} from={[before.title]} to={[after.title]} {...labels} /> : null}
      {hunks.map((hunk, index) => (
        <DiffPart key={index} {...(whole ? {} : { where: t('wiki.diff.line', { line: hunk.line }) })} from={hunk.from} to={hunk.to} {...labels} />
      ))}
      </Diff>
    </div>
  );
}
