import type { Metadata } from "next";
import type { ReactNode } from "react";
import priceServer from "../../../deployments/price-server.json" with { type: "json" };
import { anek } from "./fonts";
import "./globals.css";

export const metadata: Metadata = {
  // The public site and the public price server are one deployment, so its address is kept in one file.
  metadataBase: new URL(priceServer.url === "" ? "http://localhost:3100" : new URL(priceServer.url).origin),
  title: "Kaasu: save for gold, keep it if the shop shuts",
  description:
    "Save for gold with your own jeweller, a little every month. Each payment becomes grams of gold held on Stellar in your name. The jeweller can see it and cannot take it.",
  openGraph: { siteName: "Kaasu", type: "website" },
  twitter: { card: "summary_large_image" },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={anek.variable}>
      <body>{children}</body>
    </html>
  );
}
