import { useCallback, useEffect, useRef, useState } from "react";
import { createPlaybackBuffer } from "../lib/playback-buffer";
import { loadPhonon, type PhononClient } from "../lib/phonon-client";

import {
  COMPACT_CACHE,
  COMPACT_DEFAULT,
  COMPACT_LANGUAGE,
  COMPACT_MODEL,
  COMPACT_VOICES,
  COMPACT_WEIGHTS,
  supportsCompactPhonon,
} from "../lib/compact-phonon";

export interface HistoryItem {
  id: number;
  text: string;
}

export interface Preferences {
  language: string;
  speed: number;
  voice: string;
}

export interface LanguageOption {
  code: string;
  count: number;
  label: string;
}

export interface VoiceOption {
  description: string;
  id: string;
  isCharacter: boolean;
  isDefault: boolean;
  label: string;
  language: string;
}

export type PreviewState = {
  voiceId: string;
  status: "generating" | "playing";
} | null;

export type PreviewTiming = { elapsed: number; total: number } | null;

export const DEFAULT_PREFERENCES: Preferences = {
  language: "en",
  speed: 1,
  voice: "",
};

const LANGUAGES = [
  { code: "en", label: "English", defaultVoice: "Russell" },
  { code: "es", label: "Spanish", defaultVoice: "Marcos" },
  { code: "fr", label: "French", defaultVoice: "Augustin" },
  { code: "de", label: "German", defaultVoice: "Mats" },
  { code: "pt", label: "Portuguese", defaultVoice: "Davi" },
];

/**
 * The voice a language starts with. English follows the device: a British
 * voice for English set to a region outside North America, else an American one.
 */
function getDefaultVoice(code: string) {
  if (code === COMPACT_LANGUAGE) return "Tilly";
  if (code === "en") {
    const locale = navigator.languages?.find((language) =>
      language.toLowerCase().startsWith("en"),
    );
    const region = locale ? getRegionCode(locale) : null;
    if (region && region !== "US" && region !== "CA") return "Teddy";
  }
  return LANGUAGES.find((language) => language.code === code)?.defaultVoice;
}

export const MAX_HISTORY_ITEMS = 50;

export const SPEED_OPTIONS = [0.8, 0.9, 1, 1.1, 1.2, 1.3];

function readStoredJSON<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function normalizeLocale(locale: string) {
  return locale.replace(/_/g, "-").toLowerCase();
}

function getRegionCode(locale: string) {
  const [, region] = normalizeLocale(locale).split("-");

  return region?.length === 2 ? region.toUpperCase() : null;
}

