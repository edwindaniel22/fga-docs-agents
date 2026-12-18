// Agent delegation: least privilege for AI agents, on top of OpenFGA.
//
// An agent may do an action on a document only when BOTH hold:
//   (1) the agent holds the scope for that action  (scope:docs.read / docs.write)
//   (2) the agent's principal may do it on that doc (can_view / can_edit)
//
//   agentCan(agent, action, doc) = scoped(agent, action) AND principalCan(action, doc)
//
// Scope caps the agent below its human; the principal caps it at its human.
// An agent therefore can never exceed the person it acts for.
//
// Setup (see README):
//   fga store import --file store.fga.yaml   # prints the store id
//   export FGA_STORE_ID=<id>
//   npm install && npm run demo

import { OpenFgaClient } from "@openfga/sdk";

const storeId = process.env.FGA_STORE_ID;
if (!storeId) {
  console.error("Set FGA_STORE_ID (from `fga store import --file store.fga.yaml`).");
  process.exit(2);
}

const fga = new OpenFgaClient({
  apiUrl: process.env.FGA_API_URL ?? "http://localhost:8080",
  storeId,
});

const ACTIONS = {
  view: { scope: "scope:docs.read", relation: "can_view" },
  edit: { scope: "scope:docs.write", relation: "can_edit" },
};

async function check(user, relation, object) {
  const { allowed } = await fga.check({ user, relation, object });
  return Boolean(allowed);
}

// The agent's principal is data in FGA, not a hard-coded map.
async function principalOf(agent) {
  const { tuples } = await fga.read({ object: agent, relation: "principal" });
  if (tuples.length !== 1) return null; // none, or ambiguous: fail closed
  return tuples[0].key.user;
}

export async function agentCan(agent, action, doc) {
  const a = ACTIONS[action];
  if (!a) return { allowed: false, reason: `unknown action ${action}` };

  if (!(await check(agent, "granted", a.scope))) {
    return { allowed: false, reason: `agent lacks ${a.scope}` };
  }
  const principal = await principalOf(agent);
  if (!principal) {
    return { allowed: false, reason: "agent has no principal" };
  }
  if (!(await check(principal, a.relation, doc))) {
    return { allowed: false, reason: `principal ${principal} cannot ${action}` };
  }
  return { allowed: true, reason: `holds ${a.scope} AND ${principal} can ${action}` };
}

// [agent, action, document, expected]
const cases = [
  ["agent:assistant", "view", "document:readme", true], //  scoped, anne can view
  ["agent:assistant", "edit", "document:readme", false], // anne CAN edit; scope caps the agent
  ["agent:carol-bot", "edit", "document:readme", false], // scoped; principal carol caps it
  ["agent:carol-bot", "view", "document:readme", false], // not scoped to read
  ["agent:ben-bot", "edit", "document:api-design", true], // both halves hold
  ["agent:assistant", "view", "document:private-notes", false], // anne has no access
  ["agent:orphan-bot", "view", "document:public", false], // no principal: fail closed
];

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);

let failures = 0;
for (const [agent, action, doc, expected] of cases) {
  const r = await agentCan(agent, action, doc);
  const ok = r.allowed === expected;
  if (!ok) failures++;
  const verdict = r.allowed ? paint("1;32", "ALLOW") : paint("1;31", "DENY ");
  console.log(
    `${verdict}  ${agent.padEnd(17)} ${action.padEnd(4)} ${doc.padEnd(23)} ${paint("2", r.reason)}${ok ? "" : "   <-- UNEXPECTED"}`,
  );
}

console.log(failures ? `\n${failures} unexpected result(s)` : `\nall ${cases.length} agent cases as expected`);
process.exit(failures ? 1 : 0);
