import { useEffect, useState } from 'react';

const MATCH_TABS = ['live', 'scorecard'] as const;
const FAN_TABS = ['chat', 'ranks', 'ask'] as const;
export type MatchTab = (typeof MATCH_TABS)[number];
export type FanTab = (typeof FAN_TABS)[number];
export type TabName = MatchTab | FanTab;

/** A phone shows the last tab opened. A wide screen shows one of each kind, side by side. */
interface OpenTabs {
  last: TabName;
  match: MatchTab;
  fan: FanTab;
}

const find = <T extends string>(names: readonly T[], value: string): T | undefined =>
  names.find((name) => name === value);

function open(tabs: OpenTabs, name: string): OpenTabs {
  const match = find(MATCH_TABS, name);
  if (match) return { ...tabs, last: match, match };
  const fan = find(FAN_TABS, name);
  return fan ? { ...tabs, last: fan, fan } : tabs;
}

const inAddress = () => location.hash.slice(1);

/** The address remembers the open tab, so a reload or a shared link lands in the same place. */
export function useTabs() {
  const [tabs, setTabs] = useState(() =>
    open({ last: 'live', match: 'live', fan: 'chat' }, inAddress()),
  );
  useEffect(() => {
    const follow = () => setTabs((current) => open(current, inAddress()));
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, []);
  const select = (name: TabName) => {
    history.replaceState(null, '', `#${name}`);
    setTabs((current) => open(current, name));
  };
  return { tabs, select };
}
