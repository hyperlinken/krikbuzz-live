import type { AuthResponse, PublicUser } from '@krikbuzz/contracts';
import { useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { postJson, renewSession, setToken, whenSignedOut } from '../lib/api.ts';
import { PICKS } from '../live/queries.ts';
import type { AccountForm } from './sign-in-dialog.tsx';
import { SignInDialog } from './sign-in-dialog.tsx';

/** Remembers only that someone signed in here before, so guests cause no pointless request. */
const RETURNING = 'krikbuzz:returning';

interface Session {
  user: PublicUser | null;
  /**
   * Resolves true once there is a signed-in fan, asking them to sign up or in if need be.
   * Resolves false if they close the dialog.
   */
  signIn: (reason: string, form?: AccountForm) => Promise<boolean>;
  signOut: () => Promise<void>;
}

const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession needs a SessionProvider');
  return session;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const queries = useQueryClient();
  const [user, setUser] = useState<PublicUser | null>(null);
  const [asking, setAsking] = useState<{
    reason: string;
    form: AccountForm;
    answer: (signedIn: boolean) => void;
  } | null>(null);

  const leave = useCallback(() => {
    setToken(null);
    setUser(null);
    localStorage.removeItem(RETURNING);
    queries.removeQueries({ queryKey: PICKS });
  }, [queries]);

  useEffect(() => {
    whenSignedOut(leave);
    if (!localStorage.getItem(RETURNING)) return;
    renewSession().then(
      (session) => (session ? setUser(session.user) : leave()),
      // Offline. The hint stays, so the next visit can try again.
      () => {},
    );
  }, [leave]);

  const session = useMemo<Session>(
    () => ({
      user,
      signIn: (reason, form = 'signup') =>
        user ? Promise.resolve(true) : new Promise((answer) => setAsking({ reason, form, answer })),
      signOut: async () => {
        await postJson('/api/auth/logout').catch(() => {});
        leave();
      },
    }),
    [user, leave],
  );

  const finish = (signedIn: AuthResponse | null) => {
    if (signedIn) {
      setToken(signedIn.token);
      setUser(signedIn.user);
      localStorage.setItem(RETURNING, '1');
    }
    asking?.answer(signedIn !== null);
    setAsking(null);
  };

  return (
    <SessionContext value={session}>
      {children}
      {asking && <SignInDialog reason={asking.reason} form={asking.form} onDone={finish} />}
    </SessionContext>
  );
}
