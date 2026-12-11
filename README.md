# Run My Apps

One window, and a menu bar icon, that start any of your local projects with one click.

If you have many projects and can never remember whether this one was `npm run dev`, `python app.py` inside a virtual environment, or two servers that must run together, this app remembers for you. Point it at the folder where your projects live. It finds each one, works out how to start it, and gives you a Run button.

![A project running in Run My Apps, with its output and an Open button](docs/screenshot-running.png)

## What it does

- **Finds your projects.** Scan a folder (your Documents folder, or any other) and tick the ones you want. You can also add a single folder by hand.
- **Works out the run command.** It reads the files that say how a project starts (see the list below). When it is not sure, it says so and asks you to check.
- **Runs, stops and restarts** each project, shows its output with colours, and gives you an **Open** button for the local address once the project is up.
- **Does the one-time setup for you.** If `node_modules` or the Python virtual environment is missing, it installs first, then runs.
- **Handles projects with several parts**, such as a backend and a frontend. One Run starts them all, each with its own output.
- **Lives in the menu bar.** Start, stop or open a project without opening the window. Closing the window keeps your projects running.
- **Pins and notes.** Pin the projects you use most to the top, and keep a note per project for the things you always forget (test logins, steps to do first).
- **Asks an AI when it is stuck**, and when a project will not start. See below.

Removing a project only takes it off the list. The app never deletes or changes a project's files.

## Kinds of projects it recognises

| Kind | Recognised by | Typical command |
| --- | --- | --- |
| Node.js (Next.js, Vite, Nuxt, Astro, SvelteKit, Angular, Remix, Expo, NestJS, Docusaurus and others) | `package.json` scripts, the lock file for npm, pnpm, yarn or bun | `npm run dev` |
| Node.js with no packages | `server.js`, `server.mjs` and similar | `node server.mjs` |
| Deno, Fresh | `deno.json` tasks | `deno task dev` |
| Python (FastAPI, Flask, Django, Streamlit, Gradio, desktop apps) | `requirements.txt`, `pyproject.toml`, `uv.lock`, `poetry.lock`, `Pipfile`, `manage.py` | `.venv/bin/python app.py` |
| Jupyter notebooks | `.ipynb` files | `jupyter lab` |
| Java and Kotlin (Spring Boot, Quarkus, Maven, Gradle) | `pom.xml`, `build.gradle` | `./mvnw spring-boot:run` |
| Android | a Gradle build with the Android plugin | opens Android Studio |
| .NET (ASP.NET Core and console apps) | `.csproj`, `.sln` | `dotnet run` |
| Go | `go.mod` | `go run .` |
| Rust (also Tauri and Trunk) | `Cargo.toml` | `cargo run` |
| PHP (Laravel and plain PHP) | `artisan`, `composer.json`, `index.php` | `php artisan serve` |
| Ruby (Rails, Jekyll, Rack) | `Gemfile`, `bin/rails`, `config.ru` | `bin/rails server` |
| Elixir and Phoenix | `mix.exs` | `mix phx.server` |
| Swift packages and Xcode projects | `Package.swift`, `.xcodeproj` | `swift run`, or opens Xcode |
| Flutter and Dart | `pubspec.yaml` | `flutter run` |
| Zig, Scala, Haskell, Gleam, Clojure, Crystal | `build.zig`, `build.sbt`, `stack.yaml` and so on | `zig build run` |
| Site builders (Hugo, MkDocs, Jekyll) | `hugo.toml`, `mkdocs.yml`, `_config.yml` | `hugo server` |
| Docker | `docker-compose.yml`, or a `Dockerfile` alone | `docker compose up` |
| Projects with their own start commands | `Makefile`, `justfile`, `Taskfile.yml`, `Procfile.dev`, `Procfile`, `run.sh`, `start.command` | `make dev` |
| Static sites | `index.html` | `python3 -m http.server 8000` |
| Projects Claude Code has run before | `.claude/launch.json` | the commands saved there |
| Anything with a README | a run command inside a code block | shown as a guess to check |
| Several parts in one project | folders named `frontend`, `backend`, `api`, `web` and similar | one part per folder |

