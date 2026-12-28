import { caseRows, cautions, farepakShortfall, priceSources } from "./records";

/** A weight such as "2.8333 grams" is shown with a big number and a small unit. */
function Grams({ value }: { value: string }) {
  const [amount, unit] = value.split(" ");
  return (
    <span className="proof-weight">
      <span className="proof-grams">{amount}</span> <span className="proof-unit">{unit}</span>
    </span>
  );
}

export function SixCases() {
  const { word, rows } = caseRows();
  const sentences = cautions();
  const shortfall = farepakShortfall();
  const { gold, rates } = priceSources();
  return (
    <section id="cases" className="section wrap proof-section" aria-labelledby="cases-title">
      <h2 id="cases-title" className="section-title">
        {word} real cases, run again.
      </h2>
      <p className="section-lead proof-lead">
        One example saver for each, paying at today's gold price. In every case the shop tried to take the gold first.
      </p>
      <table className="proof-table" role="table">
        <caption className="proof-sr">The six real cases, run again on the test network</caption>
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader" scope="col">
              Case
            </th>
            <th role="columnheader" scope="col">
              Paid for
            </th>
            <th role="columnheader" scope="col">
              Came home
            </th>
            <th role="columnheader" scope="col">
              Left with the shop
            </th>
            <th role="columnheader" scope="col">
              <span className="proof-sr">On the network</span>
            </th>
          </tr>
        </thead>
        {rows.map((row) => (
          <tbody key={row.id} className="proof-case" role="rowgroup">
            <tr role="row" className="proof-case-row">
              <td role="cell" className="proof-case-who" data-label="Case">
                <span className="proof-case-name">{row.name}</span>
                <span className="proof-case-where">{row.place}</span>
                <span className="proof-case-where">{row.shut}</span>
              </td>
              <td role="cell" data-label="Paid for">
                <Grams value={row.paidFor} />
              </td>
              <td role="cell" data-label="Came home">
                <Grams value={row.home} />
              </td>
              <td role="cell" data-label="Left with the shop">
                <Grams value={row.withShop} />
              </td>
              <td role="cell" className="proof-case-links">
                <a href={row.refusal} target="_blank" rel="noopener noreferrer" aria-label={`Shop refused: ${row.name}`}>
                  Shop refused
                </a>
                <a href={row.homeLink} target="_blank" rel="noopener noreferrer" aria-label={`Gold home: ${row.name}`}>
                  Gold home
                </a>
              </td>
            </tr>
            <tr role="row" className="proof-case-sources">
              <td role="cell" colSpan={5}>
                <p className="proof-case-story">
                  {row.whatHappened} Savers got: {row.saversGot} At the prices of the time, the example saver would have kept{" "}
                  {row.gramsThen}.
                </p>
                <div className="proof-sources-row">
                  <span className="proof-sources-label">Sources:</span>
                  <ul className="proof-sources">
                    {row.sources.map(({ link, label }) => (
                      <li key={link}>
                        <a href={link} target="_blank" rel="noopener noreferrer" aria-label={`${label}, on ${row.name}`}>
                          {label}
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              </td>
            </tr>
          </tbody>
        ))}
      </table>
      <p className="proof-note">
        The saver in each case is an example: equal payments up to the month the shop shut. No source describes a real saver on
        an 11-month plan. Every gram is about the gold, not its price: in the Farepak case the gold was worth about {shortfall}%
        less than was paid in. Gold prices are{" "}
        <a href={gold} target="_blank" rel="noopener noreferrer">
          World Bank
        </a>{" "}
        monthly averages (an Excel file), exchange rates are the{" "}
        <a href={rates} target="_blank" rel="noopener noreferrer">
          Federal Reserve
        </a>
        's. We ran each case again on the test network, at today's price, and every gram came home.
      </p>
      <ul className="proof-cautions">
        {sentences.map(({ name, sentence }) => (
          <li key={name}>
            <strong>{name}:</strong> {sentence}
          </li>
        ))}
      </ul>
    </section>
  );
}
