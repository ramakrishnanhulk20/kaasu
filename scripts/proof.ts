import { spawn } from "node:child_process";
import { join } from "node:path";
import { connectTestnet } from "../packages/client/src/network.ts";
import { isEntry, runScript } from "./cli.ts";
import { FRESH_AT_ENV, freshPrice } from "./fresh-price.ts";
import { ROOT, readRecord } from "./record.ts";

type Part = { script: string; claim: string };
type Outcome = Part & { ok: boolean; seconds: number; output: string };

const PARTS: Part[] = [
  { script: "check-deployment.ts", claim: "Nobody can create gold or dollars by hand, us included, and no way to was left behind" },
  { script: "first-payment.ts", claim: "A payment buys the right gold at the price Reflector published on the live network" },
  { script: "crowd.ts", claim: "Eight families at two shops all get in, pay and go home at once" },
  { script: "collection-day.ts", claim: "A silent shop loses its bonus, a late family loses it too, a shop that answers keeps it" },
  { script: "refusals.ts", claim: "Thefts and forbidden actions are refused, for the right reason" },
];

/**
 * Runs every live check at the same time and passes only when all of them do.
 * Running together is part of the proof: each one is a crowd for the others.
 */
async function proof(): Promise<boolean> {
  console.log("Kaasu: every claim, checked on the live test network. A few minutes.\n");
  // Copied once here for all of them, so five scripts do not race to copy it at the same moment.
  await freshPrice(await connectTestnet(), readRecord());
  const freshAt = String(Date.now());
  const outcomes = await Promise.all(PARTS.map((part) => run(part, freshAt)));
  for (const { claim, ok, seconds } of outcomes) console.log(`  ${ok ? "ok  " : "FAIL"}  ${claim} (${seconds} s)`);
  for (const { script, ok, output } of outcomes) if (!ok) console.log(`\n--- ${script}\n${output.trim()}`);
  const refused = outcomes.find(({ script }) => script === "refusals.ts");
  if (refused?.ok) console.log(`\n${refused.output.trim()}`);
  const passed = outcomes.every(({ ok }) => ok);
  console.log(passed ? "\nEvery claim held. Details with links are in the proof folder." : "\nAt least one claim did NOT hold.");
  return passed;
}

function run(part: Part, freshAt: string): Promise<Outcome> {
  const started = Date.now();
  return new Promise((done) => {
    const env = { ...process.env, [FRESH_AT_ENV]: freshAt };
    const child = spawn(process.execPath, [join(ROOT, "scripts", part.script)], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    const finish = (ok: boolean): void => done({ ...part, ok, output, seconds: Math.round((Date.now() - started) / 1_000) });
    child.on("error", (error) => {
      output += error.message;
      finish(false);
    });
    child.on("close", (code) => finish(code === 0));
  });
}

if (isEntry(import.meta.url)) await runScript(proof);
