import type { ReactNode } from "react";
import { PracticeProvider } from "../_practice/PracticeProvider";

export default function AppLayout({ children }: { children: ReactNode }) {
  return <PracticeProvider>{children}</PracticeProvider>;
}
