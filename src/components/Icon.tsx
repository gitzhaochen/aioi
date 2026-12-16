import type { ReactNode } from 'react';

export type IconName =
  | 'globe'
  | 'pin'
  | 'search'
  | 'close'
  | 'locate'
  | 'checkCircle'
  | 'error'
  | 'help'
  | 'compassOff'
  | 'assignmentLate'
  | 'cloudOff'
  | 'arrowRight';

const iconPaths: Record<IconName, ReactNode> = {
  globe: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c2.4 2.5 3.6 5.5 3.6 9s-1.2 6.5-3.6 9c-2.4-2.5-3.6-5.5-3.6-9S9.6 5.5 12 3Z" />
    </>
  ),
  pin: (
    <>
      <path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z" />
      <circle cx="12" cy="10" r="2.6" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4.5 4.5" />
    </>
  ),
  close: <path d="m6 6 12 12M18 6 6 18" />,
  locate: (
    <>
      <circle cx="12" cy="12" r="6" />
      <circle cx="12" cy="12" r="1.5" />
      <path d="M12 2v4M12 18v4M2 12h4M18 12h4" />
    </>
  ),
  checkCircle: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m8 12.2 2.6 2.6 5.4-5.4" />
    </>
  ),
  error: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5v5.5M12 16.2v.2" />
    </>
  ),
  help: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.7 9.2a2.4 2.4 0 1 1 4.1 1.7c-.9.8-1.8 1.3-1.8 2.6M12 16.2v.2" />
    </>
  ),
  compassOff: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m5 5 14 14M15.5 8.5l-2.1 4.9-4.9 2.1 2.1-4.9 4.9-2.1Z" />
    </>
  ),
  assignmentLate: (
    <>
      <rect x="5" y="5" width="14" height="16" rx="2" />
      <path d="M9 5V3h6v2M12 9v5M12 17v.2" />
    </>
  ),
  cloudOff: (
    <>
      <path d="M7.2 18.5h8.9a3.4 3.4 0 0 0 .7-6.7A5.7 5.7 0 0 0 7 10.5" />
      <path d="M4.5 7.5A5.8 5.8 0 0 1 10.6 4a5.7 5.7 0 0 1 5.1 3.2" />
      <path d="m4 4 16 16" />
    </>
  ),
  arrowRight: <path d="M4 12h15m-6-6 6 6-6 6" />,
};

export default function Icon({
  name,
  size = 20,
  className,
}: {
  name: IconName;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {iconPaths[name]}
    </svg>
  );
}
