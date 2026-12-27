import type { Metadata } from "next";
import { Contracts } from "../_proof/Contracts";
import { Crowd } from "../_proof/Crowd";
import { Endings } from "../_proof/Endings";
import { Limits } from "../_proof/Limits";
import { ProofTop } from "../_proof/ProofTop";
import { Refusals } from "../_proof/Refusals";
import { SixCases } from "../_proof/SixCases";
import { Footer } from "../_site/Footer";
import { Nav } from "../_site/Nav";

export const metadata: Metadata = { title: "Proof: Kaasu" };

export default function ProofPage() {
  return (
    <div className="page">
      <div className="wrap">
        <Nav place="proof" />
      </div>
      <main>
        <ProofTop />
        <Refusals />
        <Endings />
        <SixCases />
        <Crowd />
        <Contracts />
        <Limits />
      </main>
      <Footer />
    </div>
  );
}
