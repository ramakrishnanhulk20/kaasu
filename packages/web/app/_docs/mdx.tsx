import { Step, Steps } from "fumadocs-ui/components/steps";
import defaultMdxComponents from "fumadocs-ui/mdx";
import type { MDXComponents } from "mdx/types";
import { Address, ArchitectureIntro, ContractList, Diagram, Err, ErrorTable, Fact, FromReadme, PriceSource, Proof, RefusalList, Transactions, Tx, Wasm } from "./blocks";

export function getMDXComponents(components?: MDXComponents) {
  return {
    ...defaultMdxComponents,
    Steps,
    Step,
    Address,
    Wasm,
    Tx,
    Transactions,
    Fact,
    Err,
    ErrorTable,
    FromReadme,
    Proof,
    RefusalList,
    Diagram,
    ArchitectureIntro,
    ContractList,
    PriceSource,
    ...components,
  } satisfies MDXComponents;
}
