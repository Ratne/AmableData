import {
  GOAL_TRIGGER_TYPES,
  STEP_TYPES,
  goalTriggerSchema,
  graphNodeSchema,
  stepSchema,
  type AutomationGraph,
  type AutomationSettings,
  type GoalTrigger,
  type GoalTriggerType,
  type GraphNode,
  type Step,
  type StepOf,
  type StepType,
} from '@amable/api-types';
import type { Permission } from '@amable/core';
import { z } from 'zod';
import { automationStepEffect } from '../../automation/effects';
import { TRIGGER_EVENTS } from '../../automation/graph';

interface ReferenceId {
  readonly route: string;
  readonly permission: Permission;
}

interface Entry<T> {
  readonly purpose: string;
  readonly gotchas: readonly string[];
  readonly ids_from: readonly ReferenceId[];
  readonly example: T;
}

const tags = { route: 'GET /tags', permission: 'contacts:read' } as const;
const forms = { route: 'GET /forms', permission: 'forms:read' } as const;
const products = { route: 'GET /products', permission: 'products:read' } as const;
const checkouts = { route: 'GET /checkouts', permission: 'checkouts:read' } as const;
const automations = { route: 'GET /automations/{id}', permission: 'automations:read' } as const;
const broadcasts = { route: 'GET /broadcasts', permission: 'broadcasts:read' } as const;
const templates = { route: 'GET /emailTemplates', permission: 'broadcasts:read' } as const;
const signatures = { route: 'GET /esignTemplates', permission: 'esign:read' } as const;
const fields = { route: 'GET /customFields/contacts', permission: 'contacts:read' } as const;
const members = { route: 'GET /members', permission: 'contacts:read' } as const;
const pipelines = { route: 'GET /pipelines', permission: 'opportunities:read' } as const;
const salesGroups = { route: 'GET /sales/groups', permission: 'sales:read' } as const;
const courses = { route: 'GET /courses', permission: 'courses:read' } as const;
const lessons = { route: 'GET /courses/{id}/outline', permission: 'courses:read' } as const;
const videos = { route: 'GET /videos', permission: 'videos:read' } as const;
const video = { route: 'GET /videos/{id}', permission: 'videos:read' } as const;
const unknownCourse = 'An unknown course or lesson ID is an unknown_reference warning.';
const identifiedViewer =
  'Only viewers the CRM knows achieve it (from an email link, the page tracker or a form of the player), at most once a day per video. An email typed in the page address counts only when videoSettings trusts it.';
const unknownVideo = 'An unknown video, moment or CTA ID is an unknown_reference warning.';

