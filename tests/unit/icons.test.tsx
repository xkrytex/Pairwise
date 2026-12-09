import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Icon, type IconName } from '../../src/ui/icons';

const ROOT_DIR = resolve(__dirname, '../..');
const EXPECTED_PWA_ICONS = [
  'icon.svg',
  'favicon-32.png',
  'apple-touch-icon.png',
  'icon-192.png',
  'icon-512.png',
  'icon-maskable-512.png',
] as const;

const ALL_ICONS: IconName[] = [
  'home',
  'plan',
  'save',
  'report',
  'gear',
  'back',
  'next',
  'pencil',
  'trash',
  'eye',
  'eyeOff',
  'chev',
];

describe('Icon', () => {
  afterEach(() => {
    cleanup();
  });

  it.each(ALL_ICONS)(
    'renders %s as an accessible hidden 24x24 stroke-1.9 SVG',
    (name) => {
      const { container } = render(<Icon name={name} className="custom-ico" />);
      const svg = container.querySelector('svg');

      expect(svg).not.toBeNull();
      expect(svg?.getAttribute('viewBox')).toBe('0 0 24 24');
      expect(svg?.getAttribute('aria-hidden')).toBe('true');
      expect(svg?.getAttribute('fill')).toBe('none');
      expect(svg?.getAttribute('stroke')).toBe('currentColor');
      expect(svg?.getAttribute('stroke-width')).toBe('1.9');
      expect(svg?.getAttribute('stroke-linecap')).toBe('round');
      expect(svg?.getAttribute('stroke-linejoin')).toBe('round');
      expect(svg?.classList.contains('custom-ico')).toBe(true);
      expect(svg?.querySelectorAll('path, circle, rect').length).toBeGreaterThan(
        0,
      );
    },
  );
});

describe('PWA app icon assets and manifest config', () => {
  it('provides all Pairwise app icon files in public/icons/', () => {
    for (const file of EXPECTED_PWA_ICONS) {
      const fullPath = resolve(ROOT_DIR, 'public/icons', file);
      expect(existsSync(fullPath), `${file} should exist in public/icons`).toBe(
        true,
      );
      const buf = readFileSync(fullPath);
      expect(buf.byteLength).toBeGreaterThan(100);
      if (file.endsWith('.svg')) {
        expect(buf.toString('utf8')).toContain('<svg');
      } else {
        // PNG magic header
        expect(buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(
          true,
        );
      }
    }
  });

  it('links icon.svg, favicon-32.png, and apple-touch-icon.png with relative paths in index.html', () => {
    const html = readFileSync(resolve(ROOT_DIR, 'index.html'), 'utf8');
    expect(html).toContain(
      '<link rel="icon" href="icons/icon.svg" type="image/svg+xml" />',
    );
    expect(html).toContain(
      '<link rel="icon" href="icons/favicon-32.png" sizes="32x32" />',
    );
    expect(html).toContain(
      '<link rel="apple-touch-icon" href="icons/apple-touch-icon.png" />',
    );
  });

  it('declares 192 any, 512 any, and 512 maskable icons in vite.config.ts', () => {
    const config = readFileSync(resolve(ROOT_DIR, 'vite.config.ts'), 'utf8');
    expect(config).toContain("src: 'icons/icon-192.png'");
    expect(config).toContain("src: 'icons/icon-512.png'");
    expect(config).toContain("src: 'icons/icon-maskable-512.png'");
    expect(config.match(/purpose:\s*'any'/g)).toHaveLength(2);
    expect(config).toContain("purpose: 'maskable'");
  });
});
