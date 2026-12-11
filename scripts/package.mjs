// Builds the double-clickable Mac app into dist/. Run with: npm run package
import { packager } from '@electron/packager';
import { flipFuses, FuseVersion, FuseV1Options } from '@electron/fuses';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const [appPath] = await packager({
  dir: root,
  name: 'Run My Apps',
  platform: 'darwin',
  arch: process.arch,
  out: path.join(root, 'dist'),
  overwrite: true,
  asar: true,
  prune: true,
  icon: path.join(root, 'assets', 'icon.icns'),
  appBundleId: 'local.run-my-apps',
  appCategoryType: 'public.app-category.developer-tools',
  // Only the app itself goes into the bundle.
  ignore: [/^\/dist($|\/)/, /^\/test($|\/)/, /^\/scripts($|\/)/, /^\/docs($|\/)/, /^\/\.git/, /^\/\.claude($|\/)/, /^\/[A-Z]+\.md$/],
  extendInfo: {
    NSDocumentsFolderUsageDescription: 'Run My Apps starts the projects you keep in your Documents folder.',
    NSDesktopFolderUsageDescription: 'Run My Apps starts the projects you keep on your Desktop.',
    NSDownloadsFolderUsageDescription: 'Run My Apps starts the projects you keep in your Downloads folder.',
  },
});

const bundle = path.join(appPath, 'Run My Apps.app');

// Switch off the ways a finished Electron app can be turned into a general-purpose
// program by whoever starts it, and make it refuse to load code from outside its own bundle.
await flipFuses(bundle, {
  version: FuseVersion.V1,
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
});

// A locally built app needs at least an ad-hoc signature to start on Apple silicon.
execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', bundle], { stdio: 'inherit' });
console.log(`Built ${bundle}`);
