# FRAMEOUT

[中文](README.md) · English

FRAMEOUT is a local-first AI video editor. Generate images and video clips with your own API keys, compare takes on an infinite canvas, and arrange shots and audio into an MP4. Projects and media stay in your browser or desktop app. Generation requests go to your chosen provider, which bills your account.

## Run the web app

Install Node.js 22.18 or later and pnpm 11. From the repository root, install the locked dependencies.

```sh
pnpm install --frozen-lockfile
```

Start the Express backend in one terminal and the Vite frontend in another.

| Terminal | Command | Local address |
| --- | --- | --- |
| Backend | `pnpm dev:server` | http://127.0.0.1:8000 |
| Frontend | `pnpm dev:web` | http://127.0.0.1:5173 |

Open the frontend and choose **API 设置** (API settings) to enter your key. Use a current version of Chrome or Edge for MP4 export, which requires WebCodecs.

## Desktop app

On macOS, keep both development servers running and run `pnpm dev:desktop` in a third terminal to open the Electron app. To build the app for your Mac, run the following command from the repository root. The output is in `apps/desktop/release/`.

```sh
pnpm build:desktop
```

## Generation providers

| Provider | Image generation | Video generation | Reference images |
| --- | --- | --- | --- |
| OpenAI | Yes | No | Yes |
| Volcengine Ark (火山方舟) | Yes | Yes | Yes |
| Custom compatible service (experimental) | Yes | Yes | No |

The backend forwards OpenAI and Ark requests to their official endpoints. For a custom service, the browser connects directly and the service must allow cross-origin requests. Available models depend on your provider account.

The web app keeps API keys in memory until you reload. In the desktop app, you can opt in to encrypted local storage when the operating system's key store is available.

## Contributing

Install [uv](https://docs.astral.sh/uv/) for the Python checks, then run `pnpm check` from the repository root. The tests use simulated provider responses and can run without a paid API key. See the [contribution guide](CONTRIBUTING.md) and [MIT license](LICENSE).
