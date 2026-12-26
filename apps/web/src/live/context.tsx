import type { MatchSnapshot, StoredBall } from '@krikbuzz/contracts';
import type { QueryClient } from '@tanstack/react-query';
import { useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react';
import { getJson, MATCH_ID, matchPath } from '../lib/api.ts';
import type { LiveSocket, LiveState } from './live-match.ts';
import { LiveMatch } from './live-match.ts';
import { addMessage, refreshAll, takeRanks } from './queries.ts';
import { savedFeed } from './saved-feed.ts';

function openSocket(since: number): LiveSocket {
  const url = new URL('/ws', location.href);
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  url.search = new URLSearchParams({ matchId: MATCH_ID, since: String(since) }).toString();
  return new WebSocket(url) as LiveSocket;
}

function createLiveMatch(queries: QueryClient): LiveMatch {
  return new LiveMatch({
    readState: () => getJson<MatchSnapshot>(matchPath('/state')),
    readBalls: async (since) =>
      (await getJson<{ balls: StoredBall[] }>(matchPath(`/balls?since=${since}`))).balls,
    openSocket,
    store: savedFeed(MATCH_ID),
    isOnline: () => navigator.onLine,
    onEvent: (event) => {
      if (event.type === 'chat') addMessage(queries, event.message);
      else takeRanks(queries, event);
    },
    onCaughtUp: () => refreshAll(queries),
  });
}

/** Signs that somebody is there. Not `scroll`, which also fires when new balls move the page. */
const TOUCHES = ['pointerdown', 'keydown', 'wheel', 'focus'] as const;

const LiveContext = createContext<LiveMatch | null>(null);

/** Owns the one live connection for the whole page, whatever is on screen. */
export function LiveProvider({ children }: { children: ReactNode }) {
  const queries = useQueryClient();
  const [match] = useState(() => createLiveMatch(queries));

  useEffect(() => {
    void match.start();
    if (document.visibilityState === 'hidden') match.hide();
    const touch = () => match.touch();
    const found = () => match.foundNetwork();
    // Fires on every load too. It only matters when the page returns from the back-forward cache.
    const restored = (event: PageTransitionEvent) => event.persisted && match.resume();
    const lost = () => match.lostNetwork();
    const visibility = () => {
      if (document.visibilityState === 'visible') match.resume();
      else match.hide();
    };
    for (const type of TOUCHES) window.addEventListener(type, touch, { passive: true });
    window.addEventListener('online', found);
    window.addEventListener('offline', lost);
    window.addEventListener('pageshow', restored);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      for (const type of TOUCHES) window.removeEventListener(type, touch);
      window.removeEventListener('online', found);
      window.removeEventListener('offline', lost);
      window.removeEventListener('pageshow', restored);
      document.removeEventListener('visibilitychange', visibility);
      match.stop();
    };
  }, [match]);

  return <LiveContext value={match}>{children}</LiveContext>;
}

export function useLiveMatch(): LiveMatch {
  const match = useContext(LiveContext);
  if (!match) throw new Error('useLiveMatch needs a LiveProvider');
  return match;
}

export function useLive(): LiveState {
  const match = useLiveMatch();
  return useSyncExternalStore(match.subscribe, match.getState);
}
