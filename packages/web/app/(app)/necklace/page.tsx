import type { Metadata } from "next";
import { Nav } from "../../_site/Nav";
import { NecklaceScreen } from "../../_practice/NecklaceScreen";

export const metadata: Metadata = { title: "My necklace: Kaasu" };

export default function NecklacePage() {
  return (
    <div className="page">
      <div className="wrap">
        <Nav place="necklace" />
      </div>
      <main className="wrap pr-main">
        <NecklaceScreen />
      </main>
    </div>
  );
}
