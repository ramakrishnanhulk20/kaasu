import { endings } from "./records";

export function Endings() {
  const { word, days } = endings();
  return (
    <section id="endings" className="section wrap proof-section" aria-labelledby="endings-title">
      <h2 id="endings-title" className="section-title">
        {word} ways a plan can end.
      </h2>
      <p className="section-lead proof-lead">All five were played to the end at the same time, with a month of 20 seconds.</p>
      <ol className="proof-ends">
        {days.map((day) => (
          <li key={day.title} className="proof-end">
            <h3 className="proof-end-title">{day.title}</h3>
            <ol className="proof-facts">
              {day.facts.map((fact) => (
                <li key={fact.text} className="proof-fact">
                  <p className="proof-fact-text">{fact.text}</p>
                  <p className="proof-fact-found">
                    {fact.found}
                    {fact.link === null ? null : (
                      <a
                        className="proof-see"
                        href={fact.link}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`See it: ${fact.text}`}
                      >
                        See it
                      </a>
                    )}
                  </p>
                </li>
              ))}
            </ol>
          </li>
        ))}
      </ol>
    </section>
  );
}
