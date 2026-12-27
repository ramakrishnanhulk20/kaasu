import { Suspense } from "react";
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
        {/* Each section has its own boundary so React wakes them one at a time and the page can answer in between. */}
        <Suspense>
          <How />
        </Suspense>
        <Suspense>
          <Name />
        </Suspense>
        <Suspense>
          <Cases />
        </Suspense>
        <Suspense>
          <Promises />
        </Suspense>
        <Suspense>
          <Questions />
        </Suspense>
        <Suspense>
          <Closing />
        </Suspense>
      </main>
      <Footer />
    </div>
  );
}
