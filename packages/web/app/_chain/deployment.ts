import { parseDeployment } from "@kaasu/client";
import record from "../../../../deployments/testnet.json" with { type: "json" };

/** The live contracts. The record is checked field by field, so a damaged file stops the page instead of misleading it. */
export const deployment = parseDeployment(record);
