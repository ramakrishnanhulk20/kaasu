import { Anek_Tamil } from "next/font/google";

/** One family draws the English and the Tamil, because the coin carries the product's name in Tamil letters. */
export const anek = Anek_Tamil({
  subsets: ["latin", "tamil"],
  axes: ["wdth"],
  display: "swap",
  variable: "--font-anek",
});
