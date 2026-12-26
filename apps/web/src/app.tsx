import type { ReactNode, Ref } from 'react';
import { useEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { AskPanel } from './ask/ask-panel.tsx';
import { ChatPanel } from './chat/chat-panel.tsx';
import { useUnread } from './chat/use-unread.ts';
import { LiveFeed } from './feed/live-feed.tsx';
import { teamOf } from './lib/format.ts';
import { useIsWide } from './lib/media.ts';
import { HEADER_HEIGHT, scrollToTop, trackTop, useScrolledPast } from './lib/scrolled-past.ts';
import { useLive } from './live/context.tsx';
import type { Feed } from './live/feed.ts';
import { Announcer } from './match/announcer.tsx';
import { FirstLoad, StaleBanner } from './match/connection-states.tsx';
import { Header } from './match/header.tsx';
import { Hero } from './match/hero.tsx';
import { ScorecardPanel } from './match/scorecard.tsx';
import type { TabName } from './match/use-tabs.ts';
import { useTabs } from './match/use-tabs.ts';
import { PredictionCard } from './predict/prediction-card.tsx';
import { RanksPanel } from './ranks/ranks-panel.tsx';
import type { Tab } from './ui/tabs.tsx';
import { panelId, Tabs, tabId } from './ui/tabs.tsx';

const LABELS: Record<TabName, string> = {
  live: 'Live',
  scorecard: 'Scorecard',
  chat: 'Chat',
  ranks: 'Ranks',
  ask: 'Ask',
};

function panelFor(name: TabName, feed: Feed): ReactNode {
  switch (name) {
    case 'live':
      return <LiveFeed feed={feed} />;
    case 'scorecard':
      return <ScorecardPanel feed={feed} />;
    case 'chat':
      return <ChatPanel />;
    case 'ranks':
      return <RanksPanel feed={feed} />;
    case 'ask':
      return <AskPanel feed={feed} />;
  }
}

function TabbedPanels<Name extends TabName>(props: {
  label: string;
  names: Name[];
  open: Name;
  onOpen: (name: Name) => void;
  unread: number;
  feed: Feed;
  /** On a phone, an opened panel moves up to use the whole screen. */
  fillsScreen?: boolean;
}) {
  const start = useRef<HTMLDivElement>(null);
  const tabs = props.names.map<Tab<Name>>((id) => ({
    id,
    label: LABELS[id],
    ...(id === 'chat' ? { count: props.unread } : {}),
  }));
  const open = (name: Name) => {
    // Render first. The new panel decides how far the page can scroll.
    flushSync(() => props.onOpen(name));
    const top = start.current?.getBoundingClientRect().top ?? 0;
    // Deep in one panel, the next one opens at its own beginning.
    if (top < HEADER_HEIGHT) start.current?.scrollIntoView({ block: 'start' });
    else if (props.fillsScreen) scrollToTop(start.current);
  };
  return (
    <div className="tabbed">
      <div ref={start} className="tabbed-start" />
      <Tabs label={props.label} tabs={tabs} selected={props.open} onSelect={open} />
      <div
        key={props.open}
        role="tabpanel"
        id={panelId(props.open)}
        aria-labelledby={tabId(props.open)}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a keyboard has to scroll panels too
        tabIndex={0}
        className={`panel panel-${props.open}`}
      >
        {panelFor(props.open, props.feed)}
      </div>
    </div>
  );
}

function Match({ feed, scoreRef }: { feed: Feed; scoreRef: Ref<HTMLElement> }) {
  const isWide = useIsWide();
  const { tabs, select } = useTabs();
  const unread = useUnread((isWide ? tabs.fan : tabs.last) === 'chat');
  const shared = { feed, unread, onOpen: select };
  if (!isWide) {
    return (
      <>
        <Hero feed={feed} scoreRef={scoreRef} />
        <PredictionCard feed={feed} />
        <TabbedPanels
          {...shared}
          label="Match"
          names={['live', 'scorecard', 'chat', 'ranks', 'ask']}
          open={tabs.last}
          fillsScreen
        />
      </>
    );
  }
  return (
    <>
      <Hero feed={feed} scoreRef={scoreRef} />
      <div className="columns">
        <TabbedPanels {...shared} label="Match" names={['live', 'scorecard']} open={tabs.match} />
        <aside ref={trackTop} className="rail" aria-label="Fan zone">
          <PredictionCard feed={feed} />
          <TabbedPanels
            {...shared}
            label="Fan zone"
            names={['chat', 'ranks', 'ask']}
            open={tabs.fan}
          />
        </aside>
      </div>
    </>
  );
}

export function App() {
  const { feed } = useLive();
  const [scoreRef, scoreIsHidden] = useScrolledPast(HEADER_HEIGHT);

  const score = feed?.balls.at(-1)?.score;
  const team = feed && teamOf(feed.teams, feed.balls.at(-1)?.battingTeam ?? '').short;
  useEffect(() => {
    if (score) document.title = `${team} ${score.runs}/${score.wickets} · Krikbuzz Live`;
  }, [score, team]);

  return (
    <>
      <Header showScore={scoreIsHidden} />
      <StaleBanner />
      <main>{feed ? <Match feed={feed} scoreRef={scoreRef} /> : <FirstLoad />}</main>
      <Announcer />
    </>
  );
}
