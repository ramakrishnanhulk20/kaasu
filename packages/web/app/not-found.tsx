import Link from "next/link";
import { Nav } from "./_site/Nav";
import { SmoothScroll } from "./_site/SmoothScroll";
import "./_site/footer.css";

export default function NotFound() {
  return (
    <div className="page">
      <SmoothScroll carriesLinks />
      <div className="wrap">
        <Nav />
      </div>
      <main className="wrap lost">
        <div className="lost-panel">
          <h1 className="lost-title">This door is shut.</h1>
          <p className="lost-text">The page you asked for is not here. Your gold is not affected.</p>
          <Link href="/" className="btn btn-main">
            Back to the start
          </Link>
        </div>
      </main>
    </div>
  );
}
