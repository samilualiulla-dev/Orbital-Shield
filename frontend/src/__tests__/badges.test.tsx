import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PcStatus, TierBadge } from '@/components/ui/Badges';

describe('collision-probability display', () => {
  it('shows "unavailable" instead of a number when there is no uncertainty data', () => {
    render(<PcStatus pc={null} status="unavailable" />);
    const el = screen.getByText('unavailable');
    expect(el.getAttribute('title')).toContain('insufficient uncertainty data');
  });

  it('labels experimental estimates', () => {
    render(<PcStatus pc={3.76e-3} status="experimental" />);
    expect(screen.getByText('exp.')).toBeTruthy();
    expect(screen.getByText(/3\.8e-3/)).toBeTruthy();
  });

  it('explains that a screening tier is not a probability', () => {
    render(<TierBadge tier="CRITICAL" />);
    const badge = screen.getByText('CRITICAL').closest('span')!;
    expect(badge.getAttribute('title')).toContain('not a collision probability');
  });
});
