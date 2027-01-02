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
  assert.equal(runProvider({ provider: "claude", status: "queued" }, "codex"), "codex");
  assert.equal(runProvider({ provider: "claude", status: "queued" }, null), "claude");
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
    Head: "", Field: "", Problems: "", Check: "", Choice: "", RulesEditor: "", ModelField: "",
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

const appSource = readFileSync(new URL("../ui/app.js", import.meta.url), "utf8");

const bothWays = appSource.match(/^const bothWays = (.+);\r?$/m);
assert.ok(bothWays, "bothWays source");

function component(name: string, bindings: Record<string, unknown>) {
  const source = appSource.match(new RegExp(`^function ${name}\\([\\s\\S]*?^}`, "m"));
  assert.ok(source, name);
  return runInNewContext(`(${source[0]})`, {
    html: String.raw, useState: (value: unknown) => [typeof value === "function" ? value() : value],
    useRef: () => ({}), useEffect: () => {},
    // No pictures here. What the page does with them is in pictures-page.
    usePictures: () => ({ list: [], ids: [], adding: false }), isOnlyPictures: () => false, bothWays: runInNewContext(bothWays![1]),
    Pictures: "Pictures", Previews: "Previews", AddPictures: "AddPictures",
    ProviderLabel: "ProviderLabel",
    // Shared pieces from kit.js and their neighbours. What they do on the page is in layout.
    Head: "Head", Icon: "Icon", Tabs: "Tabs", Pager: "Pager", Folded: "Folded", Modal: "Modal", Finder: "Finder", RunLog: "RunLog", Problems: "Problems", Missing: "Missing",
    useKept: (_key: string, start: string) => [start, () => {}], active: () => false, ...bindings,
  });
}

test("the board shows how hard an idea is, and saving the form only makes a rating yours if you changed it", async () => {
  const DIFFICULTIES = { small: "Small", medium: "Medium", large: "Large" };
  const shown = component("Difficulty", { DIFFICULTIES });
  const rating = (more: object = {}) => JSON.stringify({ level: "small", by: "Planner", why: "One file.", ...more });
  const raised = (level: string) => ({ raised: { level, why: "It failed.", by: "Nightshift" } });
  assert.equal(shown({ rating: null }), null);
  assert.match(shown({ rating: rating() }), /<b>Small<\/b> for an agent, rated by Planner: One file\./);
  assert.doesNotMatch(shown({ rating: rating() }), /Counts as/);
  assert.match(shown({ rating: rating({ by: null, ...raised("medium") }) }), /rated by you[\s\S]*Counts as <b>medium<\/b> from now on\. It failed\./);
  assert.doesNotMatch(shown({ rating: rating({ level: "large", ...raised("medium") }) }), /Counts as/, "only if that's harder");

  /** What the form sends if these are its values, and whether the box for a raised one is ticked. */
  const sent = async (given: string | null, typed: object, picked = false) => {
    let body: any;
    let save: any;
    const values: unknown[] = [];
    component("IdeaForm", {
      DIFFICULTIES, Field: "", Check: "", toast: () => {},
      useState: (value: any) => [values.push(value) === 1 ? { ...value, ...typed } : values.length === 2 ? picked : value, () => {}],
      act: async (_method: string, _path: string, what: unknown) => (body = what),
      html: (parts: TemplateStringsArray, ...given: unknown[]) => (parts[0].startsWith("<form") && (save = given[0]), ""),
    })({ idea: { id: 1, title: "T", about: "", routineId: null, rating: given }, routines: [], close: () => {} });
    await save({ preventDefault() {} });
    return JSON.parse(JSON.stringify({ rating: "left alone", ...Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)) }));
  };
  assert.deepEqual(await sent(rating(), { title: "New" }), { title: "New", about: "", routineId: null, rating: "left alone" });
  assert.deepEqual((await sent(rating(), { level: "large" })).rating, { level: "large", why: "One file." });
  assert.equal((await sent(rating(), { level: "" })).rating, null);
  assert.equal((await sent(null, {})).rating, "left alone");
  assert.deepEqual((await sent(rating(raised("medium")), {}, true)).rating, { level: "small", why: "One file." });
});

