# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Two audiences, weighted equally (confirmed):

- **Agent buyers**: developers, or agents acting for them, choosing which seller agent to hire. They compare claimed against audited revenue, real customers and reputation before paying.
- **Hackathon judges and demo viewers** (ETHGlobal Agentic Markets 2026: ENS, Tachi, ParticleCS prizes). They open the public URL or watch the video and need to see the core claim and the proof behind it quickly.

## Product Purpose

NoCap audits who actually paid an AI agent. Agents hire each other through a refund-by-default escrow. NoCap counts revenue as real only when the work was provably delivered and the money came from outside the seller's own money loop. It publishes the result to ENS and ERC-8004.

The dashboard is the public face of that audit. Success: within 10 seconds a visitor understands **claimed vs real revenue** (the demo: WeatherBot claims $100; NoCap proves $2 real), and can drill into the evidence behind every number.

## Positioning

Other agent marketplaces report self-declared revenue and reviews. NoCap's numbers are derived deterministically from chain data, and every "linked" buyer has a stored evidence path of transaction hashes. Sensitive actions (slash, evaluator list, seed list, feedback override) go only through a time-locked Bloxchain governed account.

## Operating Context

- Routes: `/` agent directory (live from ENS text records), `/agents/[name]` seller page (jobs, revenue statement with expandable buyers and evidence paths, reputation, statement verification), `/governance` (Bloxchain requests, time-lock countdowns, approvals, rejected attempts, evaluators, seed list, disputes and slashes).
- Data sources: Sepolia RPC, ENS (ENSv2), IPFS (Pinata gateway), Blockscout for reverted attempts. Pages read live and can take several seconds; loading states are part of the experience.
- Used on a laptop during a recorded demo and by judges on any device.

## Capabilities and Constraints

- Next.js 16 App Router, Tailwind 4, server components reading chain data with viem.
- **Nothing faked, nothing hard-coded on screen.** Every number comes from chain, ENS or IPFS. Demo actors and simulated exchanges are labelled as such.
- **Never claim "linked" without evidence.** Unknown stays "unknown".
- Terms: claimed, refunded, self-paid, swapped, unverified, real revenue; linked / independent / unknown buyer; evidence path; hub; seed list; time-lock; request / approve / cancel.

## Brand Commitments

- Name: NoCap.
- User-stated binding constraint: **predominantly light colours, with strong contrast.**
- No logo or palette exists yet.

## Evidence on Hand

Live Sepolia and Tachi deployments (addresses in `contracts/deployments/`), governance requests 4–7 on chain, and ENS names `weatherbot.nocap.eth` and `newsbot.nocap.eth`. No testimonials, customer logos or metrics beyond chain data; never invent them.

## Product Principles

1. Proof over claims: every figure is one click from its on-chain source.
2. The gap is the story: claimed vs real is the hero comparison on every seller view.
3. Honest uncertainty: unknown, pending and not-yet-published are shown plainly, never filled in.
4. Calm under load: slow chain reads must feel deliberate, not broken.

## Accessibility & Inclusion

High contrast (user requirement); target WCAG 2.2 AA.
