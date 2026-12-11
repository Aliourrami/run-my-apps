'use strict';
// Works out how to run a project by looking at the files in its folder.
// Nothing here executes project code: it only reads file names and small text files.
// The commands come out in the form the system the app runs on understands
// (for example `.venv/bin/python` on macOS and Linux, `.venv\\Scripts\\python.exe` on Windows).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const platform = require('./platform');

const { quote: shellQuote } = platform;
const onWindows = () => platform.isWindows();

const newId = () => crypto.randomBytes(5).toString('hex');

// Sub-folder names that usually hold one part of a multi-part project.
const ROLE_DIRS = ['frontend', 'backend', 'client', 'server', 'api', 'web', 'ui', 'admin', 'dashboard', 'worker'];

function exists(...parts) {
  try { fs.accessSync(path.join(...parts)); return true; } catch { return false; }
}

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function listNames(dir) {
  try { return new Set(fs.readdirSync(dir)); } catch { return new Set(); }
}

function readText(file, max = 200000) {
  try {
    if (fs.statSync(file).size > 2000000) return '';
    return fs.readFileSync(file, 'utf8').slice(0, max);
  } catch { return ''; }
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function titleCase(name) {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

// ---------------------------------------------------------------- Node

const NODE_FRAMEWORKS = [
  ['electron', 'Electron', null],
  ['next', 'Next.js', 3000],
  ['nuxt', 'Nuxt', 3000],
  ['@remix-run/dev', 'Remix', 5173],
  ['astro', 'Astro', 4321],
  ['@sveltejs/kit', 'SvelteKit', 5173],
  ['@angular/core', 'Angular', 4200],
  ['react-scripts', 'Create React App', 3000],
  ['gatsby', 'Gatsby', 8000],
  ['@vue/cli-service', 'Vue CLI', 8080],
  ['@docusaurus/core', 'Docusaurus', 3000],
  ['@11ty/eleventy', 'Eleventy', 8080],
  ['@builder.io/qwik', 'Qwik', 5173],
  ['@react-router/dev', 'React Router', 5173],
  ['@tanstack/react-start', 'TanStack Start', 3000],
  ['expo', 'Expo', 8081],
  ['react-native', 'React Native', 8081],
  ['@nestjs/core', 'NestJS', 3000],
  ['parcel', 'Parcel', 1234],
  ['vite', 'Vite', 5173],
  ['webpack-dev-server', 'Webpack', 8080],
  ['express', 'Express', null],
  ['fastify', 'Fastify', null],
  ['hono', 'Hono', null],
  ['koa', 'Koa', null],
];

const NODE_SCRIPTS = ['dev', 'start', 'serve', 'develop', 'start:dev', 'dev:all', 'preview'];

function nodeRunCommand(pm, script) {
  if (pm === 'npm') return script === 'start' ? 'npm start' : `npm run ${script}`;
  if (pm === 'bun') return `bun run ${script}`;
  return `${pm} ${script}`;
}

// A Node program that needs no packages has no package.json at all, only its entry file.
const NODE_BARE_ENTRIES = ['server.mjs', 'server.js', 'server.cjs', 'index.mjs', 'app.mjs', 'main.mjs', 'index.js', 'app.js', 'main.js'];
const NODE_SERVES = /createServer\(|\.listen\(/;
// Things only Node has. Without one of these, app.js next to index.html is a script for a web page.
const NODE_ONLY = /from\s+['"]node:|require\(\s*['"](node:|http['"]|https['"]|fs['"]|path['"]|net['"]|child_process['"])|^#!.*\bnode\b/m;

function portInNodeSource(src) {
  const m = src.match(/process\.env\.PORT\s*\)?\s*(?:\|\||\?\?)\s*(\d{2,5})\b/)
    || src.match(/\.listen\(\s*(\d{2,5})\b/)
    || src.match(/\bPORT\s*=\s*(\d{2,5})\b/);
  return m ? Number(m[1]) : null;
}

function detectBareNode(dir, names) {
  for (const entry of NODE_BARE_ENTRIES) {
    if (!names.has(entry)) continue;
    const src = readText(path.join(dir, entry));
    const serves = NODE_SERVES.test(src);
    if (!NODE_ONLY.test(src) && !(serves && entry.startsWith('server.'))) continue;
    return {
      type: 'node', framework: 'Node.js', name: serves ? 'Server' : 'App',
      command: `node ${entry}`, setup: '', setupCheck: '',
      port: serves ? portInNodeSource(src) : null,
      reason: serves ? `${entry} starts a server, and there is nothing to install` : `${entry} looks like the file that starts it`,
      uncertain: !serves,
    };
  }
  return null;
}

function detectNode(dir, names) {
  if (!names.has('package.json')) return detectBareNode(dir, names);
  const pkg = readJson(path.join(dir, 'package.json'));
  if (!pkg || typeof pkg !== 'object') return null;

  const pm = names.has('pnpm-lock.yaml') ? 'pnpm'
    : names.has('yarn.lock') ? 'yarn'
    : (names.has('bun.lockb') || names.has('bun.lock')) ? 'bun'
    : 'npm';
  const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };

  let framework = 'Node.js';
  let port = null;
  for (const [dep, label, defaultPort] of NODE_FRAMEWORKS) {
    if (deps[dep]) { framework = label; port = defaultPort; break; }
  }

  const result = {
    type: 'node', framework, name: framework === 'Node.js' ? 'App' : framework,
    command: '', setup: `${pm} install`, setupCheck: 'node_modules',
    port, reason: '', uncertain: false,
  };
  // No dependencies at all means there is nothing to install.
  if (Object.keys(deps).length === 0) { result.setup = ''; result.setupCheck = ''; }

  if (deps['@tauri-apps/cli'] && scripts.tauri) {
    result.framework = 'Tauri';
    result.name = 'Tauri';
    result.command = nodeRunCommand(pm, 'tauri') + ' dev';
    result.port = null;
    result.reason = 'package.json has a "tauri" script';
    return result;
  }

  const script = NODE_SCRIPTS.find((s) => typeof scripts[s] === 'string');
  if (script) {
    result.command = nodeRunCommand(pm, script);
    result.reason = `package.json has a "${script}" script`;
    const text = scripts[script];
    const m = text.match(/(?:--port|-p)[= ](\d{2,5})\b/) || text.match(/\bPORT=(\d{2,5})\b/);
    if (m) result.port = Number(m[1]);
  } else {
    const main = [pkg.main, 'server.js', 'index.js', 'app.js'].find((f) => typeof f === 'string' && f && exists(dir, f));
    if (main) {
      result.command = `node ${main}`;
      result.reason = `No dev or start script, so it runs ${main}`;
      result.uncertain = true;
      result.port = result.port || portInNodeSource(readText(path.join(dir, main)));
    } else {
      result.reason = 'package.json has no dev or start script';
      result.uncertain = true;
    }
  }

  // A port set in the Vite config wins over the default.
  if (framework === 'Vite' || framework === 'SvelteKit' || framework === 'Remix') {
    for (const f of ['vite.config.ts', 'vite.config.js', 'vite.config.mjs', 'vite.config.mts']) {
      if (!names.has(f)) continue;
      const m = readText(path.join(dir, f)).match(/\bport\s*:\s*(\d{2,5})\b/);
      if (m) result.port = Number(m[1]);
      break;
    }
  }
  return result;
}

// ---------------------------------------------------------------- Python

const PY_PREFERRED = ['app.py', 'main.py', 'run.py', 'server.py', 'start.py', 'streamlit_app.py', 'gui.py', 'api.py', 'bot.py'];
const PY_MAIN_GUARD = /__name__\s*==\s*['"]__main__['"]/;
const PY_SIDE_FILE = /backup|_old|old_|copy|test|debug|example|sample|temp|tmp|\.bak/i;
const PY_APP_HINT = /FastAPI\(|Flask\(|import streamlit|from streamlit|import gradio|from gradio|\.mainloop\(|QApplication\(/;

function findPythonEntry(dir, names) {
  const base = path.basename(dir).toLowerCase().replace(/[^a-z0-9]+/g, '_');
  const candidates = [];
  for (const name of names) {
    if (!name.endsWith('.py') || name.startsWith('.') || name.startsWith('test_') || name === 'setup.py') continue;
    const src = readText(path.join(dir, name));
    let score = 0;
    const prefIndex = PY_PREFERRED.indexOf(name);
    if (prefIndex !== -1) score += 4 - Math.min(prefIndex, 3) * 0.5;
    if (name.toLowerCase() === `${base}.py`) score += 2;
    if (PY_MAIN_GUARD.test(src)) score += 3;
    if (PY_APP_HINT.test(src)) score += 3;
    if (PY_SIDE_FILE.test(name)) score -= 4;
    if (score > 0) candidates.push({ name, score, src, pref: prefIndex === -1 ? 99 : prefIndex });
  }
  candidates.sort((a, b) => b.score - a.score || a.pref - b.pref || a.name.localeCompare(b.name));
  if (candidates.length) {
    const best = candidates[0];
    const tie = candidates.length > 1 && best.score === candidates[1].score && best.pref === candidates[1].pref;
    // app.py / main.py and friends are a safe bet; any other name among several files is a guess.
    const pythonFiles = [...names].filter((n) => n.endsWith('.py')).length;
    const unusualName = best.pref === 99 && pythonFiles > 1;
    return { entry: best.name, src: best.src, uncertain: tie || unusualName };
  }
  for (const sub of ['src', 'app', 'backend', 'server']) {
    for (const f of ['main.py', 'app.py']) {
      if (exists(dir, sub, f)) return { entry: `${sub}/${f}`, src: readText(path.join(dir, sub, f)), uncertain: true };
    }
  }
  const all = [...names].filter((n) => n.endsWith('.py') && n !== 'setup.py').sort();
  if (all.length === 1) return { entry: all[0], src: readText(path.join(dir, all[0])), uncertain: true };
  return null;
}

// An existing virtual environment, whatever it is called; '.venv' when there is none yet.
function findVenv(dir, names) {
  const python = platform.venvPythonParts();
  const known = ['.venv', 'venv', 'env'].find((v) => exists(dir, v, ...python));
  if (known) return known;
  for (const name of names) {
    if (exists(dir, name, 'pyvenv.cfg') && exists(dir, name, ...python)) return name;
  }
  return '.venv';
}

function detectPython(dir, names) {
  const hasReq = names.has('requirements.txt');
  const hasPyproject = names.has('pyproject.toml');
  const hasManage = names.has('manage.py');
  const hasPipfile = names.has('Pipfile');
  if (!hasReq && !hasPyproject && !hasManage && !hasPipfile) return null;

  const venv = findVenv(dir, names);
  const py = platform.venvPython(venv);
  const system = platform.systemPython();
  const pyproject = hasPyproject ? readText(path.join(dir, 'pyproject.toml')) : '';
  let setup = '';
  let setupCheck = '';
  // Without anything to install there is no virtual environment to build, so use the system Python.
  let python = system;
  if (names.has('uv.lock')) {
    // uv keeps the project's packages in .venv inside the folder.
    setup = 'uv sync'; setupCheck = '.venv'; python = platform.venvPython('.venv');
  } else if (names.has('poetry.lock') || /^\[tool\.poetry\]/m.test(pyproject)) {
    setup = 'poetry install'; python = 'poetry run python';
  } else if (hasReq) {
    setup = `${system} -m venv ${venv} && ${py} -m pip install -r requirements.txt`; setupCheck = venv; python = py;
  } else if (hasPyproject) {
    setup = `${system} -m venv ${venv} && ${py} -m pip install -e .`; setupCheck = venv; python = py;
  } else if (hasPipfile) {
    setup = 'pipenv install'; python = 'pipenv run python';
  }

  const result = {
    type: 'python', framework: 'Python', name: 'App',
    command: '', setup, setupCheck,
    port: null, reason: '', uncertain: false,
  };

  if (hasManage) {
    result.framework = 'Django';
    result.name = 'Django';
    result.command = `${python} manage.py runserver`;
    result.port = 8000;
    result.reason = 'Found manage.py (Django)';
    return result;
  }

  const found = findPythonEntry(dir, names);
  if (!found) {
    result.reason = 'Could not tell which Python file starts this project';
    result.uncertain = true;
    return result;
  }
  const { entry, src } = found;
  result.uncertain = found.uncertain;
  const portIn = (re, fallback) => {
    const m = src.match(re);
    return m ? Number(m[1]) : fallback;
  };

  if (/^\s*(import streamlit|from streamlit)/m.test(src)) {
    result.framework = 'Streamlit';
    result.command = `${python} -m streamlit run ${entry}`;
    result.port = 8501;
  } else if (/FastAPI\(/.test(src)) {
    result.framework = 'FastAPI';
    if (/uvicorn\.run\(/.test(src)) {
      result.command = `${python} ${entry}`;
      result.port = portIn(/\bport\s*=\s*(\d{2,5})\b/, 8000);
    } else {
      const moduleName = entry.replace(/\.py$/, '').replace(/\//g, '.');
      const variable = (src.match(/^(\w+)\s*=\s*FastAPI\(/m) || [])[1] || 'app';
      result.command = `${python} -m uvicorn ${moduleName}:${variable} --reload`;
      result.port = 8000;
    }
  } else if (/Flask\(/.test(src)) {
    result.framework = 'Flask';
    if (/\.run\(/.test(src)) {
      result.command = `${python} ${entry}`;
      result.port = portIn(/\bport\s*=\s*(\d{2,5})\b/, 5000);
    } else {
      result.command = `${python} -m flask --app ${entry.replace(/\.py$/, '')} run`;
      result.port = 5000;
    }
  } else if (/^\s*(import gradio|from gradio)/m.test(src)) {
    result.framework = 'Gradio';
    result.command = `${python} ${entry}`;
    result.port = portIn(/server_port\s*=\s*(\d{2,5})\b/, 7860);
  } else {
    if (/tkinter|PyQt|PySide|customtkinter|pygame|wx\.App/.test(src)) result.framework = 'Python desktop app';
    result.command = `${python} ${entry}`;
  }
  result.name = result.framework === 'Python' ? 'App' : result.framework;
  result.reason = `${entry} looks like the file that starts it`;
  return result;
}

// ---------------------------------------------------------------- Everything else

function detectSwift(dir, names) {
  if (names.has('Package.swift')) {
    const manifest = readText(path.join(dir, 'Package.swift'));
    let executables = [...manifest.matchAll(/\.executable\(\s*name:\s*"([^"]+)"/g)].map((m) => m[1]);
    if (!executables.length) executables = [...manifest.matchAll(/\.executableTarget\(\s*name:\s*"([^"]+)"/g)].map((m) => m[1]);
    const packageName = (manifest.match(/Package\(\s*name:\s*"([^"]+)"/) || [])[1] || path.basename(dir);
    const main = executables.find((e) => e.toLowerCase() === packageName.toLowerCase());
    let command = 'swift run';
    let uncertain = false;
    if (executables.length > 1) {
      command = `swift run ${main || executables[0]}`;
      uncertain = !main;
    }
    return {
      type: 'swift', framework: 'Swift package', name: 'App', command,
      setup: '', setupCheck: '', port: null,
      reason: 'Found Package.swift', uncertain,
    };
  }
  const xcode = [...names].find((n) => n.endsWith('.xcworkspace')) || [...names].find((n) => n.endsWith('.xcodeproj'));
  if (xcode) {
    if (!platform.isMac()) {
      return {
        type: 'xcode', framework: 'Xcode project', name: 'Xcode', command: '',
        setup: '', setupCheck: '', port: null,
        reason: 'This is an Xcode project, and Xcode only runs on a Mac', uncertain: true,
      };
    }
    return {
      type: 'xcode', framework: 'Xcode project', name: 'Xcode',
      command: `open -a Xcode "${xcode}"`,
      setup: '', setupCheck: '', port: null,
      reason: 'Opens the project in Xcode, where you press Run', uncertain: false,
    };
  }
  return null;
}

function detectRust(dir, names) {
  if (!names.has('Cargo.toml')) return null;
  const base = { type: 'rust', framework: 'Rust', name: 'App', setup: '', setupCheck: '', port: null };
  if (names.has('Trunk.toml')) {
    return { ...base, framework: 'Rust (Trunk)', name: 'Trunk', command: 'trunk serve', port: 8080, reason: 'Found Trunk.toml', uncertain: false };
  }
  const manifest = readText(path.join(dir, 'Cargo.toml'));
  const extraBins = isDir(path.join(dir, 'src', 'bin')) ? listNames(path.join(dir, 'src', 'bin')).size : 0;
  const programs = (exists(dir, 'src', 'main.rs') ? 1 : 0) + [...manifest.matchAll(/^\[\[bin\]\]/gm)].length + extraBins;
  const onlyWorkspace = /^\[workspace\]/m.test(manifest) && !/^\[package\]/m.test(manifest);
  if (onlyWorkspace) {
    return { ...base, command: 'cargo run', reason: 'Cargo.toml lists several packages, so check which one starts', uncertain: true };
  }
  if (!programs) {
    return { ...base, command: 'cargo run', reason: 'Found Cargo.toml, but no program to start (it may be a library)', uncertain: true };
  }
  return {
    ...base, command: 'cargo run', reason: 'Found Cargo.toml',
    uncertain: programs > 1 && !/^\s*default-run\s*=/m.test(manifest),
  };
}

function detectGo(dir, names) {
  if (!names.has('go.mod')) return null;
  let command = 'go run .';
  let uncertain = false;
  if (!names.has('main.go') && isDir(path.join(dir, 'cmd'))) {
    const cmds = [...listNames(path.join(dir, 'cmd'))].filter((n) => isDir(path.join(dir, 'cmd', n))).sort();
    if (cmds.length) { command = `go run ./cmd/${cmds[0]}`; uncertain = cmds.length > 1; }
  }
  return {
    type: 'go', framework: 'Go', name: 'App', command,
    setup: '', setupCheck: '', port: null, reason: 'Found go.mod', uncertain,
  };
}

function detectPhp(dir, names) {
  if (names.has('artisan')) {
    // Newer Laravel projects ship a "dev" script that starts the server together with its helpers.
    const composer = readJson(path.join(dir, 'composer.json'));
    const hasDev = !!(composer && composer.scripts && composer.scripts.dev);
    return {
      type: 'php', framework: 'Laravel', name: 'Laravel', command: hasDev ? 'composer run dev' : 'php artisan serve',
      setup: 'composer install', setupCheck: 'vendor', port: 8000,
      reason: hasDev ? 'composer.json has a "dev" script (Laravel)' : 'Found artisan (Laravel)', uncertain: false,
    };
  }
  if (!names.has('composer.json') && !names.has('index.php')) return null;
  const docroot = exists(dir, 'public', 'index.php') ? ' -t public' : '';
  return {
    type: 'php', framework: 'PHP', name: 'PHP server', command: `php -S localhost:8000${docroot}`,
    setup: names.has('composer.json') ? 'composer install' : '',
    setupCheck: names.has('composer.json') ? 'vendor' : '',
    port: 8000, reason: 'Serves the folder with the built-in PHP server', uncertain: !names.has('index.php') && !docroot,
  };
}

function detectFlutter(dir, names) {
  if (!names.has('pubspec.yaml')) return null;
  if (!/sdk:\s*flutter/.test(readText(path.join(dir, 'pubspec.yaml')))) {
    return {
      type: 'dart', framework: 'Dart', name: 'App', command: 'dart run',
      setup: 'dart pub get', setupCheck: '.dart_tool', port: null,
      reason: 'Found pubspec.yaml (Dart)', uncertain: !isDir(path.join(dir, 'bin')),
    };
  }
  // A desktop build for this computer if the project has one, otherwise the web build.
  const desktop = { darwin: 'macos', win32: 'windows', linux: 'linux' }[platform.current()] || 'linux';
  const device = names.has(desktop) ? ` -d ${desktop}` : names.has('web') ? ' -d chrome' : '';
  return {
    type: 'flutter', framework: 'Flutter', name: 'Flutter', command: `flutter run${device}`,
    setup: 'flutter pub get', setupCheck: '.dart_tool', port: null,
    reason: 'Found pubspec.yaml', uncertain: !device,
  };
}

function detectRuby(dir, names) {
  if (!names.has('Gemfile')) return null;
  const gemfile = readText(path.join(dir, 'Gemfile'));
  if (exists(dir, 'bin', 'rails')) {
    return {
      type: 'ruby', framework: 'Rails', name: 'Rails', command: onWindows() ? 'ruby bin/rails server' : 'bin/rails server',
      setup: 'bundle install', setupCheck: '', port: 3000, reason: 'Found bin/rails', uncertain: false,
    };
  }
  if (/jekyll/.test(gemfile)) {
    return {
      type: 'ruby', framework: 'Jekyll', name: 'Jekyll', command: 'bundle exec jekyll serve',
      setup: 'bundle install', setupCheck: '', port: 4000, reason: 'Gemfile uses Jekyll', uncertain: false,
    };
  }
  if (names.has('config.ru')) {
    return {
      type: 'ruby', framework: 'Ruby (Rack)', name: 'Rack', command: 'bundle exec rackup',
      setup: 'bundle install', setupCheck: '', port: 9292, reason: 'Found config.ru', uncertain: false,
    };
  }
  return null;
}

// ---------------------------------------------------------------- Java, Kotlin, Android

/** The build tool's own wrapper script kept in the project (./mvnw, .\\gradlew.bat), or null. */
function wrapper(names, unix, windows) {
  if (onWindows()) return names.has(windows) ? `.\\${windows}` : null;
  return names.has(unix) ? `./${unix}` : null;
}

/** Opens a project folder in Android Studio. */
function androidStudio() {
  if (platform.isMac()) return { command: 'open -a "Android Studio" .', uncertain: false, reason: 'Opens the project in Android Studio, where you press Run' };
  if (onWindows()) {
    // `start` returns at once and leaves Android Studio open; this is where its installer puts it.
    return {
      command: 'start "" "%ProgramFiles%\\Android\\Android Studio\\bin\\studio64.exe" .', uncertain: false,
      reason: 'Opens the project in Android Studio, where you press Run',
    };
  }
  return {
    command: 'android-studio .', uncertain: true,
    reason: 'Opens the project in Android Studio, if its android-studio command is installed (the Snap package has one)',
  };
}

function detectJava(dir, names) {
  const base = { type: 'java', framework: 'Java', name: 'App', setup: '', setupCheck: '', port: null, uncertain: false };
  if (names.has('pom.xml')) {
    const pom = readText(path.join(dir, 'pom.xml'));
    const mvn = wrapper(names, 'mvnw', 'mvnw.cmd') || 'mvn';
    if (/spring-boot/.test(pom)) {
      return { ...base, framework: 'Spring Boot', name: 'Spring Boot', command: `${mvn} spring-boot:run`, port: 8080, reason: 'pom.xml uses Spring Boot' };
    }
    if (/quarkus/.test(pom)) {
      return { ...base, framework: 'Quarkus', name: 'Quarkus', command: `${mvn} quarkus:dev`, port: 8080, reason: 'pom.xml uses Quarkus' };
    }
    const named = /exec-maven-plugin/.test(pom);
    return {
      ...base, framework: 'Java (Maven)', command: `${mvn} compile exec:java`,
      reason: named ? 'pom.xml sets up exec:java' : 'Found pom.xml, but it does not say which class starts the program',
      uncertain: !named,
    };
  }
  const files = ['build.gradle.kts', 'build.gradle', 'settings.gradle.kts', 'settings.gradle'].filter((f) => names.has(f));
  if (!files.length) return null;
  const gradle = wrapper(names, 'gradlew', 'gradlew.bat') || 'gradle';
  const text = [...files.map((f) => path.join(dir, f)), path.join(dir, 'app', 'build.gradle.kts'), path.join(dir, 'app', 'build.gradle')]
    .map((f) => readText(f)).join('\n');
  if (/com\.android\.application/.test(text) || exists(dir, 'app', 'src', 'main', 'AndroidManifest.xml')) {
    return { ...base, type: 'android', framework: 'Android', name: 'Android Studio', ...androidStudio() };
  }
  if (/org\.springframework\.boot/.test(text)) {
    return { ...base, framework: 'Spring Boot', name: 'Spring Boot', command: `${gradle} bootRun`, port: 8080, reason: 'The Gradle build uses Spring Boot' };
  }
  if (/io\.quarkus/.test(text)) {
    return { ...base, framework: 'Quarkus', name: 'Quarkus', command: `${gradle} quarkusDev`, port: 8080, reason: 'The Gradle build uses Quarkus' };
  }
  const runnable = /['"(\s]application['")\s]|mainClass/.test(text);
  return {
    ...base, framework: 'Java (Gradle)', command: `${gradle} run`,
    reason: runnable ? 'The Gradle build has a run task' : 'Found a Gradle build, but it may have nothing to run',
    uncertain: !runnable,
  };
}

// ---------------------------------------------------------------- .NET

const DOTNET_PROJECT = /\.(cs|fs|vb)proj$/;
const DOTNET_RUNNABLE = /Microsoft\.NET\.Sdk\.(Web|Worker|BlazorWebAssembly)|<OutputType>\s*(Win)?Exe/i;

function dotnetPort(projectDir) {
  const m = readText(path.join(projectDir, 'Properties', 'launchSettings.json')).match(/http:\/\/localhost:(\d{2,5})/);
  return m ? Number(m[1]) : null;
}

function detectDotnet(dir, names) {
  const base = { type: 'dotnet', framework: '.NET', name: 'App', setup: '', setupCheck: '', port: null };
  const here = [...names].filter((n) => DOTNET_PROJECT.test(n)).sort();
  if (here.length) {
    const web = /Microsoft\.NET\.Sdk\.Web/.test(readText(path.join(dir, here[0])));
    return {
      ...base, framework: web ? 'ASP.NET Core' : '.NET', name: web ? 'ASP.NET Core' : 'App',
      command: here.length > 1 ? `dotnet run --project ${shellQuote(here[0])}` : 'dotnet run',
      port: dotnetPort(dir), reason: `Found ${here[0]}`, uncertain: here.length > 1,
    };
  }
  const solution = [...names].find((n) => /\.slnx?$/.test(n));
  if (!solution) return null;
  // The solution only lists projects; the one that starts is in a folder next to it.
  const runnable = [];
  for (const sub of [...names].sort().slice(0, 60)) {
    if (sub.startsWith('.') || /tests?$/i.test(sub) || !isDir(path.join(dir, sub))) continue;
    for (const file of listNames(path.join(dir, sub))) {
      if (DOTNET_PROJECT.test(file) && DOTNET_RUNNABLE.test(readText(path.join(dir, sub, file)))) runnable.push(`${sub}/${file}`);
    }
  }
  if (!runnable.length) {
    return { ...base, command: 'dotnet run', reason: `Found ${solution}, but not which project in it starts`, uncertain: true };
  }
  runnable.sort();
  const web = /Microsoft\.NET\.Sdk\.Web/.test(readText(path.join(dir, runnable[0])));
  return {
    ...base, framework: web ? 'ASP.NET Core' : '.NET', name: web ? 'ASP.NET Core' : 'App',
    command: `dotnet run --project ${shellQuote(runnable[0])}`,
    port: dotnetPort(path.join(dir, path.dirname(runnable[0]))),
    reason: `${solution} has a project that starts: ${runnable[0]}`, uncertain: runnable.length > 1,
  };
}

// ---------------------------------------------------------------- Deno, Elixir, site builders

function detectDeno(dir, names) {
  const config = ['deno.json', 'deno.jsonc'].find((f) => names.has(f));
  if (!config && !names.has('deno.lock')) return null;
  const base = { type: 'deno', framework: 'Deno', name: 'App', setup: '', setupCheck: '', port: null };
  const text = config ? readText(path.join(dir, config)) : '';
  const fresh = /\$fresh|@fresh\/core|jsr:@fresh/.test(text);
  // deno.jsonc may hold comments, so the task names are picked out of the text.
  const task = ['dev', 'start', 'serve'].find((t) => new RegExp(`"tasks"\\s*:\\s*\\{[^}]*"${t}"\\s*:`).test(text));
  if (task) {
    return {
      ...base, framework: fresh ? 'Fresh' : 'Deno', name: fresh ? 'Fresh' : 'App', command: `deno task ${task}`,
      port: fresh ? 8000 : null, reason: `${config} has a "${task}" task`, uncertain: false,
    };
  }
  const entry = ['main.ts', 'server.ts', 'mod.ts', 'main.js'].find((f) => names.has(f));
  if (!entry) return { ...base, command: '', reason: 'Found a Deno project, but no task or main file to start', uncertain: true };
  return {
    ...base, command: `deno run --allow-net --allow-read --allow-env ${entry}`,
    port: portInNodeSource(readText(path.join(dir, entry))),
    reason: `No dev or start task, so it runs ${entry}`, uncertain: true,
  };
}

function detectElixir(dir, names) {
  if (!names.has('mix.exs')) return null;
  const phoenix = /:phoenix\b/.test(readText(path.join(dir, 'mix.exs')));
  return {
    type: 'elixir', framework: phoenix ? 'Phoenix' : 'Elixir', name: phoenix ? 'Phoenix' : 'App',
    command: phoenix ? 'mix phx.server' : 'mix run --no-halt',
    setup: 'mix deps.get', setupCheck: 'deps', port: phoenix ? 4000 : null,
    reason: phoenix ? 'mix.exs uses Phoenix' : 'Found mix.exs', uncertain: !phoenix,
  };
}

function detectSiteBuilder(dir, names) {
  const base = { type: 'site', name: 'Site', setup: '', setupCheck: '', uncertain: false };
  const hugoConfig = ['hugo.toml', 'hugo.yaml', 'hugo.yml', 'hugo.json'].find((f) => names.has(f));
  const hugoLayout = (names.has('config.toml') || names.has('config.yaml')) && names.has('content')
    && (names.has('themes') || names.has('layouts') || names.has('archetypes'));
  if (hugoConfig || hugoLayout) {
    return { ...base, framework: 'Hugo', command: 'hugo server', port: 1313, reason: `Found ${hugoConfig || 'a Hugo site layout'}` };
  }
  if (names.has('mkdocs.yml') || names.has('mkdocs.yaml')) {
    return { ...base, framework: 'MkDocs', command: 'mkdocs serve', port: 8000, reason: 'Found mkdocs.yml' };
  }
  if (names.has('_config.yml') && !names.has('Gemfile') && (names.has('_posts') || names.has('_layouts') || names.has('_includes'))) {
    return { ...base, framework: 'Jekyll', command: 'jekyll serve', port: 4000, reason: 'Found a Jekyll site (_config.yml)' };
  }
  return null;
}

// One file that names the language, one command that runs it.
const SIMPLE_PROJECTS = [
  ['build.zig', 'zig', 'Zig', 'zig build run'],
  ['build.sbt', 'scala', 'Scala', 'sbt run'],
  ['stack.yaml', 'haskell', 'Haskell', 'stack run'],
  ['gleam.toml', 'gleam', 'Gleam', 'gleam run'],
  ['project.clj', 'clojure', 'Clojure', 'lein run'],
  ['shard.yml', 'crystal', 'Crystal', 'shards run'],
];

function detectSimple(dir, names) {
  const hit = SIMPLE_PROJECTS.find(([file]) => names.has(file));
  if (!hit) return null;
  const [file, type, framework, command] = hit;
  return { type, framework, name: 'App', command, setup: '', setupCheck: '', port: null, reason: `Found ${file}`, uncertain: false };
}

function detectMake(dir, names) {
  if (!names.has('Makefile')) return null;
  const text = readText(path.join(dir, 'Makefile'));
  const target = RUN_TARGETS.find((t) => new RegExp(`^${t}\\s*:`, 'm').test(text));
  if (!target) return null;
  return {
    type: 'make', framework: 'Makefile', name: 'App', command: `make ${target}`,
    setup: '', setupCheck: '', port: null, reason: `Makefile has a "${target}" target`, uncertain: false,
  };
}

const RUN_TARGETS = ['dev', 'run', 'start', 'serve'];

// justfile and Taskfile.yml are the same idea as a Makefile: named commands kept with the project.
function detectTaskRunner(dir, names) {
  const base = { type: 'make', name: 'App', setup: '', setupCheck: '', port: null, uncertain: false };
  const justfile = ['justfile', 'Justfile', '.justfile'].find((f) => names.has(f));
  if (justfile) {
    const text = readText(path.join(dir, justfile));
    const recipe = RUN_TARGETS.find((t) => new RegExp(`^@?${t}\\b[^:\\n]*:(?!=)`, 'm').test(text));
    if (recipe) return { ...base, framework: 'just', command: `just ${recipe}`, reason: `${justfile} has a "${recipe}" recipe` };
  }
  const taskfile = ['Taskfile.yml', 'Taskfile.yaml', 'taskfile.yml', 'taskfile.yaml'].find((f) => names.has(f));
  if (taskfile) {
    const text = readText(path.join(dir, taskfile));
    const task = RUN_TARGETS.find((t) => new RegExp(`^\\s{1,4}${t}:`, 'm').test(text));
    if (task) return { ...base, framework: 'Task', command: `task ${task}`, reason: `${taskfile} has a "${task}" task` };
  }
  return null;
}

// A Procfile lists the processes of an app, one "name: command" per line.
function procfileLines(dir, file) {
  const out = [];
  for (const line of readText(path.join(dir, file), 20000).split('\n')) {
    const m = line.match(/^([A-Za-z0-9_-]+):\s*(\S.*)$/);
    if (m && m[1].toLowerCase() !== 'release') out.push({ name: m[1], command: m[2].trim() });
  }
  return out;
}

// The plain Procfile is written for a server, so on a Mac it is a hint, not a certainty.
function detectProcfile(dir, names) {
  if (!names.has('Procfile')) return null;
  const lines = procfileLines(dir, 'Procfile');
  const web = lines.find((l) => l.name === 'web') || lines[0];
  if (!web) return null;
  const wantsPort = /\$\{?PORT\b/.test(web.command);
  // cmd.exe would not expand $PORT, and expands %PORT% before `set` has run, so the number goes in as it is.
  const command = wantsPort && onWindows() ? web.command.replace(/\$\{?PORT\}?/g, '5000') : web.command;
  return {
    type: 'custom', framework: 'Procfile', name: 'Web', command: wantsPort ? platform.withSetting('PORT', 5000, command) : command,
    setup: '', setupCheck: '', port: wantsPort ? 5000 : null,
    reason: 'The Procfile says how the web part starts on a server', uncertain: true,
  };
}

function dockerTag(dir) {
  return path.basename(dir).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'app';
}

// A Dockerfile with no compose file: build the image, then run it.
function detectDockerfile(dir, names) {
  if (!names.has('Dockerfile')) return null;
  const tag = dockerTag(dir);
  const exposed = (readText(path.join(dir, 'Dockerfile')).match(/^\s*EXPOSE\s+(\d{2,5})\b/mi) || [])[1];
  const port = exposed ? Number(exposed) : null;
  return {
    type: 'docker', framework: 'Docker', name: 'Container',
    command: `docker build -t ${tag} . && docker run --rm${port ? ` -p ${port}:${port}` : ''} ${tag}`,
    setup: '', setupCheck: '', port, reason: 'Builds the Dockerfile and runs the image', uncertain: true,
  };
}

function detectNotebook(dir, names) {
  const notebook = [...names].find((n) => n.endsWith('.ipynb'));
  if (!notebook) return null;
  return {
    type: 'notebook', framework: 'Jupyter', name: 'Jupyter', command: 'jupyter lab',
    setup: '', setupCheck: '', port: 8888, reason: `Opens the notebooks in this folder (${notebook})`, uncertain: true,
  };
}

// Last resort: the README often shows the command in a code block. Only plain, harmless-looking
// commands are taken, and the result is always marked as a guess for the user to check.
const README_RUN = /^(npm (run|start)\b|yarn \w|pnpm \w|bun \w|npx \w|node \S|deno \w|python3? \S|uv run |poetry run |pipenv run |flask |uvicorn |streamlit |gunicorn |go run\b|cargo run\b|make \w|just \w|task \w|docker compose up|docker-compose up|php \S|ruby \S|bundle exec |rails |bin\/\w|mix \w|dotnet run\b|java \S|\.\/[\w./-]+|(ba|z)?sh [\w./-]+\.sh\b|swift run\b|flutter run\b|hugo server\b|mkdocs serve\b|jekyll serve\b)/;
const README_INSTALL = /^(npm (install|ci|i)\b|yarn( install)?$|pnpm (install|i)\b|bun (install|i)\b)/;
const README_NOT_RUN = /\b(install|build|test|tests|lint|format|deploy|clean|migrate|publish|release|init|create|add|uninstall|remove|--version|--help)\b/;
// No chaining of any kind (&&, ||, ;, pipes), no redirects, no substitution, no line continuation.
const README_UNSAFE = /\bsudo\b|\bcurl\b|\bwget\b|\brm\b|[|<>`;&]|\$\(|\\$|\bgit\b|\bbrew\b|\bchmod\b|\bexport\b|\beval\b/;

function detectReadme(dir, names) {
  const readme = [...names].find((n) => /^readme(\.(md|markdown|txt|rst))?$/i.test(n));
  if (!readme) return null;
  let inBlock = false;
  let setup = '';
  for (const raw of readText(path.join(dir, readme), 60000).split('\n')) {
    if (/^\s*(```|~~~)/.test(raw)) { inBlock = !inBlock; continue; }
    if (!inBlock) continue;
    const line = raw.trim().replace(/^[$>]\s+/, '');
    if (!line || line.startsWith('#') || line.length > 160 || README_UNSAFE.test(line)) continue;
    if (README_INSTALL.test(line)) { setup = setup || line; continue; }
    if (!README_RUN.test(line) || README_NOT_RUN.test(line)) continue;
    return {
      type: 'custom', framework: 'From the README', name: 'App', command: line,
      setup, setupCheck: setup ? 'node_modules' : '', port: null,
      reason: `${readme} shows this command`, uncertain: true,
    };
  }
  return null;
}

// Scripts whose name says they start the project: start.sh, run.command, start-admin.command, dev_server.sh ...
// ".command" files are the ones you can double-click in Finder. On Windows, start.bat, run.cmd and run.ps1 count too.
const START_SCRIPT = /^(start|run|launch|dev|serve)([-_.][\w.-]*)?\.(sh|command)$/i;
const START_SCRIPT_WINDOWS = /^(start|run|launch|dev|serve)([-_.][\w.-]*)?\.(sh|command|bat|cmd|ps1)$/i;
const NOT_A_START = /test|build|deploy|install|setup|lint|migrat|clean|release|docker/i;
const isStartScript = (name) => (onWindows() ? START_SCRIPT_WINDOWS : START_SCRIPT).test(name) && !NOT_A_START.test(name);
const WINDOWS_SCRIPT = /\.(bat|cmd|ps1)$/i;

function detectScript(dir, names) {
  const all = [...names].filter(isStartScript).sort();
  let plain = ['run.sh', 'start.sh', 'dev.sh', 'run.command', 'start.command'].find((s) => names.has(s));
  let others = all;
  if (onWindows()) {
    // On Windows a script written for Windows beats one that needs bash.
    const windows = all.filter((n) => WINDOWS_SCRIPT.test(n));
    others = [...windows, ...all.filter((n) => !WINDOWS_SCRIPT.test(n))];
    const windowsPlain = ['run.bat', 'start.bat', 'dev.bat', 'run.cmd', 'start.cmd', 'run.ps1', 'start.ps1'].find((s) => names.has(s));
    if (windowsPlain || windows.length) plain = windowsPlain;
  }
  const script = plain || others[0];
  if (!script) return null;
  const result = {
    type: 'script', framework: 'Shell script', name: 'App', command: '',
    setup: '', setupCheck: '', port: null, reason: `Found ${script}`,
    uncertain: !plain && others.length > 1,
  };
  if (/\.(bat|cmd)$/i.test(script)) return { ...result, framework: 'Batch file', command: `.\\${script}` };
  if (/\.ps1$/i.test(script)) {
    // Windows refuses to run script files by default; this lets this one file run, in this one window.
    return { ...result, framework: 'PowerShell script', command: `powershell -NoProfile -ExecutionPolicy Bypass -File ${script}` };
  }
  // Run it with the shell its first line asks for: a zsh script can fail under bash.
  const firstLine = readText(path.join(dir, script), 200).split('\n')[0];
  const shell = /^#!.*\bzsh\b/.test(firstLine) ? 'zsh' : 'bash';
  if (onWindows()) {
    return { ...result, command: `${shell} ${script}`, uncertain: true, reason: `Found ${script}, which needs ${shell} (for example from Git Bash or WSL)` };
  }
  return { ...result, command: `${shell} ${script}` };
}

function detectDocker(dir, names) {
  const file = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'].find((f) => names.has(f));
  if (!file) return null;
  return {
    type: 'docker', framework: 'Docker Compose', name: 'Containers', command: 'docker compose up',
    setup: '', setupCheck: '', port: null, reason: `Found ${file}`, uncertain: false,
  };
}

function detectStatic(dir, names) {
  if (!names.has('index.html')) return null;
  return {
    type: 'static', framework: 'Static site', name: 'Web server', command: `${platform.systemPython()} -m http.server 8000`,
    setup: '', setupCheck: '', port: 8000, reason: 'Serves index.html from this folder', uncertain: false,
  };
}

// Order matters: the first detector with a confident run command wins.
const DETECTORS = [
  detectDeno, detectNode, detectPython, detectSwift, detectRust, detectGo, detectPhp,
  detectFlutter, detectRuby, detectJava, detectDotnet, detectElixir, detectSimple, detectSiteBuilder,
  detectMake, detectTaskRunner, detectScript, detectDocker, detectProcfile, detectDockerfile,
];

// Only tried for the project folder itself, and only when nothing above gave a command.
const LAST_RESORTS = [detectStatic, detectNotebook, detectReadme];

const MARKER_FILES = new Set([
  'package.json', 'requirements.txt', 'pyproject.toml', 'manage.py', 'Pipfile', 'Package.swift',
  'Cargo.toml', 'go.mod', 'composer.json', 'artisan', 'pubspec.yaml', 'Gemfile',
  'docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml', 'Dockerfile',
  'server.mjs', 'server.js', 'server.cjs',
  'deno.json', 'deno.jsonc', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts',
  'mix.exs', 'Procfile', 'Procfile.dev', 'justfile', 'Justfile', 'Taskfile.yml', 'Taskfile.yaml',
  'hugo.toml', 'hugo.yaml', 'hugo.yml', 'mkdocs.yml', 'mkdocs.yaml', 'config.ru',
  ...SIMPLE_PROJECTS.map(([file]) => file),
]);
const MARKER_SUFFIX = /\.(xcodeproj|xcworkspace|csproj|fsproj|vbproj|sln|slnx)$/;

/** True when the folder holds something that marks it as a project. */
function hasMarker(names) {
  for (const n of names) {
    if (MARKER_FILES.has(n) || MARKER_SUFFIX.test(n) || isStartScript(n)) return true;
  }
  return false;
}

/** Best guess for one folder, or null when nothing recognisable is there. */
function detectDir(dir, { allowStatic = false } = {}) {
  const names = listNames(dir);
  const found = [];
  for (const detector of DETECTORS) {
    const r = detector(dir, names);
    if (r) found.push(r);
  }
  if (allowStatic) {
    for (const detector of LAST_RESORTS) {
      const r = detector(dir, names);
      if (r) found.push(r);
    }
  }
  if (!found.length) return null;
  return found.find((r) => r.command && !r.uncertain) || found.find((r) => r.command) || found[0];
}

// ---------------------------------------------------------------- saved launch settings

// .claude/launch.json holds the exact commands that were used to run the project on this Mac
// (Claude Code writes it when it previews a project). That beats any guess from file names.
const LAUNCH_FILE = path.join('.claude', 'launch.json');
// Leftovers from one-off checks: they point into temporary folders that are gone by now.
const TEMP_PATH = /(^|[=\s])(\/private)?\/tmp\/|\/var\/folders\/|\/scratchpad\/|[\\/]AppData[\\/]Local[\\/]Temp[\\/]/i;
const SIDE_CONFIG = /(^|[-_ .])(checks?|tests?|tmp|temp|verify|e2e|smoke|debug|docs?|storybook)($|[-_ .])/i;
const ENV_ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
const MAX_LAUNCH_PARTS = 4;

/** A command with its settings, numbers and local addresses taken out: what is left says which program it is. */
function launchShape(command) {
  return command
    .replace(/(^|&&\s*|;\s*)(?:[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|\S*)\s+)+/g, '$1')
    .replace(/localhost|127\.0\.0\.1|0\.0\.0\.0/g, 'HOST')
    .replace(/\d+/g, 'N');
}

/** Path of `p` relative to the project when it is inside it ('' for the project itself), otherwise null. */
function insideProject(dir, p) {
  const rel = path.relative(dir, path.resolve(dir, p));
  return rel.startsWith('..') || path.isAbsolute(rel) ? null : rel;
}

/** The parts described by .claude/launch.json, in the same shape the detectors return. */
function launchParts(dir) {
  const file = readJson(path.join(dir, LAUNCH_FILE));
  const configs = file && Array.isArray(file.configurations) ? file.configurations : [];
  const parts = [];
  for (const c of configs) {
    // An entry with only an address attaches to something already running: nothing to start.
    if (!c || typeof c.runtimeExecutable !== 'string' || !c.runtimeExecutable.trim()) continue;
    let tokens = [c.runtimeExecutable.trim(), ...(Array.isArray(c.runtimeArgs) ? c.runtimeArgs.map(String) : [])];
    const configName = String(c.name || '');
    // A path inside the project is never a leftover, wherever the project itself is kept.
    const pointsToTemp = tokens.some((t) => TEMP_PATH.test(t.split(dir).join('.')));
    if (SIDE_CONFIG.test(configName) || pointsToTemp) continue;

    let cwd = '';
    let outside = '';
    if (typeof c.cwd === 'string' && c.cwd.trim()) {
      const rel = insideProject(dir, c.cwd.trim());
      if (rel === null) outside = path.resolve(dir, c.cwd.trim());
      else cwd = rel;
    }

    let command;
    const posixShell = /^(\/bin\/|\/usr\/bin\/)?(sh|bash|zsh)$/.test(tokens[0]) && tokens[1] === '-c';
    const windowsShell = /^(.*[\\/])?cmd(\.exe)?$/i.test(tokens[0]) && /^\/c$/i.test(tokens[1] || '');
    if ((posixShell || windowsShell) && tokens.length === 3) {
      command = tokens[2].trim(); // already a shell command line
    } else {
      // "/usr/bin/env NAME=value program ..." is written the shell's way: NAME=value program ...
      const settings = [];
      if (/^(\/usr\/bin\/)?env$/.test(tokens[0]) && tokens[1] && !tokens[1].startsWith('-')) tokens = tokens.slice(1);
      while (tokens.length && ENV_ASSIGN.test(tokens[0])) {
        const token = tokens.shift();
        const at = token.indexOf('=');
        settings.push([token.slice(0, at), token.slice(at + 1)]);
      }
      // "npm --prefix site run dev" is "npm run dev" inside site/.
      const prefixAt = tokens.indexOf('--prefix');
      if (/^(npm|pnpm|yarn|bun)$/.test(tokens[0]) && prefixAt > 0 && tokens[prefixAt + 1] !== undefined) {
        const rel = insideProject(dir, tokens[prefixAt + 1]);
        if (rel !== null && isDir(path.join(dir, rel))) { cwd = rel; tokens.splice(prefixAt, 2); }
      }
      if (!tokens.length) continue;
      command = tokens.map((t) => shellQuote(t)).join(' ');
      for (const [name, value] of settings.reverse()) command = platform.withSetting(name, value, command);
    }
    if (!command) continue;
    if (outside) command = platform.inFolder(outside, command);
    // The same server saved again on another port or address is a variant, not another part.
    const shape = `${cwd}|${launchShape(command)}`;
    if (parts.some((p) => p.shape === shape)) continue;

    // What has to be installed first comes from the folder itself (package.json, requirements.txt).
    const usesNode = /(^|\s)(npm|pnpm|yarn|bun|npx)\s/.test(`${command} `);
    const usesPython = /(^|[\s/\\])python[\d.]*(\.exe)?\s/i.test(`${command} `);
    const folder = detectDir(path.join(dir, cwd));
    let setup = '';
    let setupCheck = '';
    let framework = '';
    if (folder && folder.type === 'node' && usesNode) {
      ({ setup, setupCheck, framework } = folder);
    } else if (folder && folder.type === 'python' && usesPython) {
      framework = folder.framework;
      // Only when the command uses the virtual environment that this setup builds.
      const bin = platform.venvPythonParts()[0];
      const usesVenv = [`${folder.setupCheck}/${bin}/`, `${folder.setupCheck}\\${bin}\\`].some((p) => command.includes(p));
      if (folder.setupCheck && usesVenv) ({ setup, setupCheck } = folder);
    }
    if (!framework) framework = usesNode || /(^|\s)node\s/.test(command) ? 'Node.js' : usesPython ? 'Python' : 'Saved command';

    const number = Number(c.port);
    const port = Number.isInteger(number) && number > 0 && number < 65536 ? number : null;
    // Two servers cannot share a port, so a second entry on the same port is another way to start the first.
    if (port && parts.some((p) => p.port === port)) continue;
    const pretty = configName.replace(/[-_]+/g, ' ').trim();
    parts.push({
      shape,
      type: usesNode ? 'node' : usesPython ? 'python' : 'custom',
      framework,
      name: pretty ? titleCase(pretty) : 'App',
      command, cwd, setup, setupCheck, port,
      outside: !!outside,
    });
    if (parts.length === MAX_LAUNCH_PARTS) break;
  }
  return parts;
}

/** The processes in Procfile.dev: the project's own list of what runs together while developing. */
function procfileParts(dir) {
  if (!exists(dir, 'Procfile.dev')) return [];
  return procfileLines(dir, 'Procfile.dev').slice(0, MAX_LAUNCH_PARTS).map((line) => ({
    type: 'custom',
    framework: 'Procfile',
    name: titleCase(line.name),
    command: line.command,
    cwd: '', setup: '', setupCheck: '',
    port: (line.command.match(/(?:-p|--port)[= ](\d{2,5})\b/) || []).map(Number)[1] || null,
  }));
}

function roleChildren(dir) {
  const out = [];
  for (const name of listNames(dir)) {
    if (!ROLE_DIRS.includes(name.toLowerCase())) continue;
    const sub = path.join(dir, name);
    if (!isDir(sub)) continue;
    const r = detectDir(sub);
    if (r && r.command) out.push({ folder: name, ...r });
  }
  return out.sort((a, b) => a.folder.localeCompare(b.folder));
}

const GENERIC_NAMES = new Set(['app', 'src', 'code', 'project', 'main', 'source', 'web', 'site', 'www', ...ROLE_DIRS]);

// "photo-lab/app" should be listed as "photo-lab", not "app".
function projectName(dir) {
  const base = path.basename(dir);
  if (!GENERIC_NAMES.has(base.toLowerCase())) return base;
  const parent = path.basename(path.dirname(dir));
  return parent || base;
}

function toService(r, cwd, name) {
  return {
    id: newId(),
    name: name || r.name,
    command: r.command,
    cwd: cwd || '',
    setup: r.setup || '',
    setupCheck: r.setupCheck || '',
    port: r.port || null,
    env: {},
  };
}

/**
 * Builds a full recipe for a project folder. Always returns a recipe; when
 * nothing could be detected the single part has an empty command and
 * `uncertain` is true, so the UI can ask the user to fill it in.
 */
function detectProject(dir) {
  const root = detectDir(dir, { allowStatic: true });
  const children = roleChildren(dir);
  const recipe = {
    id: newId(),
    name: projectName(dir),
    path: dir,
    type: 'unknown',
    framework: '',
    services: [],
    url: '',
    notes: '',
    uncertain: false,
    reason: '',
  };

  const launch = launchParts(dir);
  const processes = launch.length ? [] : procfileParts(dir);
  if (launch.length) {
    // Commands that were really used to run this project win over anything guessed from its files.
    recipe.type = launch[0].type;
    recipe.framework = [...new Set(launch.map((p) => p.framework))].join(' + ');
    recipe.reason = 'These are the run commands saved in the project itself (.claude/launch.json)';
    // A saved command that works somewhere else on the disk deserves a second look before it is trusted.
    if (launch.some((p) => p.outside)) {
      recipe.uncertain = true;
      recipe.reason = 'The run commands saved in the project (.claude/launch.json) reach outside its folder';
    }
    for (const part of launch) recipe.services.push(toService(part, part.cwd));
  } else if (processes.length) {
    recipe.type = 'custom';
    recipe.framework = root && root.framework ? root.framework : 'Procfile';
    recipe.reason = 'These are the processes listed in Procfile.dev';
    for (const part of processes) recipe.services.push(toService(part, ''));
    // What has to be installed first still comes from the folder itself.
    if (root && root.setup) Object.assign(recipe.services[0], { setup: root.setup, setupCheck: root.setupCheck || '' });
  } else if (root && root.command) {
    recipe.type = root.type;
    recipe.framework = root.framework;
    recipe.uncertain = root.uncertain;
    recipe.reason = root.reason;
    recipe.services.push(toService(root, ''));
    // A different kind of project in frontend/ or backend/ is most likely a second part.
    for (const child of children) {
      if (child.type === root.type) continue;
      recipe.services.push(toService(child, child.folder, titleCase(child.folder)));
    }
  } else if (children.length) {
    recipe.type = children[0].type;
    recipe.framework = children.map((c) => c.framework).join(' + ');
    recipe.uncertain = children.some((c) => c.uncertain);
    recipe.reason = children.length === 1
      ? `It runs from the ${children[0].folder} folder: ${children[0].reason}`
      : `Found parts in ${children.map((c) => c.folder).join(' and ')}`;
    for (const child of children) recipe.services.push(toService(child, child.folder, titleCase(child.folder)));
  } else if (root) {
    recipe.type = root.type;
    recipe.framework = root.framework;
    recipe.uncertain = true;
    recipe.reason = root.reason;
    recipe.services.push(toService(root, ''));
  } else {
    recipe.uncertain = true;
    recipe.reason = 'Nothing recognisable in this folder';
    recipe.services.push({ id: newId(), name: 'App', command: '', cwd: '', setup: '', setupCheck: '', port: null, env: {} });
  }

  if (recipe.services.length > 1) recipe.type = 'multi';
  return recipe;
}

/**
 * A saved project that never got a run command is looked at again, because a
 * newer version of the detector may now recognise it. Returns the project with
 * the detected parts filled in, or null when there is nothing to change. A
 * project that has any command is never touched: that is the user's own setup.
 */
function fillMissingCommand(project, detect = detectProject) {
  if (!project || !Array.isArray(project.services) || project.services.some((s) => s.command)) return null;
  if (!isDir(project.path)) return null;
  const found = detect(project.path);
  if (!found.services.some((s) => s.command)) return null;
  return {
    ...project,
    type: found.type,
    framework: found.framework,
    services: found.services,
    uncertain: found.uncertain,
    reason: found.reason,
  };
}

/** True when the folder (or its frontend/backend style children) looks like a project. */
function looksLikeProject(dir, names = listNames(dir)) {
  if (hasMarker(names)) return true;
  if (names.has('.claude') && launchParts(dir).length) return true;
  for (const name of names) {
    if (!ROLE_DIRS.includes(name.toLowerCase())) continue;
    const sub = path.join(dir, name);
    if (isDir(sub) && hasMarker(listNames(sub))) return true;
  }
  return false;
}

module.exports = { detectProject, detectDir, looksLikeProject, hasMarker, listNames, newId, fillMissingCommand, ROLE_DIRS };
