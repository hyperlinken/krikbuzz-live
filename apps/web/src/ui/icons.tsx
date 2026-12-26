import type { ReactNode } from 'react';

/** A decorative line icon. The control around it always has its own text or label. */
function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      className="icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

export const UserIcon = () => (
  <Icon>
    <circle cx="12" cy="8" r="4" />
    <path d="M4 20c1.5-3.5 4.5-5 8-5s6.5 1.5 8 5" />
  </Icon>
);

export const CloseIcon = () => (
  <Icon>
    <path d="M6 6l12 12M18 6L6 18" />
  </Icon>
);

export const SendIcon = () => (
  <Icon>
    <path d="M5 12h13M12 5l7 7-7 7" />
  </Icon>
);

export const MicIcon = () => (
  <Icon>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
  </Icon>
);

export const UpIcon = () => (
  <Icon>
    <path d="M12 19V5M6 11l6-6 6 6" />
  </Icon>
);

export const CheckIcon = () => (
  <Icon>
    <path d="M5 13l4.5 4.5L19 7" />
  </Icon>
);

/** A cricket ball seen from above its seam. The same drawing as public/icon.svg. */
export const Logo = () => (
  <svg aria-hidden="true" className="logo" viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="30" />
    <g fill="none" strokeLinecap="round">
      <path d="M13 41 51 23" strokeWidth="5" />
      <path d="M14.5 33.5 43 20" strokeWidth="2.5" strokeDasharray="4 4.2" />
      <path d="M21 44 49.5 30.5" strokeWidth="2.5" strokeDasharray="4 4.2" />
    </g>
  </svg>
);
