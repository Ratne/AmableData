import type { Activity } from '@amable/api-types/crm';
import { t } from '@amable/i18n';
import {
  Activity as ActivityIcon,
  Award,
  BookCheck,
  CalendarCheck,
  GraduationCap,
  Mail,
  MousePointerClick,
  Play,
} from 'lucide-react';
import { describe, expect, it } from 'vitest';
import {
  activityDetail,
  activityIcon,
  activityLabelKey,
  fallbackActivityLabel,
} from '../src/features/crm/activity-types';

const activity = (type: string, data: Record<string, unknown>): Activity =>
  ({
    id: 'a1',
    type,
    contact_id: 'c1',
    company_id: null,
    opportunity_id: null,
    actor: { type: 'system', id: null },
    data,
    occurred_at: '2026-10-15T10:00:00.000Z',
  }) as Activity;

const ctx = { locale: 'en', tagName: (id: string) => `tag:${id}` };

describe('activity types', () => {
  it('labels publishing, booking and email events in both catalogs', () => {
    const types = [
      'form.submitted',
      'appointment.booked',
      'appointment.rescheduled',
      'appointment.cancelled',
      'page.published',
      'email.sent',
      'email.delivered',
      'email.opened',
      'email.link_clicked',
      'email.bounced',
      'email.complained',
      'email.unsubscribed',
      'order.paid',
      'subscription.started',
    ];
    for (const type of types) {
      const key = activityLabelKey(type);
      expect(key, type).not.toBeNull();
      if (key === null) continue;
      expect(t('en', key), type).not.toBe(t('it', key));
    }
    expect(t('en', activityLabelKey('appointment.booked') ?? 'crm.activity.imported')).toBe('Appointment booked');
  });

  it('falls back to a readable label and a generic icon for unknown types', () => {
    expect(activityLabelKey('sms.delivered')).toBeNull();
    expect(fallbackActivityLabel('sms.delivery_failed')).toBe('Sms · delivery failed');
    expect(fallbackActivityLabel('custom')).toBe('Custom');
    expect(fallbackActivityLabel('')).toBe('');
    expect(activityIcon('sms.delivered')).toBe(ActivityIcon);
  });

  it('picks icons by exact type, then by prefix', () => {
    expect(activityIcon('appointment.booked')).toBe(CalendarCheck);
    expect(activityIcon('email.link_clicked')).toBe(MousePointerClick);
    expect(activityIcon('email.delivered')).toBe(Mail);
  });

  it('labels the course events of the student in every catalog, with the course or lesson title', () => {
    for (const type of ['course.started', 'course.lesson_completed', 'course.completed']) {
      const key = activityLabelKey(type);
      expect(key, type).not.toBeNull();
      if (key === null) continue;
      expect(new Set([t('en', key), t('it', key), t('es', key)]).size, type).toBe(3);
    }
    expect(t('it', activityLabelKey('course.lesson_completed') ?? 'crm.activity.imported')).toBe('Lezione completata');
    expect(activityIcon('course.started')).toBe(GraduationCap);
    expect(activityIcon('course.lesson_completed')).toBe(BookCheck);
    expect(activityIcon('course.completed')).toBe(Award);
    expect(activityDetail(activity('course.lesson_completed', { lessonId: 'l1', title: 'Camera' }), ctx)).toBe(
      'Camera',
    );
  });

  it('labels the video events in every catalog, with the video and what was reached', () => {
    for (const type of [
      'video.play',
      'video.moment_reached',
      'video.percent_reached',
      'video.completed',
      'video.cta_clicked',
    ]) {
      const key = activityLabelKey(type);
      expect(key, type).not.toBeNull();
      if (key === null) continue;
      expect(new Set([t('en', key), t('it', key), t('es', key)]).size, type).toBe(3);
    }
    expect(activityIcon('video.play')).toBe(Play);
    expect(activityIcon('video.cta_clicked')).toBe(MousePointerClick);
    const detail = (type: string, data: Record<string, unknown>) =>
      activityDetail(activity(type, { videoId: 'v1', videoName: 'Launch', ...data }), ctx);
    expect(detail('video.play', {})).toBe('Launch');
    expect(detail('video.moment_reached', { momentId: 'm1', momentName: 'Offer' })).toBe('Launch · Offer');
    expect(detail('video.percent_reached', { percent: 75 })).toBe('Launch · 75%');
    expect(detail('video.cta_clicked', { ctaId: 'a1', ctaLabel: 'Buy now' })).toBe('Launch · Buy now');
  });

  it('renders details for the new types', () => {
    expect(activityDetail(activity('appointment.booked', { startsAt: '2026-10-20T09:00:00.000Z' }), ctx)).not.toBe('');
    expect(
      activityDetail(activity('form.submitted', { fields: { email: 'a@b.it', name: 'Ada', empty: '' } }), ctx),
    ).toBe('a@b.it, Ada');
    expect(activityDetail(activity('email.link_clicked', { url: 'https://x.it' }), ctx)).toBe('https://x.it');
    expect(
      activityDetail(activity('order.paid', { orderNumber: '#1001', amountMinor: 1250, currency: 'EUR' }), ctx),
    ).toBe('#1001 · €12.50');
    expect(activityDetail(activity('contact.tag_applied', { tagId: 't1' }), ctx)).toBe('tag:t1');
    expect(activityDetail(activity('weird.thing', {}), ctx)).toBe('');
  });
});