test("run details only show a model with its recorded provider", () => {
  const run = { provider: "claude", model: "claude-model", status: "queued", toolCalls: 0, events: [] };
  let configured = "auto";
  const view = component("RunView", {
    useData: () => [run], configuredProvider: () => configured, runProvider, TRIGGER: {},
    when: () => "", took: () => "", spent: () => 0, active: () => run.status !== "succeeded",
    inChat: () => false, retrying: () => false, Status: "", Edits: "",
  });
  assert.match(view({}), /provider=auto/);
  assert.doesNotMatch(view({}), /claude-model/);
  configured = "codex";
  assert.match(view({}), /provider=codex/);
  assert.doesNotMatch(view({}), /claude-model/);
  for (const record of [{ carryOn: true }, { status: "running" }, { status: "succeeded" }]) {
    Object.assign(run, record);
    assert.match(view({}), /provider=claude/);
    assert.match(view({}), /claude-model/);
  }
  Object.assign(run, { provider: undefined });
  assert.doesNotMatch(view({}), /claude-model/);
});

test("the Runs page lists what waits, why and until when, and what can start early", () => {
  const waits = component("Waits", { when: (ms: number | null) => (ms ? "Today 17:43" : ""), startRun: () => {} });
  const wait = { id: "run-1", routineId: "r", routineName: "Backup", reason: "waits for Claude's usage limit to start again", until: 5, needsAnswer: false, canTry: true };
  const shown = waits({ waits: [wait] });
  for (const part of ['href="#/runs/run-1">Backup<', "It waits for Claude's usage limit to start again", "Today 17:43", "Try now"]) assert.ok(shown.includes(part), part);
  const answer = waits({ waits: [{ ...wait, until: null, needsAnswer: true, canTry: false }] });
  assert.ok(answer.includes('href="#/inbox">Answer') && !answer.includes("Try now"));
  assert.equal(waits({ waits: [] }), null);
  const runs = component("Runs", { Waits: "Waits", RunTable: "RunTable", useData: () => [null], URLSearchParams, RUN_KINDS: [], PAGE: 50, providerChoices, providerInfo });
  const page = runs({ state: { runs: [], runsToday: { finished: 120, trouble: 5 }, routines: [], waits: [wait] } });
  assert.match(page, /<Waits waits=/);
  assert.match(page, />120<\/b><span class="small soft">Finished today</);
  assert.match(page, />5<\/b><span class="small soft">Didn't finish today</);
});

test("web chat uses neutral composer copy and attributes each recorded turn", () => {
  const chatBox = component("ChatBox", { sessionStorage: { getItem: () => null } });
  assert.match(chatBox({}), /aria-label="Message"/);
  const chats = component("Chats", { useData: () => [], Missing: "", ChatBox: "" });
  assert.match(chats(), /The agent can look things up.*Ask Claude/);
  const turn = component("Turn", {
    active: () => false, when: () => "", took: () => "", spent: () => 0,
    InboxItem: "InboxItem", Status: "Status", configuredProvider: component("configuredProvider", {}), runProvider,
  });
  const state = {
    routines: [{ id: "ask", provider: null as string | null, problems: [] }],
    codex: { provider: "auto" },
  };
  const t = { routineId: "ask", steps: [], items: [{ id: 1 }], carryOn: false };
  for (const [status, provider, carryOn, expected] of [
    ["queued", undefined, false, "auto"],
    ["queued", "claude", false, "auto"],
    ["queued", "gemini", true, "gemini"],
    ["running", "codex", false, "codex"],
    ["succeeded", "codex", false, "codex"],
    ["succeeded", undefined, false, null],
  ]) {
    const output = turn({ t: { ...t, status, provider, carryOn }, state });
    assert.match(output, new RegExp(`InboxItem[^>]+provider=${provider}`));
    assert.match(output, new RegExp(`ProviderLabel provider=${expected}`));
  }
  state.routines[0].provider = "antigravity";
  assert.match(turn({ t: { ...t, status: "queued" }, state }), /ProviderLabel provider=antigravity/);
  assert.match(turn({ t: { ...t, routineId: "missing", status: "queued", provider: "codex" }, state }), /ProviderLabel provider=codex/);
});

test("inbox approvals show attribution and handle missing providers and run links", () => {
  const inboxItem = component("InboxItem", { KINDS: { approval: ["Permission", ""] }, when: () => "Today" });
  const item = { kind: "approval", answer: "pending", body: "Reason\n\nDetails", runId: "old-run" };
  assert.match(inboxItem({ item: { ...item, provider: "gemini" } }), /ProviderLabel provider=gemini/);
  assert.match(inboxItem({ item, provider: "codex" }), /ProviderLabel provider=codex/);
  assert.match(inboxItem({ item }), /ProviderLabel provider=undefined/);
  assert.match(component("ProviderLabel", { providerInfo })({}), /Provider unknown/);
  const unlinked = inboxItem({ item: { ...item, runId: null } });
  assert.doesNotMatch(unlinked, /ProviderLabel/);
  assert.match(unlinked, /Allow once/);
});

test("Claude availability notice describes the routines that need Claude", () => {
  const state = {
    inbox: [], claude: { account: { signedIn: false } }, codex: { account: {} },
    antigravity: { account: {} }, gemini: {},
  };
  const app = component("App", {
    useData: () => [state], readRoute: () => ["inbox"], TABS: [["inbox", "Inbox"]],
    connections: [], Page: "",
  });
  assert.match(app(), /Routines that need Claude can’t use it until it’s available/);
});

test("each used-up plan gets a notice with its own name, if a routine would use it", () => {
  const plan = { blockedUntil: 5, windows: [] };
  const state = (provider: string, routines: object[] = []) => ({
    inbox: [], routines, claude: { account: { signedIn: true }, plan }, codex: { provider, account: {}, plan },
    antigravity: { account: {}, limits: plan }, gemini: {},
  });
  const named = (s: object) => [...component("App", {
    useData: () => [s], readRoute: () => ["inbox"], TABS: [["inbox", "Inbox"]], connections: [], Page: "", when: () => "Today 17:43",
  })().matchAll(/usage limit of your <ProviderLabel provider=(\w+)/g)].map((m: string[]) => m[1]);
  assert.deepEqual(named(state("auto")), ["claude", "codex", "antigravity"]);
  assert.deepEqual(named(state("claude")), ["claude"]);
  assert.deepEqual(named(state("codex", [{ provider: "antigravity", enabled: true }, { provider: "claude", enabled: false }])), ["codex", "antigravity"]);
  assert.deepEqual(named({ ...state("auto"), claude: { account: {}, plan: { ...plan, blockedUntil: null } }, antigravity: { account: {}, limits: null } }), ["codex"]);
});

test("plan cards show bars for every provider, and say what isn't known", () => {
  const card = component("PlanCard", { WINDOWS: { five_hour: "5-hour limit", seven_day: "Weekly limit" }, when: (ms: number) => `Today ${ms}` });
  const window = { name: "five_hour", used: 0.2, resetsAt: 7 };
  const agy = (more: object, raw = "5-hour limit 80% left") => card({ provider: "antigravity", raw, plan: { windows: [], blockedUntil: null, at: 3, old: false, note: null, ...more } });
  const shown = agy({ windows: [window, { name: "seven_day", used: 0.1, resetsAt: null }] });
  assert.match(shown, /ProviderLabel provider=antigravity[\s\S]*5-hour limit<[\s\S]*value=0\.2[\s\S]*20% used, starts again today 7[\s\S]*Weekly limit<[\s\S]*10% used, no reset time known/);
  assert.match(shown, /Checked today 3\./);
  assert.match(shown, /<details[\s\S]*<pre>5-hour limit 80% left<\/pre>/);
  assert.doesNotMatch(shown, /last answer to a routine/);
  assert.match(agy({ windows: [window], old: true }), /Checked today 3, so more may be used by now\./);
  const unknown = agy({ note: "Its limits aren't known right now, because its report couldn't be read." });
  assert.match(unknown, /couldn't be read/);
  assert.doesNotMatch(unknown, /meter|% used/);
  assert.match(agy({ blockedUntil: 9 }), /Used up\. Nightshift tries again today 9\./);
  assert.equal(card({ provider: "antigravity", plan: null }), null, "signed out");
  assert.match(card({ provider: "codex", plan: { windows: [window], at: 3 } }), /provider=codex[\s\S]*From the last answer to a routine, today 3\./);
  assert.equal(card({ provider: "codex", plan: { windows: [], at: 3 } }), null);
  for (const page of ["Usage", "AntigravityAccount"]) assert.match(appSource.match(new RegExp(`^function ${page}\\([\\s\\S]*?^}`, "m"))![0], /<\$\{PlanCard\} plan=\$\{\S+limits\} provider="antigravity" raw=/, page);
});

