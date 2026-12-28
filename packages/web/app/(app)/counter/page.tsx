import type { Metadata } from "next";
import { Counter } from "../../_counter/Counter";
import { Nav } from "../../_site/Nav";

export const metadata: Metadata = { title: "The counter: Kaasu" };

export default function CounterPage() {
  return (
    <div className="page">
      <div className="wrap">
        <Nav place="counter" />
      </div>
      <main className="wrap ct-main">
        <header className="ct-head">
          <h1 className="section-title">The counter</h1>
          <p className="section-lead">Two people, one weight. The gold moves only when both agree.</p>
        </header>
        <Counter />
      </main>
    </div>
  );
}
