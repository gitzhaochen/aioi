import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { Fira_Code, Manrope, Public_Sans } from 'next/font/google';
import './globals.css';

const publicSans = Public_Sans({
  subsets: ['latin'],
  weight: ['600', '700'],
  variable: '--font-public-sans',
  display: 'swap',
});

const manrope = Manrope({
  subsets: ['latin'],
  weight: ['400', '600'],
  variable: '--font-manrope',
  display: 'swap',
});

const firaCode = Fira_Code({
  subsets: ['latin'],
  weight: ['500'],
  variable: '--font-fira-code',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'AIOI online service — Claim location and repairer matching',
  description:
    'Confirm your New Zealand repair service zone and find nearby approved repairers for an incident address.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en-NZ"
      className={`${publicSans.variable} ${manrope.variable} ${firaCode.variable}`}
    >
      <body>
        <a className="skip-link" href="#main">
          Skip to claim location form
        </a>
        {children}
      </body>
    </html>
  );
}
