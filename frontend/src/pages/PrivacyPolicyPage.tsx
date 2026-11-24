const dataCategories = [
  {
    title: "Account and contact information",
    description:
      "Your name, email address, telephone number, account role, and account preferences.",
  },
  {
    title: "Vehicle and transport information",
    description:
      "Vehicle details, registration information, pickup and destination locations, transport requests, quotes, and trip records.",
  },
  {
    title: "Driver onboarding information",
    description:
      "Information submitted for driver verification and approval, where applicable.",
  },
  {
    title: "Payment and financial records",
    description:
      "Payment references, amounts, refund records, and related ledger entries. We do not include full payment-card credentials in this notice.",
  },
  {
    title: "Trip and inspection information",
    description:
      "Trip status, location updates, vehicle condition reports, and inspection photographs submitted through the service.",
  },
  {
    title: "Communications and technical information",
    description:
      "Messages sent to us, support and dispute records, device and browser information, and security or access logs.",
  },
];

const dataSubjectRights = [
  {
    title: "Be informed",
    description:
      "Receive clear information about how and why we collect and use your personal data.",
  },
  {
    title: "Access",
    description:
      "Request access to personal data we hold about you, subject to applicable law.",
  },
  {
    title: "Object",
    description:
      "Object to processing in circumstances provided for by applicable law, including direct marketing.",
  },
  {
    title: "Correction",
    description:
      "Request correction of inaccurate or incomplete personal data.",
  },
  {
    title: "Deletion or erasure",
    description:
      "Request deletion of personal data where the law provides this right. This right is not absolute; we may retain information where required by law or needed for a legal claim.",
  },
  {
    title: "Restriction",
    description:
      "Request restriction of processing in circumstances provided for by applicable law.",
  },
  {
    title: "Data portability",
    description:
      "Request a copy of applicable personal data in a portable format, where this right applies.",
  },
];

