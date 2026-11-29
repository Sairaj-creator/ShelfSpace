import { Link } from 'react-router-dom';
import './landing.css';

// Sample rows for the hero "stock sheet". Illustrative only, not live data.
const SHEET_ROWS = [
  { sku: 'MUG-012', item: 'Stoneware mug, sage', onHand: 48, reorderAt: 20 },
  { sku: 'TEA-340', item: 'Assam loose leaf, 250 g', onHand: 6, reorderAt: 15 },
  { sku: 'NB-A5-07', item: 'A5 notebook, dot grid', onHand: 112, reorderAt: 40 },
  { sku: 'CND-221', item: 'Beeswax candle, tall', onHand: 23, reorderAt: 10 },
  { sku: 'TWL-090', item: 'Linen tea towel', onHand: 3, reorderAt: 12 },
];

const FEATURES = [
  {
    title: 'Products & SKUs',
    body: 'Every item gets a unique SKU, a price and a low-stock threshold. Bring an existing catalogue in from a CSV file instead of typing it out.',
  },
  {
    title: 'Orders',
    body: 'Record orders and move them through their statuses. Stock comes off the count as you go, and orders export to CSV.',
  },
  {
    title: 'More than one location',
    body: 'Keep a separate count for each warehouse or shop. Transfer stock between them and mark it received on the other side.',
  },
  {
    title: 'Purchasing',
    body: 'Keep your suppliers on file and raise purchase orders. Receiving a PO adds the stock to the right location.',
  },
  {
    title: 'Reports',
    body: 'Low-stock warnings on the dashboard, a forecast of when items will run out, and a profit & loss report you can export.',
  },
  {
    title: 'Team & integrations',
    body: 'Owner, admin, staff and accountant roles, with an audit log. API keys and signed webhooks for connecting other tools.',
  },
];

export function Landing() {
  const lowCount = SHEET_ROWS.filter((r) => r.onHand <= r.reorderAt).length;

  return (
    <div className="lp">
      <header className="lp-top">
        <div className="lp-wrap lp-top-inner">
          <Link to="/" className="lp-wordmark">SHELFSPACE</Link>
          <nav className="lp-nav" aria-label="Main">
            <a href="#features" className="lp-nav-anchor">Features</a>
            <a href="#pricing" className="lp-nav-anchor">Pricing</a>
            <Link to="/login" className="lp-nav-link">Log in</Link>
            <Link to="/signup" className="btn-primary">Start free</Link>
          </nav>
        </div>
      </header>

      <main>
        <section className="lp-wrap lp-hero">
          <div className="lp-hero-copy">
            <p className="lp-eyebrow">Inventory &amp; orders for small retailers</p>
            <h1 className="lp-h1">
              Every shelf, every warehouse, <span className="lp-underline">one honest count.</span>
            </h1>
            <p className="lp-lede">
              ShelfSpace keeps your products, orders, purchase orders and stock transfers in one ledger.
              Sell something and the count drops where it should. Run low and you'll know before a customer does.
            </p>
            <div className="lp-cta">
              <Link to="/signup" className="btn-primary lp-btn-lg">Create a free account</Link>
              <Link to="/login" className="btn-outline lp-btn-lg">Log in</Link>
            </div>
            <p className="lp-fineprint">Free for up to 25 products. No card needed to start.</p>
          </div>

          <figure className="lp-sheet" aria-label="Example stock sheet">
            <div className="lp-sheet-head">
              <span>Stock sheet</span>
              <span>Main Warehouse</span>
            </div>
            <table className="lp-sheet-table">
              <thead>
                <tr>
                  <th>SKU</th>
                  <th>Item</th>
                  <th className="lp-num">On hand</th>
                  <th className="lp-num">Reorder at</th>
                </tr>
              </thead>
              <tbody>
                {SHEET_ROWS.map((r) => {
                  const low = r.onHand <= r.reorderAt;
                  return (
                    <tr key={r.sku}>
                      <td className="lp-sku">{r.sku}</td>
                      <td>
                        {r.item}
                        {low && <span className="stamp-warning">Low stock</span>}
                      </td>
                      <td className={`lp-num number-tabular${low ? ' lp-low' : ''}`}>{r.onHand}</td>
                      <td className="lp-num number-tabular">{r.reorderAt}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <figcaption className="lp-sheet-foot">
              <span>{lowCount} items at or below their reorder point</span>
              <span className="lp-sheet-action">Draft purchase order →</span>
            </figcaption>
          </figure>
        </section>

        <section id="features" className="lp-wrap lp-section">
          <div className="lp-section-head">
            <h2 className="lp-h2">What's in the ledger</h2>
            <p className="lp-section-note">The parts of running a shop's stock that usually end up in three spreadsheets.</p>
          </div>
          <ol className="lp-features">
            {FEATURES.map((f, i) => (
              <li key={f.title} className="lp-feature">
                <span className="lp-feature-num">{String(i + 1).padStart(2, '0')}</span>
                <div>
                  <h3 className="lp-feature-title">{f.title}</h3>
                  <p className="lp-feature-body">{f.body}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section id="pricing" className="lp-wrap lp-section">
          <div className="lp-section-head">
            <h2 className="lp-h2">Pricing</h2>
            <p className="lp-section-note">Two plans. The only difference is how many products you can track.</p>
          </div>
          <div className="lp-plans">
            <div className="lp-plan">
              <h3 className="lp-plan-name">Free</h3>
              <p className="lp-plan-price"><span className="number-tabular">$0</span></p>
              <ul className="lp-plan-list">
                <li>Up to 25 products</li>
                <li>Orders, transfers, purchasing and reports</li>
                <li>Invite your team with roles</li>
              </ul>
              <Link to="/signup" className="btn-outline lp-btn-lg lp-plan-btn">Start free</Link>
            </div>
            <div className="lp-plan lp-plan-pro">
              <h3 className="lp-plan-name">Pro</h3>
              <p className="lp-plan-price">
                <span className="number-tabular">$19</span>
                <span className="lp-plan-per">per month</span>
              </p>
              <ul className="lp-plan-list">
                <li>Unlimited products</li>
                <li>Everything in Free</li>
                <li>Billed monthly through Stripe, cancel any time</li>
              </ul>
              <Link to="/signup" className="btn-primary lp-btn-lg lp-plan-btn">Start free, upgrade later</Link>
            </div>
          </div>
        </section>
      </main>

      <section className="lp-closing">
        <div className="lp-wrap lp-closing-inner">
          <h2 className="lp-h2 lp-closing-title">Count it once. Trust it everywhere.</h2>
          <Link to="/signup" className="lp-closing-btn">Create a free account</Link>
        </div>
      </section>

      <footer className="lp-wrap lp-foot">
        <span className="lp-foot-brand">SHELFSPACE <span>· Inventory manifest</span></span>
        <span className="lp-foot-links">
          <Link to="/login">Log in</Link>
          <Link to="/signup">Sign up</Link>
        </span>
      </footer>
    </div>
  );
}