export const automationTriggers = {
  tag_applied: {
    purpose: 'A contact gains one of the selected tags.',
    gotchas: ['Applying a tag already present emits no event.'],
    ids_from: [tags],
    example: { type: 'tag_applied', tag_ids: ['welcome-tag'] },
  },
  tag_removed: {
    purpose: 'A contact loses one of the selected tags.',
    gotchas: ['Removing an absent tag emits no event.'],
    ids_from: [tags],
    example: { type: 'tag_removed', tag_ids: ['welcome-tag'] },
  },
  contact_created: {
    purpose: 'A new contact is created.',
    gotchas: ['Updates to an existing contact do not match.'],
    ids_from: [],
    example: { type: 'contact_created' },
  },
  form_submitted: {
    purpose: 'A form submission identifies a contact.',
    gotchas: [
      'The form must be mapped to a contact by email or phone. An empty form ID list matches every form.',
    ],
    ids_from: [forms],
    example: { type: 'form_submitted', form_ids: ['contact-form'] },
  },
  product_purchased: {
    purpose: 'A paid order includes a selected product.',
    gotchas: ['Subscription renewals match too. Omit product IDs to match any product.'],
    ids_from: [products],
    example: { type: 'product_purchased', product_ids: ['course'] },
  },
  order_paid: {
    purpose: 'An order becomes paid at or above a total in minor units.',
    gotchas: ['The default minimum is zero. Subscription renewals also match.'],
    ids_from: [],
    example: { type: 'order_paid', min_total_minor: 5000 },
  },
  checkout_abandoned: {
    purpose: 'An identified checkout lead passes its configured abandonment delay.',
    gotchas: [
      'The checkout must have abandonment enabled. This does not fire as soon as the visitor leaves.',
    ],
    ids_from: [checkouts],
    example: { type: 'checkout_abandoned', checkout_ids: ['course-checkout'] },
  },
  email_opened: {
    purpose: 'A tracked email open matches the specified source.',
    gotchas: ['Every supplied source field must match. Open tracking must be enabled.'],
    ids_from: [automations, broadcasts],
    example: { type: 'email_opened', email: { broadcast_id: 'welcome-broadcast' } },
  },
  email_clicked: {
    purpose: 'A tracked email link click matches the source and optional URL substring.',
    gotchas: ['Every supplied source field must match. The URL check is a substring check.'],
    ids_from: [automations, broadcasts],
    example: { type: 'email_clicked', url_contains: '/welcome' },
  },
  lead_score: {
    purpose: 'The score crosses a threshold in the chosen direction.',
    gotchas: [
      'Defaults to reaches. Creating a contact whose score is already above the threshold emits only contact.created.',
    ],
    ids_from: [],
    example: { type: 'lead_score', threshold: 50, direction: 'reaches' },
  },
  api: {
    purpose: 'The workspace triggers a named goal for a contact via the API.',
    gotchas: ['The name must match exactly. Pass an event_id when retrying the same event.'],
    ids_from: [],
    example: { type: 'api', call_name: 'webinar.registered' },
  },
  web_goal: {
    purpose: 'An identified visitor reaches a named analytics goal.',
    gotchas: [
      'Goal name matches exactly and site ID is optional. Anonymous visitors do not enter.',
    ],
    ids_from: [{ route: 'GET /analytics/sites', permission: 'analytics:read' }],
    example: { type: 'web_goal', site_id: 'main-site', goal_name: 'download' },
  },
  appointment_booked: {
    purpose: 'A booking is made for a selected event type.',
    gotchas: [
      'CRM appointments match only with include_crm_appointments. The event type filter applies to bookings.',
    ],
    ids_from: [{ route: 'GET /bookingEventTypes', permission: 'booking:read' }],
    example: { type: 'appointment_booked', event_type_ids: ['discovery-call'] },
  },
  opportunity_stage_changed: {
    purpose: 'An existing opportunity changes stage.',
    gotchas: [
      'Pipeline, source and destination filters are combined. Opportunity creation is a separate event.',
    ],
    ids_from: [pipelines],
    example: {
      type: 'opportunity_stage_changed',
      pipeline_id: 'sales',
      to_stage_ids: ['qualified'],
    },
  },
  date_anniversary: {
    purpose: 'An hourly scan detects the yearly occurrence of a contact date.',
    gotchas: ['Defaults to 09:00 in the tenant time zone. Feb 29 falls on Feb 28 in other years.'],
    ids_from: [fields],
    example: { type: 'date_anniversary', field: 'birthday', offset_days: 0, time: '09:00' },
  },
  app_event: {
    purpose: 'An installed app emits a matching event key.',
    gotchas: [
      'Match both the app ID and the extension key exactly. Obtain them from the installed app in the workspace.',
    ],
    ids_from: [],
    example: { type: 'app_event', app_id: 'example-app', key: 'registered' },
  },
  document_completed: {
    purpose: 'A contact signs a document request.',
    gotchas: [
      'Events can arrive for individual signers. An empty template list matches every template.',
    ],
    ids_from: [signatures],
    example: { type: 'document_completed', template_ids: ['consent-template'] },
  },
  document_declined: {
    purpose: 'A contact declines a document request.',
    gotchas: ['An empty template list matches every template.'],
    ids_from: [signatures],
    example: { type: 'document_declined', template_ids: ['consent-template'] },
  },
  course_started: {
    purpose: 'A student starts a course on the portal (first playback or completion).',
    gotchas: [
      'Fires once per contact and course. An empty course list matches every course.',
      unknownCourse,
    ],
    ids_from: [courses],
    example: { type: 'course_started', course_ids: ['photography-course'] },
  },
  lesson_completed: {
    purpose: 'A student completes a lesson for the first time.',
    gotchas: [
      'An undo followed by a new completion does not fire again. Course and lesson lists must both match when set.',
      unknownCourse,
    ],
    ids_from: [courses, lessons],
    example: {
      type: 'lesson_completed',
      course_ids: ['photography-course'],
      lesson_ids: ['camera-lesson'],
    },
  },
  course_completed: {
    purpose: 'A student completes every published lesson of a course.',
    gotchas: [
      'Fires once per contact and course, even after an undo and a new completion.',
      unknownCourse,
    ],
    ids_from: [courses],
    example: { type: 'course_completed', course_ids: ['photography-course'] },
  },
  lesson_published: {
    purpose:
      'A lesson is published in a course already published: every contact who can see it achieves the goal.',
    gotchas: [
      'Publishing the course itself fires nothing. Contacts are processed in batches, so large audiences take a few minutes.',
      unknownCourse,
    ],
    ids_from: [courses],
    example: { type: 'lesson_published', course_ids: ['photography-course'] },
  },
  video_played: {
    purpose: 'An identified viewer plays a video with sound (silent starts do not count).',
    gotchas: [identifiedViewer, unknownVideo],
    ids_from: [videos],
    example: { type: 'video_played', video_ids: ['launch-video'] },
  },
  video_moment_reached: {
    purpose: 'An identified viewer reaches a named moment of a video.',
    gotchas: [
      'The moments are in definition.moments of the video. Video and moment lists must both match when set.',
      'Reached by position, once there is sound: jumping past the moment counts, the silent automatic start does not.',
      identifiedViewer,
      unknownVideo,
    ],
    ids_from: [videos, video],
    example: {
      type: 'video_moment_reached',
      video_ids: ['launch-video'],
      moment_ids: ['offer-moment'],
    },
  },
  video_percent_reached: {
    purpose: 'An identified viewer reaches 25, 50, 75 or 95 percent of a video.',
    gotchas: [
      'percent is required and each threshold is its own goal. It follows the position in the video with sound on: thresholds already behind when the sound starts are not achieved.',
      identifiedViewer,
      unknownVideo,
    ],
    ids_from: [videos],
    example: { type: 'video_percent_reached', video_ids: ['launch-video'], percent: 50 },
  },
  video_completed: {
    purpose: 'An identified viewer completes a video.',
    gotchas: [
      'Completed means the percent in playback.completion_percent of the video (95 by default).',
      identifiedViewer,
      unknownVideo,
    ],
    ids_from: [videos],
    example: { type: 'video_completed', video_ids: ['launch-video'] },
  },
  video_cta_clicked: {
    purpose: 'An identified viewer clicks a call to action of a video.',
    gotchas: [
      'The calls to action are in definition.ctas of the video. Video and CTA lists must both match when set.',
      identifiedViewer,
      unknownVideo,
    ],
    ids_from: [videos, video],
    example: {
      type: 'video_cta_clicked',
      video_ids: ['launch-video'],
      cta_ids: ['buy-button'],
    },
  },
} as const satisfies { [T in GoalTriggerType]: Entry<Extract<GoalTrigger, { type: T }>> };

