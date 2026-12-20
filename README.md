# Type To Talk

A web app for being able to quickly turn typed text into speech. Useful if you have, for example, lost your voice.

Speech runs locally in English, Spanish, French, German, and Portuguese. On supported browsers, English automatically uses Gradium’s smaller Phonon 4.5M model: nine voices in one roughly 6 MB download. Other languages, and English on WebGPU browsers without support for the compact runtime, use Gradium’s Phonon 40M multilingual model and download about 54 MB on first use. Later visits reuse the browser cache. Text stays on-device, and a WebGPU browser is required. Speaking speed ranges from 0.8× to 1.3×.

Live app: [type-to-talk.tomjwatson.com](https://type-to-talk.tomjwatson.com/)

## Credits

- **Speech model:** [Phonon 40M multilingual](https://huggingface.co/gradium/phonon-40m-multilingual) by [Gradium](https://gradium.ai), building on Pocket TTS and the Mimi codec by [Kyutai](https://kyutai.org). Licensed under [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/), so this app is for non-commercial use.
- **Conversion:** the app uses blixt’s [WebGPU conversion](https://huggingface.co/blixt/phonon-40m-webgpu) of the model, which quantizes and rearranges the weights for the browser. Gradium did not make this conversion.
- **Runtime:** [blixt/phonon](https://github.com/blixt/phonon) (Apache-2.0).
- **Voices:** [gradium/phonon-voices](https://huggingface.co/gradium/phonon-voices) (Apache-2.0).

## Screenshots

![Type To Talk splash screen screenshot](./screenshots/splash-light.png#gh-light-mode-only)
![Type To Talk splash screen screenshot](./screenshots/splash-dark.png#gh-dark-mode-only)

![Type To Talk conversation screen screenshot](./screenshots/convo-light.png#gh-light-mode-only)
![Type To Talk conversation screen screenshot](./screenshots/convo-dark.png#gh-dark-mode-only)

## Smaller English download

Choose English as usual; there is no separate model setting. The smaller model requires WebGPU, Float16Array, and DecompressionStream. It has a smaller voice selection than the multilingual model; if a previously selected voice is unavailable, the app uses the default. Speed changes also affect pitch, and pronunciation can differ from the larger model.

The bundled runtime and pinned model download are from [blixt/phonon at 46d847e](https://github.com/blixt/phonon/tree/46d847e591ff4783945a29f7d2f8d8f28e42240e/docs/small). See the [credits](./public/phonon-small/credits.txt), [runtime license](./public/phonon-small/LICENSE), and [Gradium model card](https://huggingface.co/gradium/phonon-4.5m-en-9voices) for the non-commercial model terms.
