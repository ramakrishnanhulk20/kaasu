/** Each limit is a line of the threat model, in plain words. A sentence longer than this many words stops the build. */
const LONGEST_SENTENCE = 24;

const LIMITS = [
  {
    name: "A lost key.",
    sentence: "Nobody can bring the gold back, and the demo keys vanish when the browser's site data is cleared.",
  },
  {
    name: "A dishonest counter.",
    sentence: "A shop can answer every knock yet not hand over the jewellery. It keeps its bonus. The family keeps every gram it paid for.",
  },
  {
    name: "The jewellery itself.",
    sentence: "Purity, weight and making charges are outside the contract.",
  },
  {
    name: "The gold price.",
    sentence: "Our server copies it. If it stops, paying in stops. If it posts a false price, payments use it. Neither touches saved gold.",
  },
  {
    name: "The company behind a real gold token.",
    sentence: "The test gold has no freeze and no seizure. A real gold token may let the company behind it take a balance back.",
  },
  {
    name: "One person behind two accounts.",
    sentence: "The contract cannot tell, so a shop can open plans with its friends.",
  },
  {
    name: "A test network reset.",
    sentence: "A reset of the test network erases everything on it, including these contracts.",
  },
];

for (const { name, sentence } of LIMITS) {
  const words = sentence.split(/\s+/).length;
  if (words > LONGEST_SENTENCE) throw new Error(`The limit "${name}" has ${words} words, but ${LONGEST_SENTENCE} is the most`);
}

export function Limits() {
  return (
    <section id="limits" className="section wrap proof-section" aria-labelledby="limits-title">
      <h2 id="limits-title" className="section-title">
        What this does not prove.
      </h2>
      <p className="section-lead proof-lead">A test shows what happened, not what never can. These are the limits we know.</p>
      <ul className="proof-limits">
        {LIMITS.map(({ name, sentence }) => (
          <li key={name} className="proof-limit">
            <h3 className="proof-limit-name">{name}</h3>
            <p className="proof-limit-text">{sentence}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
