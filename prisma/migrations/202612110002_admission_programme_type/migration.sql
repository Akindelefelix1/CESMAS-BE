ALTER TABLE "admission_cycles"
ADD COLUMN "programme_type" TEXT NOT NULL DEFAULT 'Academic';

-- Preserve existing mixed application links while classifying homogeneous cycles.
UPDATE "admission_cycles" AS cycle
SET "programme_type" = 'Mixed'
WHERE EXISTS (
  SELECT 1
  FROM "institution_academic_config" AS config,
       jsonb_array_elements(CASE WHEN jsonb_typeof(cycle."programmes") = 'array' THEN cycle."programmes" ELSE '[]'::jsonb END) AS selected(value),
       jsonb_array_elements(CASE WHEN jsonb_typeof(config."data"->'programmes') = 'array' THEN config."data"->'programmes' ELSE '[]'::jsonb END) AS configured(value)
  WHERE config."institution_id" = cycle."institution_id"
    AND configured.value->>'name' = selected.value #>> '{}'
    AND configured.value->>'type' = 'Professional'
)
AND EXISTS (
  SELECT 1
  FROM "institution_academic_config" AS config,
       jsonb_array_elements(CASE WHEN jsonb_typeof(cycle."programmes") = 'array' THEN cycle."programmes" ELSE '[]'::jsonb END) AS selected(value)
  WHERE config."institution_id" = cycle."institution_id"
    AND NOT EXISTS (
      SELECT 1
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(config."data"->'programmes') = 'array' THEN config."data"->'programmes' ELSE '[]'::jsonb END) AS configured(value)
      WHERE configured.value->>'name' = selected.value #>> '{}'
        AND configured.value->>'type' = 'Professional'
    )
);

UPDATE "admission_cycles" AS cycle
SET "programme_type" = 'Professional'
WHERE EXISTS (
  SELECT 1
  FROM "institution_academic_config" AS config,
       jsonb_array_elements(CASE WHEN jsonb_typeof(cycle."programmes") = 'array' THEN cycle."programmes" ELSE '[]'::jsonb END) AS selected(value),
       jsonb_array_elements(CASE WHEN jsonb_typeof(config."data"->'programmes') = 'array' THEN config."data"->'programmes' ELSE '[]'::jsonb END) AS configured(value)
  WHERE config."institution_id" = cycle."institution_id"
    AND configured.value->>'name' = selected.value #>> '{}'
    AND configured.value->>'type' = 'Professional'
)
AND NOT EXISTS (
  SELECT 1
  FROM "institution_academic_config" AS config,
       jsonb_array_elements(CASE WHEN jsonb_typeof(cycle."programmes") = 'array' THEN cycle."programmes" ELSE '[]'::jsonb END) AS selected(value)
  WHERE config."institution_id" = cycle."institution_id"
    AND NOT EXISTS (
      SELECT 1
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(config."data"->'programmes') = 'array' THEN config."data"->'programmes' ELSE '[]'::jsonb END) AS configured(value)
      WHERE configured.value->>'name' = selected.value #>> '{}'
        AND configured.value->>'type' = 'Professional'
    )
);