const messageBody: NonNullable<StepOf<'send_email'>['body']> = {
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'Hello ' },
        {
          type: 'liquidVariable',
          attrs: { path: 'contact.first_name', fallback: 'there', label: null, filter: null },
        },
      ],
    },
  ],
};

interface StepEntry<T extends Step> extends Entry<T> {
  readonly retry: string;
}

export const automationSteps = {
  delay: {
    purpose: 'Wait, then optionally resume within a window or at an exact local time.',
    gotchas: [
      'Use window or resume_at, never both. Timers default to the contact time zone with the automation or tenant fallback.',
      'For example, resume_at: { time: "18:00" } finds the first 18:00 at or after the minimum delay. It skips nonexistent times and can use the second occurrence of a repeated time.',
    ],
    ids_from: [],
    example: { type: 'delay', id: 'step-delay', duration: { amount: 1, unit: 'days' } },
    retry: 'Stores the wake-up time on the position.',
  },
  wait_until: {
    purpose: 'Wait for a specific local calendar time.',
    gotchas: [
      'A date in the past completes immediately. The time zone defaults to the contact time zone.',
    ],
    ids_from: [],
    example: { type: 'wait_until', id: 'step-wait', date: '2030-01-01', time: '09:00' },
    retry: 'Stores the wake-up time on the position.',
  },
  field_timer: {
    purpose: 'Wait until a date derived from a contact field.',
    gotchas: ['Time defaults to 00:00. An empty field skips the timer unless if_missing is stop.'],
    ids_from: [fields],
    example: {
      type: 'field_timer',
      id: 'step-birthday',
      field: 'birthday',
      time: '09:00',
      yearly: true,
    },
    retry: 'Stores the wake-up time on the position.',
  },
  send_email: {
    purpose: 'Queue an email from a template or inline subject and rich text body.',
    gotchas: [
      'The step uses its window or the automation send window. A queued result does not imply delivery.',
      'With template_id, omit subject to use the template subject.',
    ],
    ids_from: [templates],
    example: { type: 'send_email', id: 'step-email', subject: 'Welcome', body: messageBody },
    retry: 'The queued message keeps a stable request ID on a retry.',
  },
  apply_tag: {
    purpose: 'Apply selected tags to a contact.',
    gotchas: ['Only a new contact/tag link emits an event.'],
    ids_from: [tags],
    example: { type: 'apply_tag', id: 'step-tag', tag_ids: ['welcomed'] },
    retry: 'Applying an existing link has no effect.',
  },
  remove_tag: {
    purpose: 'Remove selected tags from a contact.',
    gotchas: ['Only removal of an existing link emits an event.'],
    ids_from: [tags],
    example: { type: 'remove_tag', id: 'step-untag', tag_ids: ['lead'] },
    retry: 'Removing an absent link has no effect.',
  },
  add_note: {
    purpose: 'Write a CRM note on the contact.',
    gotchas: ['The rich text document must fit the CRM note size limit of 256 KB.'],
    ids_from: [],
    example: {
      type: 'add_note',
      id: 'step-note',
      body: { type: 'doc', content: [{ type: 'paragraph' }] },
    },
    retry: 'Uses an idempotency receipt for the CRM write.',
  },
  create_task: {
    purpose: 'Create a CRM task associated with the contact.',
    gotchas: [
      'No assignee is assigned when assign_to is omitted. due_in is relative to execution.',
    ],
    ids_from: [members],
    example: {
      type: 'create_task',
      id: 'step-task',
      title: 'Follow up',
      due_in: { amount: 1, unit: 'days' },
      assign_to: 'contact_owner',
    },
    retry: 'Uses an idempotency receipt for the CRM write.',
  },
  create_appointment: {
    purpose: 'Create a CRM appointment at an offset from execution time.',
    gotchas: [
      'This is a manual CRM appointment. It can match appointment_booked with include_crm_appointments.',
    ],
    ids_from: [members],
    example: {
      type: 'create_appointment',
      id: 'step-appointment',
      title: 'Follow up',
      start_in: { amount: 1, unit: 'days' },
      duration_minutes: 30,
    },
    retry: 'Uses an idempotency receipt for the CRM write.',
  },
  set_field: {
    purpose: 'Set a contact field or increment a numeric field.',
    gotchas: [
      'Mode defaults to set. Increment takes a number and is for score_value or a numeric custom field.',
    ],
    ids_from: [fields],
    example: {
      type: 'set_field',
      id: 'step-score',
      field: 'score_value',
      value: 10,
      mode: 'increment',
    },
    retry: 'Uses a CRM receipt so a retried increment is applied once.',
  },
  assign_owner: {
    purpose: 'Assign an owner from workspace member IDs.',
    gotchas: [
      'Fixed assignment uses the first ID by default. Round robin rotates a persistent counter for the step.',
    ],
    ids_from: [members],
    example: {
      type: 'assign_owner',
      id: 'step-owner',
      user_ids: ['member-a', 'member-b'],
      strategy: 'round_robin',
    },
    retry: 'The selected owner is stored for the step.',
  },
  create_opportunity: {
    purpose: 'Create an opportunity for the contact.',
    gotchas: [
      'Defaults to the contact owner, workspace default pipeline and its first open stage. Required custom opportunity fields can make this step fail.',
    ],
    ids_from: [members, pipelines],
    example: {
      type: 'create_opportunity',
      id: 'step-deal',
      title: 'New lead',
      pipeline_id: 'sales',
      stage_id: 'qualified',
    },
    retry: 'Uses an idempotency receipt for the CRM write.',
  },
  start_sales: {
    purpose: 'Create or reuse an opportunity and assign the contact through a sales group.',
    gotchas: [
      'Preserves an existing contact owner. Without an explicit group, uses the sales workspace default group.',
      'Round-robin groups assign immediately; queue and manual groups leave the lead unassigned until handled.',
    ],
    ids_from: [pipelines, salesGroups],
    example: {
      type: 'start_sales',
      id: 'step-sales',
      title: 'Course inquiry',
      interest_key: 'course',
      pipeline_id: 'sales',
      group_id: 'inbound-sales',
      first_task_title: 'Call about the course',
      due_in: { amount: 1, unit: 'hours' },
    },
    retry: 'Uses a stable step receipt and source key, including after the HTTP receipt expires.',
  },
  move_opportunity_stage: {
    purpose: 'Move the most recent open opportunity in a pipeline.',
    gotchas: ['When none exists, the default is skip. Use if_missing create to make one.'],
    ids_from: [pipelines],
    example: {
      type: 'move_opportunity_stage',
      id: 'step-stage',
      pipeline_id: 'sales',
      stage_id: 'qualified',
    },
    retry: 'Uses an idempotency receipt if it creates the opportunity.',
  },
  create_order: {
    purpose: 'Create a finalized, unpaid order for the contact.',
    gotchas: [
      'Quantity is per product. Price overrides are integer minor units. A missing product fails the step.',
    ],
    ids_from: [products],
    example: {
      type: 'create_order',
      id: 'step-order',
      items: [{ product_id: 'course', quantity: 1 }],
    },
    retry: 'Uses an idempotency receipt for the order.',
  },
  cancel_subscription: {
    purpose: 'Cancel the contact’s subscriptions, optionally filtered by product.',
    gotchas: [
      'Defaults to cancellation at the end of the period. If none qualify, the step skips.',
    ],
    ids_from: [products],
    example: {
      type: 'cancel_subscription',
      id: 'step-cancel',
      product_ids: ['course'],
      at_period_end: true,
    },
    retry: 'Uses one idempotency receipt per subscription.',
  },
  http_request: {
    purpose: 'Send a signed request to a configured external service.',
    gotchas: [
      'Use minimal payload when IDs suffice. Non-GET defaults to contact payload. Keep credentials out of graph headers.',
    ],
    ids_from: [],
    example: {
      type: 'http_request',
      id: 'step-http',
      method: 'POST',
      url: 'https://example.test/automation',
      payload: 'minimal',
    },
    retry:
      'The destination must explicitly support retries for writes. An uncertain write is held for reconciliation.',
  },
  javascript: {
    purpose:
      'Transform mapped inputData in an isolated JavaScript step and declare typed output paths.',
    gotchas: [
      'Creating, changing, restoring or publishing JavaScript graphs requires an interactive workspace session. API keys can read the reference.',
      'A script receives its declared inputs. fetch uses administrator-approved destinations and server-side credentials. Refer to a preceding result by step_id and a path array.',
    ],
    ids_from: [],
    example: {
      type: 'javascript',
      id: 'compute',
      code: 'return {eligible: inputData.score >= 50}',
      inputs: { score: { type: 'contact', field: 'score_value' } },
      outputs: [{ path: ['eligible'], type: 'boolean' }],
    },
    retry:
      'The engine reuses the same execution key and inputs on retry. An uncertain write requires reconciliation.',
  },
  app_action: {
    purpose: 'Invoke a declared action of an installed app.',
    gotchas: [
      'Resolve the app and action from the installed extensions. Unknown or paused actions are skipped at runtime.',
    ],
    ids_from: [],
    example: {
      type: 'app_action',
      id: 'step-app',
      app_id: 'example-app',
      action_key: 'echo',
      input: {},
    },
    retry: 'The app can use the stable idempotency key it receives.',
  },
  add_to_sequence: {
    purpose: 'Enter a sequence in a published automation.',
    gotchas: [
      'Can start real steps and bypasses the target automation’s re-entry rule. A target that cannot be entered is skipped.',
      'An active enrollment keeps its own version. Check that the target sequence exists in that version.',
    ],
    ids_from: [
      { route: 'GET /automations', permission: 'automations:read' },
      { route: 'GET /automations/{id}/versions/{versionId}', permission: 'automations:read' },
    ],
    example: {
      type: 'add_to_sequence',
      id: 'step-enter',
      automation_id: 'next-automation',
      node_id: 'sequence',
    },
    retry: 'An existing live position in the target sequence is reused.',
  },
  remove_from_sequence: {
    purpose: 'Remove the contact from a sequence or an entire automation.',
    gotchas: [
      'Omitting node_id removes the whole enrollment. A step can remove its own enrollment.',
    ],
    ids_from: [automations],
    example: {
      type: 'remove_from_sequence',
      id: 'step-exit',
      automation_id: 'next-automation',
      node_id: 'sequence',
    },
    retry: 'An already removed position is skipped.',
  },
  send_signature_request: {
    purpose: 'Send a signature request using a workspace template.',
    gotchas: ['The contact takes the first template party by default. Assign every other party.'],
    ids_from: [signatures],
    example: { type: 'send_signature_request', id: 'step-sign', template_id: 'consent-template' },
    retry: 'Uses an idempotency receipt for the signature request.',
  },
  end: {
    purpose: 'Finish the enrollment and cancel every parallel position in it.',
    gotchas: ['Steps after end are never reached.'],
    ids_from: [],
    example: { type: 'end', id: 'step-end' },
    retry: 'The completed enrollment has no remaining live positions.',
  },
} as const satisfies { [T in StepType]: StepEntry<StepOf<T>> };