If your project is not in this list, type the command yourself once, or ask an AI.

## Getting help from an AI

![The Get help menu on a project that stopped with an error](docs/screenshot-help.png)

There are two moments where an AI helps.

**"How do I run this?"** In the editor, the **Ask AI** button offers:

- **Ask Claude** or **Ask Codex** to read the project, if [Claude Code](https://claude.com/claude-code) or the Codex command-line tool is installed on your Mac. The assistant is run read-only: it may look at the files, and it may not change or run anything.
- **Copy the question for any AI.** This works with the Claude desktop app, ChatGPT, Gemini or anything else. Paste the question into the chat, copy the reply, and choose **Paste the AI's answer**. The fields are filled in for you.

**"Why does it not start?"** When a project stops with an error, **Get help** offers:

- **Ask Claude (or Codex) for help in Terminal.** The assistant opens in Terminal, inside the project folder, with the run commands and the error already written out. You watch what it does and approve its changes there.
- **Copy a help request for any AI.** The same information as text, for any chat.

Whatever an AI suggests is only filled into the editor. You read it, and nothing runs until you press Run.

### What is shared with an AI

- An assistant installed on your Mac reads the project folder itself, under your own account and its own settings.
- The copied question holds the project's file names (two levels deep) and the contents of its README and settings files such as `package.json` and `requirements.txt`. It never includes `.env` files or key files. Values that look like passwords, keys and tokens are replaced with `[hidden]`.
- A help request also holds the last 120 lines of the project's output, with the same values hidden.

Hiding secrets is done by pattern, so it cannot catch everything. Look over what you paste if the project is sensitive.

## Install

There is no ready-made download yet. An app that is not signed with a paid Apple developer certificate is blocked by macOS when it is downloaded, so for now you build it yourself. That takes about two minutes.

You need a Mac and [Node.js](https://nodejs.org) 22.12 or newer.

```bash
git clone https://github.com/Aliourrami/run-my-apps.git
cd run-my-apps
npm install
npm run package
```

The app is then in the `dist` folder, inside a folder named `Run My Apps-darwin-arm64` (or `-x64` on an Intel Mac). Drag **Run My Apps.app** into your Applications folder and open it.

The first time it reads a folder such as Documents or Downloads, macOS asks whether to allow that. The app needs it to find and start your projects.

To try it without building the app:

```bash
npm start
```

## Safety

Running a project means running its code on your Mac with your own permissions, exactly as if you had typed the command in Terminal. Only add projects you trust.

What the app does to keep you in control:

- The exact command is always shown before you run it. Commands that are guesses, that come from a README, or that reach outside the project folder are marked for you to check first.
- Nothing starts by itself. Adding a project, scanning a folder or asking an AI never runs anything.
- Each part runs inside its own project folder. A part that points outside it is refused.
- The app makes no network connections of its own. There is no account, no tracking and no automatic update. It only checks ports on your own Mac to see whether a project is up.
- The window shows only the app's own page. It cannot load web pages, open other windows, or use the camera, microphone or location.
- Your project list is stored on your Mac only, in a file that only your user account can read.

More detail, and how to report a problem privately, is in [SECURITY.md](SECURITY.md).

## Limits

- **macOS only** for now. Windows and Linux are not supported yet.
- The run command is worked out from the project's files. Unusual projects need the command typed once, or an AI's help.
- An AI can be wrong. Read what it suggests.
- Only Claude Code and Codex are run directly. Every other AI works through copy and paste.

## Development

```bash
npm test          # unit tests
npm run uitest    # drives the real app against throwaway projects and saves screenshots
npm start         # runs the app from source
```

Where things are:

- `src/main/detect.js` works out how a project runs. To support a new kind of project, add a detector there and a test in `test/detect.test.js`.
- `src/main/ai.js` holds the AI help. To support another command-line assistant, add an entry to `ASSISTANTS`.
- `src/main/runner.js` starts and stops processes.
- `src/renderer/` is the window.

Bug reports and pull requests are welcome.

## License

[MIT](LICENSE)
