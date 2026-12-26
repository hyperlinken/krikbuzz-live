import type { ChatMessage } from '@krikbuzz/contracts';
import { CHAT_LIMIT } from '@krikbuzz/contracts';
import { useQueryClient } from '@tanstack/react-query';
import type { FormEvent } from 'react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useSession } from '../account/session.tsx';
import { ApiFailure, matchPath, messageOf, postJson } from '../lib/api.ts';
import { timeOf } from '../lib/format.ts';
import { useKeptState } from '../lib/kept-state.ts';
import { useLive } from '../live/context.tsx';
import { addMessage, useChat } from '../live/queries.ts';
import { SendIcon } from '../ui/icons.tsx';
import { Empty, Problem, SkeletonRows } from '../ui/notice.tsx';

/** How close to the end still counts as reading the newest messages. */
const NEAR_END = 60;

function MessageList({ messages, ownId }: { messages: ChatMessage[]; ownId: string | undefined }) {
  const list = useRef<HTMLOListElement>(null);
  const [atEnd, setAtEnd] = useState(true);
  const newest = messages.at(-1)?.id;

  // Follows new messages, but leaves the list alone while a fan reads older ones.
  useLayoutEffect(() => {
    if (atEnd && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [atEnd, newest]);

  return (
    <div className="messages-frame">
      <ol
        ref={list}
        className="messages"
        aria-label="Messages"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the arrow keys must be able to scroll it
        tabIndex={0}
        onScroll={({ currentTarget: box }) =>
          setAtEnd(box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_END)
        }
      >
        {messages.map((message) => (
          <li key={message.id} data-own={message.userId === ownId || undefined}>
            <p className="message-by">
              <strong>{message.name}</strong> <time>{timeOf(message.createdAt)}</time>
            </p>
            <p className="message-text">{message.text}</p>
          </li>
        ))}
      </ol>
      {!atEnd && (
        <button type="button" className="to-newest" onClick={() => setAtEnd(true)}>
          Newest messages
        </button>
      )}
    </div>
  );
}

/** Counts down in seconds from whatever it is given. */
function useCountdown(): [number, (seconds: number) => void] {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (left <= 0) return;
    const timer = setTimeout(() => setLeft(left - 1), 1000);
    return () => clearTimeout(timer);
  }, [left]);
  return [left, setLeft];
}

function Composer() {
  const { signIn } = useSession();
  const { link } = useLive();
  const queries = useQueryClient();
  const [draft, setDraft] = useKeptState('chat-draft', '');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [wait, startWait] = useCountdown();
  const isLive = link === 'live';

  const send = async (event: FormEvent) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text || busy || wait > 0) return;
    setProblem(null);
    if (!(await signIn('Join in with a fan account.'))) return;
    setBusy(true);
    try {
      const { message } = await postJson<{ message: ChatMessage }>(matchPath('/chat'), { text });
      addMessage(queries, message);
      setDraft('');
    } catch (error) {
      // The draft stays, so a refused message can be changed and sent again.
      setProblem(messageOf(error));
      if (error instanceof ApiFailure && error.retryAfter) startWait(error.retryAfter);
    }
    setBusy(false);
  };

  return (
    <form className="composer" onSubmit={send}>
      {problem && (
        <p className="field-error" role="alert">
          {problem} <span className="only-you">Only you can see this.</span>
        </p>
      )}
      <div className="composer-row">
        <label className="visually-hidden" htmlFor="chat-text">
          Message
        </label>
        <input
          id="chat-text"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          maxLength={CHAT_LIMIT.maxLength}
          placeholder={isLive ? 'Say something about the match' : 'Chat is back when you are'}
          autoComplete="off"
          enterKeyHint="send"
          disabled={!isLive}
          readOnly={busy}
        />
        <button
          type="submit"
          className="button send"
          disabled={!isLive || busy || wait > 0 || !draft.trim()}
        >
          {wait > 0 ? <span>{wait} s</span> : <SendIcon />}
          <span className="visually-hidden">{busy ? 'Sending' : 'Send'}</span>
        </button>
      </div>
      {busy && <p className="hint">Checking your message…</p>}
    </form>
  );
}

export function ChatPanel() {
  const { user } = useSession();
  const chat = useChat();
  return (
    <div className="chat">
      <h2 className="visually-hidden">Fan chat</h2>
      {chat.data?.length ? (
        <MessageList messages={chat.data} ownId={user?.id} />
      ) : (
        <div className="messages-frame">
          {chat.isPending && <SkeletonRows rows={5} />}
          {chat.isError && (
            <Problem message={messageOf(chat.error)} onRetry={() => void chat.refetch()} />
          )}
          {chat.isSuccess && (
            <Empty title="Nobody has spoken yet">
              <p>Start it off. What did you make of that last ball?</p>
            </Empty>
          )}
        </div>
      )}
      <Composer />
    </div>
  );
}