function capitalizeLabel(label: string) {
  if (!label) {
    return label;
  }

  return label.replace(
    /\p{L}[\p{L}\p{M}'-]*/gu,
    (word) => word.charAt(0).toLocaleUpperCase() + word.slice(1),
  );
}

export function getFlagEmoji(locale: string) {
  const region = getRegionCode(locale);

  if (!region) {
    return "";
  }

  return String.fromCodePoint(
    ...[...region].map((char) => 127397 + char.charCodeAt(0)),
  );
}

export function getLanguageLabel(
  language: Pick<LanguageOption, "code" | "label">,
  options?: { includeFlag?: boolean },
) {
  const flag = options?.includeFlag ? getFlagEmoji(language.code) : "";
  const label = capitalizeLabel(language.label);

  return flag ? `${flag} ${label}` : label;
}

export function getVoiceLabel(
  voice: Pick<VoiceOption, "label" | "language">,
  options?: { includeFlag?: boolean },
) {
  const flag = options?.includeFlag ? getFlagEmoji(voice.language) : "";

  return flag ? `${flag} ${voice.label}` : voice.label;
}

// Pinned to the same voice assets as the runtime; catalogue discovery needs no GPU.
const VOICE_BASE =
  "https://huggingface.co/gradium/phonon-voices/resolve/0ee17205f254b5abc43b266c8a0f215565c352f7";
let catalogRequest: Promise<VoiceOption[]> | undefined;
function loadVoiceCatalog() {
  catalogRequest ??= fetch(`${VOICE_BASE}/voices.jsonl`)
    .then(async (response) => {
      if (!response.ok) throw new Error("Voice catalogue unavailable");
      return (await response.text())
        .trim()
        .split("\n")
        .map((line) => {
          const voice = JSON.parse(line) as {
            name: string;
            voice_id: string;
            language: string;
            locale: string;
            description?: string;
          };
          return {
            description: voice.description ?? "",
            id: voice.voice_id,
            label: voice.name,
            // Character voices use "characters" as their locale.
            language:
              voice.locale === "characters"
                ? voice.language
                : voice.locale || voice.language,
            isCharacter: voice.locale === "characters",
            isDefault: getDefaultVoice(voice.language) === voice.name,
          };
        });
    })
    .catch((error: unknown) => {
      catalogRequest = undefined;
      throw error;
    });
  return catalogRequest;
}

const MODEL = "phonon-40m-multilingual";

const PREVIEW_PHRASES: Record<string, (name: string) => string> = {
  en: (name) => `Hi, I’m ${name}. This is how I sound.`,
  es: (name) => `Hola, soy ${name}. Así es como sueno.`,
  fr: (name) => `Bonjour, je suis ${name}. Voici ma voix.`,
  de: (name) => `Hallo, ich bin ${name}. So klinge ich.`,
  pt: (name) => `Olá, eu sou ${name}. É assim que eu falo.`,
};

/** Whether the model is already in the browser cache, so loading needs no download. */
async function hasCachedModel(compact: boolean) {
  try {
    if (compact) {
      return !!(await (
        await caches.open(COMPACT_CACHE)
      ).match(COMPACT_WEIGHTS));
    }
    const { MODELS } = await import("phonon-webgpu");
    const cache = await caches.open("phonon-webgpu");
    return !!(await cache.match(MODELS[MODEL].weights));
  } catch {
    return false;
  }
}

/** Whether this browser can run the model, which needs WebGPU. */
async function supportsWebGPU() {
  const gpu = (
    navigator as Navigator & {
      gpu?: { requestAdapter: () => Promise<unknown> };
    }
  ).gpu;
  if (!gpu) return false;
  try {
    return !!(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

async function prepareDefaultVoices(
  model: PhononClient,
  selectedVoice: string,
) {
  const cache = await caches.open("phonon-webgpu").catch(() => null);
  await Promise.all(
    model.voices
      .filter(
        (voice) =>
          voice.id === selectedVoice ||
          getDefaultVoice(voice.language) === voice.name,
      )
      .map(async (voice) => {
        const url = `${VOICE_BASE}/voices/${voice.id}.safetensors`;
        if (await cache?.match(url)) return;
        const response = await fetch(url);
        if (!response.ok) throw new Error("Voice download failed");
        if (cache) await cache.put(url, response).catch(() => {});
        else await response.arrayBuffer();
      }),
  );
}

export function useSpeechSynthesis() {
  const [input, setInput] = useState("");
  const [currentlyPlaying, setCurrentlyPlaying] = useState<number | null>(null);
  const [queuedIds, setQueuedIds] = useState<number[]>([]);
  const [historyItems, setHistoryItems] = useState<HistoryItem[]>([]);
  const [preferences, setPreferences] = useState<Preferences>(() => {
    const saved = readStoredJSON("phonon-preferences", DEFAULT_PREFERENCES);
    return {
      language:
        (supportsCompactPhonon() && saved.language === COMPACT_LANGUAGE) ||
        LANGUAGES.some((language) => language.code === saved.language)
          ? saved.language
          : "en",
      voice: saved.voice,
      speed: SPEED_OPTIONS.includes(saved.speed) ? saved.speed : 1,
    };
  });
  const [voiceCatalog, setVoiceOptions] = useState<VoiceOption[]>([]);
  const [status, setStatus] = useState<{ progress: number | null } | null>({
    progress: null,
  });
  const [isReady, setIsReady] = useState(false);
  const [needsDownload, setNeedsDownload] = useState<boolean | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [error, setError] = useState("");
  const isCompact = preferences.language === COMPACT_LANGUAGE;
  const voiceOptions = isCompact
    ? COMPACT_VOICES.map((voice) => ({
        id: voice.id,
        label: voice.name,
        language: "en",
        description: "",
        isDefault: voice.id === COMPACT_DEFAULT,
        isCharacter: false,
      }))
    : voiceCatalog.filter(
        (voice) =>
          normalizeLocale(voice.language).split("-")[0] ===
          preferences.language,
      );
  const languageOptions: LanguageOption[] = LANGUAGES.map((language) => ({
    ...language,
    count: voiceCatalog.filter(
      (voice) =>
        normalizeLocale(voice.language).split("-")[0] === language.code,
    ).length,
  }));
  if (supportsCompactPhonon()) {
    languageOptions.splice(1, 0, {
      code: COMPACT_LANGUAGE,
      label: "English (small download)",
      count: COMPACT_VOICES.length,
    });
  }
  const modelsRef = useRef(new Map<boolean, Promise<PhononClient>>());
  const audioRef = useRef<AudioContext | null>(null);
  const sourcesRef = useRef(new Set<AudioBufferSourceNode>());
  const queueRef = useRef<HistoryItem[]>([]);
  const currentIdRef = useRef<number | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const generationRef = useRef<Promise<unknown>>(Promise.resolve());
  const mountedRef = useRef(true);
  const [previewing, setPreviewing] = useState<PreviewState>(null);
  const previewRef = useRef<{
    controller: AbortController;
    sources: Set<AudioBufferSourceNode>;
    // Audio-clock span of the scheduled audio; the end grows as chunks stream in.
    start?: number;
    end?: number;
    // The likely length until it is fully made, then the real one.
    expected?: number;
    complete?: boolean;
  } | null>(null);
  const previewCacheRef = useRef(new Map<string, Float32Array>());
  // Spoken phrases by voice, speed and text, so replaying one from history is
  // instant. Oldest first, trimmed to the history's length.
  const speechCacheRef = useRef(new Map<string, Float32Array>());
  const preferencesRef = useRef(preferences);

  useEffect(() => {
    preferencesRef.current = preferences;
  }, [preferences]);
  useEffect(() => {
    try {
      localStorage.setItem("phonon-preferences", JSON.stringify(preferences));
    } catch {
      /* Storage is optional. */
    }
  }, [preferences]);
  useEffect(() => {
    mountedRef.current = true;
    const sources = sourcesRef.current;
    return () => {
      mountedRef.current = false;
      controllerRef.current?.abort();
      previewRef.current?.controller.abort();
      previewRef.current?.sources.forEach((source) => source.stop());
      sources.forEach((source) => source.stop());
      sources.clear();
      void audioRef.current?.close();
      audioRef.current = null;
    };
  }, []);

  const loadModel = useCallback((compact: boolean) => {
    const models = modelsRef.current;
    const existing = models.get(compact);
    if (existing) return existing;
    const isCurrent = () =>
      mountedRef.current &&
      (preferencesRef.current.language === COMPACT_LANGUAGE) === compact;
    const pending = loadPhonon({
      model: compact ? COMPACT_MODEL : MODEL,
      progress: (percent) => {
        if (isCurrent()) setStatus({ progress: percent });
      },
    })
      .then(async (model) => {
        if (!compact)
          await prepareDefaultVoices(model, preferencesRef.current.voice);
        void model.lost.then(() => {
          models.delete(compact);
          if (isCurrent()) {
            setIsReady(false);
            setError("Your voice connection was interrupted. Please retry.");
          }
        });
        return model;
      })
      .catch((reason: unknown) => {
        models.delete(compact);
        throw reason;
      });
    models.set(compact, pending);
    return pending;
  }, []);

  const retryPreparation = useCallback(() => {
    setError("");
    setStatus({ progress: null });
    const isCurrent = () =>
      mountedRef.current &&
      (preferencesRef.current.language === COMPACT_LANGUAGE) === isCompact;

    if (!isCompact) {
      void loadVoiceCatalog()
        .then((voices) => {
          if (mountedRef.current) setVoiceOptions(voices);
        })
        .catch((reason: unknown) =>
          console.error("Voice catalogue failed", reason),
        );
    }
    void loadModel(isCompact)
      .then(() => {
        if (!isCurrent()) return;
        setIsReady(true);
        setStatus(null);
      })
      .catch((reason: unknown) => {
        console.error("Voice preparation failed", reason);
        if (!isCurrent()) return;
        setStatus(null);
        setError("Couldn’t load voices.");
      });
  }, [isCompact, loadModel]);

  useEffect(() => {
    let active = true;
    setIsReady(false);
    setNeedsDownload(null);
    void supportsWebGPU().then((supported) => {
      if (!active) return;
      if (!supported) {
        setUnsupported(true);
        setStatus(null);
        return;
      }
      void hasCachedModel(isCompact).then((cached) => {
        if (active) setNeedsDownload(!cached);
      });
      retryPreparation();
    });
    return () => {
      active = false;
    };
  }, [isCompact, retryPreparation]);

  const playNextInQueue = () => {
    if (currentIdRef.current !== null) return;
    const item = queueRef.current.shift();
    setQueuedIds(queueRef.current.map((queued) => queued.id));
    if (!item) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    currentIdRef.current = item.id;
    setCurrentlyPlaying(item.id);
    setError("");
    const context = audioRef.current!;
    const previous = generationRef.current;
    let nextTime = 0;
    let pending = 0;
    let generated = false;
    const finish = () => {
      if (!mountedRef.current || controller.signal.aborted) return;
      currentIdRef.current = null;
      setCurrentlyPlaying(null);
      playNextInQueue();
    };
    const run = async () => {
      // The model has shared GPU state: wait for cancelled synthesis to settle.
      await previous;
      if (controller.signal.aborted) return;
      const prefs = preferencesRef.current;
      const compact = prefs.language === COMPACT_LANGUAGE;
      const model = await loadModel(compact);
      if (controller.signal.aborted) return;
      const availableVoices = model.voices.filter(
        (voice) => voice.language === prefs.language,
      );
      const defaultVoice = getDefaultVoice(prefs.language);

      const voice = availableVoices.some((voice) => voice.id === prefs.voice)
        ? prefs.voice
        : (availableVoices.find((option) => option.name === defaultVoice)?.id ??
          model.defaultVoice);
      const play = (samples: Float32Array) => {
        if (controller.signal.aborted) return;
        const buffer = context.createBuffer(1, samples.length, 24000);
        buffer.getChannelData(0).set(samples);
        const source = context.createBufferSource();
        source.buffer = buffer;
        const rate = compact ? prefs.speed : 1;
        source.playbackRate.value = rate;
        source.connect(context.destination);
        sourcesRef.current.add(source);
        pending++;
        source.onended = () => {
          source.disconnect();
          sourcesRef.current.delete(source);
          pending--;
          if (generated && pending === 0) finish();
        };
        nextTime = Math.max(nextTime, context.currentTime + 0.02);
        source.start(nextTime);
        nextTime += buffer.duration / rate;
      };

      const cache = speechCacheRef.current;
      const key = `${compact}|${voice}|${prefs.speed}|${item.text}`;
      const cached = cache.get(key);
      if (cached) {
        cache.delete(key);
        cache.set(key, cached);
        play(cached);
      } else {
        const playback = createPlaybackBuffer({
          text: item.text,
          speed: prefs.speed,
          play,
        });
        const speech = await model.speak(item.text, {
          voice,
          speed: prefs.speed,
          signal: controller.signal,
          onAudio: playback.push,
        });
        if (controller.signal.aborted) return;
        playback.end();
        cache.set(key, speech.audio);
        if (cache.size > MAX_HISTORY_ITEMS)
          cache.delete(cache.keys().next().value!);
      }
      setStatus(null);
      generated = true;
      if (pending === 0) finish();
    };
    generationRef.current = run().catch((reason: unknown) => {
      if (controller.signal.aborted || !mountedRef.current) return;
      controller.abort();
      sourcesRef.current.forEach((source) => source.stop());
      sourcesRef.current.clear();
      currentIdRef.current = null;
      queueRef.current = [];
      setCurrentlyPlaying(null);
      setQueuedIds([]);
      setStatus(null);
      console.error("Speech playback failed", reason);
      setError(
        "We couldn’t prepare your voice. Try the phrase again, or use another browser if this keeps happening.",
      );
    });
  };

  const stopPreview = useCallback(() => {
    previewRef.current?.controller.abort();
    previewRef.current?.sources.forEach((source) => source.stop());
    previewRef.current = null;
    setPreviewing(null);
  }, []);

  /**
   * How long the playing preview has played and will play in all, in seconds,
   * or null when none is playing. Until it is fully made, the total is an
   * estimate, so the time played isn't measured against only what exists yet.
   */
  const getPreviewTiming = useCallback((): PreviewTiming => {
    const preview = previewRef.current;
    const context = audioRef.current;
    if (preview?.start == null || preview.end == null || !context) return null;
    const made = preview.end - preview.start;
    return {
      elapsed: Math.max(context.currentTime - preview.start, 0),
      total: preview.complete ? made : Math.max(made, preview.expected ?? 0),
    };
  }, []);

  /** Plays a voice introducing itself, so voices can be compared while choosing. */
  const previewVoice = (voice: VoiceOption) => {
    stopPreview();
    let context: AudioContext;
    try {
      context = audioRef.current ??= new AudioContext();
      void context.resume().catch(() => {});
    } catch {
      return;
    }
    const controller = new AbortController();
    const sources = new Set<AudioBufferSourceNode>();
    const preview: NonNullable<typeof previewRef.current> = {
      controller,
      sources,
    };
    previewRef.current = preview;
    const { language, speed } = preferencesRef.current;
    const compact = language === COMPACT_LANGUAGE;
    const key = `${compact}|${voice.id}|${speed}`;
    let nextTime = 0;
    let pending = 0;
    let generated = false;
    const finish = () => {
      if (!controller.signal.aborted && mountedRef.current) setPreviewing(null);
    };
    const schedule = (samples: Float32Array) => {
      if (controller.signal.aborted) return;
      const buffer = context.createBuffer(1, samples.length, 24000);
      buffer.getChannelData(0).set(samples);
      const source = context.createBufferSource();
      source.buffer = buffer;
      const rate = compact ? speed : 1;
      source.playbackRate.value = rate;
      source.connect(context.destination);
      sources.add(source);
      pending++;
      source.onended = () => {
        source.disconnect();
        sources.delete(source);
        pending--;
        if (generated && pending === 0) finish();
      };
      nextTime = Math.max(nextTime, context.currentTime + 0.02);
      source.start(nextTime);
      preview.start ??= nextTime;
      nextTime += buffer.duration / rate;
      preview.end = nextTime;
      setPreviewing({ voiceId: voice.id, status: "playing" });
    };

    const cached = previewCacheRef.current.get(key);
    if (cached) {
      generated = true;
      preview.complete = true;
      schedule(cached);
      return;
    }
    setPreviewing({ voiceId: voice.id, status: "generating" });
    const previous = generationRef.current;
    generationRef.current = (async () => {
      // The model has shared GPU state: wait for other synthesis to settle.
      await previous;
      if (controller.signal.aborted) return;
      const model = await loadModel(compact);
      if (controller.signal.aborted) return;
      const phrase = (PREVIEW_PHRASES[language] ?? PREVIEW_PHRASES.en)(
        voice.label,
      );
      const playback = createPlaybackBuffer({
        text: phrase,
        speed,
        play: schedule,
      });
      preview.expected = playback.expected;
      const speech = await model.speak(phrase, {
        voice: voice.id,
        speed,
        signal: controller.signal,
        onAudio: playback.push,
      });
      if (controller.signal.aborted) return;
      playback.end();
      previewCacheRef.current.set(key, speech.audio);
      preview.complete = true;
      generated = true;
      if (pending === 0) finish();
    })().catch((reason: unknown) => {
      if (controller.signal.aborted) return;
      console.error("Voice preview failed", reason);
      finish();
    });
  };

  const speak = (text: string, id: number) => {
    if (!("gpu" in navigator)) {
      setError(
        "Speech isn’t available in this browser on your device. Please try another browser.",
      );
      return;
    }
    if (currentIdRef.current === id) {
      controllerRef.current?.abort();
      sourcesRef.current.forEach((source) => source.stop());
      sourcesRef.current.clear();
      currentIdRef.current = null;
      setCurrentlyPlaying(null);
      setStatus(null);
      playNextInQueue();
      return;
    }
    if (queueRef.current.some((item) => item.id === id)) {
      queueRef.current = queueRef.current.filter((item) => item.id !== id);
      setQueuedIds(queueRef.current.map((item) => item.id));
      return;
    }
    try {
      audioRef.current ??= new AudioContext();
      // Resume during the user's gesture, before downloading or generating audio.
      void audioRef.current
        .resume()
        .catch(() =>
          setError("Audio could not start. Tap the phrase to retry."),
        );
    } catch {
      setError("Audio playback is unavailable in this browser.");
      return;
    }
    queueRef.current.push({ id, text });
    setQueuedIds(queueRef.current.map((item) => item.id));
    playNextInQueue();
  };

  const submitInput = () => {
    const text = input.replace(/\s+/g, " ").trim();

    if (!text) {
      return;
    }

    const newItem = {
      id: Date.now(),
      text,
    };

    setHistoryItems((current) =>
      [...current, newItem].slice(-MAX_HISTORY_ITEMS),
    );
    setInput("");
    speak(newItem.text, newItem.id);
  };

  return {
    bestVoice: voiceOptions.find((voice) => voice.isDefault) ?? voiceOptions[0],
    status,
    isReady,
    needsDownload,
    unsupported,
    retryPreparation,
    error,
    currentlyPlaying,
    historyItems,
    input,
    languageOptions,
    preferences,
    previewing,
    previewVoice,
    getPreviewTiming,
    queuedIds,
    stopPreview,
    setInput,
    setPreferences,
    speak,
    submitInput,
    voices: voiceOptions,
  };
}
