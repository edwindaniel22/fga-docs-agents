# fga-docs-agents

A fine-grained authorization model for a Google-Docs-style collaboration app,
built in [OpenFGA](https://openfga.dev), with **AI agents as delegated,
least-privilege principals**.

The human layer is ordinary relationship-based access control (ReBAC):
inheritance down a folder tree, nested groups, public share links, org-level
reach and revocation. The agent layer is the point. **An agent can never do
more than the human it acts for.**

## Demo

![fga model test passing all 38 checks, then the agent demo printing its allow and deny decisions](docs/demo.gif)

The assertion suite passes, then seven agent requests are decided against a
live OpenFGA server. Recorded with asciinema and rendered with agg.

## The agent rule

Every agent has one **principal** (the human it acts for) and a set of
**scopes** (like OAuth scopes: `docs.read`, `docs.write`). An agent may act only
when both hold:

```
agentCan(agent, action, doc)  =  agent holds the scope for action
                                 AND principal(agent) may do action on doc
```

- **Scope caps the agent below the human.** Anne owns `readme`, but her
  assistant only holds `docs.read`, so it cannot edit.
- **The principal caps the agent at the human.** `carol-bot` holds
  `docs.write`, but Carol is only a viewer, so the bot cannot edit either.
- **No principal means no access.** An agent with scopes but no principal
  fails closed.

```
ALLOW  agent:assistant   view document:readme         holds scope:docs.read AND user:anne can view
DENY   agent:assistant   edit document:readme         agent lacks scope:docs.write
DENY   agent:carol-bot   edit document:readme         principal user:carol cannot edit
DENY   agent:carol-bot   view document:readme         agent lacks scope:docs.read
ALLOW  agent:ben-bot     edit document:api-design     holds scope:docs.write AND user:ben can edit
DENY   agent:assistant   view document:private-notes  principal user:anne cannot view
DENY   agent:orphan-bot  view document:public         agent has no principal
```

## The model

[`model/model.fga`](model/model.fga)

| Type | Relations | What it shows |
| --- | --- | --- |
| `group` | `member: [user, group#member]` | group expansion, groups nest |
| `organization` | `admin`, `member` | org-level reach |
| `folder` | `parent`, `owner`, `editor`, `viewer` | grants flow down any depth of tree; org members can view |
| `document` | `parent`, `owner`, `editor`, `viewer`, `blocked` | `user:*` public links; `blocked` revokes access however it was granted |
| `agent` | `principal: [user]` | the human an agent acts for |
| `scope` | `granted: [agent]` | capability scopes an agent holds |

The sample data ([`tests/tuples.yaml`](tests/tuples.yaml)):

```
organization:acme      admin dana
group:eng              anne, ben, mallory, group:leads#member
group:leads            leo
folder:specs           org acme; editor group:eng; viewer carol
└─ folder:api          viewer frank
   └─ document:api-design   owner ben
├─ document:readme     owner anne; blocked mallory
└─ document:public     viewer user:* ; blocked mallory
document:private-notes owner grace (no folder, no org)
```

## Tests

[`store.fga.yaml`](store.fga.yaml) holds 38 check assertions plus
two list queries. Each path has at least one allow and one deny:

| Path | Allow | Deny |
| --- | --- | --- |
| ownership | anne has full access to readme | ben (editor) cannot delete readme |
| group + inheritance | ben edits readme through `group:eng` on `folder:specs` | eve, an outsider, sees nothing |
| nested groups | leo edits readme through `leads` → `eng` | |
| nested folders | leo edits `api-design` two levels down | frank's `folder:api` grant does not reach readme |
| org reach | dana views readme as acme admin | dana cannot view `private-notes`, which is outside the org |
| public link | eve views `public` | eve cannot edit `public` |
| revocation | mallory is still an `editor` of readme | yet cannot view, edit or share it, nor view `public` |
| agent scopes | assistant holds `docs.read` | assistant does not hold `docs.write` |

## Run it

You need the [OpenFGA CLI](https://github.com/openfga/cli) (`brew install openfga/tap/fga`)
and, for the agent demo, Node 18+ and an OpenFGA server.

```bash
# 1. run the assertion suite (no server needed)
fga model test --tests store.fga.yaml

# 2. start OpenFGA in another terminal
docker run -p 8080:8080 openfga/openfga run

# 3. create a store with the model and tuples in one step; note the store id
fga store import --file store.fga.yaml

# 4. run the agent demo against it
export FGA_STORE_ID=<store id>
npm install
npm run demo
```

`npm run demo` exits non-zero if any agent decision differs from what is
expected, so it doubles as a test.

## Design decision: composing two checks

The agent rule is enforced in [`scripts/check.mjs`](scripts/check.mjs) by
composing OpenFGA calls, not inside one model relation:

1. `check(agent, granted, scope:docs.write)`
2. `read(agent, principal)` to find the human
3. `check(principal, can_edit, document)`

OpenFGA resolves a relation from the object's side. "Whatever this agent's
principal can do on this document" would need the document to know about the
agent's principal, which is a relation on a different object. Composing the
checks keeps the scope and the human's access as two separate, auditable
facts, and each answer comes with the reason it was denied.

The trade-off: three round trips instead of one, and the rule lives in app
code rather than in the model, so every service must call `agentCan` instead
of `check`. The alternative is to send the agent's principal as a
**contextual tuple** (or use a condition) so that a single `check` answers the
whole question. That moves the rule into the model at the cost of trusting the
caller to supply the right contextual tuple.
