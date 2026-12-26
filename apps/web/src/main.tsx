import './styles/base.css';
import './styles/match.css';
import './styles/fans.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { SessionProvider } from './account/session.tsx';
import { App } from './app.tsx';
import { LiveProvider } from './live/context.tsx';

const queries = new QueryClient({
  defaultOptions: {
    // The live connection decides when to refresh, not the window. Requests made offline fail at
    // once: by default they would wait and be sent later, when they no longer make sense.
    queries: { networkMode: 'always', refetchOnWindowFocus: false, refetchOnReconnect: false },
  },
});

const root = document.getElementById('root');
if (!root) throw new Error('The page has no #root element');
createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queries}>
      <SessionProvider>
        <LiveProvider>
          <App />
        </LiveProvider>
      </SessionProvider>
    </QueryClientProvider>
  </StrictMode>,
);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  // Without it the app still works online, so a failure here is not worth interrupting anyone.
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
