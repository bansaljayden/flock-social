-- Budget ceilings saved before they were rounded to a band move onto the published band.

UPDATE flocks
   SET budget_ceiling = CASE
         WHEN budget_ceiling >= 50 THEN FLOOR(budget_ceiling / 10) * 10
         WHEN budget_ceiling >=  5 THEN FLOOR(budget_ceiling /  5) *  5
         WHEN budget_ceiling >=  1 THEN FLOOR(budget_ceiling)
         WHEN budget_ceiling >   0 THEN 0.01
         ELSE NULL
       END
       -- updated_at stays: nobody edited the plan.
 WHERE budget_ceiling IS NOT NULL
   AND budget_ceiling IS DISTINCT FROM CASE
         WHEN budget_ceiling >= 50 THEN FLOOR(budget_ceiling / 10) * 10
         WHEN budget_ceiling >=  5 THEN FLOOR(budget_ceiling /  5) *  5
         WHEN budget_ceiling >=  1 THEN FLOOR(budget_ceiling)
         WHEN budget_ceiling >   0 THEN 0.01
         ELSE NULL
       END;