const position = (x: number, y = 0) => ({ x, y });
const goal = (id: string, trigger: GoalTrigger, x = 0, accept?: 'enrolled_only'): GraphNode => ({
  id,
  type: 'goal',
  triggers: [trigger],
  position: position(x),
  ...(accept === undefined ? {} : { accept }),
});
const sequence = (id: string, steps: Step[], x: number, y = 0): GraphNode => ({
  id,
  type: 'sequence',
  position: position(x, y),
  steps,
});
const edge = (
  source: string,
  target: string,
  source_handle?: string,
): AutomationGraph['edges'][number] => ({
  id: [source, target].join('-'),
  source,
  target,
  ...(source_handle === undefined ? {} : { source_handle }),
});
const graph = (nodes: GraphNode[], edges: AutomationGraph['edges']): AutomationGraph => ({
  schema_version: 1,
  nodes,
  edges,
});

export const automationExample = graph(
  [
    goal('entry', { type: 'api', call_name: 'example.started' }),
    sequence('sequence', [automationSteps.end.example], 330),
  ],
  [edge('entry', 'sequence')],
);

interface Recipe {
  readonly name: string;
  readonly instructions: readonly string[];
  readonly settings?: AutomationSettings;
  readonly graph: AutomationGraph;
}

export const automationRecipes: readonly Recipe[] = [
  {
    name: 'Welcome after a tag is applied',
    instructions: [
      'Resolve the tag and confirm sending is available in GET /email/settings.',
      'Validate and simulate the draft, then publish with approval. Apply the entry tag only once to the test contact.',
      'Read enrollment and email delivery outcomes separately.',
    ],
    settings: {
      reentry: 'once',
      send_window: { days: [1, 2, 3, 4, 5], start: '09:00', end: '18:00' },
    },
    graph: graph(
      [
        goal('tag-applied', automationTriggers.tag_applied.example),
        sequence(
          'welcome',
          [
            automationSteps.send_email.example,
            automationSteps.delay.example,
            {
              ...automationSteps.send_email.example,
              id: 'step-follow-up',
              subject: 'Getting started',
            },
          ],
          330,
        ),
      ],
      [edge('tag-applied', 'welcome')],
    ),
  },
  {
    name: 'Abandoned checkout with a purchase exit',
    instructions: [
      'Resolve the checkout and enable its abandoned checkout setting.',
      'An enrolled_only purchase goal pulls the contact out of reminders even if the purchase arrives early.',
      'Without a purchase the enrollment waits at the goal after the final reminder.',
    ],
    graph: graph(
      [
        goal('cart-abandoned', automationTriggers.checkout_abandoned.example),
        sequence(
          'reminders',
          [
            { id: 'wait-one-hour', type: 'delay', duration: { amount: 1, unit: 'hours' } },
            { ...automationSteps.send_email.example, subject: 'Checkout reminder' },
            automationSteps.delay.example,
            {
              ...automationSteps.send_email.example,
              id: 'step-last-reminder',
              subject: 'Final checkout reminder',
            },
          ],
          330,
        ),
        goal('purchase', automationTriggers.product_purchased.example, 660, 'enrolled_only'),
        sequence(
          'customer',
          [
            { ...automationSteps.apply_tag.example, tag_ids: ['customer-tag'] },
            automationSteps.end.example,
          ],
          990,
        ),
      ],
      [
        edge('cart-abandoned', 'reminders'),
        edge('reminders', 'purchase'),
        edge('purchase', 'customer'),
      ],
    ),
  },
  {
    name: 'Form submission routed by score',
    instructions: [
      'Map the form to a contact via email or phone. Resolve workspace member, pipeline and stage IDs.',
      'The decision uses the score after the increment. The first matching branch takes precedence.',
      'Review owner assignment and both branches in simulation before publishing.',
    ],
    graph: graph(
      [
        goal('form', automationTriggers.form_submitted.example),
        sequence(
          'score',
          [automationSteps.send_email.example, automationSteps.set_field.example],
          330,
        ),
        {
          id: 'route',
          type: 'decision',
          position: position(660),
          branches: [
            {
              id: 'hot',
              filter: {
                type: 'group',
                op: 'and',
                conditions: [{ type: 'field', field: 'score_value', operator: 'gte', value: 50 }],
              },
            },
          ],
        },
        sequence(
          'sales',
          [
            automationSteps.assign_owner.example,
            automationSteps.create_task.example,
            automationSteps.create_opportunity.example,
          ],
          990,
          -80,
        ),
        sequence('nurture', [automationSteps.apply_tag.example], 990, 80),
      ],
      [
        edge('form', 'score'),
        edge('score', 'route'),
        edge('route', 'sales', 'hot'),
        edge('route', 'nurture', 'default'),
      ],
    ),
  },
  {
    name: 'Trigger an automation by a named API goal',
    instructions: [
      'Agree on the exact call name with the caller.',
      'After publishing, invoke trigger_automation_goal with the contact ID and a stable event_id when retrying.',
      'An empty result can mean a different call name, an inactive automation, or a previous enrollment.',
    ],
    settings: { reentry: 'multiple' },
    graph: graph(
      [
        goal('api-goal', automationTriggers.api.example),
        sequence(
          'registration',
          [
            automationSteps.apply_tag.example,
            automationSteps.wait_until.example,
            automationSteps.send_email.example,
          ],
          330,
        ),
      ],
      [edge('api-goal', 'registration')],
    ),
  },
  {
    name: 'Revise an active automation',
    instructions: [
      'Read the draft revision, published version and lock holder. Preserve existing node and step IDs.',
      'Save against the draft revision. On a conflict, reread and reapply your changes.',
      'Validate, simulate and publish. Existing enrollments keep their version. To roll back, restore a published version into the draft and publish it.',
    ],
    graph: graph(
      [
        goal('entry', { type: 'api', call_name: 'example.started' }),
        sequence('sequence', [automationSteps.delay.example, automationSteps.end.example], 330),
      ],
      [edge('entry', 'sequence')],
    ),
  },
];

