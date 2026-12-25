import { ChevronLeft } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { LoadState, useToast } from './feedback.js';
import { api, type DecisionPage } from './lib/api.js';
import { decisionsChanged } from './lib/decisions.js';
import { useI18n } from './lib/i18n.js';
import { useLoad } from './lib/load.js';
import { shapeOf, usePersonName } from './lib/people.js';
import { onLinkClick } from './lib/router.js';
import { decisionTone, stateKey } from './tasks/Decisions.js';
import { Prose } from './tasks/Prose.js';
import { ActionBar } from './ui/ActionBar.js';
import { Button } from './ui/Button.js';
import { Entries, Entry, Remark } from './ui/Changes.js';
import { Choice, Choices } from './ui/Choice.js';
import { Field } from './ui/Field.js';
import { Textarea } from './ui/Input.js';
import { Note } from './ui/Note.js';
import { Page } from './ui/Page.js';
import { PageFacts, PageHead } from './ui/PageHead.js';
import { Panel } from './ui/Panel.js';
import { Row, Rows } from './ui/Rows.js';
import { useNarrow } from './ui/screen.js';
import { Tag } from './ui/Tag.js';
import { Text } from './ui/Text.js';
import { TextLink } from './ui/TextLink.js';

/** 고른 것이 직접 입력일 때의 값. 선택지는 순서(1부터)를 글자로 쓴다. */
const CUSTOM = 'custom';
/** 단추에 이름을 그대로 적는 선택지의 가장 긴 길이. 좁은 화면의 단추에서 잘리지 않게 한다. */
const SHORT_NAME = 8;

/** 결정 화면: AI 팀원의 결정 요청 하나를 읽고 답한다. 책임지는 사람이 아닌 구성원에게는 읽는 화면이다. */
export function Decision({ id }: { id: string }) {
  const { t } = useI18n();
  const { result, reload } = useLoad(() => api.decision(id), id);
  // 마지막으로 읽은 요청. 다시 읽지 못해도 이미 보이던 화면과 적던 글을 치우지 않는다. 보내기의 실패는 알림이 알린다.
  const last = useRef<DecisionPage | null>(null);
  if (result.state === 'ready') last.current = result.data;
  const shown = last.current?.id === id ? last.current : null;
  const back = (
    <div className="-ml-2 sm:ml-0">
      <Button variant="quiet" size="sm" href="/decisions" onClick={onLinkClick}>
        <ChevronLeft className="size-4" aria-hidden="true" />
        {t('nav.decisions')}
      </Button>
    </div>
  );
  return (
    <Page form>
      {back}
      {shown !== null ? (
        <Request
          key={id}
          decision={shown}
          reload={reload}
          onSaved={(saved) => {
            last.current = saved;
          }}
        />
      ) : result.state === 'ready' ? null : (
        <LoadState result={result} retry={() => void reload()} />
      )}
    </Page>
  );
}

