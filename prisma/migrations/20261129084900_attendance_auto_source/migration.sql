-- A separate migration: a new enum value must be committed before use.
ALTER TYPE "attendance_source" ADD VALUE 'AUTO';
