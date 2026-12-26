import type { ScorecardAt } from '@krikbuzz/contracts';
import { QUESTION_MAX_LENGTH } from '@krikbuzz/contracts';
import { useQuery } from '@tanstack/react-query';
import type { FormEvent } from 'react';
import { useEffect, useRef, useState } from 'react';
import { getJson, matchPath, messageOf, request } from '../lib/api.ts';
import { useKeptState } from '../lib/kept-state.ts';
import { useLive } from '../live/context.tsx';
import type { Feed } from '../live/feed.ts';
import { InningsTables } from '../match/scorecard.tsx';
import { Dialog } from '../ui/dialog.tsx';
import { MicIcon, SendIcon } from '../ui/icons.tsx';
import { Problem, SkeletonRows } from '../ui/notice.tsx';
import { canListen, speak, useVoice } from './voice.ts';

interface Exchange {
  id: number;
  question: string;
  answer: string;
  /** The ball the answer was worked out from. Null when no answer came. */
  asOfSeq: number | null;
}

const SUGGESTIONS = [
  'What is the score?',
  'Who is the top scorer?',
  'How many sixes so far?',
  'Who has the most wickets?',
  'How many runs came in the last over?',
];
const VOICE_EXPLAINED = 'krikbuzz:voice-explained';

async function ask(question: string): Promise<Pick<Exchange, 'answer' | 'asOfSeq'>> {
  const response = await request('POST', matchPath('/ask'), { question });
  const { answer } = (await response.json()) as { answer: string };
  return { answer, asOfSeq: Number(response.headers.get('x-as-of-seq')) || null };
}

/** The scorecard exactly as it stood when a question was answered, so anyone can check it. */
function Evidence({ seq, feed, onClose }: { seq: number; feed: Feed; onClose: () => void }) {
  const card = useQuery({
    queryKey: ['scorecard', seq],
    queryFn: () => getJson<ScorecardAt>(matchPath(`/scorecard?atSeq=${seq}`)),
    staleTime: Number.POSITIVE_INFINITY,
  });
  return (
    <Dialog title={`Scorecard after ball #${seq}`} onClose={onClose} wide>
      {card.isPending && <SkeletonRows rows={6} />}
      {card.isError && (
        <Problem message={messageOf(card.error)} onRetry={() => void card.refetch()} />
      )}
      {card.data?.scorecard && <InningsTables scorecard={card.data.scorecard} teams={feed.teams} />}
    </Dialog>
  );
}

function VoiceNote({ onAccept, onDecline }: { onAccept: () => void; onDecline: () => void }) {
  return (
    <div className="voice-note">
      <p>
        <strong>Before you speak.</strong> Your browser turns speech into text, and may send the
        audio to the company that makes it. We only ever get the text, after you have checked it and
        pressed send.
      </p>
      <div className="voice-choices">
        <button type="button" className="button" onClick={onAccept}>
          Use the microphone
        </button>
        <button type="button" className="button-quiet" onClick={onDecline}>
          Keep typing
        </button>
      </div>
    </div>
  );
}

export function AskPanel({ feed }: { feed: Feed }) {
  const { link } = useLive();
  const [exchanges, setExchanges] = useKeptState<Exchange[]>('ask-exchanges', []);
  const [draft, setDraft] = useKeptState('ask-draft', '');
  const [waitingFor, setWaitingFor] = useState<string | null>(null);
  const [evidence, setEvidence] = useState<number | null>(null);
  const [explaining, setExplaining] = useState(false);
  const spoken = useRef(false);
  const talk = useRef<HTMLDivElement>(null);
  const voice = useVoice((text) => {
    spoken.current = true;
    setDraft(text.slice(0, QUESTION_MAX_LENGTH));
  });
  const isLive = link === 'live';

  const count = exchanges.length + (waitingFor ? 1 : 0);
  useEffect(() => {
    if (count > 0 && talk.current) talk.current.scrollTop = talk.current.scrollHeight;
  }, [count]);

  const submit = async (question: string) => {
    if (!question || waitingFor) return;
    voice.stop();
    setWaitingFor(question);
    const reply = await ask(question).catch((error) => ({
      answer: messageOf(error),
      asOfSeq: null,
    }));
    if (spoken.current) speak(reply.answer);
    spoken.current = false;
    setExchanges((known) => [...known, { id: Date.now(), question, ...reply }].slice(-20));
    setWaitingFor(null);
    // A question that failed stays in the box, ready to be sent again.
    if (reply.asOfSeq !== null) setDraft('');
  };

  const listen = () => {
    if (voice.listening) voice.stop();
    else if (localStorage.getItem(VOICE_EXPLAINED)) voice.start();
    else setExplaining(true);
  };

  return (
    <div className="ask">
      <div ref={talk} className="talk">
        <h2>Ask the match</h2>
        <p className="muted">
          Answers come from the stored balls. If they cannot say, neither will we.
        </p>
        <ol className="exchanges" aria-live="polite">
          {exchanges.map(({ id, question, answer, asOfSeq }) => (
            <li key={id}>
              <p className="question">{question}</p>
              <div className="answer">
                <p>{answer}</p>
                {asOfSeq !== null && (
                  <button type="button" className="link" onClick={() => setEvidence(asOfSeq)}>
                    As of ball #{asOfSeq}. Check the scorecard
                  </button>
                )}
              </div>
            </li>
          ))}
          {waitingFor && (
            <li>
              <p className="question">{waitingFor}</p>
              <p className="answer muted">Reading the scorebook…</p>
            </li>
          )}
        </ol>
        <ul className="suggestions" aria-label="Questions you can ask">
          {SUGGESTIONS.map((question) => (
            <li key={question}>
              <button
                type="button"
                disabled={!isLive || waitingFor !== null}
                onClick={() => void submit(question)}
              >
                {question}
              </button>
            </li>
          ))}
        </ul>
      </div>
      <form
        className="composer"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void submit(draft.trim());
        }}
      >
        {explaining && (
          <VoiceNote
            onAccept={() => {
              localStorage.setItem(VOICE_EXPLAINED, '1');
              setExplaining(false);
              voice.start();
            }}
            onDecline={() => setExplaining(false)}
          />
        )}
        {voice.problem && (
          <p className="field-error" role="alert">
            {voice.problem}
          </p>
        )}
        <div className="composer-row">
          <label className="visually-hidden" htmlFor="ask-text">
            Question
          </label>
          <input
            id="ask-text"
            value={draft}
            onChange={(event) => {
              spoken.current = false;
              setDraft(event.target.value);
            }}
            maxLength={QUESTION_MAX_LENGTH}
            placeholder={
              voice.listening ? 'Listening…' : isLive ? 'Ask about this match' : 'Back when you are'
            }
            autoComplete="off"
            enterKeyHint="send"
            disabled={!isLive}
          />
          {canListen && (
            <button
              type="button"
              className="icon-button mic"
              aria-pressed={voice.listening}
              disabled={!isLive}
              onClick={listen}
            >
              <MicIcon />
              <span className="visually-hidden">Ask by voice</span>
            </button>
          )}
          <button
            type="submit"
            className="button send"
            disabled={!isLive || waitingFor !== null || !draft.trim()}
          >
            <SendIcon />
            <span className="visually-hidden">Ask</span>
          </button>
        </div>
      </form>
      {evidence !== null && (
        <Evidence seq={evidence} feed={feed} onClose={() => setEvidence(null)} />
      )}
    </div>
  );
}
