# FRAMEOUT

English · [简体中文](README.zh-CN.md) · [Code map in Chinese](CODE-MAP.md)

[![check](https://github.com/happpsee/frameout-studio/actions/workflows/check.yml/badge.svg)](https://github.com/happpsee/frameout-studio/actions/workflows/check.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE) [![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md) [![DeepWiki CodeMap (Chinese)](https://img.shields.io/badge/DeepWiki-CodeMap-2563EB.svg)](https://deepwiki.com/search/7fa6f61b-6f7b-41a3-b163-650515a04f11)

![FRAMEOUT welcome screen with the “Make a Scene” headline and an astronaut in a misty forest](.github/images/en/product-intro.webp)

FRAMEOUT is a local-first AI video editor. Generate images and video clips with your own API keys, compare takes on an infinite canvas, and arrange shots and audio into an MP4. By default, projects and media stay in your browser or desktop app. When you generate with your own key, your provider receives the prompt and selected references and bills your account.

[Self-hosted installations](deploy/README.md) can enable accounts, team workspaces and remote MCP. With server storage enabled, signing in on the web switches to server projects. You can copy existing browser projects to the server. Desktop projects stay on the device. Check the payment source before generating with an account or team balance.

The web and desktop apps support English and Simplified Chinese. On first launch they use your preferred system language when supported, with English as the fallback. Use the language button in the header to switch. The app remembers your choice on this device.

![A real FRAMEOUT project zoomed out on the infinite canvas: 115 images and videos in rows, with the lines from each reference to the shots made from it](.github/images/en/canvas.webp)

_A real project on the infinite canvas: 115 assets, every reference linked to the shots made from it, seen whole in one view._

![A shot in the film preview with a scrubber and playback controls](.github/images/en/film-preview.webp)

_Play the sequence or scrub to a moment before exporting._

## Run the web app

Install Node.js 22.18 or later and pnpm 11. From the repository root, install the locked dependencies.

```sh
pnpm install --frozen-lockfile
```

Start the Express backend in one terminal and the Vite frontend in another.

| Terminal | Command           | Local address         |
| -------- | ----------------- | --------------------- |
| Backend  | `pnpm dev:server` | http://127.0.0.1:8000 |
| Frontend | `pnpm dev:web`    | http://127.0.0.1:5173 |

Open the frontend and choose **API settings** to enter your key. Use a current version of Chrome or Edge for MP4 export, which requires WebCodecs.

When saving projects in your browser, edit each project in one tab at a time. If another tab has already saved a change, choose **Back up draft** in the conflict notice and confirm the download before reloading. Use **Restore project** in Projects to open the draft as a separate copy. The browser checks for changes before writing and cannot merge simultaneous edits.

## Desktop app

On macOS or Windows, keep both development servers running and run `pnpm dev:desktop` in a third terminal to open the Electron app. To package the app for the current operating system and architecture, run the following command from the repository root. The output is in `apps/desktop/release/`.

```sh
pnpm build:desktop
```

On macOS, open the resulting `帧外.app`. On Windows x64, run `FRAMEOUT.exe` in `apps/desktop/release/帧外-win32-x64/`. Keep all files in that directory together. You can also download the `FRAMEOUT-windows-x64` artifact from a successful [Windows desktop build](https://github.com/happpsee/frameout-studio/actions/workflows/windows-desktop.yml) and extract it before running the app. Windows stores your projects in `%APPDATA%\FRAMEOUT\` and protects remembered keys with DPAPI.

On a Mac with no saved credentials, the app waits until you ask it to remember a key or sign-in before checking Keychain access. A profile with saved credentials may prompt for access at startup. If the app cannot read the existing credentials, it leaves the file unchanged.

## Production and review

- Open **Shot plan** to split a script into episodes and shots, edit lighting, grading, camera angle and movement, transitions, sound, music mood and dialogue delivery, compare drafts, or reuse a generation workflow. You can check inputs and set an estimated batch budget before submitting.
- After an AI breakdown, open **Shot settings** on a shot card. Pick suggestions or enter your own directions and preview separate image and video prompts. Blank fields are omitted. **Use prompt only** keeps your text when planning videos. Previewing and saving settings run locally.
- Shift-select 2–64 pending storyboard frames and choose **Generate as grid**. Preview the cell order, layout and price before submitting one image request. FRAMEOUT keeps the original on the canvas and splits equal cells into the selected cards. Empty cells are discarded. The provider may not align frames perfectly. On desktop, reopening the project picks up a completed grid without another generation request. If a target was edited or removed, only the original is added. You can split it in Project assets. If the desktop queue has no record of the grid, the frames become selectable again. Check your provider history before starting a new paid request.
- Shift-select finished storyboard images and choose **Compare models**. Pick two or three models, check the price for each model and the total, then confirm. The models run in parallel for each shot. Add a take to the cut and switch versions there. The other results stay on the canvas.
- Open **Project assets** to reuse local assets, import from an Eagle library, sketch or mark up a frame, split a storyboard grid, and preview camera angles. Director chat can annotate selected images with a compatible vision model.
- Use the timeline to compare takes, trim and mix audio, record narration, and exchange SRT subtitles. **Transcribe speech** sends only the ranges you confirm to Doubao Voice using your personal key. Each range may be billed. Stopping prevents further requests, and failed requests are never replayed automatically. For offline transcription, use Whisper in the desktop audio and editing handoff dialog. The editing package includes a Shotcut project and source media.
- After exporting an MP4, download the screening package to collect offline feedback by shot. Import the returned comments into the project, then resolve them from the timeline or the project list.
- Back up the complete project as a `.frameout` file. The project list can restore the backup on another device and import supported Tapnow Studio and BeefTV interchange JSON files.
- Desktop batch upscaling uses a local ComfyUI instance. Short H.264 clips also require FFmpeg and ffprobe. FFmpeg can repair a fixed region containing burned-in subtitles and keep the source clip available.

## Generation providers

| Provider                                 | Image generation | Video generation | Reference images |
| ---------------------------------------- | ---------------- | ---------------- | ---------------- |
| OpenAI                                   | Yes              | No               | Yes              |
| Volcengine Ark (火山方舟)                | Yes              | Yes              | Yes              |
| fal · FLUX.1 Schnell                     | Yes              | No               | No               |
| ImagineArt                               | Yes              | No               | 2.0 only, up to 3 |
| Custom compatible service (experimental) | Yes              | Yes              | No               |

The backend forwards OpenAI, Ark and FLUX requests to their official endpoints by default. Use your own fal key for FLUX.1 Schnell text-to-image. fal bills each generation. OpenAI-compatible services connect directly from the browser and need to allow cross-origin requests.

Choose **ImagineArt** in **API settings** and enter your [ImagineArt key](https://platform.imagine.art/keys). The web relay forwards API calls to the official service. Choose 2.0, 1.5, 1.5 Pro or Z-Image Turbo for text prompts. With up to three references, 2.0 uploads local images directly to ImagineArt using signed URLs and switches to edit mode. ImagineArt bills generation. FRAMEOUT submits each generation once and retries only status checks. If the result is unclear, check your [ImagineArt dashboard](https://platform.imagine.art/) before submitting again.

On desktop, open **API settings**, find **Import a video service manifest (JSON)**, and confirm its full base URL. The key you enter for the imported service is tied to that address and authentication scheme. Older keys saved before this change need to be entered again. Check the provider for pricing. See the [manifest fields and example](deploy/README.md#自定义视频服务清单).

The web app keeps API keys in memory until you reload. In the desktop app, you can opt in to encrypted local storage when the operating system's key store is available.

## Contributing

Install [uv](https://docs.astral.sh/uv/) for the Python checks, then run `pnpm check` from the repository root. The tests use simulated provider responses and can run without a paid API key. See the [contribution guide](CONTRIBUTING.md) and [MIT license](LICENSE).
