import type { ReactNode } from 'react';
import { useId, useLayoutEffect, useRef } from 'react';
import { CloseIcon } from './icons.tsx';

/** A native modal dialog. The browser traps focus, handles Escape and puts focus back after. */
export function Dialog(props: {
  title: string;
  onClose: () => void;
  wide?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  // A layout effect cleans up while the dialog is still in the page. Closing it any later would
  // leave the browser nowhere to return the focus from.
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={props.wide ? 'dialog dialog-wide' : 'dialog'}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        props.onClose();
      }}
    >
      <div className="dialog-head">
        <h2 id={titleId}>{props.title}</h2>
        <button type="button" className="icon-button" onClick={props.onClose}>
          <CloseIcon />
          <span className="visually-hidden">Close</span>
        </button>
      </div>
      {props.children}
    </dialog>
  );
}
