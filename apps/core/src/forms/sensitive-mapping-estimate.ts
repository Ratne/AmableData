import type { CrmContext } from '../crm/context';
import { CrmError } from '../crm/errors';

type Destination = 'standard' | 'custom';

interface Counts {
  destination: Destination;
  forms: number;
  submissions_before_last_edit: number;
  submissions_since_last_edit: number;
  distinct_contacts: number;
  ordinary_custom_fields: number;
}

function hideSmallCount(count: number): number | 'meno di 5' {
  return count < 5 ? 'meno di 5' : count;
}

/** Submitter and target identifiers stay inside SQL. Only aggregate metadata leaves the query. */
export function estimateSensitiveMappings(ctx: CrmContext, _input: Record<string, never>) {
  const tables = ctx.db.all(
    `SELECT name FROM sqlite_schema WHERE type = 'table'
      AND name IN ('form_forms', 'form_submissions', 'crm_custom_fields')`,
  );
  if (tables.length !== 3) throw new CrmError('conflict', 'workspace data is not initialized');
  const counts = ctx.db.all<Counts>(`
    WITH destinations(destination) AS (VALUES ('standard'), ('custom')),
    configured AS (
      SELECT f.id AS form_id, f.updated_at,
             CASE WHEN field.type = 'object' THEN field.value ELSE '{}' END AS field
      FROM form_forms f
      CROSS JOIN json_each(
        CASE WHEN json_valid(f.definition) THEN f.definition ELSE '{}' END,
        '$.fields'
      ) field
      WHERE f.deleted_at IS NULL
    ),
    mappings AS (
      SELECT f.form_id, f.updated_at,
             CASE WHEN substr(f.field ->> 'map_to', 1, 7) = 'custom.'
                  THEN 'custom' ELSE 'standard' END AS destination,
             custom.id AS custom_id
      FROM configured f
      LEFT JOIN crm_custom_fields custom
        ON custom.entity = 'contact' AND custom.deleted_at IS NULL
          AND f.field ->> 'map_to' = 'custom.' || custom.key
      WHERE f.field ->> 'sensitive' = 1
        AND f.field ->> 'map_to' IS NOT NULL
        AND COALESCE(custom.sensitive, 0) = 0
    ),
    affected_forms AS (SELECT DISTINCT form_id, updated_at, destination FROM mappings)
    SELECT destinations.destination,
      COUNT(DISTINCT f.form_id) AS forms,
      COUNT(CASE WHEN s.processed_at < f.updated_at THEN 1 END) AS submissions_before_last_edit,
      COUNT(CASE WHEN s.processed_at >= f.updated_at THEN 1 END) AS submissions_since_last_edit,
      COUNT(DISTINCT s.contact_id) AS distinct_contacts,
      (SELECT COUNT(DISTINCT custom_id) FROM mappings
        WHERE destination = destinations.destination) AS ordinary_custom_fields
    FROM destinations
    LEFT JOIN affected_forms f ON f.destination = destinations.destination
    LEFT JOIN form_submissions s
      ON s.form_id = f.form_id AND s.status = 'processed' AND s.contact_id IS NOT NULL
    GROUP BY destinations.destination
    ORDER BY destinations.destination
  `);
  return {
    destinations: counts.map((row) => ({
      destination: row.destination,
      forms: hideSmallCount(row.forms),
      submissions_before_last_edit: hideSmallCount(row.submissions_before_last_edit),
      submissions_since_last_edit: hideSmallCount(row.submissions_since_last_edit),
      distinct_contacts: hideSmallCount(row.distinct_contacts),
      ordinary_custom_fields: hideSmallCount(row.ordinary_custom_fields),
    })),
  };
}
