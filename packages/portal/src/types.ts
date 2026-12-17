import type { Locale } from '@amable/i18n/locale';

/**
 * Answers of the portal API (`/portal/api/*`) as the SPA receives them. The
 * URLs in them are ready to use: they already start with the portal base
 * (`PortalConfig.base`: empty on the portal hostname, `/_portal/<slug>` on
 * the local dev mirror). The SPA prefixes the base only to its own paths
 * (`/portal/api/*`, `/portal/assets/*`, its pages).
 */

/** Title and welcome text of the portal in one language. */
export interface PortalTexts {
  /** Portal title in that language, else the base title, else the workspace name. */
  readonly name: string;
  /** Welcome text in that language, else the base one. */
  readonly welcome: string | null;
}

/** Inline config of `index.html` (`#amable-portal-config`). */
export interface PortalConfig {
  /** Portal title in the page language (`locale`), else the base title, else the workspace name. */
  readonly name: string;
  /** Welcome text in the page language, else the base one. */
  readonly welcome: string | null;
  /** The texts in every language of `locales`, with the same fallbacks (the student may change language). */
  readonly texts: Readonly<Partial<Record<Locale, PortalTexts>>>;
  /** `#rrggbb` or null (default theme). */
  readonly color: string | null;
  /** A logo is served at `/portal/assets/logo`. */
  readonly logo: boolean;
  /** Language of the page before sign-in (browser, then portal default, then workspace). */
  readonly locale: Locale;
  readonly locales: readonly Locale[];
  readonly password_login: boolean;
  /** Turnstile site key, only when the portal setting is on (and the installation has keys). */
  readonly turnstile_sitekey: string | null;
  /** Path prefix of the portal URLs (set by the edge). */
  readonly base: string;
}

export interface PortalMe {
  readonly first_name: string | null;
  readonly email: string;
  /** Language of the contents: account choice, contact language, browser, portal default. */
  readonly locale: Locale;
  /** The student's own choice (null: follow the contact and the browser). */
  readonly account_locale: Locale | null;
  readonly has_password: boolean;
  readonly password_login: boolean;
  /** Changing the password asks for the current one (not right after a magic link). */
  readonly current_password_required: boolean;
}

export interface PortalCourseCard {
  readonly id: string;
  readonly title: string;
  readonly description: string | null;
  /** Cover URL (`/m/<slug>/<file>`) or null. */
  readonly image: string | null;
  /** Lessons this student sees. */
  readonly lessons: number;
  /** Completed published lessons over the published lessons of the course, whole percent (rounded down). */
  readonly percent: number;
}

export interface PortalCatalog {
  readonly locale: Locale;
  /** Events with at least one visible course, in admin order. */
  readonly events: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly description: string | null;
    readonly image: string | null;
    readonly courses: readonly PortalCourseCard[];
  }>;
  /** Visible courses outside any event. */
  readonly courses: readonly PortalCourseCard[];
}

export interface PortalLessonItem {
  readonly id: string;
  readonly title: string;
  /** Length of the ready video in the student's language (or the base one). */
  readonly duration_s: number | null;
  readonly video: boolean;
  /** No video ready yet but one is being processed (the lesson is not a text lesson). */
  readonly video_processing: boolean;
  /** The student opened the player or marked it (a progress row exists). */
  readonly started: boolean;
  readonly completed: boolean;
}

export interface PortalCourseDetail {
  readonly locale: Locale;
  readonly id: string;
  readonly title: string;
  readonly description: string | null;
  readonly image: string | null;
  readonly event: { readonly id: string; readonly title: string } | null;
  /** As in the catalog: completed published lessons over published lessons. */
  readonly percent: number;
  /** Visible modules and lessons in the order shown (`lessons_desc` applied). */
  readonly modules: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly description: string | null;
    readonly lessons: readonly PortalLessonItem[];
  }>;
}

export type PortalVideo =
  | { readonly status: 'processing' }
  | {
      readonly status: 'ready';
      readonly id: string;
      readonly duration_s: number | null;
      readonly width: number | null;
      readonly height: number | null;
      /** Signed URLs (`/v/<id>/<file>?p=&e=&s=`), valid until `expires_at` and only with this session. */
      readonly master: string;
      readonly poster: string | null;
      /** Epoch seconds: ask the lesson again for fresh URLs before this. */
      readonly expires_at: number;
    };

export interface PortalFileLink {
  readonly id: string;
  readonly filename: string;
  readonly content_type: string;
  readonly size: number;
  /** `/portal/api/files/<id>`. */
  readonly url: string;
}

export interface PortalTrack {
  readonly id: string;
  readonly kind: 'subtitles' | 'chapters';
  readonly locale: Locale;
  readonly url: string;
}

/** The student's progress on a lesson (zero before the first play). */
export interface PortalLessonProgress {
  readonly last_position_s: number;
  readonly watched_s: number;
  readonly completed: boolean;
  /** Where the player starts again: `last_position_s` when past 10 s and before 95%, else null. */
  readonly resume_s: number | null;
}

/** Answer of `POST /portal/api/lessons/{id}/progress` and `/complete`. */
export interface PortalProgressState {
  readonly completed: boolean;
  readonly last_position_s: number;
  readonly watched_s: number;
  /** The course after this call: percent and every published lesson completed. */
  readonly course_percent: number;
  readonly course_completed: boolean;
}

/** Body of `POST /portal/api/lessons/{id}/progress` (every 30 s of playback, on pause, end and page hide). */
export interface PortalProgressInput {
  readonly video_id: string;
  readonly position_s: number;
  /** Seconds really played since the previous call. */
  readonly watched_delta_s: number;
  readonly duration_s: number;
  readonly reason: 'tick' | 'pause' | 'ended' | 'hidden';
}

export interface PortalLessonDetail {
  readonly locale: Locale;
  readonly id: string;
  readonly title: string;
  readonly description: string | null;
  /** Lesson content as sanitized HTML (null when empty). */
  readonly content_html: string | null;
  readonly course: { readonly id: string; readonly title: string };
  readonly module: { readonly id: string; readonly title: string };
  readonly video: PortalVideo | null;
  readonly attachments: readonly PortalFileLink[];
  readonly tracks: readonly PortalTrack[];
  readonly progress: PortalLessonProgress;
  readonly prev: { readonly id: string; readonly title: string } | null;
  readonly next: { readonly id: string; readonly title: string } | null;
}

/** Error body of the portal API. */
export interface PortalError {
  readonly error: string;
  readonly message: string;
  readonly details?: ReadonlyArray<{ readonly path: string; readonly message: string }>;
}
