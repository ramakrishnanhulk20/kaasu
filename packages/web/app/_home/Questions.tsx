import "./trust.css";

const QUESTIONS = [
  {
    ask: "Is this real gold?",
    answer:
      "Not yet. Kaasu runs on Stellar's test network. The dollars and the gold are stand-ins, worth nothing. The gold price is real, copied from the Reflector feed on Stellar's live network. Real money would need a real gold token, and a lawyer's view on the deposit rules where you live.",
  },
  {
    ask: "What if the gold price falls?",
    answer:
      "You keep the same grams, and they may be worth less than you paid. Kaasu saves gold. It does not promise a price or a return.",
  },
  {
    ask: "What does the jeweller get?",
    answer:
      "The gold, on the day you come for your jewellery and both of you agree. And a way to show that the shop is sound: anyone can look at its bonus pool.",
  },
  {
    ask: "Can I stop half way?",
    answer: "Yes, on any day. You leave with every gram you paid for. The shop's bonus goes back to the shop.",
  },
  {
    ask: "What if I pay late?",
    answer:
      "A late month still buys its gold in full. The bonus is gone, because it is for paying every month within that month.",
  },
  {
    ask: "What if the shop is shut on collection day?",
    answer:
      "You knock. The shop has a quarter of a month to answer with one tap. If it stays silent and you paid every month on time, your gold and the bonus both come home.",
  },
  {
    ask: "What does it cost?",
    answer: "Kaasu takes nothing. The network takes a fee: in our tests a payment cost 0.0017 XLM.",
  },
  {
    ask: "What does Kaasu not protect me from?",
    answer:
      "A shop that borrows your money and promises returns. Jewellery that is less pure than the shop says. And a lost key: nobody can bring it back for you.",
  },
];

export function Questions() {
  return (
    <section id="questions" className="section wrap ask">
      <div className="ask-side">
        <h2 className="section-title">Questions</h2>
      </div>
      <div className="ask-list">
        {QUESTIONS.map(({ ask, answer }, index) => (
          <details key={ask} name="kaasu-questions" className="ask-item" open={index === 0}>
            <summary className="ask-q">
              <span>{ask}</span>
              <span className="ask-plus" aria-hidden="true" />
            </summary>
            <p className="ask-a">{answer}</p>
          </details>
        ))}
      </div>
    </section>
  );
}
