import { Link } from "react-router-dom";

const cancellationTiers = [
  {
    status: "Before pickup — BOOKED",
    outcome: "100% refund of the booking amount.",
  },
  {
    status: "During pickup — PICKUP_PENDING or INSPECTION",
    outcome:
      "Refund of the full fuel budget and 70% of the driver fee. The Driver retains 30% of the driver fee for time and fuel.",
  },
  {
    status: "After trip start — TRIP_ACTIVE and later trip statuses",
    outcome:
      "0% cancellation refund. You may raise a dispute through the platform; a dispute does not itself guarantee a refund.",
  },
];

const driverObligations = [
  "Hold a valid driving licence for the vehicle and transport activity.",
  "Keep the vehicle roadworthy, properly maintained, and suitable for the assigned trip.",
  "Comply with applicable National Transport and Safety Authority (NTSA) requirements and other applicable laws.",
  "Use the platform accurately, protect account credentials, and promptly report incidents affecting a trip.",
  "Follow the agreed pickup, delivery, inspection, and trip-confirmation process.",
];

export default function TermsOfServicePage() {
  return (
    <main className="public-info-page terms-of-service-container">
      <header className="public-info-hero terms-of-service-hero">
        <span className="public-eyebrow">Legal information</span>
        <h1>Terms of Service</h1>
        <p>
          These Terms govern your access to and use of CarGo Ke’s vehicle
          transport coordination platform.
        </p>
        <p className="terms-of-service-meta">
          <strong>Effective date:</strong> [Effective Date]
        </p>
      </header>

      <div className="public-info-body terms-of-service-body">
        <section
          className="public-info-row terms-section"
          aria-labelledby="terms-agreement"
        >
          <span>01</span>
          <div>
            <h2 id="terms-agreement">Agreement and Eligibility</h2>
            <p>
              These Terms are between you and [Company Name] (“CarGo Ke,” “we,”
              or “us”). By creating an account, accepting these Terms, or using
              the platform, you agree to be bound by them. If you do not agree,
              do not use the platform.
            </p>
            <p>
              You must provide accurate information and have the legal capacity
              and authority to make the transport request, accept a quote, or
              perform the obligations associated with your account.
            </p>
            <p>
              Our collection and use of personal data are described in the{" "}
              <Link to="/privacy">Privacy Policy</Link>.
            </p>
          </div>
        </section>

        <section
          className="public-info-row terms-section"
          aria-labelledby="terms-platform"
        >
          <span>02</span>
          <div>
            <h2 id="terms-platform">CarGo Ke’s Platform Role</h2>
            <p>
              CarGo Ke is a technology platform that connects customers who
              need vehicles moved with independent third-party drivers who offer
              transport services. CarGo Ke does not own the vehicles being
              transported and does not employ the Drivers.
            </p>
            <p>
              Drivers provide transport services independently and are
              responsible for their own conduct, licences, vehicles, and legal
              compliance. CarGo Ke provides the digital tools for requests,
              quotes, payment coordination, trip records, and communications.
            </p>
            <p>
              Nothing in these Terms excludes a duty or liability that cannot
              lawfully be excluded, or changes any rights you have under
              applicable law.
            </p>
          </div>
        </section>

        <section
          className="public-info-row terms-section"
          aria-labelledby="terms-customer"
        >
          <span>03</span>
          <div>
            <h2 id="terms-customer">Customer Responsibilities</h2>
            <p>As a Customer, you must:</p>
            <ul className="terms-list">
              <li>
                Provide accurate vehicle details, pickup and delivery
                information, and a truthful declaration of the vehicle’s value.
              </li>
              <li>
                Ensure you are entitled to arrange the vehicle’s transport and
                that the vehicle is available at the agreed pickup time.
              </li>
              <li>
                Disclose relevant vehicle conditions and cooperate with the
                pickup and delivery inspections.
              </li>
              <li>
                Select either CarGo Ke GIT Protection or provide the required
                evidence of your own Commercial Goods in Transit insurance
                before the trip proceeds.
              </li>
              <li>
                Not request transport of prohibited items or conceal goods,
                hazards, or other material facts about the vehicle or its
                contents.
              </li>
            </ul>
          </div>
        </section>

        <section
          className="public-info-row terms-section"
          aria-labelledby="terms-booking-payments"
        >
          <span>04</span>
          <div>
            <h2 id="terms-booking-payments">
              Bookings, Payments, and Driver Compensation
            </h2>
            <p>
              The booking amount and its components will be shown before you
              confirm a booking. The Customer must pay the total booking amount
              upfront into the secure escrow arrangement used for the booking.
            </p>
            <p>
              When the trip is activated, the Driver receives 100% of the fuel
              budget and 30% of the driver fee. The remaining 70% of the driver
              fee is released only after the Customer confirms delivery through
              the platform. If delivery is not confirmed or a dispute is raised,
              the remaining driver fee stays held pending the applicable
              confirmation and dispute process.
            </p>
            <p>
              You authorize CarGo Ke and its payment providers to process the
              booking payment and related refunds or payouts in accordance with
              these Terms and the payment instructions shown in the platform.
              Payment-provider terms may also apply.
            </p>
          </div>
        </section>

        <section
          className="public-info-row terms-section"
          aria-labelledby="terms-git"
        >
          <span>05</span>
          <div>
            <h2 id="terms-git">
              Vehicle Value, GIT Protection, and Condition Records
            </h2>

            <h3>Accurate vehicle value</h3>
            <p>
              You must declare the accurate value of the vehicle before the
              trip. The declared value may affect available protection,
              applicable limits, and how a claim is assessed. A materially
              inaccurate declaration may affect coverage or a claim, subject to
              the insurance policy and applicable law.
            </p>

            <h3>CarGo Ke GIT Protection</h3>
            <p>
              If you opt into CarGo Ke Goods in Transit (“GIT”) Protection, the
              applicable levy will be charged and the vehicle’s transit will be
              covered under the applicable CarGo Ke insurance arrangement.
              Coverage is subject to the insurer’s policy terms, declared
              value, limits, exclusions, claim requirements, and insurer
              assessment. Review the applicable policy information before
              booking.
            </p>

            <h3>Your own GIT insurance</h3>
            <p>
              If you decline CarGo Ke GIT Protection, you must provide a valid
              Commercial Goods in Transit certificate from your own insurer
              covering the vehicle and the relevant transit. The certificate
              must be provided and accepted before transport begins.
            </p>
            <p>
              If you decline CarGo Ke GIT Protection and do not provide an
              accepted, valid certificate, you accept the uninsured risk of
              loss or damage to the extent permitted by law. This does not
              exclude any non-waivable legal rights or liability.
            </p>

            <h3>Pickup and delivery inspections</h3>
            <p>
              The pickup and delivery inspection reports and photographs,
              together with the acknowledgements recorded in the platform,
              constitute the agreed and binding record between the parties of
              the vehicle’s observable condition at pickup and delivery,
              subject to applicable law. You must review the records and raise
              any visible discrepancy during the relevant inspection.
            </p>
            <p>
              Inspection records document observable condition; they may not
              identify concealed or latent defects. Do not alter, stage, or
              misrepresent inspection photographs or information.
            </p>
          </div>
        </section>

        <section
          className="public-info-row terms-section"
          aria-labelledby="terms-cancellation"
        >
          <span>06</span>
          <div>
            <h2 id="terms-cancellation">Cancellations and Refunds</h2>
            <p>
              The cancellation amount is determined by the trip status when the
              cancellation is accepted:
            </p>
            <ul className="terms-list">
              {cancellationTiers.map((tier) => (
                <li key={tier.status}>
                  <strong>{tier.status}:</strong> {tier.outcome}
                </li>
              ))}
            </ul>
            <p>
              Insurance levies, if any, are handled according to the applicable
              insurance terms and the information shown at booking. Refunds are
              returned through the original or another supported payment method
              and may take additional time to appear, depending on the payment
              provider.
            </p>
            <p>
              A Customer may raise a dispute for a trip issue through the
              platform. Disputes are assessed using available trip, payment,
              inspection, and insurance records. Raising a dispute does not
              change the cancellation tier by itself.
            </p>
          </div>
        </section>

        <section
          className="public-info-row terms-section"
          aria-labelledby="terms-driver"
        >
          <span>07</span>
          <div>
            <h2 id="terms-driver">Driver Obligations</h2>
            <p>Each Driver is responsible for:</p>
            <ul className="terms-list">
              {driverObligations.map((obligation) => (
                <li key={obligation}>{obligation}</li>
              ))}
            </ul>
            <p>
              Drivers must not accept a trip they cannot safely and lawfully
              complete. Drivers must promptly report an accident, damage,
              delay, or other material incident through the available platform
              process.
            </p>
          </div>
        </section>

        <section
          className="public-info-row terms-section"
          aria-labelledby="terms-prohibited"
        >
          <span>08</span>
          <div>
            <h2 id="terms-prohibited">Prohibited Items and Activities</h2>
            <p>
              You must not use CarGo Ke to request, offer, or perform transport
              of illegal goods, contraband, or hazardous materials. You must
              not conceal prohibited items in or with a vehicle or ask another
              person to do so.
            </p>
            <p>
              CarGo Ke or a Driver may refuse, suspend, or cancel a transport
              request where there is a reasonable concern that it involves
              prohibited goods, unsafe conditions, unlawful conduct, or a
              material breach of these Terms.
            </p>
          </div>
        </section>

        <section
          className="public-info-row terms-section"
          aria-labelledby="terms-liability"
        >
          <span>09</span>
          <div>
            <h2 id="terms-liability">Liability and Insurance Claims</h2>
            <p>
              Drivers are independent third-party service providers and are
              responsible for the transport services they undertake. CarGo Ke
              is not the owner of the transported vehicle, the Driver’s
              employer, or a substitute for insurance.
            </p>
            <p>
              CarGo Ke GIT Protection, if selected, is governed by the
              applicable insurance policy. CarGo Ke does not promise that a
              claim will be accepted or that every type or amount of loss will
              be covered. The insurer determines coverage under the policy.
            </p>
            <p>
              To the maximum extent permitted by [Governing Law - Kenya],
              CarGo Ke is not liable for indirect or consequential loss arising
              from a transport service provided by an independent Driver.
              Nothing in these Terms limits CarGo Ke’s own obligations or
              liability for its acts or omissions where that liability cannot
              lawfully be limited or excluded.
            </p>
            <p>
              You must provide accurate information and cooperate with any
              investigation or insurance claim relating to a trip. A party
              whose breach, negligence, unlawful conduct, or misrepresentation
              causes loss may be responsible for that loss, as determined under
              applicable law.
            </p>
          </div>
        </section>

        <section
          className="public-info-row terms-section"
          aria-labelledby="terms-disputes"
        >
          <span>10</span>
          <div>
            <h2 id="terms-disputes">Disputes and Complaints</h2>
            <p>
              Raise trip-related issues through the dispute or support options
              available in your account and provide relevant details and
              evidence. CarGo Ke may review platform records, payment records,
              inspection information, and insurance documents as part of that
              process.
            </p>
            <p>
              Nothing in this section removes any right to use a court,
              regulator, or other dispute-resolution process available under
              applicable law.
            </p>
          </div>
        </section>

        <section
          className="public-info-row terms-section"
          aria-labelledby="terms-law"
        >
          <span>11</span>
          <div>
            <h2 id="terms-law">Governing Law and Changes</h2>
            <p>
              These Terms are governed by [Governing Law - Kenya], subject to
              any mandatory rights or protections that apply to you.
            </p>
            <p>
              We may update these Terms by publishing a revised version with an
              updated effective date. If a change materially affects your
              rights or obligations, we will provide notice where required by
              law. Continued use after an update takes effect constitutes
              acceptance only to the extent permitted by applicable law.
            </p>
          </div>
        </section>

        <section
          className="public-info-row terms-section"
          aria-labelledby="terms-contact"
        >
          <span>12</span>
          <div>
            <h2 id="terms-contact">Contact</h2>
            <p>
              For questions about these Terms, contact [Company Name] at
              [Company Contact Details].
            </p>
          </div>
        </section>
      </div>
    </main>
  );
}
