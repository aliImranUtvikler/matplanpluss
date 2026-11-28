import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Matplan & Tilbuds-Radar | 100% Vegansk & Peanøttfri',
  description:
    'Smart ukentlig matplanlegging, inventaroversikt og ruteoptimalisert tilbudsradar for REMA 1000, KIWI, MENY, Coop Extra, Spar, Joker og Oda.',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="no">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@0,9..144,400..600;1,9..144,400&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="min-h-screen bg-[#FAF7F2] text-[#26221E] font-sans flex flex-col selection:bg-[#EBF1EC] selection:text-[#26221E]">
        {children}
      </body>
    </html>
  );
}
