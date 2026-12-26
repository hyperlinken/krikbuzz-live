import { useState } from 'react';
import { Dialog } from '../ui/dialog.tsx';
import { UserIcon } from '../ui/icons.tsx';
import { useSession } from './session.tsx';

export function AccountButton() {
  const { user, signIn, signOut } = useSession();
  const [open, setOpen] = useState(false);
  if (!user) {
    return (
      <button
        type="button"
        className="account"
        onClick={() => signIn('Pick overs, climb the ranks and join the chat.', 'login')}
      >
        Sign in
      </button>
    );
  }
  return (
    <>
      <button type="button" className="account" onClick={() => setOpen(true)}>
        <UserIcon />
        <span className="account-name">{user.name}</span>
      </button>
      {open && (
        <Dialog title={user.name} onClose={() => setOpen(false)}>
          <p className="muted">Signed in as {user.email}</p>
          <button
            type="button"
            className="button-quiet"
            onClick={async () => {
              setOpen(false);
              await signOut();
            }}
          >
            Sign out
          </button>
        </Dialog>
      )}
    </>
  );
}