export const automationValidationCodes = {
  invalid_value: 'Provide a value accepted by the contact update schema for the selected field.',
  invalid_filter:
    'Fix the branch condition identified by its path. Use describe_search for field and operator syntax.',
  unknown_reference:
    'Resolve the referenced ID in the workspace using the trigger or step reference.',
  self_trigger: 'Review whether the step emits its own entry event. Consider limiting re-entry.',
  duplicate_node_id: 'Give every node a different ID.',
  duplicate_step_id: 'Give every step an ID distinct from all other steps and nodes.',
  duplicate_branch_id:
    'Give branches distinct IDs within the decision. Reserve default for the fallback.',
  duplicate_edge_id: 'Give every edge a different ID.',
  unknown_node: 'Use existing source and target node IDs.',
  note_connected: 'Remove connections to or from the canvas note.',
  self_loop: 'Remove the edge that points back to its own node.',
  unknown_branch: 'Set source_handle to a branch ID or default.',
  ignored_handle: 'Remove source_handle from an edge leaving a goal or sequence.',
  duplicate_edge: 'Keep one edge per source, target and handle.',
  no_entry_goal: 'Add a goal with no incoming edge.',
  unreachable: 'Connect the node to a path from a goal.',
  cycle: 'Break the continuous cycle or route it through a goal that waits for an event.',
  invalid_time_zone: 'Choose a recognized IANA zone. Timer and goal settings also support tenant.',
  empty_sequence: 'Add steps or remove the empty sequence.',
  invalid_date: 'Use an existing calendar date in YYYY-MM-DD format.',
  email_too_large: 'Save the email as a template and set template_id instead of an inline body.',
  email_content_missing: 'Provide a template ID or both subject and rich text body.',
  increment_not_number: 'Use a number for an increment.',
  url_blocked: 'Use a workspace-approved public HTTPS destination.',
  body_not_json: 'Provide a JSON object for a custom HTTP payload.',
  unknown_automation: 'Choose an existing automation.',
  unknown_sequence: 'Choose a sequence node in the specified automation.',
  app_not_installed: 'Choose an app installed in this workspace.',
  unknown_app_action: 'Choose a declared action key for the installed app.',
  app_input_required: 'Fill in each required action field.',
  app_input_unknown: 'Remove fields the action does not declare.',
  app_input_type: 'Use the declared type for the action field.',
  app_input_enum: 'Choose a permitted action value.',
  app_input_too_long: 'Shorten the action field.',
  app_input_range: 'Choose a number within the action field range.',
  unknown_signature_template: 'Choose an existing signature template.',
  unknown_signature_party: 'Use a contact party ID from the signature template.',
  invalid_signature_party: 'Use each other template party ID once.',
  signature_parties_missing: 'Assign a signer for every template party.',
  signature_template_inactive: 'Activate the signature template before the step needs to send.',
} as const;

