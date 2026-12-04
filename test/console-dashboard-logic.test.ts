import { describe, expect, it } from 'vitest';
import {
  AUTO_CONFIRMATION,
  WEBHOOK_EVENTS,
  dashTabs,
  duration,
  levelsUpTo,
  percent,
  webhookBody,
  workflowBody,
} from '../console/logic';
import { browserScopes } from '../src/authz';
import { MEMBER_PERMISSIONS } from './helpers';
import { AUTO_CONFIRMATION as SERVER_CONFIRMATION } from '../src/api/workflows';

describe('customer dashboard (WP-55)', () => {
  it('shows a tab only when the role has what the API checks behind it', () => {
    for (const [role, permissions] of Object.entries(MEMBER_PERMISSIONS)) {
      const scopes = browserScopes(new Set(permissions));
      const tabs = dashTabs(role);
      expect(tabs.includes('workflows')).toBe(scopes.includes('kyc:config.write'));
      expect(tabs.includes('developers')).toBe(scopes.includes('kyc:config.write'));
      expect(tabs.includes('plan')).toBe(scopes.includes('kyc:usage.read'));
      // src/api/review.ts: requireReviewer checks kyc:reviews.decide
      expect(tabs.includes('reviews')).toBe(permissions.includes('kyc:reviews.decide'));
    }
  });

  it('builds workflows from a layer, inside the plan only (CONTRACTS §26)', () => {
    const plan = {
      max_level: 'AL1',
      review_modes: ['auto', 'tenant', 'managed'],
      documents: ['residence'],
      layers: [1, 2, 3],
    };
    expect(workflowBody({ name: 'Belgeli', layer: 3, documents: ['residence'] }, plan)).toEqual({
      ok: true,
      body: { name: 'Belgeli', layer: 3, documents: ['residence'] },
    });
    // Layer 3 needs a document; layers 1 and 2 never carry one.
    expect(workflowBody({ name: 'x', layer: 3, documents: [] }, plan)).toEqual({
      ok: false,
      error: 'documents',
    });
    expect(workflowBody({ name: 'x', layer: 2, documents: ['residence'] }, plan)).toEqual({
      ok: true,
      body: { name: 'x', layer: 2, documents: [] },
    });
    expect(workflowBody({ name: 'x', layer: 3, documents: ['criminal_record'] }, plan)).toEqual({
      ok: false,
      error: 'documents',
    });
    expect(workflowBody({ name: ' ', layer: 1, documents: [] }, plan)).toEqual({
      ok: false,
      error: 'name',
    });
    // Without a subscription: the face check and the card, nothing the operator does.
    expect(workflowBody({ name: 'x', layer: 3, documents: ['residence'] }, null)).toEqual({
      ok: false,
      error: 'layer',
    });
    expect(workflowBody({ name: 'x', layer: 1, documents: [] }, null).ok).toBe(true);
  });

  it('keeps the typed sentence the server wants for the old automatic mode', () => {
    expect(AUTO_CONFIRMATION).toBe(SERVER_CONFIRMATION);
  });

  it('checks webhook endpoints before sending', () => {
    expect(webhookBody('https://hooks.example.test/kyc', [...WEBHOOK_EVENTS]).ok).toBe(true);
    expect(webhookBody('http://hooks.example.test', ['session.completed'])).toEqual({
      ok: false,
      error: 'url',
    });
    expect(webhookBody('https://u:p@hooks.example.test', ['session.completed'])).toEqual({
      ok: false,
      error: 'url',
    });
    expect(webhookBody('https://hooks.example.test', [])).toEqual({ ok: false, error: 'events' });
    expect(webhookBody('https://hooks.example.test', ['session.created'])).toEqual({
      ok: false,
      error: 'events',
    });
  });

  it('formats numbers for the overview', () => {
    expect(levelsUpTo('AL1')).toEqual(['AL1']);
    expect(levelsUpTo('AL3')).toEqual(['AL1', 'AL2', 'AL3']);
    expect(percent(null)).toBe('–');
    expect(percent(2 / 3)).toBe('%67');
    expect(percent(2 / 3, 'en')).toBe('67%');
    expect(duration(null)).toEqual([]);
    expect(duration(42)).toEqual([{ n: 42, unit: 's' }]);
    expect(duration(240)).toEqual([{ n: 4, unit: 'm' }]);
    expect(duration(7500)).toEqual([
      { n: 2, unit: 'h' },
      { n: 5, unit: 'm' },
    ]);
  });
});
