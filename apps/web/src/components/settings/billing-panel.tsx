import {
  describeEntitlements,
  describePlan,
  describePrice,
  entitlementsFor,
  PAID_PLANS,
  TIER_LABELS,
  type BillingInterval,
  type BillingStatus,
  type EffectivePlan,
} from '@social-crm/core';
import { useEffect, useState } from 'react';
import { formatDate } from '../../lib/labels';
import { useCheckout, usePortal, useRefreshBilling, useUsage } from '../../lib/queries';
import { Button, ErrorText, Pill } from '../ui';

/** Stripe reports a payment by itself, usually within seconds of the user coming back. */
const LOOKS_AFTER_RETURN = 10;
const LOOK_EVERY_MS = 3_000;

function useLookForPayment(isWaiting: boolean): void {
  const refresh = useRefreshBilling();
  useEffect(() => {
    if (!isWaiting) return undefined;
    let looks = 0;
    const timer = setInterval(() => {
      looks += 1;
      if (looks >= LOOKS_AFTER_RETURN) clearInterval(timer);
      refresh();
    }, LOOK_EVERY_MS);
    return () => clearInterval(timer);
  }, [isWaiting, refresh]);
}

function UsageSummary() {
  const { data } = useUsage();
  if (!data) return null;
  const items: [string, { limit: number | null; used: number }][] = [
    ['Connected accounts', data.connectedAccounts],
    ['Contacts', data.contacts],
    ['Contacts in your feed', data.watchedContacts],
    ['AI drafts this month', { limit: data.aiDrafts.limit, used: data.aiDrafts.limit - data.aiDrafts.left }],
  ];
  return (
    <dl aria-label="Usage" className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
      {items.map(([name, { limit, used }]) => (
        <div key={name}>
          <dt className="text-muted">{name}</dt>
          <dd className={`font-semibold ${limit !== null && used > limit ? 'text-danger' : ''}`}>
            {limit === null ? used : `${used} of ${limit}`}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Offers({ plan }: { plan: EffectivePlan }) {
  const [interval, setInterval] = useState<BillingInterval>('month');
  const checkout = useCheckout();
  const hasPlan = plan.source === 'subscription';
  // A plan that is paid for is changed in the portal, so that nobody pays for two.
  const plans = hasPlan ? [] : PAID_PLANS;
  return (
    <>
      {plans.length > 0 && (
        <div className="mt-5 border-t border-line pt-4">
          <div role="group" aria-label="Pay by the" className="flex gap-2">
            <Pill active={interval === 'month'} onClick={() => setInterval('month')}>
              Month
            </Pill>
            <Pill active={interval === 'year'} onClick={() => setInterval('year')}>
              Year
            </Pill>
          </div>
          <ul className="mt-3 grid gap-3 sm:grid-cols-2">
            {plans.map((name) => (
              <li key={name} className="flex flex-col rounded-lg border border-line p-4">
                <h3 className="font-bold">{TIER_LABELS[name]}</h3>
                <p className="text-sm text-muted">{describePrice(name, interval)}</p>
                <ul className="mt-2 mb-4 list-disc space-y-1 pl-4 text-sm">
                  {describeEntitlements(entitlementsFor(name)).map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
                <Button
                  variant="primary"
                  className="mt-auto"
                  disabled={checkout.isPending}
                  onClick={() => checkout.mutate({ plan: name, interval })}
                >
                  Get {TIER_LABELS[name]}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {hasPlan && (
        <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-line pt-4 text-sm">
          <p className="min-w-0 flex-1">
            <strong>X Pack</strong>, {describePrice('x_pack', 'month')}: one more X account, with $5 of
            usage a month. X charges for everything that is read, so it is not part of Creator.
            {plan.addOns.x_pack > 0 && ` You have ${plan.addOns.x_pack}.`}
          </p>
          <Button
            disabled={checkout.isPending}
            onClick={() => checkout.mutate({ interval: 'month', addOns: { x_pack: 1 } })}
          >
            Add X Pack
          </Button>
        </div>
      )}
      {checkout.isError && (
        <p role="alert" className="mt-3 text-sm text-danger">
          Couldn't open the payment page. <ErrorText error={checkout.error} />
        </p>
      )}
    </>
  );
}

export function BillingPanel({
  status,
  plan,
  returnedFrom,
}: {
  status: BillingStatus;
  plan: EffectivePlan;
  returnedFrom: 'done' | 'mock' | null;
}) {
  const portal = usePortal();
  const isWaiting = returnedFrom === 'done' && plan.source !== 'subscription';
  useLookForPayment(isWaiting);
  const problem = status.subscriptions.find(({ status: state }) => state === 'past_due' || state === 'unpaid');
  const ending = status.subscriptions.find(({ cancelsAt }) => cancelsAt !== null);

  return (
    <section aria-labelledby="plan-title" className="rounded-xl border border-line bg-surface p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="plan-title" className="font-bold">
          Your plan
        </h2>
        <span className="rounded-full border border-accent px-2.5 py-0.5 text-xs font-semibold text-accent">
          {describePlan(status)}
        </span>
        {status.portalAvailable && (
          <Button className="ml-auto" disabled={portal.isPending} onClick={() => portal.mutate()}>
            Manage billing
          </Button>
        )}
      </div>
      <div role="status" className="mt-2 text-sm text-muted empty:hidden">
        {returnedFrom === 'mock' && 'Payments are not set up here, so nothing was bought or charged.'}
        {returnedFrom === 'done' &&
          (isWaiting ? 'Thank you! Your plan changes as soon as the payment is confirmed.' : 'Thank you! Your plan is active.')}
      </div>
      {plan.source === 'trial' && status.trialEndsAt && (
        <p className="mt-2 text-sm text-muted">
          Your trial ends on {formatDate(status.trialEndsAt)}. Without a plan, you then go on with
          Free. Everything you have stays.
        </p>
      )}
      {problem && (
        <p role="alert" className="mt-2 text-sm text-danger">
          The last payment did not work. Choose “Manage billing” to change your card.
        </p>
      )}
      {ending?.cancelsAt && (
        <p className="mt-2 text-sm text-muted">It ends on {formatDate(ending.cancelsAt)}.</p>
      )}
      {portal.isError && (
        <p role="alert" className="mt-2 text-sm text-danger">
          Couldn't open it. {portal.error.message}
        </p>
      )}
      <ul aria-label="Included" className="mt-3 list-disc space-y-1 pl-4 text-sm">
        {describeEntitlements(plan.entitlements).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <UsageSummary />
      <Offers plan={plan} />
    </section>
  );
}
