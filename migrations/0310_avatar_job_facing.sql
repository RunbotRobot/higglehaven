-- #5867 item 2: the way a finished avatar's rig faces, read from the stored file's skeleton when it is kept (worker/lib/avatar-facing.js), so the
-- avatar made from a picture is stood the way it walks without the seller finding Turn. A turn about the vertical in radians (the app's own
-- `orientation.rotationZ`), NULL when the file already faces the standard way or could not be read. Columns only: existing jobs keep NULL.
ALTER TABLE avatar_generation_jobs ADD COLUMN front_turn_rad REAL;
