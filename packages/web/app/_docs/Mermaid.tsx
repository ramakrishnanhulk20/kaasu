"use client";

import { useEffect, useId, useState } from "react";
import type { CSSProperties } from "react";

type Drawing = { kind: "waiting" } | { kind: "drawn"; svg: string; width: number } | { kind: "failed" };

const token = (style: CSSStyleDeclaration, name: string) => style.getPropertyValue(name).trim();

/**
 * Draws one diagram in the product's colours. The library is fetched only
 * when a diagram is on the page, and when it cannot draw, the reader still
 * gets the text the diagram was made from.
 */
export function Mermaid({ chart, title }: { chart: string; title: string }) {
  const id = `dx-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const [drawing, setDrawing] = useState<Drawing>({ kind: "waiting" });

  useEffect(() => {
    let current = true;
    const draw = async () => {
      try {
        const [{ default: mermaid }] = await Promise.all([import("mermaid"), document.fonts.ready]);
        const style = getComputedStyle(document.documentElement);
        const stage = token(style, "--stage");
        const stageText = token(style, "--stage-text");
        const gold = token(style, "--gold-deep");
        const paper = token(style, "--paper");
        const ink = token(style, "--ink");
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: "base",
          fontFamily: getComputedStyle(document.body).fontFamily,
          flowchart: { useMaxWidth: false, nodeSpacing: 28, rankSpacing: 36, padding: 10, wrappingWidth: 150 },
          // Wrapped messages keep the picture close to the width of the page, so its words stay readable.
          sequence: { useMaxWidth: false, wrap: true, width: 104, actorMargin: 22, messageMargin: 34 },
          themeVariables: {
            fontSize: "15px",
            background: paper,
            primaryColor: stage,
            primaryTextColor: stageText,
            primaryBorderColor: token(style, "--stage-glow"),
            secondaryColor: stage,
            tertiaryColor: paper,
            lineColor: gold,
            textColor: ink,
            edgeLabelBackground: paper,
            clusterBkg: token(style, "--card"),
            clusterBorder: token(style, "--line"),
            actorBkg: stage,
            actorTextColor: stageText,
            actorBorder: token(style, "--stage-glow"),
            actorLineColor: gold,
            signalColor: gold,
            signalTextColor: ink,
            labelBoxBkgColor: paper,
            labelBoxBorderColor: gold,
            labelTextColor: ink,
            loopTextColor: ink,
            noteBkgColor: token(style, "--card"),
            noteTextColor: ink,
            noteBorderColor: token(style, "--line"),
            activationBkgColor: token(style, "--line"),
            activationBorderColor: gold,
            sequenceNumberColor: stageText,
          },
        });
        const { svg } = await mermaid.render(id, chart);
        // The picture never grows past the size it was drawn at, or its words would swell.
        const width = Number(/viewBox="[-\d.]+ [-\d.]+ ([\d.]+)/.exec(svg)?.[1] ?? 0);
        if (current) setDrawing({ kind: "drawn", svg, width });
      } catch {
        if (current) setDrawing({ kind: "failed" });
      }
    };
    void draw();
    return () => {
      current = false;
    };
  }, [chart, id]);

  if (drawing.kind === "failed") {
    return (
      <figure className="dx-diagram" aria-label={title}>
        <p className="dx-diagram-note" role="status">
          The picture could not be drawn. This is the text it is made from.
        </p>
        <pre className="dx-diagram-text">{chart}</pre>
      </figure>
    );
  }

  return (
    <figure className="dx-diagram" aria-label={title} data-state={drawing.kind}>
      {drawing.kind === "drawn" ? (
        <div
          className="dx-diagram-scroll"
          tabIndex={0}
          role="img"
          aria-label={title}
          style={drawing.width > 0 ? ({ "--natural": `${drawing.width}px` } as CSSProperties) : undefined}
          dangerouslySetInnerHTML={{ __html: drawing.svg }}
        />
      ) : (
        <p className="dx-diagram-note" role="status">
          Drawing the diagram
        </p>
      )}
    </figure>
  );
}
