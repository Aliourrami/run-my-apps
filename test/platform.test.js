'use strict';
// The recipes, words and command lines as they come out on Windows and Linux. These run on
// every system: detection only reads files, so it can act as if it were on another one.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { detectProject } = require('../src/main/detect');
const platform = require('../src/main/platform');
const ai = require('../src/main/ai');

function fixture(name, files) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rma-platform-')), name);
  fs.mkdirSync(dir);
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  }
  return dir;
}

/** The first part of the recipe for `dir` on each of the three systems. */
function on(dir) {
  const part = (p) => platform.withPlatform(p, () => {
    const r = detectProject(dir);
    return { command: r.services[0].command, setup: r.services[0].setup, uncertain: r.uncertain };
  });
  return { mac: part('darwin'), windows: part('win32'), linux: part('linux') };
}

test('Python: the virtual environment is called by its Windows path on Windows, and the rest stays the same', () => {
  const r = on(fixture('flask-app', { 'requirements.txt': 'flask\n', 'app.py': 'from flask import Flask\napp = Flask(__name__)\napp.run(port=5050)\n' }));
  assert.deepEqual(r.mac, {
    command: '.venv/bin/python app.py',
    setup: 'python3 -m venv .venv && .venv/bin/python -m pip install -r requirements.txt',
    uncertain: false,
  });
  assert.deepEqual(r.linux, r.mac);
  assert.deepEqual(r.windows, {
    command: '.venv\\Scripts\\python.exe app.py',
    setup: 'python -m venv .venv && .venv\\Scripts\\python.exe -m pip install -r requirements.txt',
    uncertain: false,
  });
});

test('Python: an existing virtual environment is found where each system keeps its interpreter', () => {
  const windowsVenv = fixture('tool', { 'requirements.txt': 'rich\n', 'main.py': 'print(1)\n', 'myenv/pyvenv.cfg': '', 'myenv/Scripts/python.exe': '' });
  assert.equal(on(windowsVenv).windows.command, 'myenv\\Scripts\\python.exe main.py');
  assert.equal(on(windowsVenv).mac.command, '.venv/bin/python main.py', 'a Windows environment is no use on a Mac');

  const uv = on(fixture('api', { 'pyproject.toml': '[project]\nname = "api"\n', 'uv.lock': '', 'main.py': 'from fastapi import FastAPI\napp = FastAPI()\n' }));
  assert.equal(uv.windows.command, '.venv\\Scripts\\python.exe -m uvicorn main:app --reload');
  assert.equal(uv.linux.command, '.venv/bin/python -m uvicorn main:app --reload');
});

test('a static site is served with the Python each system has', () => {
  const r = on(fixture('site', { 'index.html': '<h1>hi</h1>' }));
  assert.equal(r.mac.command, 'python3 -m http.server 8000');
  assert.equal(r.linux.command, 'python3 -m http.server 8000');
  assert.equal(r.windows.command, 'python -m http.server 8000');
});

test('Xcode projects open on a Mac only; elsewhere the user is told why there is no command', () => {
  const r = on(fixture('ios-app', { 'App.xcodeproj/project.pbxproj': '' }));
  assert.equal(r.mac.command, 'open -a Xcode "App.xcodeproj"');
  for (const other of [r.windows, r.linux]) assert.deepEqual([other.command, other.uncertain], ['', true]);
  const reason = platform.withPlatform('linux', () => detectProject(fixture('ios-app', { 'App.xcodeproj/x': '' })).reason);
  assert.match(reason, /only runs on a Mac/);
});

test('Android Studio is opened the way each system can', () => {
  const r = on(fixture('phone', { 'settings.gradle': '', 'app/build.gradle': "plugins { id 'com.android.application' }" }));
  assert.equal(r.mac.command, 'open -a "Android Studio" .');
  assert.equal(r.windows.command, 'start "" "%ProgramFiles%\\Android\\Android Studio\\bin\\studio64.exe" .');
  assert.deepEqual([r.linux.command, r.linux.uncertain], ['android-studio .', true]);
});

