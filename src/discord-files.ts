// Pictures that you attach to a message on Discord. Discord only says where a file is, so this gets it from there, and
// only from Discord's own file hosts. The bot's token never goes along, and what a message claims about a file isn't
// trusted: the size is counted while it comes in, and its bytes say what it is (see pictures.ts).
import { inspect, MOST_BYTES, MOST_PICTURES, tooBig } from "./pictures.ts";
import { inWords, reach } from "./reach.ts";
import { ValidationError } from "./store/validate.ts";

/** A file in a message, as Discord describes it. */
export interface Attachment {
  filename?: string;
  url?: string;
  content_type?: string;
  size?: number;
}

/** What came of one: its bytes, or why it can't go along. */
export type Loaded = { file: Attachment } & ({ data: Buffer } | { problem: string });

const HOSTS = ["cdn.discordapp.com", "media.discordapp.net"];
const TIME = 30_000;

/** Whether it says that it's a picture of a kind that models take. Anything else stays a link. */
export function isPicture({ content_type: type, filename }: Attachment): boolean {
  return type ? /^image\/(png|jpeg|webp)\b/i.test(type) : /\.(png|jpe?g|webp)$/i.test(filename ?? "");
}

/** The address of a file, or null if it isn't on one of Discord's hosts. Tests have a host of their own. */
export function fileAddress(address: unknown, testHost?: string): URL | null {
  const url = URL.parse(String(address));
  if (!url || url.username || url.password) return null;
  if (testHost && url.origin === testHost) return url;
  return url.protocol === "https:" && !url.port && HOSTS.includes(url.hostname) ? url : null;
}

async function load(file: Attachment, testHost?: string): Promise<Buffer> {
  const url = fileAddress(file.url, testHost);
  if (!url) throw new ValidationError(["It isn't on one of Discord's own file hosts."]);
  if (Number(file.size) > MOST_BYTES) throw tooBig(MOST_BYTES);
  // A redirect could lead anywhere, so it isn't followed.
  const response = await reach(url.href, { redirect: "manual", signal: AbortSignal.timeout(TIME) });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new ValidationError([`Discord didn't hand it out (${response.status}).`]);
  }
  const parts: Uint8Array[] = [];
  let size = 0;
  // Leaving the loop also ends the download.
  for await (const part of response.body) {
    if ((size += part.length) > MOST_BYTES) throw tooBig(MOST_BYTES);
    parts.push(part);
  }
  const data = Buffer.concat(parts);
  if (!inspect(data)) throw new ValidationError(["That isn't a PNG, JPEG or WebP picture, or it's damaged."]);
  return data;
}

/** Gets the pictures among the files of a message, in their order. One that fails doesn't keep the others back. */
export function loadPictures(files: Attachment[], testHost?: string): Promise<Loaded[]> {
  return Promise.all(files.filter(isPicture).map(async (file, i): Promise<Loaded> => {
    if (i >= MOST_PICTURES) return { file, problem: `Only ${MOST_PICTURES} pictures can go with a message.` };
    try {
      return { file, data: await load(file, testHost) };
    } catch (e) {
      if (e instanceof ValidationError) return { file, problem: e.message };
      console.error("Couldn't get a picture from Discord:", inWords(e));
      return { file, problem: (e as Error).name === "TimeoutError" ? "It took too long to load." : "It couldn't be loaded." };
    }
  }));
}
