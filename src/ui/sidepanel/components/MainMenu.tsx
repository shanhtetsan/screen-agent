import React, { useEffect, useState } from 'react';
import { listAllQuickActions } from '../quickActions';
import { IconGrid, IconBolt, IconHistory, IconSettings, IconHelp, IconChevronRight } from './MenuIcons';

export type MainScreen = 'chat' | 'capabilities' | 'quickActions' | 'chatHistory' | 'settings' | 'about';

interface Props {
  onNavigate: (screen: MainScreen) => void;
}

interface MenuRow {
  screen: MainScreen;
  Icon: React.ComponentType;
  title: string;
  subtitle: string;
}

export default function MainMenu({ onNavigate }: Props): React.ReactElement {
  const [quickActionsSubtitle, setQuickActionsSubtitle] = useState('Loading…');

  useEffect(() => {
    let cancelled = false;

    function refresh() {
      void listAllQuickActions().then((actions) => {
        if (cancelled) return;
        if (actions.length === 0) {
          setQuickActionsSubtitle('None saved yet');
          return;
        }
        const siteCount = new Set(actions.map((a) => a.domain)).size;
        setQuickActionsSubtitle(
          `${actions.length} saved across ${siteCount} site${siteCount !== 1 ? 's' : ''}`,
        );
      });
    }

    refresh();

    // Keep the count fresh if a quick action is saved/deleted while this menu
    // stays mounted (e.g. a save-prompt accepted from the chat screen).
    function onStorageChanged(changes: Record<string, chrome.storage.StorageChange>, area: string) {
      if (area === 'local' && 'quickActions' in changes) refresh();
    }
    chrome.storage.onChanged.addListener(onStorageChanged);

    return () => {
      cancelled = true;
      chrome.storage.onChanged.removeListener(onStorageChanged);
    };
  }, []);

  const rows: MenuRow[] = [
    {
      screen: 'capabilities',
      Icon: IconGrid,
      title: 'Capabilities',
      subtitle: 'See everything Screen Agent can do',
    },
    {
      screen: 'quickActions',
      Icon: IconBolt,
      title: 'Quick actions',
      subtitle: quickActionsSubtitle,
    },
    {
      screen: 'chatHistory',
      Icon: IconHistory,
      title: 'Chat history',
      subtitle: 'Revisit past conversations',
    },
    {
      screen: 'settings',
      Icon: IconSettings,
      title: 'Settings',
      subtitle: 'Voice speed, screen reader mode',
    },
    {
      screen: 'about',
      Icon: IconHelp,
      title: 'About',
      subtitle: 'Version, privacy, credits',
    },
  ];

  return (
    <nav
      aria-label="Main menu"
      className="flex flex-col gap-1 px-2 pb-2 border-t border-gray-800 pt-2"
    >
      {rows.map(({ screen, Icon, title, subtitle }) => (
        <button
          key={screen}
          type="button"
          onClick={() => onNavigate(screen)}
          aria-label={`${title}. ${subtitle}`}
          className={[
            'flex items-center gap-3 w-full px-3 py-2.5 rounded-lg text-left',
            'bg-gray-800/50 hover:bg-gray-800 border border-gray-700/50',
            'transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-green-400',
          ].join(' ')}
        >
          <span aria-hidden="true" className="flex-none text-green-400">
            <Icon />
          </span>
          <span className="flex flex-col min-w-0 flex-1">
            <span className="text-base font-medium text-gray-100">{title}</span>
            <span className="text-sm text-gray-400 truncate">{subtitle}</span>
          </span>
          <span aria-hidden="true" className="flex-none text-gray-500">
            <IconChevronRight />
          </span>
        </button>
      ))}
    </nav>
  );
}
