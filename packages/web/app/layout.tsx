import type { Metadata } from "next";
import type { ReactNode } from "react";
import { anek } from "./fonts";
import "./globals.css";

export const metadata: Metadata = {
  title: "Kaasu: save for gold, keep it if the shop shuts",
  description:
    "Save for gold with your own jeweller, a little every month. Each payment becomes grams of gold held on Stellar in your name. The jeweller can see it and cannot take it.",
  openGraph: { siteName: "Kaasu", type: "website" },
  twitter: { card: "summary_large_image" },
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={anek.variable}>
      <body>{children}</body>
    </html>
  );
}
