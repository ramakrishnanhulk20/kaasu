import { Anek_Tamil, Arima, Hind_Madurai, Tiro_Tamil } from "next/font/google";

// Anek Tamil is the default face of every page, so it is the only one loaded up front.
// The others load when a look that uses them is chosen.
export const anek = Anek_Tamil({
  subsets: ["latin", "tamil"],
  axes: ["wdth"],
  display: "swap",
  variable: "--font-anek",
});

export const tiro = Tiro_Tamil({
  subsets: ["latin", "tamil"],
  weight: "400",
  display: "swap",
  variable: "--font-tiro",
  preload: false,
});

export const arima = Arima({
  subsets: ["latin", "tamil"],
  display: "swap",
  variable: "--font-arima",
  preload: false,
});

export const hind = Hind_Madurai({
  subsets: ["latin", "tamil"],
  weight: ["400", "600"],
  display: "swap",
  variable: "--font-hind",
  preload: false,
});
