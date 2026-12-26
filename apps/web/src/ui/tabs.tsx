import type { KeyboardEvent } from 'react';
import { useRef } from 'react';

export interface Tab<Id extends string> {
  id: Id;
  label: string;
  /** Unread items, shown next to the label. */
  count?: number;
}

export const tabId = (id: string) => `tab-${id}`;
export const panelId = (id: string) => `panel-${id}`;

/** A tab list that works with arrow keys, Home and End, and is a single stop for Tab. */
export function Tabs<Id extends string>(props: {
  label: string;
  tabs: Tab<Id>[];
  selected: Id;
  onSelect: (id: Id) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const { tabs, selected, onSelect } = props;

  const move = (event: KeyboardEvent) => {
    const current = tabs.findIndex((tab) => tab.id === selected);
    const targets: Record<string, number> = {
      ArrowRight: (current + 1) % tabs.length,
      ArrowLeft: (current - 1 + tabs.length) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    };
    const next = tabs[targets[event.key] ?? -1];
    if (!next) return;
    event.preventDefault();
    onSelect(next.id);
    list.current?.querySelector<HTMLElement>(`#${tabId(next.id)}`)?.focus();
  };

  return (
    <div className="tabs" role="tablist" aria-label={props.label} ref={list} onKeyDown={move}>
      {tabs.map(({ id, label, count = 0 }) => (
        <button
          key={id}
          type="button"
          role="tab"
          id={tabId(id)}
          aria-selected={id === selected}
          aria-controls={panelId(id)}
          tabIndex={id === selected ? 0 : -1}
          onClick={() => onSelect(id)}
        >
          {label}
          {count > 0 && (
            <span className="tab-count">
              {count > 99 ? '99+' : count}
              <span className="visually-hidden"> new</span>
            </span>
          )}
        </button>
      ))}
    </div>
  );
}
