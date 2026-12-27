import type { Metadata } from "next";
import type { ReactNode } from "react";
import { anek, arima, hind, tiro } from "./fonts";
import "./globals.css";

export const metadata: Metadata = {
  title: "Kaasu: save for gold, keep it if the shop shuts",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${anek.variable} ${tiro.variable} ${arima.variable} ${hind.variable}`}>
      <body>{children}</body>
    </html>
  );
}
