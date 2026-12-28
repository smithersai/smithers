export type Db = {
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
};

export type ReportRow = { id: string; total: number };

/** The most rows a report holds. */
export const REPORT_LIMIT = 500;

export function totalOf(rows: ReportRow[]): number {
  return rows.reduce((sum, row) => sum + row.total, 0);
}

export function largest(rows: ReportRow[]): number {
  return rows.reduce((best, row) => Math.max(best, row.total), 0);
}

export async function reportFor(db: Db, region: string): Promise<ReportRow[]> {
  return db.query<ReportRow>(
    "select id, total from reports where region = ? limit 500",
    [region],
  );
}
