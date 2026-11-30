// The home page's queries over the TPC-H sample (scale factor 0.01) that GizmoData Cloud puts in every app's
// cluster as the schema `tpch_gizmodata`, in the cluster's default catalog. Every app on the cluster reads the
// same tables; the app's roles hold SELECT on them.
//
// Only configuration (catalog, sample schema) enters the SQL as identifiers, quoted. Nothing a user types does.
import { quoteIdentifier } from './runtime-config.mjs';

/**
 * @param {{ catalog: string, sampleSchema: string }} database
 * @returns {{ id: string, title: string, description: string, sql: string }[]}
 */
export function sampleQueries({ catalog, sampleSchema }) {
  const t = `${quoteIdentifier(catalog)}.${quoteIdentifier(sampleSchema)}`;
  return [
    {
      id: 'top-customers',
      title: 'Top 10 customers by revenue',
      description: 'Net revenue (extended price less discount) of every line item, by customer.',
      sql: `SELECT c.c_name AS customer,
       n.n_name AS nation,
       COUNT(DISTINCT o.o_orderkey) AS orders,
       CAST(SUM(l.l_extendedprice * (1 - l.l_discount)) AS DOUBLE) AS revenue
FROM ${t}.customer AS c
JOIN ${t}.orders AS o ON o.o_custkey = c.c_custkey
JOIN ${t}.lineitem AS l ON l.l_orderkey = o.o_orderkey
JOIN ${t}.nation AS n ON n.n_nationkey = c.c_nationkey
GROUP BY c.c_name, n.n_name
ORDER BY revenue DESC, customer
LIMIT 10`,
    },
    {
      id: 'revenue-by-nation',
      title: 'Revenue by nation',
      description: 'The same revenue, by the customer’s nation and region.',
      sql: `SELECT r.r_name AS region,
       n.n_name AS nation,
       COUNT(DISTINCT o.o_orderkey) AS orders,
       CAST(SUM(l.l_extendedprice * (1 - l.l_discount)) AS DOUBLE) AS revenue
FROM ${t}.customer AS c
JOIN ${t}.orders AS o ON o.o_custkey = c.c_custkey
JOIN ${t}.lineitem AS l ON l.l_orderkey = o.o_orderkey
JOIN ${t}.nation AS n ON n.n_nationkey = c.c_nationkey
JOIN ${t}.region AS r ON r.r_regionkey = n.n_regionkey
GROUP BY r.r_name, n.n_name
ORDER BY revenue DESC, nation`,
    },
  ];
}

// Arrow returns BIGINT as a JavaScript bigint; turn it into decimal text so nothing loses precision on its way to
// the page. Column names are lower-cased.
export function normalizeRows(rows) {
  return rows.map(row => Object.fromEntries(
    Object.entries(row).map(([key, value]) => [key.toLowerCase(), typeof value === 'bigint' ? value.toString() : value]),
  ));
}
