import type { Metadata } from "next";
import { demoShop } from "../../_chain/demoShop";
import { Nav } from "../../_site/Nav";
import { Shop } from "../../_shop/Shop";

export const metadata: Metadata = { title: "The shop: Kaasu" };

export default function ShopPage() {
  return (
    <div className="page">
      <div className="wrap">
        <Nav place="shop" />
      </div>
      <main className="wrap sp-main">
        <Shop demo={demoShop.shop} />
      </main>
    </div>
  );
}
