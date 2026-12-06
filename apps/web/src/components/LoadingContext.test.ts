import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LOADING_DELAY_MS, notifyTrackedRequestStart } from './LoadingContext';
import {
  InlineRefreshBadge,
  JobStatusBanner,
  LoadingButton,
  SkeletonStatGrid,
} from './LoadingPrimitives';

describe('loading pending tracker and UI primitives', () => {
  it('uses an exact 100ms visibility delay threshold and balances refcounts idempotently', () => {
    expect(LOADING_DELAY_MS).toBe(100);

    const stopA = notifyTrackedRequestStart();
    const stopB = notifyTrackedRequestStart();

    // Calling the same disposer twice must never underflow
    stopA();
    stopA();
    stopB();
  });

  it('disables LoadingButton immediately while suppressing spinner flicker at 0ms', () => {
    const html = renderToStaticMarkup(
      createElement(LoadingButton, {
        busy: true,
        pendingLabel: 'Saving...',
        type: 'button',
        children: 'Save',
      }),
    );
    expect(html).toContain('disabled');
    expect(html).toContain('Save');
    // At t=0ms (< 100ms), delayed spinner is not rendered yet
    expect(html).not.toContain('Saving...');
  });

  it('renders skeletons, inactive refresh badge, and background job progress cleanly', () => {
    const skel = renderToStaticMarkup(createElement(SkeletonStatGrid, { count: 3 }));
    expect(skel).toContain('Loading summary metrics');
    expect(skel).toContain('ph-skeleton');

    const idleBadge = renderToStaticMarkup(createElement(InlineRefreshBadge, { active: false }));
    expect(idleBadge).toBe('');

    const jobHtml = renderToStaticMarkup(
      createElement(JobStatusBanner, {
        title: 'Batch Generation',
        status: 'RUNNING',
        subtitle: 'Processing queue',
        processed: 5,
        total: 10,
      }),
    );
    expect(jobHtml).toContain('Batch Generation');
    expect(jobHtml).toContain('50%');
    expect(jobHtml).toContain('Processing queue');
  });
});
