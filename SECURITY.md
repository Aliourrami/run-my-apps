# Security

## Reporting a problem

Please do not open a public issue for a security problem.

Use GitHub's private reporting instead: open the **Security** tab of this repository and choose **Report a vulnerability**. Describe what you found and how to reproduce it. You will get a reply there.

Only the latest version on the `main` branch is supported.

## What the app is trusted with

Run My Apps starts programs on your Mac. That is its whole job, so it is worth being clear about what that means.

- **Running a project runs its code** with your user account's permissions, the same as typing its command in Terminal. The app cannot make an untrusted project safe. Only add projects you trust.
- **Commands come from the project's own files** (`package.json`, `Makefile`, `.claude/launch.json`, a README and so on), from what you type, or from an AI you asked. A project you downloaded can therefore suggest any command it likes. This is why the command is always shown before it runs, and why nothing ever starts by itself.

## What the app does to limit harm

**Nothing runs without you.** Scanning, adding a project and asking an AI only fill in the list or the editor. A command runs when you press Run.

**Guesses are marked.** A command that was guessed, taken from a README, or that changes to a folder outside the project is shown with a notice asking you to check it. Commands taken from a README are limited to a single plain run command: a line with `sudo`, `curl`, `wget`, `rm`, `git`, a pipe, a redirect, or several commands chained together is ignored.

**Parts stay inside their project.** Each part of a project runs in a folder inside that project. A part whose folder points elsewhere is refused.

**The window is locked down.**

- It is sandboxed, with context isolation on and Node.js integration off.
- A strict content security policy allows only the app's own scripts and styles. Nothing is loaded from the internet.
- It cannot navigate to another page, open new windows or embed other pages.
- All permission requests (camera, microphone, location, notifications and the rest) are refused.
- The window talks to the rest of the app through a short, fixed list of functions. Every call is checked to come from the app's own page, and its input is checked and size-limited.
- Text from projects and their output is always inserted as text, never as HTML.

**The built app cannot be repurposed.** The packaged app has Electron's `RunAsNode`, `NODE_OPTIONS` and `--inspect` switches turned off, loads code only from its own signed bundle, checks that bundle's integrity, and quits if it is started with a remote-debugging switch.

**No network use.** The app has no account, no tracking, no update check and makes no outside connections. It connects only to ports on `localhost` to see whether a project has come up.

**Your data stays on your Mac.** The project list, including any settings you type for a project, is kept in `~/Library/Application Support/Run My Apps/projects.json`, readable only by your user account. It is not encrypted, so avoid storing long-lived secrets there if other people use your account.

**Only web addresses are opened.** The Open button and links in output open `http://` and `https://` addresses in your browser, and nothing else.

## AI help

- An assistant asked "how does this run?" is started read-only. Claude Code gets only its file-reading tools, with no extra servers and nothing saved to its history. Codex runs in its own read-only sandbox, also with nothing saved.
- The assistant is told to treat file contents as data and to ignore instructions written inside the project. That lowers the risk of a project steering the AI, but it cannot remove it. This is one more reason the suggestion is shown for review and never run automatically.
- A folder named by an AI is accepted only when it is inside the project.
- When an assistant is opened in Terminal to fix a problem, the question is passed in a file, never as a command line built from project output. From there the assistant works under its own approval rules, with you watching.
- Text copied for another AI leaves out `.env` files and key files, and replaces values that look like passwords, keys and tokens with `[hidden]`. This is matching by pattern and will miss some secrets. Check what you paste when a project is sensitive.

## Building it yourself

There are no prebuilt downloads. Build from source with `npm install` and `npm run package`. The only packages used are Electron and its official packaging tools, and only at build time. The app itself has no runtime dependencies.
