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
import { ROLE_SCOPES } from '../src/api/dashboard';
import { AUTO_CONFIRMATION as SERVER_CONFIRMATION } from '../src/api/workflows';
import type { Role } from '../src/contracts';

const plan = { max_level: 'AL1', review_modes: ['tenant', 'managed'], documents: ['residence'] };
const wf = {
  name: 'Belgeli',
  level: 'AL1',
  mode: 'managed',
  documents: ['residence'],
  confirm: '',
};

describe('customer dashboard (WP-55)', () => {
  it('shows a tab only when the role has what the API checks behind it', () => {
    for (const [role, scopes] of Object.entries(ROLE_SCOPES) as [Role, readonly string[]][]) {
      const tabs = dashTabs(role);
      expect(tabs.includes('workflows')).toBe(scopes.includes('kyc.config:write'));
      expect(tabs.includes('developers')).toBe(scopes.includes('kyc.config:write'));
      expect(tabs.includes('plan')).toBe(scopes.includes('kyc.usage:read'));
      // src/api/review.ts: requireRole('reviewer', 'admin', 'owner')
      expect(tabs.includes('reviews')).toBe(['reviewer', 'admin', 'owner'].includes(role));
    }
  });

  it('builds workflows inside the plan only', () => {
    expect(workflowBody(wf, plan)).toEqual({
      ok: true,
      body: {
        name: 'Belgeli',
        required_level: 'AL1',
        review_mode: 'managed',
        documents: ['residence'],
      },
    });
    expect(workflowBody({ ...wf, mode: 'auto' }, plan)).toEqual({
      ok: false,
      error: 'review_mode',
    });
    expect(workflowBody({ ...wf, documents: ['criminal_record'] }, plan)).toEqual({
      ok: false,
      error: 'documents',
    });
    expect(workflowBody({ ...wf, level: 'AL2' }, plan)).toEqual({
      ok: false,
      error: 'required_level',
    });
    expect(workflowBody({ ...wf, name: ' ' }, plan)).toEqual({ ok: false, error: 'name' });
    // No subscription: own team or automatic, no documents.
    expect(workflowBody({ ...wf, mode: 'managed', documents: [] }, null)).toEqual({
      ok: false,
      error: 'review_mode',
    });
    expect(workflowBody({ ...wf, mode: 'tenant', documents: [] }, null).ok).toBe(true);
  });

  it('asks for the same typed sentence as the server before going automatic', () => {
    expect(AUTO_CONFIRMATION).toBe(SERVER_CONFIRMATION);
    const auto = { ...wf, mode: 'auto', documents: [] };
    expect(workflowBody(auto, null)).toEqual({ ok: false, error: 'confirm' });
    expect(workflowBody({ ...auto, confirm: ` ${AUTO_CONFIRMATION} ` }, null)).toEqual({
      ok: true,
      body: {
        name: 'Belgeli',
        required_level: 'AL1',
        review_mode: 'auto',
        documents: [],
        confirm: AUTO_CONFIRMATION,
      },
    });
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
    expect(percent(2 / 3)).toBe('67 %');
    expect(duration(null)).toEqual([]);
    expect(duration(42)).toEqual([{ n: 42, unit: 's' }]);
    expect(duration(240)).toEqual([{ n: 4, unit: 'm' }]);
    expect(duration(7500)).toEqual([
      { n: 2, unit: 'h' },
      { n: 5, unit: 'm' },
    ]);
  });
});