export const automationTopics = ['filters', 'validation', 'email_step', 'recipes'] as const;

export function automationOverview() {
  return {
    summary: 'Create or save a draft, validate it, simulate a contact, then publish a version.',
    nodes: graphNodeSchema.options.map((schema) => schema.shape.type.value),
    routing:
      'Goals initiate or resume a contact and sequences run steps in order. Both follow every outgoing edge. Decisions choose the first matching branch or default. Notes only annotate the canvas.',
    entry:
      'A goal accepts new contacts by default. Use enrolled_only to accept only contacts who are already inside. Edges into a goal wait for its event. When achieved, the goal cancels upstream positions for that enrollment.',
    versions:
      'Draft settings take effect on publication. Existing enrollments keep their original version.',
    reentry: 'A step that emits an entry event can repeat when reentry is multiple.',
    limits: {
      nodes: 500,
      edges: 2000,
      steps_per_sequence: 100,
      branches_per_decision: 10,
      triggers_per_goal: 10,
    },
    triggers: GOAL_TRIGGER_TYPES.map((type) => ({
      type,
      purpose: automationTriggers[type].purpose,
    })),
    steps: STEP_TYPES.map((type) => ({ type, purpose: automationSteps[type].purpose })),
    example: automationExample,
  };
}

export function automationTriggerReference(type: GoalTriggerType) {
  const schema = goalTriggerSchema.options.find((item) => item.shape.type.value === type);
  if (schema === undefined) throw new Error('Automation trigger schema missing');
  return {
    ...automationTriggers[type],
    events: TRIGGER_EVENTS[type],
    fields: z.toJSONSchema(schema),
  };
}

