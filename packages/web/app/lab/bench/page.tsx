import type { Metadata } from "next";
import { Bench } from "./Bench";

export const metadata: Metadata = {
  title: "Necklace bench",
  robots: { index: false, follow: false },
};

export default function BenchPage() {
  return <Bench />;
}
