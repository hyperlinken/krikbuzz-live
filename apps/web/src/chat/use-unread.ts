import { useState } from 'react';
import { useSession } from '../account/session.tsx';
import { useChat } from '../live/queries.ts';

/** Messages from other fans since the chat was last on screen. History does not count. */
export function useUnread(isOpen: boolean): number {
  const { user } = useSession();
  const { data: messages } = useChat();
  const [readThrough, setReadThrough] = useState<number | null>(null);
  const newest = messages?.at(-1)?.id ?? 0;
  if (messages && (isOpen || readThrough === null) && readThrough !== newest) {
    setReadThrough(newest);
  }
  if (!messages || readThrough === null || isOpen) return 0;
  return messages.filter(({ id, userId }) => id > readThrough && userId !== user?.id).length;
}
