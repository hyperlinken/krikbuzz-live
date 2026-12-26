import type { AuthResponse } from '@krikbuzz/contracts';
import type { FormEvent } from 'react';
import { useState } from 'react';
import { messageOf, postJson } from '../lib/api.ts';
import { Dialog } from '../ui/dialog.tsx';

/** Named after the two endpoints they post to. */
export type AccountForm = 'signup' | 'login';

export function SignInDialog(props: {
  reason: string;
  /** The form to show first. The other is always one tap away. */
  form: AccountForm;
  onDone: (session: AuthResponse | null) => void;
}) {
  const [form, setForm] = useState(props.form);
  const isNew = form === 'signup';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError(null);
    try {
      props.onDone(await postJson<AuthResponse>(`/api/auth/${form}`, fields));
    } catch (failure) {
      setError(messageOf(failure));
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={isNew ? 'Create your fan account' : 'Welcome back'}
      onClose={() => props.onDone(null)}
    >
      <p className="muted">{props.reason}</p>
      <form className="form" onSubmit={submit}>
        {isNew && (
          <label>
            Name other fans will see
            <input name="name" autoComplete="nickname" required maxLength={40} />
          </label>
        )}
        <label>
          Email
          <input name="email" type="email" autoComplete="email" required maxLength={254} />
        </label>
        <label>
          Password
          <input
            name="password"
            type="password"
            autoComplete={isNew ? 'new-password' : 'current-password'}
            required
            minLength={isNew ? 8 : 1}
            maxLength={128}
            aria-describedby={isNew ? 'password-hint' : undefined}
          />
          {isNew && (
            <span id="password-hint" className="hint">
              At least 8 characters.
            </span>
          )}
        </label>
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="button" disabled={busy}>
          {busy ? 'One moment…' : isNew ? 'Create account' : 'Sign in'}
        </button>
      </form>
      <p className="switch">
        {isNew ? 'Already have an account?' : 'New here?'}{' '}
        <button
          type="button"
          className="link"
          onClick={() => {
            setForm(isNew ? 'login' : 'signup');
            setError(null);
          }}
        >
          {isNew ? 'Sign in' : 'Create an account'}
        </button>
      </p>
    </Dialog>
  );
}