export function automationStepReference(type: StepType) {
  const schema = stepSchema.options.find((item) => item.shape.type.value === type);
  if (schema === undefined) throw new Error('Automation step schema missing');
  const entry = automationSteps[type];
  return {
    ...entry,
    effect: automationStepEffect(type),
    fields: z.toJSONSchema(schema),
    on_error:
      'After retries are exhausted, the position fails unless continue_on_error is enabled.',
  };
}

export function automationTopicReference(topic: (typeof automationTopics)[number]) {
  switch (topic) {
    case 'filters':
      return {
        tool: 'describe_search',
        arguments: { entity: 'contact' },
        example_without_tag: {
          type: 'group',
          op: 'and',
          conditions: [{ type: 'tags', match: 'none', tag_ids: ['workspace-tag-id'] }],
        },
        rules: [
          'An empty top-level group always matches.',
          'Use absolute dates. Relative dates are unsupported in automation decision filters.',
          'The first matching branch wins. Use the default handle for fall-through.',
        ],
      };
    case 'validation':
      return {
        codes: automationValidationCodes,
        limits:
          'Validation checks the draft snapshot. Runtime data such as contact eligibility, sending settings, custom field requirements and app availability can change before a step runs.',
      };
    case 'email_step':
      return {
        tool: 'describe_email_builder',
        rules: [
          'Provide an email template ID or an inline subject and body.',
          'Use liquidVariable nodes in rich text. The subject can contain Liquid expressions.',
          'An automation log records queuing. Read contact email history for delivery outcomes.',
        ],
        body: messageBody,
      };
    case 'recipes':
      return automationRecipes;
  }
}
