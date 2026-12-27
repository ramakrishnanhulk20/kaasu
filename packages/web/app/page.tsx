import { Hero } from "./_hero/Hero";
import { Cases } from "./_home/Cases";
import { Closing } from "./_home/Closing";
import { How } from "./_home/How";
import { Name } from "./_home/Name";
import { Promises } from "./_home/Promises";
import { Questions } from "./_home/Questions";
import { Footer } from "./_site/Footer";
import { Nav } from "./_site/Nav";
import { SmoothScroll } from "./_site/SmoothScroll";

export default function Home() {
  return (
    <div className="page">
      <SmoothScroll />
      <div className="wrap">
        <Nav />
      </div>
      <main>
        <Hero />
        <How />
        <Name />
        <Cases />
        <Promises />
        <Questions />
        <Closing />
      </main>
      <Footer />
    </div>
  );
}
