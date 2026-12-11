// Builds the double-clickable app into dist/ for the system it runs on. Run with: npm run package
//   macOS    dist/Run My Apps-darwin-<arch>/Run My Apps.app
//   Windows  dist/Run My Apps-win32-<arch>/Run My Apps.exe
//   Linux    dist/run-my-apps-linux-<arch>/run-my-apps
// Another system can be named for a try-out build (`npm run package -- linux`), but only a
// build made on the system itself has been checked to start.
import { packager } from '@electron/packager';
import { flipFuses, FuseVersion, FuseV1Options } from '@electron/fuses';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const NAMES = { mac: 'darwin', macos: 'darwin', darwin: 'darwin', windows: 'win32', win32: 'win32', linux: 'linux' };
const platform = NAMES[process.argv[2] || process.platform];
if (!platform) {
  console.error(`Unknown system "${process.argv[2]}". Use mac, windows or linux.`);
  process.exit(1);
}

const perSystem = {
  darwin: {
    icon: path.join(root, 'assets', 'icon.icns'),
    appBundleId: 'local.run-my-apps',
    appCategoryType: 'public.app-category.developer-tools',
    extendInfo: {
      NSDocumentsFolderUsageDescription: 'Run My Apps starts the projects you keep in your Documents folder.',
      NSDesktopFolderUsageDescription: 'Run My Apps starts the projects you keep on your Desktop.',
      NSDownloadsFolderUsageDescription: 'Run My Apps starts the projects you keep in your Downloads folder.',
    },
  },
  win32: {
    icon: path.join(root, 'assets', 'icon.ico'),
    win32metadata: { FileDescription: 'Run My Apps', ProductName: 'Run My Apps' },
  },
  // No spaces in the folder or program name: Chromium on Linux cannot start its helper
  // processes from a path with a space in it.
  linux: { name: 'run-my-apps', executableName: 'run-my-apps' },
};

const [appPath] = await packager({
  dir: root,
  name: 'Run My Apps',
  platform,
  arch: process.arch,
  out: path.join(root, 'dist'),
  overwrite: true,
  asar: true,
  prune: true,
  // Only the app itself goes into the bundle.
  ignore: [/^\/dist($|\/)/, /^\/test($|\/)/, /^\/scripts($|\/)/, /^\/docs($|\/)/, /^\/\.git/, /^\/\.claude($|\/)/, /^\/[A-Z]+\.md$/],
  ...perSystem[platform],
});

const program = {
  darwin: path.join(appPath, 'Run My Apps.app'),
  win32: path.join(appPath, 'Run My Apps.exe'),
  linux: path.join(appPath, 'run-my-apps'),
}[platform];


// Switch off the ways a finished Electron app can be turned into a general-purpose
// program by whoever starts it, and make it refuse to load code from outside its own bundle.
// (Electron checks the bundle's integrity on macOS and Windows; on Linux that switch has no effect yet.)
await flipFuses(program, {
  version: FuseVersion.V1,
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
});

// Linux menus find an app through a .desktop file, which needs an icon file it can read.
if (platform === 'linux') fs.copyFileSync(path.join(root, 'assets', 'icon.png'), path.join(appPath, 'run-my-apps.png'));

// A locally built Mac app needs at least an ad-hoc signature to start on Apple silicon.
if (platform === 'darwin' && process.platform === 'darwin') {
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', program], { stdio: 'inherit' });
}
console.log(`Built ${program}`);
