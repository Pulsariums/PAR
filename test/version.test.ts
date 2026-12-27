import { expect, it } from 'vitest';
import pkg from '../package.json';
import { VERSION } from '../src/index';

const pages = import.meta.glob<string>(['../README*.md', '../site/index.html'], { query: '?raw', import: 'default', eager: true });

it('the exported VERSION is the package version', () => {
  expect(VERSION).toBe(pkg.version);
});

it.each(Object.keys(pages))('%s installs the current version', (file) => {
  expect(pages[file]).toContain(`/v${pkg.version}/pulsar-ass-renderer-${pkg.version}.tgz`);
});

it('the site shows the current version', () => {
  expect(pages['../site/index.html']).toContain(`>v${pkg.version} `);
});