test('Flutter runs as a desktop app for the system it is on, when the project has that build', () => {
  const pubspec = 'environment:\n  sdk: ">=3.0.0"\ndependencies:\n  flutter:\n    sdk: flutter\n';
  const all = on(fixture('flutter-all', { 'pubspec.yaml': pubspec, 'macos/x': '', 'windows/x': '', 'linux/x': '' }));
  assert.deepEqual([all.mac.command, all.windows.command, all.linux.command], ['flutter run -d macos', 'flutter run -d windows', 'flutter run -d linux']);
  const macOnly = on(fixture('flutter-mac', { 'pubspec.yaml': pubspec, 'macos/x': '', 'web/x': '' }));
  assert.equal(macOnly.windows.command, 'flutter run -d chrome', 'no Windows build, so the web build');
});

test('Java build wrappers: ./mvnw on macOS and Linux, .\\mvnw.cmd on Windows', () => {
  const maven = on(fixture('billing', { 'pom.xml': '<artifactId>spring-boot-starter</artifactId>', mvnw: '', 'mvnw.cmd': '' }));
  assert.equal(maven.mac.command, './mvnw spring-boot:run');
  assert.equal(maven.linux.command, './mvnw spring-boot:run');
  assert.equal(maven.windows.command, '.\\mvnw.cmd spring-boot:run');
  const unixOnly = on(fixture('billing2', { 'pom.xml': '<artifactId>spring-boot-starter</artifactId>', mvnw: '' }));
  assert.equal(unixOnly.windows.command, 'mvn spring-boot:run', 'the shell-script wrapper does not run on Windows');
  const gradle = on(fixture('svc', { 'build.gradle': "plugins { id 'org.springframework.boot' }", gradlew: '', 'gradlew.bat': '' }));
  assert.deepEqual([gradle.mac.command, gradle.windows.command], ['./gradlew bootRun', '.\\gradlew.bat bootRun']);
});

test('Rails is started through Ruby on Windows, where bin/rails cannot run by itself', () => {
  const r = on(fixture('blog', { Gemfile: "gem 'rails'", 'bin/rails': '#!/usr/bin/env ruby' }));
  assert.equal(r.mac.command, 'bin/rails server');
  assert.equal(r.windows.command, 'ruby bin/rails server');
});

test('start scripts: .bat, .cmd and .ps1 count on Windows, and a bash script there needs a second look', () => {
  const bat = fixture('tool-bat', { 'start.bat': '@echo off\nnode server.js\n' });
  assert.deepEqual([on(bat).windows.command, on(bat).windows.uncertain], ['.\\start.bat', false]);
  assert.equal(on(bat).mac.command, '', 'a .bat file means nothing on a Mac');

  const ps = on(fixture('tool-ps', { 'run.ps1': 'node server.js\n' }));
  assert.equal(ps.windows.command, 'powershell -NoProfile -ExecutionPolicy Bypass -File run.ps1');

  const both = on(fixture('tool-both', { 'start.sh': '#!/bin/bash\nnode server.js\n', 'start-dev.cmd': 'node server.js\n' }));
  assert.equal(both.mac.command, 'bash start.sh');
  assert.equal(both.windows.command, '.\\start-dev.cmd', 'the Windows script wins on Windows');

  const shOnly = on(fixture('tool-sh', { 'start.sh': '#!/bin/bash\nnode server.js\n' }));
  assert.deepEqual([shOnly.windows.command, shOnly.windows.uncertain], ['bash start.sh', true]);
  assert.deepEqual([shOnly.linux.command, shOnly.linux.uncertain], ['bash start.sh', false]);
});

test('a Procfile port is given the way cmd.exe understands', () => {
  const r = on(fixture('hosted', { Procfile: 'web: gunicorn app:app --bind 0.0.0.0:$PORT\n' }));
  assert.equal(r.mac.command, 'PORT=5000 gunicorn app:app --bind 0.0.0.0:$PORT');
  assert.equal(r.windows.command, 'set "PORT=5000" && gunicorn app:app --bind 0.0.0.0:5000');
});

test('.NET: a project file name with a space is quoted for each shell', () => {
  const dir = fixture('apps', { 'My App.csproj': '<Project Sdk="Microsoft.NET.Sdk"></Project>', 'Other.csproj': '<Project Sdk="Microsoft.NET.Sdk"></Project>' });
  assert.equal(on(dir).mac.command, "dotnet run --project 'My App.csproj'");
  assert.equal(on(dir).windows.command, 'dotnet run --project "My App.csproj"');
});

