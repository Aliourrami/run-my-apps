# Run My Apps

One window, and an icon in the menu bar or tray, that start any of your local projects with one click. For macOS, Windows and Linux.

If you have many projects and can never remember whether this one was `npm run dev`, `python app.py` inside a virtual environment, or two servers that must run together, this app remembers for you. Point it at the folder where your projects live. It finds each one, works out how to start it, and gives you a Run button.

![A project running in Run My Apps, with its output and an Open button](docs/screenshot-running.png)

## What it does

- **Finds your projects.** Scan a folder (your Documents folder, or any other) and tick the ones you want. You can also add a single folder by hand.
- **Works out the run command.** It reads the files that say how a project starts (see the list below). When it is not sure, it says so and asks you to check.
- **Runs, stops and restarts** each project, shows its output with colours, and gives you an **Open** button for the local address once the project is up.
- **Gives each project its own address.** Open `http://my-shop.localhost` instead of remembering `localhost:5173`. Nothing to set up. See [Local names](#local-names).
- **Does the one-time setup for you.** If `node_modules` or the Python virtual environment is missing, it installs first, then runs.
- **Handles projects with several parts**, such as a backend and a frontend. One Run starts them all, each with its own output.
- **Lives in the menu bar** (on Windows and Linux, in the tray near the clock). Start, stop or open a project without opening the window. Closing the window keeps your projects running.
- **Pins and notes.** Pin the projects you use most to the top, and keep a note per project for the things you always forget (test logins, steps to do first).
- **Asks an AI when it is stuck**, and when a project will not start. See below.

Removing a project only takes it off the list. The app never deletes or changes a project's files.

## Kinds of projects it recognises

| Kind | Recognised by | Typical command |
| --- | --- | --- |
| Node.js (Next.js, Vite, Nuxt, Astro, SvelteKit, Angular, Remix, Expo, NestJS, Docusaurus and others) | `package.json` scripts, the lock file for npm, pnpm, yarn or bun | `npm run dev` |
| Node.js with no packages | `server.js`, `server.mjs` and similar | `node server.mjs` |
| Deno, Fresh | `deno.json` tasks | `deno task dev` |
| Python (FastAPI, Flask, Django, Streamlit, Gradio, desktop apps) | `requirements.txt`, `pyproject.toml`, `uv.lock`, `poetry.lock`, `Pipfile`, `manage.py` | `.venv/bin/python app.py` (on Windows `.venv\Scripts\python.exe app.py`) |
| Jupyter notebooks | `.ipynb` files | `jupyter lab` |
| Java and Kotlin (Spring Boot, Quarkus, Maven, Gradle) | `pom.xml`, `build.gradle` | `./mvnw spring-boot:run` |
| Android | a Gradle build with the Android plugin | opens Android Studio |
| .NET (ASP.NET Core and console apps) | `.csproj`, `.sln` | `dotnet run` |
| Go | `go.mod` | `go run .` |
| Rust (also Tauri and Trunk) | `Cargo.toml` | `cargo run` |
| PHP (Laravel and plain PHP) | `artisan`, `composer.json`, `index.php` | `php artisan serve` |
| Ruby (Rails, Jekyll, Rack) | `Gemfile`, `bin/rails`, `config.ru` | `bin/rails server` |
| Elixir and Phoenix | `mix.exs` | `mix phx.server` |
| Swift packages and Xcode projects | `Package.swift`, `.xcodeproj` | `swift run`, or opens Xcode (on a Mac only) |
| Flutter and Dart | `pubspec.yaml` | `flutter run` |
| Zig, Scala, Haskell, Gleam, Clojure, Crystal | `build.zig`, `build.sbt`, `stack.yaml` and so on | `zig build run` |
| Site builders (Hugo, MkDocs, Jekyll) | `hugo.toml`, `mkdocs.yml`, `_config.yml` | `hugo server` |
| Docker | `docker-compose.yml`, or a `Dockerfile` alone | `docker compose up` |
| Projects with their own start commands | `Makefile`, `justfile`, `Taskfile.yml`, `Procfile.dev`, `Procfile`, `run.sh`, `start.command`, and on Windows `start.bat`, `run.cmd`, `run.ps1` | `make dev` |
| Static sites | `index.html` | `python3 -m http.server 8000` (on Windows `python`) |
| Projects Claude Code has run before | `.claude/launch.json` | the commands saved there |
| Anything with a README | a run command inside a code block | shown as a guess to check |
| Several parts in one project | folders named `frontend`, `backend`, `api`, `web` and similar | one part per folder |

If your project is not in this list, type the command yourself once, or ask an AI.

The commands come out in the form your system understands. On macOS and Linux they run in your login shell (zsh or bash), the same as in a terminal. On Windows they run in Command Prompt (`cmd.exe`), so a command copied from a README written for macOS or Linux, such as `PORT=3000 npm start` or `./run.sh`, may need changing there.

## Local names

While a project runs, it has an address of its own, made from its name: **My Shop** opens at `http://my-shop.localhost`. The address exists on your computer only. Nobody else can open it, and there is no domain to buy and no system file to change.

Besides being easier to remember, each project gets its own cookies and saved data. On plain `localhost`, all your projects share their cookies, and projects that use the same port share their saved data too.

- **Choose another name** under **Edit how it runs › Local name**.
- **The localhost address keeps working.** It is in the project's **⋯** menu. Untick **Use it for the Open button** to make it the one Open uses.
- **Turn local names off** for all projects with **Use Local Names** in the app's menu (in the File menu on Windows and Linux).

When to go back to localhost:

- **A login sends you back to localhost, or refuses.** Sign-in with Google, GitHub, Supabase and others only accepts addresses registered with them. Add the local name there, or use localhost.
- **Saved data seems to be gone.** Browsers keep data per address, so what a project saved in the browser under `localhost:5173` stays there.
- **A page works at localhost but not by its name.** Some pages check for themselves that they are opened at `localhost`. The app takes care of the usual ways to write that check (see below), but an unusual one can slip through. Use localhost for that page, and please report it.
- **A frontend cannot reach its backend.** Many backends accept only the localhost address they were written for. This is why projects with several parts open at localhost until you type a name for them or choose theirs.

How it works: browsers send every address ending in `.localhost` to your own computer. The app listens there, on port 80, and passes each request to the right project. The project is asked as `localhost`, the same as without the app, because many projects answer to nothing else (PHP projects are told the name, since they write it into their links). Pages can also make that check in the browser, as in `location.hostname === 'localhost'`. On their way to the browser, such checks are adjusted to accept the name. Without that, a page might refuse to open, or take itself for the public site and use its live server. The project's files are never changed. The app listens only while a project with a web address runs. When another program already uses port 80 (Apache, XAMPP, Docker), the names get a number: `http://my-shop.localhost:4080`. If such a program has to start while your projects run, turn local names off first, or start it before them.

On Linux, port 80 is usually reserved for the administrator, so names carry the number there too. To allow it without: `sudo sysctl net.ipv4.ip_unprivileged_port_start=80`.

On a Mac, the firewall may ask whether Run My Apps may accept incoming connections. You can answer Deny: local names keep working, and the app refuses other computers either way.

Why `.localhost` and not another ending? It is reserved for your own computer, so browsers treat it as secure, and the camera, copy buttons and the like keep working. `.local` belongs to devices on your network, and browsers turn those features off there. Names such as `my-shop.com` or `my-shop.test` need a change to your system with an administrator password, and a name like `my-shop.com` would hide the real website.

## Getting help from an AI

![The Get help menu on a project that stopped with an error](docs/screenshot-help.png)

There are two moments where an AI helps.

**"How do I run this?"** In the editor, the **Ask AI** button offers:

- **Ask Claude** or **Ask Codex** to read the project, if [Claude Code](https://claude.com/claude-code) or the Codex command-line tool is installed on your computer. The assistant is run read-only: it may look at the files, and it may not change or run anything.
- **Copy the question for any AI.** This works with the Claude desktop app, ChatGPT, Gemini or anything else. Paste the question into the chat, copy the reply, and choose **Paste the AI's answer**. The fields are filled in for you.

**"Why does it not start?"** When a project stops with an error, **Get help** offers:

- **Ask Claude (or Codex) for help in Terminal** (on Windows and Linux, in a terminal window). The assistant opens inside the project folder, with the run commands and the error already written out. You watch what it does and approve its changes there.
- **Copy a help request for any AI.** The same information as text, for any chat.

Whatever an AI suggests is only filled into the editor. You read it, and nothing runs until you press Run.

### What is shared with an AI

- An assistant installed on your computer reads the project folder itself, under your own account and its own settings.
- The copied question holds the project's file names (two levels deep) and the contents of its README and settings files such as `package.json` and `requirements.txt`. It never includes `.env` files or key files. Values that look like passwords, keys and tokens are replaced with `[hidden]`.
- A help request also holds the last 120 lines of the project's output, with the same values hidden.

Hiding secrets is done by pattern, so it cannot catch everything. Look over what you paste if the project is sensitive.

## Install

There is no ready-made download yet. An app that is not signed with a paid developer certificate is blocked or warned about by macOS and Windows when it is downloaded, so for now you build it yourself. That takes a few minutes, and the steps are the same on every system.

You need [Node.js](https://nodejs.org) 22.12 or newer, and [Git](https://git-scm.com) (or download this repository as a ZIP from the green **Code** button instead of the first two lines below). Then, in a terminal:

```bash
git clone https://github.com/Aliourrami/run-my-apps.git
cd run-my-apps
npm install
npm run package
```

The app is then in the `dist` folder. What to do next depends on your system.

### macOS

The folder is named `Run My Apps-darwin-arm64` (or `-x64` on an Intel Mac). Drag **Run My Apps.app** into your Applications folder and open it.

The first time it reads a folder such as Documents or Downloads, macOS asks whether to allow that. The app needs it to find and start your projects.

### Windows

The folder is named `Run My Apps-win32-x64`. Move the whole folder somewhere it can stay, for example into your user folder, and open **Run My Apps.exe** inside it. To find it again easily, right-click it and choose **Pin to Start** or **Show more options › Create shortcut**.

The first time, Windows may say "Windows protected your PC", because the app is not signed. Choose **More info**, then **Run anyway**.

The app's icon sits in the tray near the clock (it may be hidden behind the small arrow there). Closing the window keeps the app and your projects running; quit from the tray icon's menu.

### Linux

The folder is named `run-my-apps-linux-x64` (or `-arm64`), and the program inside it is `run-my-apps`. Move the folder somewhere it can stay, in a place whose path has no spaces in it (the app cannot start from such a path on Linux). Then give its sandbox helper the rights it needs. This is the step an installer package would do for you; without it, most current Linux systems refuse to start the app rather than run it without its sandbox:

```bash
sudo chown root:root run-my-apps-linux-x64/chrome-sandbox
sudo chmod 4755 run-my-apps-linux-x64/chrome-sandbox
```

Then start `./run-my-apps` from that folder. To have it in your applications menu, create `~/.local/share/applications/run-my-apps.desktop` with these lines, using the full path of the folder:

```ini
[Desktop Entry]
Type=Application
Name=Run My Apps
Exec=/full/path/to/run-my-apps-linux-x64/run-my-apps
Icon=/full/path/to/run-my-apps-linux-x64/run-my-apps.png
```

The app's icon sits in the tray, if your desktop has one. Ubuntu's desktop shows it; plain GNOME needs the "AppIndicator and KStatusNotifierItem Support" extension. Without a tray, open the app again from the menu to bring its window back.

### Without building

To try it straight from the source code on any of the three systems:

```bash
npm start
```

## Safety

Running a project means running its code on your computer with your own permissions, exactly as if you had typed the command in a terminal. Only add projects you trust.

What the app does to keep you in control:

- The exact command is always shown before you run it. Commands that are guesses, that come from a README, or that reach outside the project folder are marked for you to check first.
- Nothing starts by itself. Adding a project, scanning a folder or asking an AI never runs anything.
- Each part runs inside its own project folder. A part that points outside it is refused.
- The app makes no connections to the internet. There is no account, no tracking and no automatic update. It only connects to ports on your own computer, to see whether a project is up and to serve its local name. Connections from other computers are refused.
- The window shows only the app's own page. It cannot load web pages, open other windows, or use the camera, microphone or location.
- Your project list is stored on your computer only, in your own user account's settings folder.

More detail, and how to report a problem privately, is in [SECURITY.md](SECURITY.md).

## Limits

- **Windows and Linux are new.** The app was built and is used day to day on macOS. On Windows and Linux, every change is checked by the automated tests and by starting the built app on GitHub's test machines, but it has had little real use there yet. Please report anything that looks wrong.
- **On Windows, Stop is abrupt.** Windows offers no gentle way to ask a program in a command window to stop, so Stop ends it at once. A development server gets no chance to tidy up first.
- **Some things are Mac only.** Xcode projects only open on a Mac. "Open at Login" is offered on macOS and Windows, not on Linux.
- The run command is worked out from the project's files. Unusual projects need the command typed once, or an AI's help.
- An AI can be wrong. Read what it suggests.
- Only Claude Code and Codex are run directly. Every other AI works through copy and paste.

## Development

```bash
npm test          # unit tests
npm run uitest    # drives the real app against throwaway projects and saves screenshots
npm start         # runs the app from source
npm run package && node scripts/smoke.mjs   # builds the app, then checks it starts and its safety switches are set
```

Where things are:

- `src/main/detect.js` works out how a project runs. To support a new kind of project, add a detector there and a test in `test/detect.test.js`.
- `src/main/ai.js` holds the AI help. To support another command-line assistant, add an entry to `ASSISTANTS`.
- `src/main/runner.js` starts and stops processes.
- `src/main/names.js` gives projects their local names and passes requests on to them.
- `src/main/pagechecks.js` makes pages that accept only localhost accept their local name.
- `src/main/platform.js` holds what differs between macOS, Windows and Linux; `src/main/terminal.js` opens terminal windows.
- `src/renderer/` is the window.

Bug reports and pull requests are welcome.

## License

[MIT](LICENSE)
