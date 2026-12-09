import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Icon, type IconName } from '../../src/ui/icons';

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