export default function PrivacyPolicyPage() {
  return (
    <main className="public-info-page privacy-policy-container">
      <header className="public-info-hero privacy-policy-hero">
        <span className="public-eyebrow">Legal information</span>
        <h1>Privacy Policy</h1>
        <p>
          This notice explains how CarGo Ke collects, uses, shares, and retains
          personal data when you use our vehicle-transport services.
        </p>
        <p className="privacy-policy-meta">
          <strong>Effective date:</strong> [Effective Date]
        </p>
      </header>

      <div className="public-info-body privacy-policy-body">
        <section
          className="public-info-row privacy-section"
          aria-labelledby="privacy-who-we-are"
        >
          <span>01</span>
          <div>
            <h2 id="privacy-who-we-are">Who We Are</h2>
            <p>
              CarGo Ke [Legal Entity Name] is the data controller responsible
              for personal data processed through the CarGo Ke platform.
            </p>
            <address>
              <p>
                <strong>Physical address:</strong> [CarGo Ke Physical Address]
              </p>
              <p>
                <strong>Data Protection Officer:</strong> [DPO Name]
              </p>
              <p>
                <strong>DPO email:</strong> [DPO Email]
              </p>
            </address>
          </div>
        </section>

        <section
          className="public-info-row privacy-section"
          aria-labelledby="privacy-data-we-collect"
        >
          <span>02</span>
          <div>
            <h2 id="privacy-data-we-collect">The Data We Collect</h2>
            <p>
              The information we collect depends on how you use CarGo Ke and
              the role you hold on the platform. It may include:
            </p>
            <ul className="privacy-policy-list">
              {dataCategories.map((category) => (
                <li key={category.title}>
                  <strong>{category.title}:</strong> {category.description}
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section
          className="public-info-row privacy-section"
          aria-labelledby="privacy-purposes"
        >
          <span>03</span>
          <div>
            <h2 id="privacy-purposes">Why We Use Your Data</h2>
            <p>We rely on the following lawful bases for the purposes stated:</p>

            <h3>Contract</h3>
            <p>
              We use information needed to provide the service you request,
              including creating transport requests, matching customers with
              drivers, coordinating trips, and processing payments and refunds.
            </p>

            <h3>Consent</h3>
            <p>
              We rely on consent for initial account creation and, separately,
              for marketing communications where consent is required. Consent
              must be freely given, specific, and informed.
            </p>

            <h3>Legal obligation</h3>
            <p>
              We process and retain financial ledgers and tax records where
              necessary to meet legal and regulatory obligations, including
              applicable KRA requirements.
            </p>
          </div>
        </section>

        <section
          className="public-info-row privacy-section"
          aria-labelledby="privacy-sharing"
        >
          <span>04</span>
          <div>
            <h2 id="privacy-sharing">Who We Share Data With</h2>
            <p>
              We share information only as needed to provide and protect the
              service, meet legal obligations, or respond to a request you make.
              This may include sharing relevant trip information with customers,
              drivers, and other authorized participants.
            </p>
            <p>
              Our named service providers include <strong>Safaricom (M-Pesa)</strong>{" "}
              for payment processing and <strong>Google Maps</strong> for routing
              and location-related services. CarGo Ke has data processing
              agreements with these providers.
            </p>
          </div>
        </section>

        <section
          className="public-info-row privacy-section"
          aria-labelledby="privacy-storage"
        >
          <span>05</span>
          <div>
            <h2 id="privacy-storage">Where Data Is Stored</h2>
            <p>
              At least one copy of CarGo Ke data is stored on servers located in
              Kenya through TrueHost. We maintain this Kenyan-hosted copy as
              part of our compliance with Section 50 of the Kenya Data
              Protection Act, 2019.
            </p>
            <p>
              Some service providers may process information outside Kenya.
              Where an international transfer occurs, we will use safeguards
              required by applicable data-protection law.
            </p>
          </div>
        </section>

        <section
          className="public-info-row privacy-section"
          aria-labelledby="privacy-retention"
        >
          <span>06</span>
          <div>
            <h2 id="privacy-retention">Retention and Account Deletion</h2>
            <p>
              We retain personal data only for as long as needed for the
              purposes described in this notice or as required by law. Financial
              ledgers and relevant tax records are retained for seven years for
              KRA and tax-record purposes.
            </p>
            <p>
              You may request deletion of your account and personal data. The
              right to erasure is not absolute. Where records must be retained
              for legal, financial, tax, dispute, or security reasons, we will
              retain the required records and anonymize account information
              where appropriate instead of hard-deleting the financial audit
              trail.
            </p>
          </div>
        </section>

        <section
          className="public-info-row privacy-section"
          aria-labelledby="privacy-consent"
        >
          <span>07</span>
          <div>
            <h2 id="privacy-consent">Consent and Withdrawal</h2>
            <p>
              Where we rely on consent, it must be freely given, specific, and
              informed. You may withdraw consent at any time by contacting us
              using the details in this notice or by using the relevant account
              controls.
            </p>
            <p>
              Withdrawal does not affect the lawfulness of processing that took
              place before consent was withdrawn. If the withdrawn consent is
              necessary for a particular feature, that feature may no longer be
              available.
            </p>
          </div>
        </section>

        <section
          className="public-info-row privacy-section"
          aria-labelledby="privacy-security"
        >
          <span>08</span>
          <div>
            <h2 id="privacy-security">Security and Data Breaches</h2>
            <p>
              We use safeguards intended to protect personal data against
              unauthorized access, alteration, disclosure, or loss. No method
              of electronic storage or transmission can be guaranteed to be
              completely secure.
            </p>
            <p>
              In the event of a personal-data breach, we will notify the ODPC
              within 72 hours and notify affected users without undue delay, in
              accordance with applicable law.
            </p>
          </div>
        </section>

        <section
          className="public-info-row privacy-section"
          aria-labelledby="privacy-rights"
        >
          <span>09</span>
          <div>
            <h2 id="privacy-rights">Your Rights</h2>
            <p>
              Subject to applicable law, you may exercise the following rights:
            </p>
            <ul className="privacy-policy-list">
              {dataSubjectRights.map((right) => (
                <li key={right.title}>
                  <strong>{right.title}:</strong> {right.description}
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section
          className="public-info-row privacy-section"
          aria-labelledby="privacy-requests"
        >
          <span>10</span>
          <div>
            <h2 id="privacy-requests">How to Make a Request or Complaint</h2>
            <p>
              To exercise a data-protection right or ask a question about this
              notice, contact our Data Protection Officer at{" "}
              <strong>[DPO Email]</strong>. We may ask for information needed to
              verify your identity and understand your request.
            </p>
            <p>
              You also have the right to lodge a complaint with the Office of
              the Data Protection Commissioner (ODPC). Contact details:{" "}
              <strong>[ODPC Contact Details]</strong>.
            </p>
          </div>
        </section>

        <section
          className="public-info-row privacy-section"
          aria-labelledby="privacy-changes"
        >
          <span>11</span>
          <div>
            <h2 id="privacy-changes">Changes to This Notice</h2>
            <p>
              We may update this notice when our practices or legal obligations
              change. We will publish the updated version and its effective
              date on this page.
            </p>
          </div>
        </section>
      </div>
    </main>
  );
}
