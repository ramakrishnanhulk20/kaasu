import { Hero } from "./_hero/Hero";
import { Nav } from "./_site/Nav";

export default function Home() {
  return (
    <div className="page">
      <div className="wrap">
        <Nav />
      </div>
      <main>
        <Hero />
      </main>
    </div>
  );
}