function Request({ decision, reload, onSaved }: { decision: DecisionPage; reload(): Promise<void>; /** 서버가 받아들인 뒤의 요청. 이어서 다시 읽지 못해도 이 내용을 보인다. */ onSaved(saved: DecisionPage): void }) {
  const { t, dateTime, errorText } = useI18n();
  const personName = usePersonName();
  const toast = useToast();
  const narrow = useNarrow();
  const ids = { background: useId(), notes: useId(), options: useId(), answer: useId(), comment: useId() };
  // 권장안도 미리 고르지 않는다. 사람이 읽고 직접 고른다.
  const [picked, setPicked] = useState<string | null>(null);
  const [custom, setCustom] = useState('');
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  // 설명이 새로 붙었으면 다시 읽고 고르게 한다. 적어 둔 글은 남긴다.
  const [seen, setSeen] = useState(decision.version);
  useEffect(() => {
    if (decision.version === seen) return;
    setSeen(decision.version);
    setPicked(null);
  }, [decision.version, seen]);

  const waiting = decision.state === 'open' || decision.state === 'clarify';
  const option = picked === null || picked === CUSTOM ? null : (decision.options[Number(picked) - 1] ?? null);
  const ready = option !== null || (picked === CUSTOM && custom.trim() !== '');

  async function send(run: () => Promise<DecisionPage>, done: string) {
    setBusy(true);
    try {
      onSaved(await run());
      setComment('');
      toast(done);
    } catch (error) {
      toast(errorText(error));
    }
    decisionsChanged();
    // 새로 읽을 때까지 단추를 막아 두어, 같은 요청에 두 번 답하지 않게 한다.
    await reload();
    setBusy(false);
  }
  const answer = () =>
    void send(
      () => api.answerDecision(decision, { ...(option === null ? { text: custom.trim() } : { option: Number(picked) }), ...(comment.trim() === '' ? {} : { comment: comment.trim() }) }),
      t('decision.answered'),
    );
  const clarify = () => void send(() => api.clarifyDecision(decision, comment.trim()), t('decision.clarified'));

  const submitLabel = picked === null ? t('decision.submit') : option === null ? t('decision.submit.custom') : option.name.length <= SHORT_NAME ? t('decision.submit.option', { name: option.name }) : t('decision.submit.picked');
  const buttons = (
    <>
      <Button variant="primary" size={narrow ? 'lg' : 'md'} disabled={busy || !ready} onClick={answer}>
        {submitLabel}
      </Button>
      {decision.state === 'open' ? (
        <Button size={narrow ? 'lg' : 'md'} disabled={busy} onClick={clarify}>
          {t('decision.clarify')}
        </Button>
      ) : null}
    </>
  );
  const recommendTag = <Tag>{t('decision.recommended')}</Tag>;

  return (
    <>
      <div className="flex flex-col gap-2">
        <Text tone="faint" block>
          {decision.project.name},{' '}
          <TextLink href={`/projects/${decision.project.id}/tasks/${decision.task.id}`} onClick={onLinkClick}>
            {decision.task.title}
          </TextLink>
        </Text>
        <PageHead title={decision.question} />
        <PageFacts>
          {waiting ? <Tag tone={decision.blocking ? 'turn' : 'neutral'}>{t(decision.blocking ? 'decision.blocking' : 'decision.notBlocking')}</Tag> : <Tag tone={decisionTone(decision)}>{t(stateKey(decision))}</Tag>}
          <span>{t('decision.by', { name: decision.requestedBy === null ? '' : personName(decision.requestedBy.displayName, decision.requestedBy.kind), at: dateTime(decision.createdAt) })}</span>
        </PageFacts>
      </div>

      {decision.state === 'clarify' ? <Note>{t(decision.canAnswer ? 'decision.clarify.waiting' : 'decision.clarify.others')}</Note> : null}
      {waiting && !decision.canAnswer ? <Note>{decision.answerer === null ? t('decision.noAnswerer') : t('decision.answerer', { name: decision.answerer })}</Note> : null}
      {decision.state === 'withdrawn' || decision.state === 'closed' ? <Note>{t(decision.state === 'withdrawn' ? 'decision.withdrawn.note' : 'decision.closed.note')}</Note> : null}

      {decision.answer === null ? null : (
        <Panel id={ids.answer} title={t('decision.answer.title')}>
          <div className="flex flex-col gap-2">
            <Text tone="text" size="base" strong block>
              {decision.answer.text}
            </Text>
            {decision.answer.comment === null ? null : <Remark by={t('decision.comment')}>{decision.answer.comment}</Remark>}
            <Text tone="faint" size="xs" block>
              {t('decision.meta', { name: decision.answer.by?.displayName ?? '', at: dateTime(decision.answer.at) })}
            </Text>
          </div>
        </Panel>
      )}

      <Panel id={ids.background} title={t('decision.background')}>
        <Prose text={decision.background} empty="" heading="h3" />
      </Panel>

      {decision.notes.length === 0 ? null : (
        <Panel id={ids.notes} title={t('decision.notes')} flush>
          <Entries ordered>
            {decision.notes.map((note, index) => (
              <Entry key={index} tag={<Tag tone="line">{t(`decision.note.${note.kind}`)}</Tag>} who={note.by?.displayName ?? ''} kind={shapeOf(note.by?.kind)} at={note.at} time={dateTime(note.at)}>
                {note.body === '' ? null : <Remark>{note.body}</Remark>}
              </Entry>
            ))}
          </Entries>
        </Panel>
      )}

      {decision.canAnswer ? (
        <>
          <Choices label={t('decision.options')} value={picked} disabled={busy} onChange={setPicked}>
            {decision.options.map((item, index) => (
              <Choice key={index} value={String(index + 1)} title={item.name} tag={index + 1 === decision.recommended ? recommendTag : null}>
                <span className="wrap-anywhere whitespace-pre-line">{item.impact}</span>
                {index + 1 === decision.recommended ? <span className="wrap-anywhere whitespace-pre-line">{t('decision.recommendReason', { reason: decision.recommendReason })}</span> : null}
                <Text tone={item.reversible ? 'faint' : 'stop'}>{t(item.reversible ? 'decision.reversible' : 'decision.irreversible')}</Text>
              </Choice>
            ))}
            <Choice
              value={CUSTOM}
              title={t('decision.custom')}
              extra={<Textarea value={custom} maxLength={2000} autoFocus aria-label={t('decision.custom')} placeholder={t('decision.custom.placeholder')} onChange={(event) => setCustom(event.target.value)} />}
            >
              <span>{t('decision.custom.hint')}</span>
            </Choice>
          </Choices>
          <Field label={t('decision.comment.optional')} htmlFor={ids.comment} hint={decision.state === 'open' ? t('decision.comment.hint') : null}>
            <Textarea id={ids.comment} value={comment} maxLength={2000} disabled={busy} placeholder={t('decision.comment.placeholder')} onChange={(event) => setComment(event.target.value)} />
          </Field>
          {narrow ? (
            <ActionBar label={t('decision.bar')}>{buttons}</ActionBar>
          ) : (
            <div className="flex flex-row-reverse gap-2" role="group" aria-label={t('decision.bar')}>
              {buttons}
            </div>
          )}
        </>
      ) : (
        <Panel id={ids.options} title={t('decision.options')} flush>
          <Rows>
            {decision.options.map((item, index) => (
              <Row
                key={index}
                wrap
                title={item.name}
                sub={
                  <span className="flex flex-col gap-1">
                    <span className="whitespace-pre-line">{item.impact}</span>
                    {index + 1 === decision.recommended ? <span className="whitespace-pre-line">{t('decision.recommendReason', { reason: decision.recommendReason })}</span> : null}
                    <span>{t(item.reversible ? 'decision.reversible' : 'decision.irreversible')}</span>
                  </span>
                }
              >
                {index + 1 === decision.recommended ? recommendTag : null}
                {decision.answer?.option === index + 1 ? <Tag tone="ok">{t('decision.chosen')}</Tag> : null}
              </Row>
            ))}
          </Rows>
        </Panel>
      )}
    </>
  );
}
