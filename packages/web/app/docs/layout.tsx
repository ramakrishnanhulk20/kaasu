import { DocsLayout } from "fumadocs-ui/layouts/docs";
import type { ReactNode } from "react";
import { source } from "../../lib/source";
import { DocsProvider } from "../_docs/Provider";
import { Footer } from "../_site/Footer";
import { Nav } from "../_site/Nav";
import "../_docs/docs.css";

export default function DocsRoot({ children }: { children: ReactNode }) {
  return (
    <div className="page dx">
      <div className="dx-top">
        <div className="wrap">
          <Nav place="docs" />
        </div>
      </div>
      <div className="dx-shell">
        <DocsProvider>
          <DocsLayout tree={source.getPageTree()} nav={{ title: "Docs", url: "/docs" }} themeSwitch={{ enabled: false }} tabs={false}>
            {children}
          </DocsLayout>
        </DocsProvider>
      </div>
      <Footer />
    </div>
  );
}
