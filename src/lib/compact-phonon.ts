export const COMPACT_LANGUAGE = "en-small";
export const COMPACT_MODEL = "phonon-4.5m-en";
export const COMPACT_WEIGHTS =
  "https://raw.githubusercontent.com/blixt/phonon/46d847e591ff4783945a29f7d2f8d8f28e42240e/docs/small/models/4.5.gz";
const INTEGRITY =
  "sha384-pOxI99qUYsLx+vUyATNnAcw1dOs5kBgRu9ukRxTI2pTRweT+k50iACD76o1hQ/8Q";
export const COMPACT_CACHE = "phonon-small";
const RUNTIME = "/phonon-small/phonon-46d847e.js";

// These IDs and their order are from the pinned upstream pack and demo.
export const COMPACT_VOICES = [
  ["4SZHfMpw-p46Ywgs.ba7a5a45@300", "Harper"],
  ["4rdlkbxRv4m3UQTW.ba7a5a45@300", "Tilly"],
  ["6MFfc37kq0sBjBjy.ba7a5a45@300", "Sterling"],
  ["Bla6SbVMczYnOhfK.ba7a5a45@300", "Marlowe"],
  ["CF0NgaMwHMMrHZn0.ba7a5a45@300", "Reuben"],
  ["D6COLz20Hw7uh3UK.ba7a5a45@300", "Brooklyn"],
  ["GgfEkEJtxZR7gnpy.ba7a5a45@300", "Freya"],
  ["_6Aslh2DxfmnRLmP.ba7a5a45@300", "Russell"],
  ["dME3IWyZBvmh1n1q.ba7a5a45@300", "Toby"],
].map(([id, name]) => ({ id, name, language: COMPACT_LANGUAGE }));

export const COMPACT_DEFAULT = COMPACT_VOICES[1].id;

export function supportsCompactPhonon() {
  return "Float16Array" in globalThis && "DecompressionStream" in globalThis;
}

interface CompactEngine {
  voices: string[];
  lost: Promise<unknown>;
  close(): void;
  speak(
    text: string,
    options: {
      voice: string;
      signal: AbortSignal;
      onAudio: (pcm: Float32Array) => void;
    },
  ): Promise<unknown>;
}

export async function loadCompactPhonon() {
  const cache = await caches.open(COMPACT_CACHE).catch(() => null);
  const remote = cache ? await cache.match(COMPACT_WEIGHTS) : undefined;
  const response =
    remote ??
    (await fetch(COMPACT_WEIGHTS, {
      integrity: INTEGRITY,
      credentials: "omit",
    }));
  if (!response.ok || !response.body) {
    throw new Error("Couldn’t download the smaller English model.");
  }
  const copy = !remote && cache ? response.clone() : null;
  try {
    const { load } = (await import(
      /* @vite-ignore */ new URL(RUNTIME, self.location.origin).href
    )) as { load: (response: Response) => Promise<CompactEngine> };
    const stream =
      response.headers.get("Content-Encoding") === "gzip"
        ? response.body
        : response.body.pipeThrough(new DecompressionStream("gzip"));
    const engine = await load(new Response(stream));
    if (
      engine.voices.join() !== COMPACT_VOICES.map((voice) => voice.id).join()
    ) {
      engine.close();
      throw new Error("Unexpected voices in the smaller English model.");
    }
    if (copy && cache) await cache.put(COMPACT_WEIGHTS, copy).catch(() => {});
    return engine;
  } catch (error) {
    void copy?.body?.cancel().catch(() => {});
    if (remote) await cache?.delete(COMPACT_WEIGHTS).catch(() => {});
    throw error;
  }
}
