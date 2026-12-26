import type {
  ChatMessage,
  LeaderboardEvent,
  LeaderboardRow,
  OwnPredictions,
} from '@krikbuzz/contracts';
import type { QueryClient } from '@tanstack/react-query';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getJson, matchPath } from '../lib/api.ts';

const CHAT = ['chat'];
const RANKS = ['ranks', 'now'];
export const PICKS = ['picks'];
const KEPT_MESSAGES = 200;

export interface Ranks {
  leaderboard: LeaderboardRow[];
  cycleId: number;
  asOfSeq: number;
}

/** Merges by id, so a message that arrives over HTTP and over the socket appears once. */
export function mergeMessages(known: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const byId = new Map([...known, ...incoming].map((message) => [message.id, message]));
  return [...byId.values()].sort((a, b) => a.id - b.id).slice(-KEPT_MESSAGES);
}

/** Ranks read before a ball must never replace ranks from after it. */
const newer = (known: Ranks | undefined, incoming: Ranks): Ranks =>
  known && known.asOfSeq > incoming.asOfSeq ? known : incoming;

export function addMessage(queries: QueryClient, message: ChatMessage): void {
  queries.setQueryData<ChatMessage[]>(CHAT, (known = []) => mergeMessages(known, [message]));
}

export function takeRanks(queries: QueryClient, event: LeaderboardEvent): void {
  queries.setQueryData<Ranks>(RANKS, (known) =>
    newer(known, { leaderboard: event.rows, cycleId: event.cycleId, asOfSeq: event.asOfSeq }),
  );
  // An over has been scored, so this fan's own points may have changed as well.
  void queries.invalidateQueries({ queryKey: PICKS });
}

/** Fetches again whatever the socket may have missed. */
export function refreshAll(queries: QueryClient): void {
  for (const queryKey of [CHAT, RANKS, PICKS]) void queries.invalidateQueries({ queryKey });
}

export function useChat() {
  const queries = useQueryClient();
  return useQuery({
    queryKey: CHAT,
    queryFn: async () => {
      const { messages } = await getJson<{ messages: ChatMessage[] }>(matchPath('/chat'));
      // The socket may have added messages while this request was on its way.
      return mergeMessages(queries.getQueryData<ChatMessage[]>(CHAT) ?? [], messages);
    },
  });
}

export function useRanks() {
  const queries = useQueryClient();
  return useQuery({
    queryKey: RANKS,
    queryFn: async () => {
      const ranks = await getJson<Ranks>(matchPath('/leaderboard'));
      return newer(queries.getQueryData<Ranks>(RANKS), ranks);
    },
  });
}

/** The final ranks of an earlier game. They can no longer change. */
export function useFinalRanks(cycleId: number | null) {
  return useQuery({
    queryKey: ['ranks', cycleId],
    queryFn: () => getJson<Ranks>(matchPath(`/leaderboard?cycleId=${cycleId}`)),
    enabled: cycleId !== null,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export function usePicks(signedIn: boolean) {
  return useQuery({
    queryKey: PICKS,
    queryFn: () => getJson<OwnPredictions>(matchPath('/predictions/me')),
    enabled: signedIn,
  });
}
