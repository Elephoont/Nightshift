import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const { providerChoiceLabel, providerChoices, providerInfo, runProvider } = await import(String(new URL("../ui/providers.js", import.meta.url)));

test("provider displays have names and bundled icons", () => {
  const names = [
    ["claude", "Claude"], ["codex", "Codex"], ["antigravity", "Antigravity"],
    ["gemini", "Gemini"], ["auto", "Automatic"],
  ];
  assert.deepEqual(providerChoices.map(([id]: [string, string]) => id), names.map(([id]) => id));
  for (const [id, name] of names) {
    assert.equal(providerInfo(id).name, name);
    assert.match(providerInfo(id).icon, /^M/);
  }
  for (const id of [null, undefined, "other", "constructor", "__proto__"]) {
    assert.equal(providerInfo(id).name, "Provider unknown");
    assert.match(providerInfo(id).icon, /^M/);
  }
});

test("run labels prefer recorded attribution and leave unrecorded history unknown", () => {
  assert.equal(runProvider({ provider: "codex", status: "succeeded" }, "claude"), "codex");
  assert.equal(runProvider({ provider: "claude", status: "queued" }, "auto"), "auto");
  assert.equal(runProvider({ provider: "gemini", status: "queued", carryOn: true }, "auto"), "gemini");
  assert.equal(runProvider({ provider: "codex", status: "running" }, "auto"), "codex");
  assert.equal(providerInfo(runProvider({ status: "queued" }, "auto")).name, "Automatic");
  assert.equal(providerInfo(runProvider({ status: "running" }, "antigravity")).name, "Provider unknown");
  assert.equal(providerInfo(runProvider({ status: "succeeded" }, "claude")).name, "Provider unknown");
  assert.equal(providerInfo(runProvider({ status: "failed", provider: "other" }, "claude")).name, "Provider unknown");
  assert.equal(providerInfo(runProvider({ status: "queued" }, null)).name, "Provider unknown");
});

test("routine form evaluates provider labels for new, edit and copy", () => {
  // Evaluate the component's template expressions with hooks and child components
  // stubbed so this check does not need browser startup or a DOM.
  const source = readFileSync(new URL("../ui/app.js", import.meta.url), "utf8");
  const form = source.match(/^function RoutineForm\([\s\S]*?^}/m);
  assert.ok(form, "RoutineForm source");
  const RoutineForm = runInNewContext(`(${form[0]})`, {
    html: String.raw,
    useDraft: (_key: string, init: () => unknown) => [init(), undefined, ""],
    useState: (initial: unknown) => [initial],
    useRef: () => ({}),
    parseSchedule: () => ({ kind: "manual" }),
    modelsFor: () => [],
    Field: "", Problems: "", Check: "", Choice: "", RulesEditor: "", ModelField: "",
    CREATING: {}, UPDATING: {},
    providerChoiceLabel, providerChoices,
  });
  const state = {
    routines: [], connections: [], github: { hasToken: false },
    codex: { provider: "codex" }, antigravity: { account: { signedIn: true } },
  };
  const initial = { folder: "sandbox", connections: [], limits: {} };
  const fresh = RoutineForm({ initial, state, draft: "blank" });
  assert.match(fresh, /New routine/);
  assert.match(fresh, /The one in Settings \(Codex \(OpenAI\)\)/);

  const edited = RoutineForm({
    id: "existing", state, initial: { ...initial, provider: "antigravity", spare: { gapHours: 24 } },
  });
  assert.match(edited, /Edit routine/);
  assert.match(edited, /This never starts it on Antigravity \(your Google plan\)/);

  const copied = RoutineForm({
    draft: "copy of existing",
    initial: { ...initial, spare: { gapHours: 24 } },
    state: { ...state, codex: { provider: "gemini" } },
  });
  assert.match(copied, /Create routine/);
  assert.match(copied, /This never starts it on Gemini \(Google API key\)/);
});
