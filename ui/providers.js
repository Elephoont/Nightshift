// Paths use the same 24-by-24 view box and inherit the label's color.
const PROVIDERS = {
  claude: { name: "Claude", icon: "M12 2v20M2 12h20M5 5l14 14M5 19 19 5M8 2.8l8 18.4M2.8 8l18.4 8M2.8 16l18.4-8M8 21.2l8-18.4" },
  codex: { name: "Codex", detail: "OpenAI", icon: "M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3Zm1 5 3 3-3 3m6 0h4" },
  antigravity: { name: "Antigravity", detail: "your Google plan", icon: "M3 19 9.6 6.2a2.7 2.7 0 0 1 4.8 0L21 19M7 15h10" },
  gemini: { name: "Gemini", detail: "Google API key", icon: "M12 2c0 5.5 4.5 10 10 10-5.5 0-10 4.5-10 10 0-5.5-4.5-10-10-10 5.5 0 10-4.5 10-10Z" },
  auto: { name: "Automatic", icon: "M3 7h3c5 0 7 10 12 10h3m-3-3 3 3-3 3M3 17h3c5 0 7-10 12-10h3m-3-3 3 3-3 3" },
};
const UNKNOWN = { name: "Provider unknown", icon: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM9 9a3 3 0 1 1 5 2.2c-1.4 1.1-2 1.5-2 3M12 17v.1" };

export const providerInfo = (id) => Object.hasOwn(PROVIDERS, id) ? PROVIDERS[id] : UNKNOWN;

export function providerChoiceLabel(id) {
  const { name, detail } = providerInfo(id);
  return detail ? `${name} (${detail})` : name;
}

export const providerChoices = Object.keys(PROVIDERS).map((id) => [id, providerChoiceLabel(id)]);

export function runProvider(run, configured) {
  if (run.status === "queued" && !run.carryOn) {
    if (configured === "auto") return configured;
    return run.provider ?? configured;
  }
  return run.provider ?? null;
}
