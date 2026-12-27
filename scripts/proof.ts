import { spawn } from "node:child_process";
import { join } from "node:path";
import { isEntry, runScript } from "./cli.ts";
import { ROOT } from "./record.ts";

type Part = { script: string; claim: string };
type Outcome = Part & { ok: boolean; seconds: number; output: string };

const PARTS: Part[] = [
  { script: "check-deployment.ts", claim: "Nobody can create gold or dollars by hand, us included, and none existed before the lock" },
  { script: "first-payment.ts", claim: "A payment buys the right gold at the price the oracle published" },
  { script: "crowd.ts", claim: "Eight families at two shops all get in, pay and go home at once" },
  { script: "collection-day.ts", claim: "A silent shop loses its bonus, a late family loses it too, a shop that answers keeps it" },
  { script: "refusals.ts", claim: "Thefts and forbidden actions are refused, for the right reason" },
];

/**
 * Runs every live check at the same time and passes only when all of them do.
 * Running together is part of the proof: each one is a crowd for the others.
 */
async function proof(): Promise<boolean> {
  console.log("Kaasu: every claim, checked on the live test network. About two minutes.\n");
  const outcomes = await Promise.all(PARTS.map(run));
  for (const { claim, ok, seconds } of outcomes) console.log(`  ${ok ? "ok  " : "FAIL"}  ${claim} (${seconds} s)`);
  for (const { script, ok, output } of outcomes) if (!ok) console.log(`\n--- ${script}\n${output.trim()}`);
  const refused = outcomes.find(({ script }) => script === "refusals.ts");
  if (refused?.ok) console.log(`\n${refused.output.trim()}`);
  const passed = outcomes.every(({ ok }) => ok);
  console.log(passed ? "\nEvery claim held. Details with links are in the proof folder." : "\nAt least one claim did NOT hold.");
  return passed;
}

function run(part: Part): Promise<Outcome> {
  const started = Date.now();
  return new Promise((done) => {
    const child = spawn(process.execPath, [join(ROOT, "scripts", part.script)], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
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
