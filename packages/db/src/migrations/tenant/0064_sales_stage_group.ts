import type { Migration } from '../types';

/** Saves the sales group at each stage change for correctly scoped win reports. */
export const t0064SalesStageGroup: Migration = {
  id: 64,
  name: 'sales_stage_group',
  statements: [
    `ALTER TABLE crm_opportunity_stage_history ADD COLUMN sales_group_id TEXT`,
    `UPDATE crm_opportunity_stage_history AS stage_history
        SET sales_group_id = COALESCE(
          (SELECT assignment.group_id
             FROM crm_opportunities opportunity
             JOIN crm_sales_assignment_history assignment ON assignment.contact_id = opportunity.contact_id
            WHERE opportunity.id = stage_history.opportunity_id
              AND assignment.user_id = stage_history.owner_id
              AND assignment.started_at <= stage_history.changed_at
              AND (assignment.ended_at IS NULL OR assignment.ended_at > stage_history.changed_at)
            ORDER BY assignment.started_at DESC, assignment.id DESC LIMIT 1),
          (SELECT request.group_id FROM crm_sales_assignment_requests request
            WHERE request.opportunity_id = stage_history.opportunity_id
              AND request.assigned_to = stage_history.owner_id AND request.group_id IS NOT NULL
              AND COALESCE(request.assigned_at, request.received_at) <= stage_history.changed_at
            ORDER BY COALESCE(request.assigned_at, request.received_at) DESC, request.id DESC LIMIT 1)
        )
      WHERE stage_history.sales_group_id IS NULL`,
  ],
};