test('launch.json on Windows: settings, cmd /c one-liners, the Windows virtual environment and folders outside', () => {
  const launch = (files, configurations) => {
    const dir = fixture('saved', { ...files, '.claude/launch.json': { configurations } });
    return platform.withPlatform('win32', () => detectProject(dir));
  };
  const node = launch({ 'package.json': { scripts: { dev: 'vite' }, devDependencies: { vite: '^6' } } }, [
    { name: 'web', runtimeExecutable: 'npm', runtimeArgs: ['run', 'dev'], env: {}, port: 5173 },
    { name: 'api', runtimeExecutable: '/usr/bin/env', runtimeArgs: ['API_URL=http://127.0.0.1:4000', 'DEBUG=1', 'node', 'api server.js'], port: 4000 },
    { name: 'site', runtimeExecutable: 'cmd.exe', runtimeArgs: ['/c', 'cd site && npm start'], port: 4100 },
  ]);
  assert.deepEqual(node.services.map((s) => s.command), [
    'npm run dev',
    'set "API_URL=http://127.0.0.1:4000" && set "DEBUG=1" && node "api server.js"',
    'cd site && npm start',
  ]);

  const python = launch({ 'requirements.txt': 'fastapi\n', 'server.py': 'from fastapi import FastAPI\napp = FastAPI()\n' }, [
    { name: 'studio', runtimeExecutable: '.venv\\Scripts\\python.exe', runtimeArgs: ['-m', 'uvicorn', 'server:app', '--port', '8091'], port: 8091 },
  ]);
  assert.deepEqual([python.services[0].setupCheck, python.framework], ['.venv', 'FastAPI'], 'the setup that builds the environment comes along');
  assert.equal(python.services[0].setup, 'python -m venv .venv && .venv\\Scripts\\python.exe -m pip install -r requirements.txt');

  const outside = launch({}, [{ name: 'app', runtimeExecutable: 'node', runtimeArgs: ['server.js'], cwd: path.resolve('/srv/other place') }]);
  assert.equal(outside.services[0].command, `cd /d "${path.resolve('/srv/other place')}" && node server.js`);
  assert.equal(outside.uncertain, true);
});

test('command lines: quoting, settings and changing folder in each shell', () => {
  assert.equal(platform.withPlatform('darwin', () => platform.quote("it's here")), `'it'\\''s here'`);
  assert.equal(platform.withPlatform('win32', () => platform.quote('C:\\My Projects\\a&b')), '"C:\\My Projects\\a&b"');
  assert.equal(platform.withPlatform('win32', () => platform.quote('C:\\plain\\path.txt')), 'C:\\plain\\path.txt');
  // A word that ends in a backslash keeps its closing quote: "C:\\" is read back as C:\.
  assert.equal(platform.withPlatform('win32', () => platform.quote('C:\\My Projects\\')), '"C:\\My Projects\\\\"');
  assert.equal(platform.withPlatform('win32', () => platform.quote('say "hi" \\"there')), '"say \\"hi\\" \\\\\\"there"');
  assert.equal(platform.withPlatform('linux', () => platform.withSetting('PORT', 3000, 'npm start')), 'PORT=3000 npm start');
  assert.equal(platform.withPlatform('win32', () => platform.withSetting('PORT', 3000, 'npm start')), 'set "PORT=3000" && npm start');
  assert.equal(platform.withPlatform('win32', () => platform.inFolder('D:\\work', 'npm start')), 'cd /d D:\\work && npm start');
});

test('what an AI is told matches the system: shell, Python path and the words for the computer', () => {
  const dir = fixture('demo', { 'README.md': '# Demo' });
  const windows = platform.withPlatform('win32', () => ai.questionFor(dir));
  assert.match(windows, /on my Windows PC \(Windows, cmd\.exe shell\)/);
  assert.match(windows, /Each command runs in cmd\.exe/);
  assert.ok(windows.includes('".venv\\Scripts\\python.exe app.py" with setup "python -m venv .venv && .venv\\Scripts\\python.exe -m pip install -r requirements.txt"'));
  const linux = platform.withPlatform('linux', () => ai.questionFor(dir));
  assert.match(linux, /on my Linux computer \(Linux, bash shell\)/);
  assert.ok(linux.includes('".venv/bin/python app.py"'));
  const mac = platform.withPlatform('darwin', () => ai.questionFor(dir));
  assert.match(mac, /on my Mac \(macOS, zsh shell\)/);

  assert.deepEqual(['darwin', 'win32', 'linux'].map((p) => platform.words(p).showFolder),
    ['Show in Finder', 'Show in File Explorer', 'Show in File Manager']);
});
