import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Link from "next/link";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "NoCap: claimed vs real agent revenue",
  description: "Agent directory and audited revenue, read live from Sepolia, ENS and IPFS",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="flex min-h-full flex-col font-sans">
        <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-3 focus:bg-paper focus:px-3 focus:py-1">
          Skip to content
        </a>
        <header className="border-b border-rule/70">
          <nav aria-label="Main" className="mx-auto flex w-full max-w-6xl items-baseline gap-6 px-5 py-4 text-sm sm:px-8">
            <Link href="/" className="mr-auto text-base font-semibold tracking-tight text-ink">
              NoCap
            </Link>
            <Link href="/" className="text-ink-2 hover:text-ink">Directory</Link>
            <Link href="/governance" className="text-ink-2 hover:text-ink">Governance</Link>
          </nav>
        </header>
        <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-5 pb-16 pt-8 sm:px-8 sm:pt-12">
          {children}
        </main>
        <footer className="border-t border-rule/70">
          <p className="mx-auto w-full max-w-6xl px-5 py-5 text-xs text-ink-2 sm:px-8">
            Every figure here is read live from Sepolia, ENS and IPFS when the page loads. Nothing is typed in by hand.
          </p>
        </footer>
      </body>
    </html>
  );
}
